#!/usr/bin/env bash
# Phase 7b API checks (recovery).
B=http://localhost:4000/api
H='Content-Type: application/json'
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
S=${VFE_TMP:-/tmp/vfe-tests}; mkdir -p "$S"
SH="$ROOT"/packages/shared/dist/index.js
export DATABASE_URL="postgres://postgres@localhost:5433/vehicle_finance"
pass=0; fail=0
ok()  { pass=$((pass+1)); echo "PASS $1"; }
bad() { fail=$((fail+1)); echo "FAIL $1 :: $2" | cut -c1-300; }
check() { if [ "$2" = "$3" ] && { [ -z "$4" ] || echo "$BODY" | grep -q -- "$4"; }; then ok "$1"; else bad "$1" "want $2 got $3 $BODY"; fi; }
absent() { if echo "$BODY" | grep -q -- "$2"; then bad "$1" "found forbidden text"; else ok "$1"; fi; }
eq() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "want '$2' got '$3'"; fi; }
req() { local jar=$1 m=$2 p=$3 d=${4:-} x=${5:-}; local args=(-s -b "$jar" -c "$jar" -X "$m" "$B$p" -w '\n%{http_code}'); [ -n "$d" ] && args+=(-H "$H" -d "$d"); [ -n "$x" ] && args+=(-H "$x"); local out; out=$(curl "${args[@]}"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
login() { rm -f "$1"; curl -s -c "$1" -X POST $B/auth/login -H "$H" -d "{\"username\":\"$2\",\"password\":\"$3\"}" -o /dev/null; }
newuser() { req $ADM POST /users "{\"username\":\"$2\",\"fullName\":\"$2 user\",\"role\":\"$3\",\"password\":\"TempPass#2026a\",\"branchIds\":$4}"; login "$1" "$2" 'TempPass#2026a'; req "$1" POST /auth/change-password '{"currentPassword":"TempPass#2026a","newPassword":"UserPass#2026ab","confirmPassword":"UserPass#2026ab"}'; }
SQL() { psql "$DATABASE_URL" -tAc "$1"; }
aad() { node --input-type=module -e "import {verhoeffCheckDigit as v} from '$SH'; const p=process.argv[1]; console.log(p+v(p))" "$1"; }
day() { TZ=Asia/Kolkata date -d "$1 days" +%F; }   # India date, N days from today
vj() { # reg engine chassis [extra json fields]
  local reg=${1:-}; local r=""; [ -n "$reg" ] && r=",\"registrationNo\":\"$reg\""
  echo "{\"category\":\"car\",\"manufacturer\":\"Maruti Suzuki\",\"model\":\"Swift VXi\",\"wheels\":\"4\",\"vehicleType\":\"non_transport\",\"condition\":\"used\",\"engineNo\":\"$2\",\"chassisNo\":\"$3\"$r${4:-}}"; }

ADM=$S/adm.txt
login $ADM admin 'ChangeMe#12345'
req $ADM POST /auth/change-password '{"currentPassword":"ChangeMe#12345","newPassword":"AdminPass#2026","confirmPassword":"AdminPass#2026"}'
req $ADM GET /auth/me; BR1=$(echo "$BODY" | jq -r '.user.branches[0].id')
req $ADM POST /master/branches '{"code":"VZG","name":"Vizag Branch","status":"active"}'
req $ADM GET "/master/branches?search=vzg"; BR2=$(echo "$BODY" | jq -r '.rows[0].id')
req $ADM POST /master/dealers '{"code":"D1","name":"Sri Motors","status":"active"}'; req $ADM GET "/master/dealers?search=D1"; DL=$(echo "$BODY" | jq -r '.rows[0].id')
MGR2=$S/mgr2.txt; FO=$S/fo.txt; AGT=$S/agt.txt; AUD=$S/aud.txt; ACC=$S/acc.txt
newuser $MGR2 mgr2 branch_manager "[\"$BR2\"]"; newuser $FO fo1 finance_officer "[\"$BR1\"]"; newuser $AGT agt1 collection_agent "[\"$BR1\"]"
newuser $AUD aud1 auditor "[\"$BR1\"]"; newuser $ACC acc1 accountant "[\"$BR1\"]"
X1="X-Branch-Id: $BR1"; X2="X-Branch-Id: $BR2"
cust() { echo "{\"partyType\":\"individual\",\"partyName\":\"$1\",\"villageTown\":\"Narava\",\"district\":\"Visakhapatnam\",\"state\":\"Andhra Pradesh\",\"pinCode\":\"530027\",\"mobile\":\"9876543210\",\"pan\":\"$2\"}"; }
req $ADM POST /customers "$(cust 'Ravi Kumar' ABCDE1234F)" "$X1"; CU1=$(echo "$BODY" | jq -r '.id')
req $MGR2 POST /customers "$(cust 'Other Branch Person' PQRST5678U)"; CU2=$(echo "$BODY" | jq -r '.id')
mkveh() { req $ADM POST /vehicles "$(vj '' "$1" "$2" "${3:-}")" "$X1"; echo "$BODY" | jq -r '.id'; }
# terms builder: tj <vehicle> <customer> [jq-merge-object]
tj() { jq -nc --arg v "$1" --arg c "$2" --arg fd "$(day -1)" --arg fi "$(day 29)" \
  '{customerId:$c,vehicleId:$v,financeDate:$fd,initialPayment:"",downPayment:"20,000",financeAmount:"1,00,000",docCharges:"1000",rtoCharges:"",hpCharges:"500",chargesFinanced:false,interestRate:"12",interestMethod:"flat",frequency:"monthly",installments:"12",firstInstallmentDate:$fi,paymentMode:"cash"} + ('"${3:-{\}}"')'; }
mkacct() { # vehicleEngine customer -> echoes account id (active)
  local vid; vid=$(mkveh "$1" "CH$1" ",\"customerId\":\"$2\"")
  req $FO POST /finance/accounts "$(tj $vid $2 "${3:-{\}}")"; local aid; aid=$(echo "$BODY" | jq -r .id)
  req $FO POST /finance/accounts/$aid/status '{"to":"active"}'
  echo "$aid"
}

echo "== fixtures"
FOID=$(SQL "select id from users where username='fo1'"); AGID=$(SQL "select id from users where username='agt1'")
A1=$(mkacct ENGR000001 $CU1)
# an account with arrears: first installment 40 days ago
A2=$(mkacct ENGR000002 $CU1 "{\"financeDate\":\"$(day -70)\",\"firstInstallmentDate\":\"$(day -40)\"}")
# pending account
VP=$(mkveh ENGR000003 CHASR000003 ",\"customerId\":\"$CU1\""); req $FO POST /finance/accounts "$(tj $VP $CU1)"; AP=$(echo "$BODY" | jq -r .id)
newcase() { req $FO POST /recovery/cases "{\"accountId\":\"$1\",\"noticeDate\":\"$(day 0)\",\"reason\":\"3 installments missed\"${2:-}}"; }

req $FO GET /recovery/officers; check "officers list" 200 "$CODE" 'agt1 user'
req $ADM GET /recovery/cases; check "global role must pick a branch" 400 "$CODE" 'Select a branch'

echo "== create"
newcase $AP; check "pending account cannot have a case" 400 "$CODE" 'pending account'
newcase not-a-uuid; check "bad account id" 400 "$CODE"
req $FO POST /recovery/cases "{\"accountId\":\"$A1\",\"noticeDate\":\"$(day 0)\"}"; check "reason required" 400 "$CODE" 'Reason is required'
req $FO POST /recovery/cases "{\"accountId\":\"$A1\",\"noticeDate\":\"$(day 3)\",\"reason\":\"missed\"}"; check "future notice date" 400 "$CODE" 'future'
req $FO POST /recovery/cases "{\"accountId\":\"$A1\",\"noticeDate\":\"$(day -400)\",\"reason\":\"missed\"}"; check "notice before finance date" 400 "$CODE" 'before the finance date'
newcase $A1 ",\"recoveryOfficerId\":\"$CU1\""; check "officer must be in branch" 400 "$CODE" 'Recovery officer'
req $MGR2 POST /recovery/cases "{\"accountId\":\"$A1\",\"noticeDate\":\"$(day 0)\",\"reason\":\"x1x\"}"; check "other branch cannot use the account" 400 "$CODE" 'not found'
newcase $A2 ",\"recoveryOfficerId\":\"$AGID\",\"vehicleLocation\":\"Narava village\",\"remarks\":\"called twice\""; check "create case on account with arrears" 201 "$CODE" 'RC000001'; C2=$(echo "$BODY" | jq -r .id)
req $FO GET /recovery/cases/$C2; D="$BODY"
eq "starts as notice issued" notice_issued "$(echo "$D" | jq -r .case.status)"
eq "snapshot: overdue count" "$(SQL "select count(*) from finance_installments where account_id='$A2' and due_date < '$(day 0)'")" "$(echo "$D" | jq .case.overdueCountAtNotice)"
eq "snapshot: outstanding equals live now" "$(echo "$D" | jq .case.outstanding)" "$(echo "$D" | jq .case.outstandingAtNotice)"
eq "officer joined" "agt1 user" "$(echo "$D" | jq -r .case.recoveryOfficerName)"
eq "one history event" 1 "$(echo "$D" | jq '.case.events|length')"
newcase $A2; check "second open case refused" 409 "$CODE" '"field":"accountId"'
newcase $A1; check "case on clean account" 201 "$CODE" 'RC000002'; C1=$(echo "$BODY" | jq -r .id)

echo "== workflow"
st() { req $FO POST /recovery/cases/$1/status "$2"; }
st $C1 '{"to":"seized","location":"x"}'; check "cannot skip to seized" 409 "$CODE"
st $C1 '{"to":"bogus"}'; check "bad status" 400 "$CODE"
st $C1 '{"to":"recovery_pending","note":"agent assigned"}'; check "notice -> recovery pending" 204 "$CODE"
st $C1 '{"to":"seized"}'; check "seized needs a location" 400 "$CODE" 'location is required'
st $C1 "{\"to\":\"seized\",\"location\":\"Gajuwaka\",\"date\":\"$(day 2)\"}"; check "future date refused" 400 "$CODE" 'future'
st $C1 "{\"to\":\"seized\",\"location\":\"Gajuwaka\",\"date\":\"$(day -5)\"}"; check "date before notice refused" 400 "$CODE" 'before the previous step'
req $FO GET /finance/accounts/$A1; eq "account still active before seizure" active "$(echo "$BODY" | jq -r .account.storedStatus)"
st $C1 '{"to":"seized","location":"Gajuwaka, near bus stand","note":"seized with police intimation"}'; check "seized" 204 "$CODE"
req $FO GET /finance/accounts/$A1
eq "account moved to seized automatically" seized "$(echo "$BODY" | jq -r .account.storedStatus)"
eq "account history carries the case number" "true" "$(echo "$BODY" | jq '[.account.history[]|select((.reason // "")|test("RC000002"))]|length>0')"
req $FO GET /recovery/cases/$C1
eq "location recorded" "Gajuwaka, near bus stand" "$(echo "$BODY" | jq -r .case.vehicleLocation)"
eq "seized date defaults to today" "$(day 0)" "$(echo "$BODY" | jq -r .case.seizedDate)"
st $C1 '{"to":"in_yard"}'; check "yard name required" 400 "$CODE" 'Yard name'
st $C1 '{"to":"in_yard","yardName":"Sri Sai Yard"}'; check "in yard" 204 "$CODE"
st $C1 '{"to":"auctioned"}'; check "auction amount required" 400 "$CODE" 'Auction amount is required'
st $C1 '{"to":"auctioned","amount":"0"}'; check "auction amount must be positive" 400 "$CODE" 'more than zero'
st $C1 '{"to":"auctioned","amount":"1.234"}'; check "auction amount precision" 400 "$CODE" '2 decimals'
st $C1 '{"to":"settled","amount":"5"}'; check "cannot settle before auction" 409 "$CODE"
st $C1 '{"to":"auctioned","amount":"45,000.50"}'; check "auctioned" 204 "$CODE"
st $C1 '{"to":"released","note":"x"}'; check "auctioned cannot be released" 409 "$CODE"
st $C1 '{"to":"settled"}'; check "settlement amount required" 400 "$CODE" 'Settlement amount is required'
st $C1 '{"to":"settled","amount":"0"}'; check "settlement of zero is allowed" 204 "$CODE"
req $FO GET /recovery/cases/$C1
eq "auction amount in paise" 4500050 "$(echo "$BODY" | jq .case.auctionAmount)"
eq "case history complete (6 steps)" 6 "$(echo "$BODY" | jq '.case.events|length')"
eq "no further moves" 0 "$(echo "$BODY" | jq '.case.allowedTransitions|length')"
st $C1 '{"to":"released","note":"x"}'; check "settled is final" 409 "$CODE"
req $FO PUT /recovery/cases/$C1 '{"reason":"new reason"}'; check "closed case cannot be edited" 409 "$CODE"
req $FO GET /finance/accounts/$A1; eq "settled case leaves the account seized (closure is separate)" seized "$(echo "$BODY" | jq -r .account.storedStatus)"

echo "== release path"
st $C2 '{"to":"recovery_pending"}'; st $C2 '{"to":"seized","location":"Yard road"}'
req $FO GET /finance/accounts/$A2; eq "A2 seized" seized "$(echo "$BODY" | jq -r .account.storedStatus)"
st $C2 '{"to":"released"}'; check "release needs a reason" 400 "$CODE" 'reason is required'
st $C2 '{"to":"released","note":"customer paid arrears"}'; check "released" 204 "$CODE"
req $FO GET /finance/accounts/$A2; eq "release reinstates the account" active "$(echo "$BODY" | jq -r .account.storedStatus)"
req $FO GET /recovery/cases/$C2; eq "released date set" "$(day 0)" "$(echo "$BODY" | jq -r .case.releasedDate)"
newcase $A2 ",\"reason\":\"again\""; check "new case allowed after release" 201 "$CODE" 'RC000003'; C3=$(echo "$BODY" | jq -r .id)
st $C3 '{"to":"released","note":"notice withdrawn"}'; check "release straight from notice" 204 "$CODE"
req $FO GET /finance/accounts/$A2; eq "no account change when never seized" active "$(echo "$BODY" | jq -r .account.storedStatus)"

echo "== edit"
newcase $A2 ",\"vehicleLocation\":\"home\""; C4=$(echo "$BODY" | jq -r .id)
req $FO PUT /recovery/cases/$C4 "{\"reason\":\"updated reason\",\"recoveryOfficerId\":\"$FOID\",\"vehicleLocation\":\"Madhurawada\"}"; check "edit open case" 204 "$CODE"
req $FO GET /recovery/cases/$C4; eq "edit saved" "updated reason" "$(echo "$BODY" | jq -r .case.reason)"
req $FO PUT /recovery/cases/$C4 '{"reason":""}'; check "edit validates" 400 "$CODE"

echo "== database-level rules"
dberr() { psql "$DATABASE_URL" -tAc "$1" 2>&1 | grep -c "$2"; }
eq "DB blocks deleting a case" 1 "$(dberr "delete from recovery_cases where id='$C1'" 'cannot be deleted')"
eq "DB blocks reopening a closed case" 1 "$(dberr "update recovery_cases set status='seized' where id='$C1'" 'cannot be reopened')"
eq "DB blocks changing notice details" 1 "$(dberr "update recovery_cases set notice_date = notice_date - 1 where id='$C4'" 'cannot be changed')"
eq "DB blocks event edits" 1 "$(dberr "update recovery_events set note='x'" 'append-only')"
eq "DB blocks event deletes" 1 "$(dberr "delete from recovery_events" 'append-only')"
eq "DB blocks event truncate" 1 "$(dberr "truncate recovery_events" 'append-only')"
eq "DB allows only one open case per account" 1 "$(dberr "insert into recovery_cases(case_no,branch_id,account_id,notice_date,reason,outstanding_at_notice,overdue_at_notice,overdue_count_at_notice) values ('ZZ','$BR1','$A2','$(day 0)','x',0,0,0)" 'recovery_open_account_idx')"
eq "account with a case cannot be deleted" 1 "$(dberr "delete from finance_accounts where id='$A2'" 'violates')"

echo "== list, search, summary, export, filters"
req $FO GET "/recovery/cases"; check "list" 200 "$CODE" 'RC000001'
req $FO GET "/recovery/cases?search=Ravi"; check "search by customer" 200 "$CODE" 'RC00000'
req $FO GET "/recovery/cases?search=RC000002"; check "search by case no" 200 "$CODE" '"total":1'
req $FO GET "/recovery/cases?status=settled"; check "filter by status" 200 "$CODE" '"total":1'
req $FO GET "/recovery/cases?open=true"; check "open filter" 200 "$CODE" '"total":1'
req $FO GET "/recovery/cases?accountId=$A2"; check "filter by account" 200 "$CODE" '"total":3'
req $FO GET "/recovery/cases?search=%25"; check "wildcard literal" 200 "$CODE" '"total":0'
req $FO GET "/recovery/cases?sort=x;drop&dir=asc"; check "sort injection safe" 200 "$CODE" '"rows"'
req $FO GET "/recovery/cases?status=bogus"; check "bad status filter" 400 "$CODE"
req $FO GET /recovery/cases/summary; check "summary" 200 "$CODE" '"settled":1'
eq "summary adds up" "$(SQL "select count(*) from recovery_cases where branch_id='$BR1'")" "$(echo "$BODY" | jq '[.[]]|add')"
req $FO GET "/finance/accounts?recoverable=true&pageSize=100"
eq "recoverable excludes accounts with an open case" 0 "$(echo "$BODY" | jq '[.rows[]|select(.id=="'$A2'")]|length')"
eq "recoverable excludes pending accounts" 0 "$(echo "$BODY" | jq '[.rows[]|select(.id=="'$AP'")]|length')"
eq "recoverable includes clean active accounts" 1 "$(echo "$BODY" | jq '[.rows[]|select(.id=="'$A1'")]|length')"
curl -s -b $FO -H "$X1" "$B/recovery/cases/export" -D $S/hdr.txt -o $S/rec.csv
grep -qi "text/csv" $S/hdr.txt && head -1 $S/rec.csv | grep -q "Case No" && grep -q "RC000001" $S/rec.csv && ok "csv export" || bad "csv export" "$(head -3 $S/rec.csv)"

echo "== permissions + isolation"
req $AGT GET /recovery/cases; check "agent can view" 200 "$CODE"
req $AGT POST /recovery/cases "{\"accountId\":\"$A1\",\"noticeDate\":\"$(day 0)\",\"reason\":\"x1x\"}"; check "agent cannot create" 403 "$CODE"
req $AGT POST /recovery/cases/$C4/status '{"to":"recovery_pending"}'; check "agent cannot change status" 403 "$CODE"
req $AUD GET /recovery/cases/export; check "auditor can export" 200 "$CODE"
req $AGT GET /recovery/cases/export; check "agent cannot export" 403 "$CODE"
req $AUD PUT /recovery/cases/$C4 '{"reason":"hack"}'; check "auditor cannot edit" 403 "$CODE"
req $MGR2 GET /recovery/cases/$C4; check "other branch gets 404" 404 "$CODE"
req $MGR2 POST /recovery/cases/$C4/status '{"to":"recovery_pending"}'; check "cross-branch status change blocked" 404 "$CODE"
req $FO GET /recovery/cases/not-a-uuid; check "bad id" 404 "$CODE"
eq "audit trail written" "t" "$(SQL "select (count(*) filter (where action='create')>0 and count(*) filter (where action='status_change')>0 and count(*) filter (where action='update')>0) from audit_logs where entity='recovery_case'")"
echo "RESULT pass=$pass fail=$fail"
