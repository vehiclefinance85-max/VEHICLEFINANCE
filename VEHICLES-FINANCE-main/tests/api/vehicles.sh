#!/usr/bin/env bash
# Phase 6 API checks (vehicles, insurance tracking, links, isolation, permissions).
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

echo "== access basics"
rm -f $S/none.txt; req $S/none.txt GET /vehicles; check "unauthenticated list" 401 "$CODE"
req $ADM GET /vehicles; check "global role must pick a branch" 400 "$CODE" 'Select a branch'

echo "== create + validation"
req $FO POST /vehicles "$(vj 'ap 39-ab 1234' K12M1234567 MA3EJKD1S00123456 ",\"customerId\":\"$CU1\",\"dealerId\":\"$DL\",\"insuranceDueDate\":\"$(day 100)\"")"; check "create vehicle" 201 "$CODE" 'V000001'; V1=$(echo "$BODY" | jq -r '.id')
req $FO GET /vehicles/$V1; check "detail has normalised registration" 200 "$CODE" '"registrationNo":"AP39AB1234"'
eq "engine and chassis normalised" "K12M1234567/MA3EJKD1S00123456" "$(echo "$BODY" | jq -r '.vehicle.engineNo + "/" + .vehicle.chassisNo')"
eq "customer name joined" "Ravi Kumar" "$(echo "$BODY" | jq -r '.vehicle.customerName')"
eq "dealer name joined" "Sri Motors" "$(echo "$BODY" | jq -r '.vehicle.dealerName')"
eq "insurance days computed on India date" "100" "$(echo "$BODY" | jq -r '.vehicle.insuranceDays')"
req $FO POST /vehicles "$(vj '' NEWENGINE001 NEWCHASSIS0001)"; check "new vehicle without registration" 201 "$CODE"; VNEW=$(echo "$BODY" | jq -r '.id')
req $FO POST /vehicles '{"category":"spaceship","wheels":"1"}'; check "invalid payload" 400 "$CODE" 'required'
req $FO POST /vehicles "$(vj NOTAREG ENG00001 CHS00001)"; check "bad registration format" 400 "$CODE" 'like AP39AB1234'
req $FO POST /vehicles "$(vj '' ENG00001 CHS00001 | jq -c '.wheels="1"')"; check "wheels range" 400 "$CODE" 'at least 2'
req $FO POST /vehicles "$(vj '' ENG00001 CHS00001 ",\"insuranceDueDate\":\"2027-02-30\"")"; check "impossible insurance date" 400 "$CODE" 'valid date'
req $FO POST /vehicles "$(vj '' abc CHS00001)"; check "short engine number" 400 "$CODE" '5 to 25'
eq "empty engine says required" "Engine number is required" "$(curl -s -b $FO -X POST $B/vehicles -H "$H" -H "$X1" -d "$(vj '' '' CHS00001)" | jq -r '.fields.engineNo')"
eq "check constraint backs up the API (bad registration)" "1" "$(psql "$DATABASE_URL" -c "insert into vehicles (branch_id,vehicle_no,category,manufacturer,model,wheels,vehicle_type,condition,registration_no,engine_no,chassis_no) values ('$BR1','VX','car','a','b',4,'transport','new','bad!','ENG99999','CHS99999')" 2>&1 | grep -c 'violates check constraint')"
eq "check constraint backs up the API (wheels)" "1" "$(psql "$DATABASE_URL" -c "insert into vehicles (branch_id,vehicle_no,category,manufacturer,model,wheels,vehicle_type,condition,engine_no,chassis_no) values ('$BR1','VY','car','a','b',40,'transport','new','ENG99998','CHS99998')" 2>&1 | grep -c 'violates check constraint')"

echo "== duplicates (company-wide, without leaking)"
req $FO POST /vehicles "$(vj AP39AB1234 ENG11111 CHS11111)"; check "duplicate registration" 409 "$CODE" 'registration number is already registered'; eq "points at registrationNo" "registrationNo" "$(echo "$BODY" | jq -r '.details.field')"
req $FO POST /vehicles "$(vj AP31AA0001 K12M1234567 CHS11111)"; check "duplicate engine" 409 "$CODE" 'engine number'
req $FO POST /vehicles "$(vj AP31AA0001 ENG11111 ma3ejkd1s00123456)"; check "duplicate chassis (case/space-insensitive)" 409 "$CODE" 'chassis number'
req $MGR2 POST /vehicles "$(vj AP39AB1234 ENG22222 CHS22222)"; check "duplicate across branches also blocked" 409 "$CODE" 'already registered'
absent "duplicate message names no customer" "Ravi"; absent "duplicate message names no branch" "Head Office"

echo "== link validation"
req $FO POST /vehicles "$(vj AP31AA0002 ENG33333 CHS33333 ",\"customerId\":\"$CU2\"")"; check "customer from another branch rejected" 400 "$CODE" 'not found in this branch'; eq "error points at customerId" "customerId" "$(echo "$BODY" | jq -r '.details.field')"
req $FO POST /vehicles "$(vj AP31AA0002 ENG33333 CHS33333 ",\"customerId\":\"$(cat /proc/sys/kernel/random/uuid)\"")"; check "unknown customer rejected" 400 "$CODE"
req $FO POST /vehicles "$(vj AP31AA0002 ENG33333 CHS33333 ",\"dealerId\":\"$(cat /proc/sys/kernel/random/uuid)\"")"; check "unknown dealer rejected" 400 "$CODE" 'Dealer not found'
req $FO POST /vehicles "$(vj AP31AA0002 ENG33333 CHS33333 ",\"customerId\":\"nope\"")"; check "malformed customer id" 400 "$CODE"
eq "rejected creates left nothing behind" "2" "$(SQL "select count(*) from vehicles")"

echo "== permissions"
req $AGT GET /vehicles; check "agent can view" 200 "$CODE"
req $AGT POST /vehicles "$(vj '' AGENT0001 AGENTCH001)"; check "agent cannot create" 403 "$CODE"
req $AUD POST /vehicles "$(vj '' AUDIT0001 AUDITCH001)"; check "auditor cannot create" 403 "$CODE"
req $AUD PUT /vehicles/$V1 "$(vj AP39AB1234 K12M1234567 MA3EJKD1S00123456)"; check "auditor cannot edit" 403 "$CODE"
req $ACC GET /vehicles; check "accountant can view" 200 "$CODE"
req $ACC POST /vehicles "$(vj '' ACCNT0001 ACCNTCH001)"; check "accountant cannot create" 403 "$CODE"
req $AGT GET /vehicles/export; check "agent cannot export" 403 "$CODE"
req $FO DELETE /vehicles/$VNEW; check "finance officer cannot delete" 403 "$CODE"

echo "== branch isolation"
req $MGR2 POST /vehicles "$(vj AP31AA0009 BRTWO0001 BRTWOCH0001)"; check "branch 2 manager creates (auto-scoped)" 201 "$CODE"; VB2=$(echo "$BODY" | jq -r '.id')
req $FO GET /vehicles/$VB2; check "cross-branch read blocked" 404 "$CODE"
req $FO PUT /vehicles/$VB2 "$(vj AP31AA0009 BRTWO0001 BRTWOCH0001)"; check "cross-branch edit blocked" 404 "$CODE"
req $ADM DELETE /vehicles/$VB2 "" "$X1"; check "cross-branch delete blocked" 404 "$CODE"
req $MGR2 GET /vehicles "" "$X1"; check "unassigned branch header rejected" 403 "$CODE"
req $MGR2 GET /vehicles; eq "branch 2 sees only its vehicle" "1" "$(echo "$BODY" | jq -r '.total')"
req $FO GET /vehicles; eq "branch 1 does not see branch 2 vehicle" "2" "$(echo "$BODY" | jq -r '.total')"

echo "== insurance tracking"
mk() { req $FO POST /vehicles "$(vj '' "$1" "$2" ",\"insuranceDueDate\":\"$(day $3)\"$4")"; echo "$BODY" | jq -r '.id'; }
VEXP=$(mk EXPIRED001 EXPCHS0001 -5); VTODAY=$(mk TODAY00001 TODCHS0001 0); VD30=$(mk DUE30000001 D30CHS0001 30); VD31=$(mk DUE31000001 D31CHS0001 31)
VINACT=$(mk INACTIVE001 INACHS0001 -20 ",\"status\":\"inactive\"")
for pair in "$VEXP:-5" "$VTODAY:0" "$VD30:30" "$VD31:31"; do id=${pair%%:*}; want=${pair##*:}; req $FO GET /vehicles/$id; eq "days to due = $want" "$want" "$(echo "$BODY" | jq -r '.vehicle.insuranceDays')"; done
cnt() { req $FO GET "/vehicles?insurance=$1&pageSize=100"; echo "$BODY" | jq -r '.total'; }
eq "filter expired (incl. inactive)" "2" "$(cnt expired)"
eq "filter due_soon (today and +30)" "2" "$(cnt due_soon)"
eq "filter valid (+31 and +100)" "2" "$(cnt valid)"
eq "filter missing" "1" "$(cnt missing)"
req $FO GET /vehicles/insurance-summary; eq "summary expired counts active only" "1" "$(echo "$BODY" | jq -r '.expired')"; eq "summary due-soon" "2" "$(echo "$BODY" | jq -r '.dueSoon')"
req $FO GET "/vehicles?sort=insuranceDueDate&dir=asc&pageSize=100"; eq "sort by due date puts missing last" "null" "$(echo "$BODY" | jq -r '.rows[-1].insuranceDueDate')"
eq "earliest due date first" "$(day -20)" "$(echo "$BODY" | jq -r '.rows[0].insuranceDueDate')"
req $FO GET "/vehicles?insurance=bogus"; check "bad insurance filter rejected" 400 "$CODE"

echo "== search / filters / paging"
req $FO GET "/vehicles?search=ap%2039%20ab%201234"; eq "search registration with spaces" "1" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?search=AP39-AB-1234"; eq "search registration with dashes" "1" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?search=EJKD1S0012"; eq "search partial chassis" "1" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?search=V000001"; eq "search vehicle no" "1" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?search=Ravi"; eq "search by customer name" "1" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?search=Swift"; eq "search by model" "7" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?search=%25"; eq "wildcard is literal" "0" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?search=-"; eq "dash-only search matches nothing" "0" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?customerId=$CU1"; eq "filter by customer" "1" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?status=inactive"; eq "filter by status" "1" "$(echo "$BODY" | jq -r '.total')"
req $FO GET "/vehicles?category=car&pageSize=3&page=2&sort=manufacturer&dir=desc"; check "paging + sort + category" 200 "$CODE" '"pageSize":3'
req $FO GET "/vehicles?sort=v.id;drop%20table%20vehicles"; check "sort injection falls back safely" 200 "$CODE" '"rows"'
req $FO GET "/vehicles?pageSize=500"; check "pageSize cap" 400 "$CODE"
req $FO GET /vehicles/not-a-uuid; check "bad id" 404 "$CODE"

echo "== edit"
req $FO PUT /vehicles/$V1 "$(vj AP39AB1234 K12M1234567 MA3EJKD1S00123456 ",\"manufacturer\":\"Hyundai\",\"insuranceDueDate\":\"$(day 200)\",\"dealerId\":\"$DL\"")"; check "edit own vehicle keeping its unique numbers" 204 "$CODE"
req $FO GET /vehicles/$V1; check "manufacturer changed" 200 "$CODE" 'Hyundai'; eq "customer link cleared by omission" "null" "$(echo "$BODY" | jq -r '.vehicle.customerId')"
req $FO PUT /vehicles/$V1 "$(vj AP39AB1234 K12M1234567 MA3EJKD1S00123456 ",\"customerId\":\"$CU1\",\"dealerId\":\"$DL\"")"; check "relink customer" 204 "$CODE"
req $FO PUT /vehicles/$V1 "$(vj AP31AA0099 EXPIRED001 MA3EJKD1S00123456)"; check "edit cannot steal another vehicle's engine number" 409 "$CODE"
req $FO PUT /vehicles/$V1 "$(vj AP39AB1234 K12M1234567 MA3EJKD1S00123456 ",\"customerId\":\"$CU2\"")"; check "edit cannot link other-branch customer" 400 "$CODE"
req $FO GET /vehicles/$V1; eq "failed edits changed nothing" "$CU1" "$(echo "$BODY" | jq -r '.vehicle.customerId')"

echo "== referential protection"
req $ADM DELETE /customers/$CU1 "" "$X1"; check "customer with a vehicle cannot be deleted" 409 "$CODE" 'in use'
req $ADM DELETE /master/dealers/$DL; check "dealer with a vehicle cannot be deleted" 409 "$CODE" 'in use'

echo "== export"
req $FO POST /vehicles "$(vj '' CSVENG0001 CSVCHS0001 | jq -c '.manufacturer="=cmd|calc"')"
curl -s -b $FO "$B/vehicles/export?insurance=expired" -D $S/h.txt -o $S/out.csv
grep -qi 'text/csv' $S/h.txt && grep -q '"expired"' $S/out.csv && ok "csv exports insurance status" || bad "csv status" "$(head -3 $S/out.csv)"
curl -s -b $FO "$B/vehicles/export?search=CSVENG" -o $S/out.csv; grep -q "'=cmd" $S/out.csv && ok "csv neutralises formulas" || bad "csv formula" "$(cat $S/out.csv)"
req $AUD GET /vehicles/export; check "auditor can export" 200 "$CODE"

echo "== delete + audit"
req $ADM DELETE /vehicles/$VINACT "" "$X1"; check "admin deletes" 204 "$CODE"
req $ADM GET /vehicles/$VINACT "" "$X1"; check "deleted is gone" 404 "$CODE"
SQL "select action||' '||entity, count(*) from audit_logs where entity in ('vehicle','vehicles') group by 1 order by 1"
eq "update audit records before and after" "1" "$(SQL "select count(*) from audit_logs where entity='vehicle' and action='update' and before_data->>'manufacturer'='Maruti Suzuki' and after_data->>'manufacturer'='Hyundai'")"
echo "RESULT pass=$pass fail=$fail"
