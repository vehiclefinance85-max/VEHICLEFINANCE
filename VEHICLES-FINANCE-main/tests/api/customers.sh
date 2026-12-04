#!/usr/bin/env bash
# Phase 5 API checks (customers, KYC masking/encryption, reveal audit, guarantors, branch isolation).
B=http://localhost:4000/api
H='Content-Type: application/json'
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
S=${VFE_TMP:-/tmp/vfe-tests}; mkdir -p "$S"
SH="$ROOT"/packages/shared/dist/index.js
export DATABASE_URL="postgres://postgres@localhost:5433/vehicle_finance"
pass=0; fail=0
ok()   { pass=$((pass+1)); echo "PASS $1"; }
bad()  { fail=$((fail+1)); echo "FAIL $1 :: $2" | cut -c1-260; }
check() { # name want got [substring]
  if [ "$2" = "$3" ] && { [ -z "$4" ] || echo "$BODY" | grep -q -- "$4"; }; then ok "$1"; else bad "$1" "want $2 got $3 $BODY"; fi
}
absent() { # name text  (BODY must not contain)
  if echo "$BODY" | grep -q -- "$2"; then bad "$1" "found forbidden text in response"; else ok "$1"; fi
}
eq() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "want '$2' got '$3'"; fi; }
req() { local jar=$1 m=$2 p=$3 d=${4:-} x=${5:-}; local args=(-s -b "$jar" -c "$jar" -X "$m" "$B$p" -w '\n%{http_code}'); [ -n "$d" ] && args+=(-H "$H" -d "$d"); [ -n "$x" ] && args+=(-H "$x"); local out; out=$(curl "${args[@]}"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
login() { rm -f "$1"; curl -s -c "$1" -X POST $B/auth/login -H "$H" -d "{\"username\":\"$2\",\"password\":\"$3\"}" -o /dev/null; }
newuser() { req $ADM POST /users "{\"username\":\"$2\",\"fullName\":\"$2 user\",\"role\":\"$3\",\"password\":\"TempPass#2026a\",\"branchIds\":$4}"; login "$1" "$2" 'TempPass#2026a'; req "$1" POST /auth/change-password '{"currentPassword":"TempPass#2026a","newPassword":"UserPass#2026ab","confirmPassword":"UserPass#2026ab"}'; }
aad() { node --input-type=module -e "import {verhoeffCheckDigit as v} from '$SH'; const p=process.argv[1]; console.log(p+v(p))" "$1"; }
cj() { local extra=""; [ -n "$2" ] && extra="$extra,\"aadhaar\":\"$2\""; [ -n "$3" ] && extra="$extra,\"pan\":\"$3\""
  echo "{\"partyType\":\"individual\",\"partyName\":\"$1\",\"relationName\":\"Father of $1\",\"dob\":\"1990-05-20\",\"gender\":\"male\",\"villageTown\":\"Narava\",\"district\":\"Visakhapatnam\",\"state\":\"Andhra Pradesh\",\"pinCode\":\"530027\",\"mobile\":\"${4:-9876543210}\"$extra}"; }
SQL() { psql "$DATABASE_URL" -tAc "$1"; }

A1=$(aad 23456789012); L4=${A1: -4}; A2=$(aad 34567890123); A3=$(aad 45678901234); A4=$(aad 56789012345)
P1=ABCDE1234F; P2=PQRST5678U; P3=LMNOP9012Q; P4=ZXCVB4321M

ADM=$S/adm.txt
login $ADM admin 'ChangeMe#12345'
req $ADM POST /auth/change-password '{"currentPassword":"ChangeMe#12345","newPassword":"AdminPass#2026","confirmPassword":"AdminPass#2026"}'
req $ADM GET /auth/me; BR1=$(echo "$BODY" | jq -r '.user.branches[0].id')
req $ADM POST /master/branches '{"code":"VZG","name":"Vizag Branch","status":"active"}'
req $ADM GET "/master/branches?search=vzg"; BR2=$(echo "$BODY" | jq -r '.rows[0].id')
MGR2=$S/mgr2.txt; FO=$S/fo.txt; FO2=$S/fo2.txt; AGT=$S/agt.txt; AUD=$S/aud.txt
newuser $MGR2 mgr2 branch_manager "[\"$BR2\"]"
newuser $FO fo1 finance_officer "[\"$BR1\"]"
newuser $FO2 fo2 finance_officer "[\"$BR1\"]"
newuser $AGT agt1 collection_agent "[\"$BR1\"]"
newuser $AUD aud1 auditor "[\"$BR1\"]"
X1="X-Branch-Id: $BR1"; X2="X-Branch-Id: $BR2"

echo "== auth / scoping basics"
rm -f $S/none.txt; req $S/none.txt GET /customers; check "unauthenticated list" 401 "$CODE"
req $ADM GET /customers; check "global role without branch is asked to pick one" 400 "$CODE" 'Select a branch'
req $AGT GET /customers/export; check "agent cannot export" 403 "$CODE"

echo "== create + validation"
req $ADM POST /customers "$(cj 'Ravi Kumar' $A1 $P1)" "$X1"; check "create customer" 201 "$CODE" 'C000001'; C1=$(echo "$BODY" | jq -r '.id')
req $ADM POST /customers "$(cj 'No Id Person')" "$X1"; check "identity document required" 400 "$CODE" 'identity document'
req $ADM POST /customers "$(cj 'Bad Aadhaar' 234567890123 '')" "$X1"; check "aadhaar checksum rejected" 400 "$CODE" 'not a valid Aadhaar'
req $ADM POST /customers "$(cj 'Bad Pan' '' 'ABCDE12345')" "$X1"; check "pan format rejected" 400 "$CODE" 'PAN must look like'
req $ADM POST /customers "$(cj 'Bad Mobile' '' $P2 '1234567890')" "$X1"; check "mobile rejected" 400 "$CODE" '10-digit'
req $ADM POST /customers '{"partyType":"individual","partyName":"X"}' "$X1"; check "required fields reported" 400 "$CODE" 'required'
req $AGT POST /customers "$(cj 'Agent Made' '' $P2)"; check "agent cannot create" 403 "$CODE"
req $AUD POST /customers "$(cj 'Auditor Made' '' $P2)"; check "auditor cannot create" 403 "$CODE"

echo "== masking and encryption at rest"
req $ADM GET /customers/$C1 "" "$X1"; check "detail loads" 200 "$CODE" "XXXX XXXX $L4"
absent "no full aadhaar in detail response" "$A1"; absent "no full pan in detail response" "$P1"; absent "no ciphertext column leaked" "_enc"
eq "dob is a plain date string" "1990-05-20" "$(echo "$BODY" | jq -r '.customer.dob')"
eq "age computed" "$(( $(date +%Y) - 1990 - $( [ $(date +%m%d) -lt 0520 ] && echo 1 || echo 0) ))" "$(echo "$BODY" | jq -r '.customer.age')"
req $ADM GET "/customers?pageSize=10" "" "$X1"; absent "no full aadhaar in list" "$A1"; absent "no full pan in list" "$P1"
eq "aadhaar not stored in clear" "0" "$(SQL "select count(*) from customers where aadhaar_enc like '%$A1%' or aadhaar_idx like '%$A1%' or aadhaar_last4 = '$A1'")"
eq "pan not stored in clear" "0" "$(SQL "select count(*) from customers where pan_enc like '%$P1%' or pan_idx like '%$P1%' or pan_last4 = '$P1'")"
eq "only last4 stored in clear" "$L4" "$(SQL "select aadhaar_last4 from customers where id='$C1'")"
eq "ciphertext has versioned format" "v1" "$(SQL "select split_part(aadhaar_enc,'.',1) from customers where id='$C1'")"
eq "audit log holds no full aadhaar" "0" "$(SQL "select count(*) from audit_logs where coalesce(after_data::text,'')||coalesce(before_data::text,'') like '%$A1%'")"
eq "audit log holds no full pan" "0" "$(SQL "select count(*) from audit_logs where coalesce(after_data::text,'')||coalesce(before_data::text,'') like '%$P1%'")"

echo "== duplicates (company-wide, without leaking who)"
req $ADM POST /customers "$(cj 'Dup Aadhaar' $A1 '')" "$X1"; check "duplicate aadhaar same branch" 409 "$CODE" 'already registered'
eq "duplicate points at the aadhaar field" "aadhaar" "$(echo "$BODY" | jq -r '.details.field')"
req $ADM POST /customers "$(cj 'Dup Pan' '' $P1)" "$X1"; check "duplicate pan" 409 "$CODE" 'PAN is already registered'
req $MGR2 POST /customers "$(cj 'Other Branch Dup' $A1 '')"; check "duplicate across branches also blocked" 409 "$CODE" 'already registered'
absent "duplicate message does not name the other customer" "Ravi"
absent "duplicate message does not name the other branch" "Head Office"
req $MGR2 POST /customers "$(cj 'Branch Two Person' $A2 $P2 9123456780)"; check "branch manager (single branch) auto-scoped create" 201 "$CODE"; C2=$(echo "$BODY" | jq -r '.id')

echo "== branch isolation"
req $ADM GET /customers/$C2 "" "$X1"; check "cross-branch read blocked" 404 "$CODE"
req $ADM PUT /customers/$C2 "$(cj 'Hijack' '' '')" "$X1"; check "cross-branch edit blocked" 404 "$CODE"
req $ADM DELETE /customers/$C2 "" "$X1"; check "cross-branch delete blocked" 404 "$CODE"
req $ADM POST /customers/$C2/reveal '{"field":"pan"}' "$X1"; check "cross-branch reveal blocked" 404 "$CODE"
req $ADM POST /customers/$C2/guarantors '{"name":"Sneaky","mobile":"9876501234"}' "$X1"; check "cross-branch guarantor add blocked" 404 "$CODE"
req $MGR2 GET /customers/$C1; check "branch 2 manager cannot read branch 1 customer" 404 "$CODE"
req $MGR2 GET /customers "" "$X1"; check "unassigned branch header rejected" 403 "$CODE"
req $MGR2 GET /customers; eq "branch 2 list holds only its customer" "1" "$(echo "$BODY" | jq -r '.total')"

echo "== search / sort / paging"
for i in 1 2 3; do req $ADM POST /customers "$(cj "Search Person $i" '' "$(printf 'QWERT%04dA' $i)" 9000000000)" "$X1"; done
req $ADM GET "/customers?search=Ravi" "" "$X1"; eq "search by name" "1" "$(echo "$BODY" | jq -r '.total')"
req $ADM GET "/customers?search=C000001" "" "$X1"; eq "search by customer no" "1" "$(echo "$BODY" | jq -r '.total')"
req $ADM GET "/customers?search=9876543210" "" "$X1"; eq "search by mobile" "1" "$(echo "$BODY" | jq -r '.total')"
req $ADM GET "/customers?search=2345%206789%20$(echo $A1 | cut -c9-12)" "" "$X1"; eq "search by exact aadhaar with spaces" "1" "$(echo "$BODY" | jq -r '.total')"
req $ADM GET "/customers?search=$P1" "" "$X1"; eq "search by exact pan" "1" "$(echo "$BODY" | jq -r '.total')"
req $ADM GET "/customers?search=$(echo $A1 | cut -c1-8)" "" "$X1"; eq "partial aadhaar finds nothing (no partial ID search)" "0" "$(echo "$BODY" | jq -r '.total')"
req $ADM GET "/customers?search=%25" "" "$X1"; eq "wildcard is literal" "0" "$(echo "$BODY" | jq -r '.total')"
req $ADM GET "/customers?pageSize=2&page=2&sort=partyName&dir=desc" "" "$X1"; check "paging + sort" 200 "$CODE" '"pageSize":2'
req $ADM GET "/customers?sort=party_name;drop%20table%20customers" "" "$X1"; check "sort injection falls back safely" 200 "$CODE" '"rows"'
req $ADM GET "/customers?pageSize=500" "" "$X1"; check "pageSize cap" 400 "$CODE"
req $ADM GET /customers/not-a-uuid "" "$X1"; check "bad id" 404 "$CODE"

echo "== edit keeps / replaces identity"
req $FO PUT /customers/$C1 "$(cj 'Ravi Kumar Reddy' '' '')"; check "edit without id fields" 204 "$CODE"
req $FO GET /customers/$C1; check "aadhaar kept" 200 "$CODE" "XXXX XXXX $L4"; check "name updated" 200 "$CODE" 'Ravi Kumar Reddy'; check "pan kept" 200 "$CODE" "XXXXXX$(echo $P1 | tail -c 5 | tr -d '\n')"
req $FO PUT /customers/$C1 "$(cj 'Ravi Kumar Reddy' '' $P3)"; check "replace pan" 204 "$CODE"
req $FO POST /customers/$C1/reveal '{"field":"pan"}'; eq "revealed pan is the new one" "$P3" "$(echo "$BODY" | jq -r '.value')"
req $FO PUT /customers/$C1 "$(cj 'Ravi Kumar Reddy' $A2 '')"; check "cannot take another customer's aadhaar" 409 "$CODE" 'already registered'
req $FO PUT /customers/$C1 '{"partyType":"individual","partyName":"Ravi","villageTown":"Narava","district":"Visakhapatnam","state":"Andhra Pradesh","pinCode":"530027","mobile":"9876543210","otherKycType":"voter_id"}'; check "other id type without number" 400 "$CODE" 'Enter the ID number'
req $FO PUT /customers/$C1 "$(cj 'Ravi Kumar Reddy' '' '' | jq -c '. + {otherKycType:"voter_id", otherKycNumber:"abc1234567"}')"; check "add other id" 204 "$CODE"
req $FO GET /customers/$C1; check "other id masked" 200 "$CODE" 'XXXX4567'
req $FO PUT /customers/$C1 "$(cj 'Ravi Kumar Reddy' '' '' | jq -c '. + {status:"inactive"}')"; check "deactivate" 204 "$CODE"
req $FO GET "/customers?status=inactive" "" ""; eq "status filter" "1" "$(echo "$BODY" | jq -r '.total')"
req $AUD PUT /customers/$C1 "$(cj 'Hack' '' '')"; check "auditor cannot edit" 403 "$CODE"
req $AGT PUT /customers/$C1 "$(cj 'Hack' '' '')"; check "agent cannot edit" 403 "$CODE"

echo "== reveal permissions and audit"
req $ADM POST /customers/$C1/reveal '{"field":"aadhaar"}' "$X1"; eq "admin reveals aadhaar" "$A1" "$(echo "$BODY" | jq -r '.value')"
curl -s -b $ADM -H "$X1" -H "$H" -X POST $B/customers/$C1/reveal -d '{"field":"aadhaar"}' -D $S/h.txt -o /dev/null; grep -qi 'cache-control: no-store' $S/h.txt && ok "reveal response is no-store" || bad "no-store header" "$(cat $S/h.txt)"
req $FO POST /customers/$C1/reveal '{"field":"otherKyc"}'; eq "finance officer reveals other id" "ABC1234567" "$(echo "$BODY" | jq -r '.value')"
req $AGT POST /customers/$C1/reveal '{"field":"aadhaar"}'; check "agent cannot reveal" 403 "$CODE"
req $AUD POST /customers/$C1/reveal '{"field":"aadhaar"}'; check "auditor cannot reveal" 403 "$CODE"
req $FO POST /customers/$C1/reveal '{"field":"password"}'; check "unknown field rejected" 400 "$CODE"
req $ADM POST /customers/$C2/reveal '{"field":"otherKyc"}' "$X2"; check "no value on file" 404 "$CODE"
eq "reveals are audited with the field, never the value" "2" "$(SQL "select count(*) from audit_logs where action='reveal_kyc' and entity='customer' and after_data->>'field'='aadhaar' and user_id=(select id from users where username='admin')")"
eq "audit does not contain revealed value" "0" "$(SQL "select count(*) from audit_logs where action='reveal_kyc' and (after_data::text like '%$A1%' or after_data::text like '%$P3%')")"

echo "== guarantors"
G='{"name":"Suresh Babu","relationship":"Brother","occupation":"Farmer","address":"Narava","mobile":"9876501234","idType":"pan","idNumber":"'$P4'"}'
req $AGT POST /customers/$C1/guarantors "$G"; check "agent cannot add guarantor" 403 "$CODE"
req $FO POST /customers/$C1/guarantors "$G"; check "add guarantor" 201 "$CODE"; G1=$(echo "$BODY" | jq -r '.id')
req $FO POST /customers/$C1/guarantors '{"name":"Bad","mobile":"9876501234","idType":"pan","idNumber":"NOTAPAN"}'; check "guarantor pan validated" 400 "$CODE" 'PAN must look like'
req $FO POST /customers/$C1/guarantors '{"name":"Bad","mobile":"9876501234","idType":"aadhaar"}'; check "guarantor id type needs number" 400 "$CODE" 'Enter the ID number'
req $FO POST /customers/$C1/guarantors '{"name":"Bad","mobile":"123"}'; check "guarantor mobile validated" 400 "$CODE"
req $FO GET /customers/$C1; check "guarantor listed masked" 200 "$CODE" 'XXXXXX321M'; absent "no full guarantor id in detail" "$P4"
eq "guarantor id encrypted at rest" "0" "$(SQL "select count(*) from guarantors where id_enc like '%$P4%'")"
req $FO PUT /customers/$C1/guarantors/$G1 '{"name":"Suresh B","relationship":"Brother","mobile":"9876501234"}'; check "edit guarantor keeping id" 204 "$CODE"
req $FO GET /customers/$C1; check "id kept after edit" 200 "$CODE" 'XXXXXX321M'; check "name changed" 200 "$CODE" 'Suresh B'
req $FO POST /customers/$C1/guarantors/$G1/reveal '{"field":"pan"}'; eq "guarantor reveal" "$P4" "$(echo "$BODY" | jq -r '.value')"
req $AGT POST /customers/$C1/guarantors/$G1/reveal '{"field":"pan"}'; check "agent cannot reveal guarantor id" 403 "$CODE"
req $MGR2 POST /customers/$C1/guarantors/$G1/reveal '{"field":"pan"}'; check "other branch cannot reveal guarantor id" 404 "$CODE"
for i in 2 3 4 5; do req $FO POST /customers/$C1/guarantors "{\"name\":\"G$i\",\"mobile\":\"9876501234\"}"; done
req $FO POST /customers/$C1/guarantors '{"name":"G6","mobile":"9876501234"}'; check "guarantor limit" 400 "$CODE" 'at most 5'
req $FO DELETE /customers/$C1/guarantors/$G1; check "remove guarantor" 204 "$CODE"
req $FO DELETE /customers/$C1/guarantors/$G1; check "remove again is 404" 404 "$CODE"

echo "== export"
req $ADM POST /customers "$(cj "=HYPERLINK(\\\"http://x\\\")" '' $P4 9111111111)" "$X1"; check "create formula-named customer" 201 "$CODE"
curl -s -b $ADM -H "$X1" "$B/customers/export?search=HYPERLINK" -D $S/h.txt -o $S/out.csv
grep -qi 'text/csv' $S/h.txt && grep -q "'=HYPERLINK" $S/out.csv && ok "csv neutralises formulas" || bad "csv formula" "$(cat $S/out.csv)"
curl -s -b $ADM -H "$X1" "$B/customers/export" -o $S/out.csv
grep -q "XXXX XXXX $L4" $S/out.csv && ok "csv has masked aadhaar" || bad "csv masked" "$(head -3 $S/out.csv)"
grep -q "$A1" $S/out.csv && bad "csv leaks aadhaar" "" || ok "csv has no full aadhaar"
grep -q "$P3" $S/out.csv && bad "csv leaks pan" "" || ok "csv has no full pan"
req $AUD GET /customers/export "" ""; check "auditor can export (read-only role)" 200 "$CODE"

echo "== delete"
req $FO DELETE /customers/$C1; check "finance officer cannot delete" 403 "$CODE"
req $ADM DELETE /customers/$C1 "" "$X1"; check "admin deletes" 204 "$CODE"
req $ADM GET /customers/$C1 "" "$X1"; check "deleted is gone" 404 "$CODE"
eq "guarantors removed with customer" "0" "$(SQL "select count(*) from guarantors where customer_id='$C1'")"

echo "== reveal rate limit (fo2 only)"
req $ADM POST /customers "$(cj 'Rate Limit Person' $A3 '')" "$X1"; C3=$(echo "$BODY" | jq -r '.id')
ok_n=0; lim_n=0
for i in $(seq 1 25); do req $FO2 POST /customers/$C3/reveal '{"field":"aadhaar"}'; [ "$CODE" = 200 ] && ok_n=$((ok_n+1)); [ "$CODE" = 429 ] && lim_n=$((lim_n+1)); done
eq "first 20 reveals allowed" 20 $ok_n; eq "remaining 5 rate limited" 5 $lim_n
eq "only allowed reveals were audited" "20" "$(SQL "select count(*) from audit_logs where action='reveal_kyc' and user_id=(select id from users where username='fo2')")"

echo "== audit trail"
SQL "select action||' '||entity, count(*) from audit_logs where entity in ('customer','guarantor','customers') group by 1 order by 1"
eq "audit log is still append-only" "1" "$(psql "$DATABASE_URL" -c "delete from audit_logs" 2>&1 | grep -c 'append-only')"
echo "RESULT pass=$pass fail=$fail"
