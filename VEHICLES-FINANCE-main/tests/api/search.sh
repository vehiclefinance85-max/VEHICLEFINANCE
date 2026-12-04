#!/usr/bin/env bash
# Global search and notifications.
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
uuid() { cat /proc/sys/kernel/random/uuid; }
req $ACC GET /accounting/accounts/options; ACCTS="$BODY"
acct() { echo "$ACCTS" | jq -r --arg c "$1" '.accounts[]|select(.code==$c)|.id'; }
CASH=$(acct CASH); BANK=$(acct BANK); HP=$(acct HPREC); CAP=$(acct CAPITAL); INTI=$(acct INT-INC); OFX=$(acct OFFICE-EXP); SAL=$(acct SALARY-EXP); CRED=$(acct CREDITORS); RE=$(acct RETAINED)
ob() { jq -nc --arg d "$1" --arg k "$(uuid)" --argjson l "$2" '{date:$d,idempotencyKey:$k,lines:$l}'; }
jv() { jq -nc --arg d "$1" --arg k "$(uuid)" --argjson l "$2" '{type:"journal",voucherDate:$d,idempotencyKey:$k,lines:$l}'; }
rup() { awk -v p="$1" 'BEGIN{printf "%.2f", p/100}'; }
G() { echo "$BODY" | jq -r --arg g "$1" '[.groups[]|select(.group==$g)|.hits[]]|length'; }

echo "== search: input and scope"
req $FO GET "/search?q=r"; check "one character is too short" 400 "$CODE"
req $FO GET "/search"; check "query required" 400 "$CODE"
req $ADM GET "/search?q=ravi"; check "a global role must pick a branch" 400 "$CODE"
req $ADM GET "/search?q=ravi" "" "$X1"; check "global role with a branch header" 200 "$CODE"
curl -s "$B/search?q=ravi" -o /dev/null -w '%{http_code}' | { read c; eq "signed-out is refused" 401 "$c"; }

echo "== search: finds real records"
V1=$(mkveh ENGSR00001 CHSR000001 ",\"customerId\":\"$CU1\",\"registrationNo\":\"AP39AB1234\",\"insuranceDueDate\":\"$(day -5)\"")
req $FO POST /finance/accounts "$(tj $V1 $CU1 "{\"financeDate\":\"$(day -70)\",\"firstInstallmentDate\":\"$(day -40)\"}")"; A1=$(echo "$BODY" | jq -r .id)
req $FO GET "/search?q=ravi"; check "customer by name" 200 "$CODE" 'Ravi Kumar'; eq "one customer hit" 1 "$(G customers)"
eq "customer hit links to the profile" "/customers/$CU1" "$(echo "$BODY" | jq -r '.groups[]|select(.group=="customers")|.hits[0].href')"
req $FO GET "/search?q=9876543"; eq "customer by mobile" 1 "$(G customers)"
req $FO GET "/search?q=ap39ab12"; eq "vehicle by registration (any case)" 1 "$(G vehicles)"
req $FO GET "/search?q=engsr0"; eq "vehicle by engine number" 1 "$(G vehicles)"
req $FO GET "/search?q=CHSR0000"; eq "vehicle by chassis number" 1 "$(G vehicles)"
ANO=$(SQL "select account_no from finance_accounts where id='$A1'")
req $FO GET "/search?q=$ANO"; eq "finance account by number" 1 "$(G accounts)"; eq "links to the account" "/finance/accounts/$A1" "$(echo "$BODY" | jq -r '.groups[]|select(.group=="accounts")|.hits[0].href')"
req $FO POST /finance/accounts/$A1/status '{"to":"active"}'
req $FO POST /transactions/receipts "$(jq -nc --arg a $A1 --arg d "$(day 0)" --arg k "$(uuid)" '{accountId:$a,receiptDate:$d,amount:"500",paymentMode:"cash",idempotencyKey:$k}')"; RNO=$(echo "$BODY" | jq -r .receiptNo)
req $FO GET "/search?q=$RNO"; eq "receipt by number" 1 "$(G receipts)"
req $ADM GET "/search?q=DV0000" "" "$X1"; eq "voucher by number (accountant-level role)" 1 "$(G vouchers)"
req $ADM GET "/search?q=ravi" "" "$X1"; eq "every group that matches is returned, grouped" "t" "$(echo "$BODY" | jq '[.groups[].group]|index("customers")!=null and index("accounts")!=null' | sed 's/true/t/')"

echo "== search: permissions, branch and injection"
req $FO GET "/search?q=DV0000"; eq "finance officer cannot see vouchers (no accounting access)" 0 "$(G vouchers)"
req $AGT GET "/search?q=ravi"; check "collection agent can search" 200 "$CODE"; eq "agent sees customers" 1 "$(G customers)"
req $MGR2 GET "/search?q=ravi"; eq "another branch sees nothing" 0 "$(echo "$BODY" | jq '.groups|length')"
req $FO GET "/search?q=%25%25"; eq "wildcards are matched literally" 0 "$(echo "$BODY" | jq '.groups|length')"
req $FO GET "/search?q=%27%3B%20drop%20table%20customers%3B--"; check "SQL in the query is just text" 200 "$CODE"; eq "and matches nothing" 0 "$(echo "$BODY" | jq '.groups|length')"
req $FO GET "/search?q=$(printf 'a%.0s' $(seq 1 80))"; check "overlong query refused" 400 "$CODE"
eq "customer PAN is never searchable" "t" "$(req $FO GET "/search?q=ABCDE1234F"; echo "$BODY" | jq '(.groups|length)==0' | sed 's/true/t/')"
req $FO GET "/search?q=ravi"; absent "no PAN or Aadhaar in results" 'ABCDE1234F'

echo "== notifications"
req $FO GET /notifications; check "notifications" 200 "$CODE"
eq "overdue account shown" 1 "$(echo "$BODY" | jq '[.items[]|select(.key=="overdue")|.count]|add // 0')"
eq "expired insurance shown" 1 "$(echo "$BODY" | jq '[.items[]|select(.key=="insurance_expired")|.count]|add // 0')"
eq "total equals items" "$(echo "$BODY" | jq '.items|length')" "$(echo "$BODY" | jq .total)"
V2=$(mkveh ENGSR00002 CHSR000002 ",\"customerId\":\"$CU1\"")
req $FO POST /finance/accounts "$(tj $V2 $CU1)"; 
req $FO GET /notifications; eq "pending account shown" 1 "$(echo "$BODY" | jq '[.items[]|select(.key=="pending_accounts")|.count]|add // 0')"
eq "links lead somewhere real" "t" "$(echo "$BODY" | jq '[.items[].href|startswith("/")]|all' | sed 's/true/t/')"
req $MGR2 GET /notifications; eq "another branch has none of these" 0 "$(echo "$BODY" | jq .total)"
req $AGT GET /notifications; check "agent" 200 "$CODE"
req $ADM GET /notifications; check "global role must pick a branch" 400 "$CODE"
SQL "update vehicles set insurance_due_date='$(day 10)' where id='$V1'" >/dev/null
req $FO GET /notifications; eq "insurance now due soon, not expired" "0,1" "$(echo "$BODY" | jq -r '[([.items[]|select(.key=="insurance_expired")|.count]|add // 0),([.items[]|select(.key=="insurance_soon")|.count]|add // 0)]|join(",")')"
echo "RESULT pass=$pass fail=$fail"
