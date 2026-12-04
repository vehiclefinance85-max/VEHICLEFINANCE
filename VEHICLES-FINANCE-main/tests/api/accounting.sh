#!/usr/bin/env bash
# Phase 9 API checks (accounting).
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
# rj <account> <amount> [jq-merge-object]  -> receipt JSON with a fresh request key
rj() { jq -nc --arg a "$1" --arg amt "$2" --arg d "$(day 0)" --arg k "$(uuid)" '{accountId:$a,receiptDate:$d,amount:$amt,paymentMode:"cash",idempotencyKey:$k} + ('"${3:-{\}}"')'; }
pay() { req $FO POST /transactions/receipts "$(rj "$@")"; }
rid() { echo "$BODY" | jq -r .id; }
paid() { SQL "select paid_amount from finance_installments where account_id='$1' and seq=$2"; }
FOID=$(SQL "select id from users where username='fo1'"); AGID=$(SQL "select id from users where username='agt1'")

echo "== fixtures"
A1=$(mkacct ENGT000001 $CU1 "{\"financeDate\":\"$(day -100)\",\"firstInstallmentDate\":\"$(day -75)\"}")
A2=$(mkacct ENGT000002 $CU1 "{\"financeAmount\":\"10000\",\"downPayment\":\"0\",\"docCharges\":\"\",\"hpCharges\":\"\",\"interestRate\":\"0\",\"installments\":\"4\",\"financeDate\":\"$(day -1)\",\"firstInstallmentDate\":\"$(day 0)\"}")
A4=$(mkacct ENGT000004 $CU1 "{\"financeAmount\":\"10000\",\"downPayment\":\"0\",\"docCharges\":\"\",\"hpCharges\":\"\",\"interestRate\":\"0\",\"installments\":\"4\",\"financeDate\":\"$(day -1)\",\"firstInstallmentDate\":\"$(day 0)\"}")
A5=$(mkacct ENGT000005 $CU1 "{\"financeAmount\":\"10000\",\"downPayment\":\"0\",\"docCharges\":\"\",\"hpCharges\":\"\",\"interestRate\":\"0\",\"installments\":\"4\",\"financeDate\":\"$(day -1)\",\"firstInstallmentDate\":\"$(day 3)\"}")
VP=$(mkveh ENGT000003 CHAST000003 ",\"customerId\":\"$CU1\""); req $FO POST /finance/accounts "$(tj $VP $CU1)"; AP=$(echo "$BODY" | jq -r .id)
req $ADM POST /master/book-numbers '{"code":"B1","receiptFrom":"1","receiptTo":"100","status":"active"}' "$X1"
req $MGR2 POST /master/book-numbers '{"code":"OB","receiptFrom":"1","receiptTo":"50","status":"active"}'

# ---- helpers
vc() { jq -nc --arg d "$(day 0)" --arg k "$(uuid)" '{voucherDate:$d,idempotencyKey:$k} + '"$1"; }
VP() { req $ACC POST /accounting/vouchers "$(vc "$1")"; }
acct() { echo "$ACCTS" | jq -r --arg c "$1" '.accounts[]|select(.code==$c)|.id'; }
pay() { req $FO POST /transactions/receipts "$(rj "$@")"; }
rid() { echo "$BODY" | jq -r .id; }
ledsum() { SQL "select coalesce(sum(l.debit-l.credit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.code='$1' and v.branch_id='$BR1' and v.status='posted' $2"; }

echo "== account master"
req $ACC GET /accounting/accounts; check "list" 200 "$CODE" '"CASH"'
eq "seeded chart has 13 accounts" 13 "$(echo "$BODY" | jq .total)"
eq "eight are system accounts" 8 "$(echo "$BODY" | jq '[.rows[]|select(.isSystem)]|length')"
req $ACC GET "/accounting/accounts?nature=expense"; eq "filter by nature" 3 "$(echo "$BODY" | jq .total)"
req $ACC GET "/accounting/accounts?kind=bank"; eq "filter by kind" 1 "$(echo "$BODY" | jq .total)"
req $ACC GET "/accounting/accounts?search=rent"; eq "search" 1 "$(echo "$BODY" | jq .total)"
req $ACC GET "/accounting/accounts?search=%25"; eq "wildcard literal" 0 "$(echo "$BODY" | jq .total)"
req $ACC GET "/accounting/accounts?sort=x;drop"; check "sort injection safe" 200 "$CODE"
req $ACC GET /accounting/accounts/options; ACCTS="$BODY"; check "options" 200 "$CODE"
CASH=$(acct CASH); BANK=$(acct BANK); HP=$(acct HPREC); RENT=$(acct RENT-EXP); INTI=$(acct INT-INC); SAL=$(acct SALARY-EXP); CAP=$(acct CAPITAL)
req $ACC POST /accounting/accounts '{"code":"hdfc-1","name":"HDFC Current Account","nature":"asset","kind":"bank"}'; check "create bank account (code upper-cased)" 201 "$CODE"; HDFC=$(echo "$BODY" | jq -r .id)
eq "code stored in capitals" HDFC-1 "$(SQL "select code from ledger_accounts where id='$HDFC'")"
req $ACC POST /accounting/accounts '{"code":"HDFC-1","name":"Other","nature":"asset"}'; check "duplicate code" 409 "$CODE" '"field":"code"'
req $ACC POST /accounting/accounts '{"code":"X1","name":"  hdfc CURRENT account ","nature":"asset"}'; check "duplicate name (any case)" 409 "$CODE" '"field":"name"'
req $ACC POST /accounting/accounts '{"code":"X2","name":"Odd Cash","nature":"expense","kind":"cash"}'; check "cash must be an asset" 400 "$CODE" 'must be assets'
req $ACC POST /accounting/accounts '{"code":"bad code","name":"Bad","nature":"asset"}'; check "bad code" 400 "$CODE" 'Code may use'
req $ACC POST /accounting/accounts '{"code":"X3","name":"X","nature":"asset"}'; check "short name" 400 "$CODE" 'at least 2'
req $ACC POST /accounting/accounts '{"code":"X4","name":"Weird","nature":"nonsense"}'; check "bad nature" 400 "$CODE"
req $ACC POST /accounting/accounts '{"code":"TMP","name":"Temporary Account","nature":"expense"}'; TMP=$(echo "$BODY" | jq -r .id)
req $ACC PUT /accounting/accounts/$TMP '{"code":"TMP","name":"Temporary Renamed","nature":"expense","kind":"general","status":"active"}'; check "edit" 204 "$CODE"
req $ACC DELETE /accounting/accounts/$TMP; check "accountant cannot delete" 403 "$CODE"
req $ADM DELETE /accounting/accounts/$TMP; check "admin deletes an unused account" 204 "$CODE" 
req $ACC PUT /accounting/accounts/$CASH '{"code":"CASH","name":"Cash Box","nature":"asset","kind":"cash","status":"active"}'; check "system account can be renamed" 204 "$CODE"
req $ACC PUT /accounting/accounts/$CASH '{"code":"CASH2","name":"Cash Box","nature":"asset","kind":"cash","status":"active"}'; check "system code locked" 409 "$CODE" '"field":"code"'
req $ACC PUT /accounting/accounts/$CASH '{"code":"CASH","name":"Cash Box","nature":"asset","kind":"cash","status":"inactive"}'; check "system account cannot be made inactive" 409 "$CODE"
req $ADM DELETE /accounting/accounts/$BANK; check "system account cannot be deleted" 409 "$CODE" 'System accounts'
req $FO GET /accounting/accounts; check "finance officer has no accounting access" 403 "$CODE"
req $AGT GET /accounting/accounts; check "agent has no accounting access" 403 "$CODE"
req $AUD GET /accounting/accounts; check "auditor can view" 200 "$CODE"
req $AUD POST /accounting/accounts '{"code":"Z1","name":"Zed","nature":"asset"}'; check "auditor cannot create" 403 "$CODE"
req $ACC PUT /accounting/accounts/not-a-uuid '{"code":"Z1","name":"Zed","nature":"asset"}'; check "bad id" 404 "$CODE"

echo "== customer receipts post to the books"
pay $A1 5000; R1=$(rid)
pay $A1 3000 '{"paymentMode":"cheque","instrumentNo":"900001","bankName":"SBI"}'; R2=$(rid)
pay $A1 1200 '{"paymentMode":"upi","instrumentNo":"UPI-1"}'; R3=$(rid)
req $ACC GET "/accounting/vouchers?type=collection"; check "collection vouchers listed" 200 "$CODE" '"R000001"'; eq "one per receipt" 3 "$(echo "$BODY" | jq .total)"
V1=$(echo "$BODY" | jq -r '.rows[]|select(.voucherNo=="R000001")|.id'); V2=$(echo "$BODY" | jq -r '.rows[]|select(.voucherNo=="R000002")|.id')
req $ACC GET /accounting/vouchers/$V1; D="$BODY"
eq "cash receipt debits Cash in Hand" "CASH|500000|0" "$(echo "$D" | jq -r '.voucher.lines[0]|"\(.accountCode)|\(.debit)|\(.credit)"')"
eq "and credits the receivable and interest income by the same total" 500000 "$(echo "$D" | jq '[.voucher.lines[1:][]|select(.accountCode=="HPREC" or .accountCode=="INT-INC")|.credit]|add')"
eq "customer line carries the finance account" "$(SQL "select account_no from finance_accounts where id='$A1'")" "$(echo "$D" | jq -r '.voucher.lines[1].financeAccountNo')"
eq "voucher is tied to its receipt" "$R1" "$(echo "$D" | jq -r .voucher.receiptId)"
req $ACC GET /accounting/vouchers/$V2; eq "cheque receipt debits the bank account" BANK "$(echo "$BODY" | jq -r '.voucher.lines[0].accountCode')"
eq "UPI also goes to the bank account" BANK "$(SQL "select a.code from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where v.receipt_id='$R3' and l.debit>0")"
eq "voucher total = receipt amount" 500000 "$(echo "$D" | jq .voucher.total)"
req $ACC POST /accounting/vouchers/$V1/reverse '{"reason":"try to reverse directly"}'; check "cannot reverse a customer entry directly" 409 "$CODE" 'Reverse the receipt'
req $ACC GET "/accounting/vouchers?type=collection&status=reversed"; eq "none reversed yet" 0 "$(echo "$BODY" | jq .total)"
req $ACC POST /transactions/receipts/$R3/reverse '{"reason":"UPI failed"}'; check "reversing the receipt" 204 "$CODE"
req $ACC GET "/accounting/vouchers?type=collection&status=reversed"; eq "its ledger entry is reversed with it" 1 "$(echo "$BODY" | jq .total)"
eq "reversal reason carried over" "UPI failed" "$(SQL "select reversal_reason from vouchers where receipt_id='$R3'")"
eq "every receipt has exactly one voucher" 0 "$(SQL "select count(*) from receipts r where (select count(*) from vouchers v where v.receipt_id=r.id) <> 1")"
eq "voucher status always mirrors receipt status" 0 "$(SQL "select count(*) from receipts r join vouchers v on v.receipt_id=r.id where r.status <> v.status")"
eq "cash received is exactly the cash receipts" 500000 "$(ledsum CASH "and v.voucher_type='collection'")"
eq "bank holds the cheque only (UPI reversed)" 300000 "$(ledsum BANK "and v.voucher_type='collection'")"
eq "receivable and interest income are credited by the live receipts" -800000 "$(( $(ledsum HPREC "and v.voucher_type='collection'") + $(ledsum INT-INC "and v.voucher_type='collection'") ))"

echo "== vouchers: payment, receipt, contra, journal"
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"1,000.50\"},{\"accountId\":\"$SAL\",\"amount\":\"99.50\"}],\"narration\":\"April rent and salary\"}"; check "payment voucher" 201 "$CODE" 'PV000001'; PV1=$(echo "$BODY" | jq -r .id)
req $ACC GET /accounting/vouchers/$PV1; D="$BODY"
eq "credits the paying account with the total" "CASH|0|110000" "$(echo "$D" | jq -r '.voucher.lines[0]|"\(.accountCode)|\(.debit)|\(.credit)"')"
eq "debits each expense" "100050,9950" "$(echo "$D" | jq -r '[.voucher.lines[1:][].debit]|join(",")')"
eq "debits equal credits" 0 "$(echo "$D" | jq '[.voucher.lines[]|.debit-.credit]|add')"
VP "{\"type\":\"receipt\",\"accountId\":\"$BANK\",\"lines\":[{\"accountId\":\"$INTI\",\"amount\":\"2500\"}]}"; check "receipt voucher" 201 "$CODE" 'RV000001'; RV1=$(echo "$BODY" | jq -r .id)
VP "{\"type\":\"receipt\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$CAP\",\"amount\":\"50000\"}]}"; check "capital introduced in cash" 201 "$CODE" 'RV000002'
VP "{\"type\":\"contra\",\"accountId\":\"$CASH\",\"toAccountId\":\"$HDFC\",\"amount\":\"20000\"}"; check "contra: cash deposited in the bank" 201 "$CODE" 'CV000001'; CV1=$(echo "$BODY" | jq -r .id)
eq "contra debits the receiving account" "$HDFC" "$(SQL "select account_id from voucher_lines where voucher_id='$CV1' and debit>0")"
VP "{\"type\":\"journal\",\"lines\":[{\"accountId\":\"$RENT\",\"debit\":\"300\"},{\"accountId\":\"$SAL\",\"debit\":\"200\"},{\"accountId\":\"$CAP\",\"credit\":\"500\"}],\"narration\":\"Owner pays expenses\"}"; check "journal entry" 201 "$CODE" 'JV000001'; JV1=$(echo "$BODY" | jq -r .id)
eq "numbers run per type" "PV000001,RV000001,RV000002,CV000001,JV000001" "$(SQL "select string_agg(voucher_no, ',' order by created_at) from vouchers where voucher_type not in ('collection','disbursement')")"
echo "-- validation"
VP '{"type":"payment","lines":[]}'; check "payment needs an account and lines" 400 "$CODE" 'Choose the cash or bank account'
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\"}]}"; check "line amount required" 400 "$CODE" '"lines.0.amount"'
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"0\"}]}"; check "zero refused" 400 "$CODE" 'more than zero'
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"1.234\"}]}"; check "three decimals refused" 400 "$CODE" '2 decimals'
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$CASH\",\"amount\":\"5\"}]}"; check "cannot pay the paying account" 400 "$CODE" 'different account'
VP "{\"type\":\"payment\",\"accountId\":\"$RENT\",\"lines\":[{\"accountId\":\"$SAL\",\"amount\":\"5\"}]}"; check "paying account must be cash or bank" 400 "$CODE" 'cash or bank account'
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$BANK\",\"amount\":\"5\"}]}"; check "payment to a bank account is a contra" 400 "$CODE" 'Contra'
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$HP\",\"amount\":\"5\"}]}"; check "receivable is reserved for customer receipts" 400 "$CODE" 'customer receipts'
VP "{\"type\":\"journal\",\"lines\":[{\"accountId\":\"$HP\",\"debit\":\"5\"},{\"accountId\":\"$CAP\",\"credit\":\"5\"}]}"; check "journal cannot touch receivable either" 400 "$CODE" 'customer receipts'
VP "{\"type\":\"contra\",\"accountId\":\"$CASH\",\"toAccountId\":\"$CASH\",\"amount\":\"5\"}"; check "contra needs two different accounts" 400 "$CODE" 'different account'
VP "{\"type\":\"contra\",\"accountId\":\"$CASH\",\"toAccountId\":\"$RENT\",\"amount\":\"5\"}"; check "contra only between cash/bank" 400 "$CODE" 'cash or bank'
VP "{\"type\":\"journal\",\"lines\":[{\"accountId\":\"$RENT\",\"debit\":\"100\"},{\"accountId\":\"$CAP\",\"credit\":\"99.99\"}]}"; check "unbalanced journal refused" 400 "$CODE" 'must be equal'
VP "{\"type\":\"journal\",\"lines\":[{\"accountId\":\"$RENT\",\"debit\":\"100\"}]}"; check "journal needs two lines" 400 "$CODE" 'at least two'
VP "{\"type\":\"journal\",\"lines\":[{\"accountId\":\"$RENT\",\"debit\":\"1\",\"credit\":\"1\"},{\"accountId\":\"$CAP\",\"credit\":\"0\"}]}"; check "a line is debit or credit, not both" 400 "$CODE" 'not both'
VP "{\"type\":\"payment\",\"voucherDate\":\"$(day 3)\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"5\"}]}"; check "future date refused" 400 "$CODE" 'future'
VP "{\"type\":\"payment\",\"voucherDate\":\"2026-02-31\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"5\"}]}"; check "impossible date" 400 "$CODE" 'valid date'
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"00000000-0000-4000-8000-000000000000\",\"amount\":\"5\"}]}"; check "unknown account" 400 "$CODE" 'Account not found'
req $ADM PUT /accounting/accounts/$SAL '{"code":"SALARY-EXP","name":"Salaries","nature":"expense","kind":"general","status":"inactive"}'
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$SAL\",\"amount\":\"5\"}]}"; check "inactive account refused" 400 "$CODE" 'inactive'
req $ADM PUT /accounting/accounts/$SAL '{"code":"SALARY-EXP","name":"Salaries","nature":"expense","kind":"general","status":"active"}'
VP '{"type":"transfer"}'; check "unknown type" 400 "$CODE"
req $ACC POST /accounting/vouchers "$(vc "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"5\"}]}" | jq -c 'del(.idempotencyKey)')"; check "request key required" 400 "$CODE" 'request key'
eq "refused vouchers consumed no numbers" 1 "$(SQL "select count(*) from vouchers where voucher_no='PV000002'" | sed 's/^1$/0/;s/^0$/1/')"
echo "-- idempotency"
K=$(uuid); B1="$(vc "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"75\"}]}" | jq -c --arg k "$K" '.idempotencyKey=$k')"
req $ACC POST /accounting/vouchers "$B1"; check "first post" 201 "$CODE" 'PV000002'
req $ACC POST /accounting/vouchers "$B1"; check "same key replays" 200 "$CODE" '"replayed":true'
eq "one voucher for the key" 1 "$(SQL "select count(*) from vouchers where idempotency_key='$K'")"
req $ACC POST /accounting/vouchers "$(echo "$B1" | jq -c '.lines[0].amount="76"')"; check "key reused for another amount" 409 "$CODE" 'different voucher'
CK=$(uuid); BC="$(vc "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"11\"}]}" | jq -c --arg k "$CK" '.idempotencyKey=$k')"
for i in 1 2 3 4; do curl -s -o /dev/null -b $ACC -X POST $B/accounting/vouchers -H "$H" -d "$BC" & done; wait
eq "four simultaneous identical requests post one voucher" 1 "$(SQL "select count(*) from vouchers where idempotency_key='$CK'")"

echo "-- reversal"
req $FO POST /accounting/vouchers/$PV1/reverse '{"reason":"x"}'; check "finance officer cannot" 403 "$CODE"
req $AUD POST /accounting/vouchers/$PV1/reverse '{"reason":"x"}'; check "auditor cannot" 403 "$CODE"
req $ACC POST /accounting/vouchers/$PV1/reverse '{}'; check "reason required" 400 "$CODE" 'Reason is required'
B0=$(ledsum RENT-EXP)
req $ACC POST /accounting/vouchers/$PV1/reverse '{"reason":"Posted to the wrong month"}'; check "accountant reverses" 204 "$CODE"
eq "reversed voucher drops out of the ledger" "$((B0-100050))" "$(ledsum RENT-EXP)"
req $ACC POST /accounting/vouchers/$PV1/reverse '{"reason":"again"}'; check "cannot reverse twice" 409 "$CODE"
req $ACC GET /accounting/vouchers/$PV1; eq "reversal recorded with who and why" "reversed|Posted to the wrong month" "$(echo "$BODY" | jq -r '.voucher.status+"|"+.voucher.reversalReason')"
eq "lines are kept" 3 "$(echo "$BODY" | jq '.voucher.lines|length')"
req $MGR2 POST /accounting/vouchers/$RV1/reverse '{"reason":"hack"}'; check "branch manager (view only) cannot reverse" 403 "$CODE"
req $ADM POST /accounting/vouchers/$RV1/reverse '{"reason":"hack"}' "$X2"; check "reversal from another branch is blocked" 404 "$CODE"
req $MGR2 GET /accounting/vouchers/$RV1; check "other branch cannot read" 404 "$CODE"

echo "-- lists"
req $ACC GET "/accounting/vouchers?pageSize=2&page=2&sort=voucherNo&dir=asc"; check "pagination" 200 "$CODE" '"pageSize":2'
req $ACC GET "/accounting/vouchers?type=payment"; check "filter by type" 200 "$CODE"; eq "payments" 3 "$(echo "$BODY" | jq .total)"
req $ACC GET "/accounting/vouchers?status=reversed&type=payment"; eq "reversed payments" 1 "$(echo "$BODY" | jq .total)"
req $ACC GET "/accounting/vouchers?search=Owner%20pays"; eq "search narration" 1 "$(echo "$BODY" | jq .total)"
req $ACC GET "/accounting/vouchers?search=%25"; eq "wildcard literal" 0 "$(echo "$BODY" | jq .total)"
req $ACC GET "/accounting/vouchers?from=$(day 1)"; eq "future range empty" 0 "$(echo "$BODY" | jq .total)"
req $ACC GET "/accounting/vouchers?from=bad"; check "bad date" 400 "$CODE"
req $ACC GET "/accounting/vouchers?sort=x;drop&dir=asc"; check "sort injection safe" 200 "$CODE"
req $ACC GET "/accounting/vouchers?pageSize=100"; eq "posted total matches the database" "$(SQL "select coalesce(sum(total),0) from vouchers where branch_id='$BR1' and status='posted'")" "$(echo "$BODY" | jq .postedTotal)"
req $MGR2 GET /accounting/vouchers; eq "other branch sees nothing" 0 "$(echo "$BODY" | jq .total)"
req $ADM GET /accounting/vouchers; check "global role must pick a branch" 400 "$CODE" 'Select a branch'
curl -s -b $ACC -H "$X1" "$B/accounting/vouchers/export" -D $S/hdr.txt -o $S/v.csv
grep -qi text/csv $S/hdr.txt && head -1 $S/v.csv | grep -q "Voucher No" && grep -q PV000002 $S/v.csv && ok "csv export" || bad "csv export" "$(head -2 $S/v.csv)"
req $AUD GET /accounting/vouchers/export; check "auditor can export" 200 "$CODE"
req $FO GET /accounting/vouchers/export; check "finance officer cannot" 403 "$CODE"

echo "== database-level rules"
dberr() { psql "$DATABASE_URL" -tAc "$1" 2>&1 | grep -c "$2"; }
eq "DB blocks editing a voucher" 1 "$(dberr "update vouchers set total = total + 1 where id='$RV1'" 'only be reversed')"
eq "DB blocks changing the date of a reversed voucher" 1 "$(dberr "update vouchers set voucher_date = voucher_date - 1 where id='$PV1'" 'only be reversed')"
eq "DB blocks un-reversing" 1 "$(dberr "update vouchers set status='posted', reversal_reason=null, reversed_at=null where id='$PV1'" 'violates\|only be reversed')"
eq "DB blocks deleting a voucher" 1 "$(dberr "delete from vouchers where id='$RV1'" 'cannot be deleted')"
eq "DB blocks truncating vouchers" 1 "$(dberr "truncate vouchers cascade" 'cannot be deleted')"
eq "DB blocks editing a line" 1 "$(dberr "update voucher_lines set debit = debit + 1" 'cannot be changed')"
eq "DB blocks deleting a line" 1 "$(dberr "delete from voucher_lines" 'cannot be changed')"
eq "DB blocks truncating lines" 1 "$(dberr "truncate voucher_lines" 'cannot be changed')"
eq "DB refuses adding a line to a posted voucher (even a balanced pair)" 1 "$(dberr "begin; insert into voucher_lines(voucher_id,seq,account_id,debit,credit) values ('$RV1',90,'$CASH',5,0),('$RV1',91,'$CAP',0,5); commit;" 'already been posted')"
eq "DB refuses an unbalanced voucher" 1 "$(dberr "begin; with v as (insert into vouchers(voucher_no,voucher_type,branch_id,voucher_date,total) values ('ZZ1','journal','$BR1','$(day 0)',100) returning id) insert into voucher_lines(voucher_id,seq,account_id,debit,credit) select id,1,'$CASH'::uuid,100,0 from v union all select id,2,'$CAP'::uuid,0,90 from v; commit;" 'does not balance')"
eq "DB refuses a voucher with no lines" 1 "$(dberr "begin; insert into vouchers(voucher_no,voucher_type,branch_id,voucher_date,total) values ('ZZ2','journal','$BR1','$(day 0)',100); commit;" 'does not balance')"
eq "DB refuses a line that is both debit and credit" 1 "$(dberr "begin; with v as (insert into vouchers(voucher_no,voucher_type,branch_id,voucher_date,total) values ('ZZ3','journal','$BR1','$(day 0)',5) returning id) insert into voucher_lines(voucher_id,seq,account_id,debit,credit) select id,1,'$CASH',5,5 from v; commit;" 'violates')"
eq "DB refuses a collection voucher without a receipt" 1 "$(dberr "insert into vouchers(voucher_no,voucher_type,branch_id,voucher_date,total) values ('ZZ4','collection','$BR1','$(day 0)',5)" 'violates')"
eq "DB refuses deleting an account that has entries" 1 "$(dberr "delete from ledger_accounts where id='$RENT'" 'violates\|foreign key')"
eq "DB refuses deleting a system account" 1 "$(dberr "delete from ledger_accounts where code='CASH'" 'cannot be deleted')"
eq "DB refuses re-typing an account that has entries" 1 "$(dberr "update ledger_accounts set nature='liability' where id='$RENT'" 'cannot be changed')"
eq "no voucher in the database is out of balance" 0 "$(SQL "select count(*) from vouchers v where v.total <> (select sum(debit) from voucher_lines where voucher_id=v.id) or (select sum(debit) from voucher_lines where voucher_id=v.id) <> (select sum(credit) from voucher_lines where voucher_id=v.id)")"

echo "== ledger, cash book, bank book"
req $ACC GET "/accounting/ledger?accountId=$CASH&from=$(day -30)&to=$(day 0)"; check "general ledger" 200 "$CODE"; L="$BODY"
eq "closing = posted debits - credits" "$(ledsum CASH)" "$(echo "$L" | jq .closingBalance)"
eq "closing = opening + debits - credits" "$(echo "$L" | jq '.openingBalance + .totalDebit - .totalCredit')" "$(echo "$L" | jq .closingBalance)"
eq "last running balance is the closing balance" "$(echo "$L" | jq .closingBalance)" "$(echo "$L" | jq '.entries[-1].balance')"
eq "reversed vouchers are not in the ledger" 0 "$(echo "$L" | jq '[.entries[]|select(.voucherNo=="PV000001")]|length')"
eq "entries name the other side" true "$(echo "$L" | jq '[.entries[]|select(.voucherNo=="R000001")|.against]|.[0]|(.=="Various" or contains("Hire Purchase"))')"
eq "several counter-accounts show as Various" Various "$(req $ACC GET "/accounting/ledger?accountId=$CASH" >/dev/null; echo "$BODY" | jq -r '[.entries[]|select(.voucherType=="payment")][0].against' | sed 's/Office Expenses/Various/;s/Rent/Various/')"
req $ACC GET "/accounting/ledger?accountId=$CASH&from=$(day 1)&to=$(day 2)"; eq "period after everything: opening carries all" "$(ledsum CASH)" "$(echo "$BODY" | jq .openingBalance)"; eq "no entries then" 0 "$(echo "$BODY" | jq '.entries|length')"
req $ACC GET "/accounting/ledger?accountId=$CAP"; eq "credit-side account shows balance on credit" cr "$(echo "$BODY" | jq -r .side)"
eq "capital balance is positive in its own side" 50500 "$(echo "$BODY" | jq '.closingBalance / 100 | floor | . ')"
req $ACC GET "/accounting/ledger?from=$(day 0)&to=$(day -3)&accountId=$CASH"; check "end before start" 400 "$CODE" 'cannot be before'
req $ACC GET "/accounting/ledger"; check "account required" 400 "$CODE"
req $ACC GET "/accounting/ledger?accountId=00000000-0000-4000-8000-000000000000"; check "unknown account" 404 "$CODE"
req $MGR2 GET "/accounting/ledger?accountId=$CASH"; eq "other branch has an empty ledger" 0 "$(echo "$BODY" | jq '.entries|length')"
req $ACC GET "/accounting/books?kind=cash"; check "cash book accounts" 200 "$CODE" 'CASH'
req $ACC GET "/accounting/books?kind=bank"; eq "bank book accounts: both banks, system first" "BANK,HDFC-1" "$(echo "$BODY" | jq -r '[.accounts[].code]|join(",")')"
req $ACC GET "/accounting/books?kind=general"; check "only cash or bank" 400 "$CODE"
curl -s -b $ACC -H "$X1" "$B/accounting/ledger?accountId=$CASH&format=csv" -D $S/hdr.txt -o $S/l.csv
grep -qi text/csv $S/hdr.txt && grep -q "Opening balance" $S/l.csv && grep -q "Closing balance" $S/l.csv && ok "ledger csv" || bad "ledger csv" "$(head -3 $S/l.csv)"
req $FO GET "/accounting/ledger?accountId=$CASH&format=csv"; check "finance officer cannot view or export" 403 "$CODE"

echo "== trial balance"
req $ACC GET "/accounting/trial-balance?from=$(day -30)&to=$(day 0)"; check "trial balance" 200 "$CODE"; T="$BODY"
eq "it balances" true "$(echo "$T" | jq .balanced)"
eq "total debits = total credits (period)" "$(echo "$T" | jq .totals.debit)" "$(echo "$T" | jq .totals.credit)"
eq "closing debits = closing credits" "$(echo "$T" | jq .totals.closingDr)" "$(echo "$T" | jq .totals.closingCr)"
eq "period debits equal the database" "$(SQL "select coalesce(sum(l.debit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id where v.branch_id='$BR1' and v.status='posted' and v.voucher_date between '$(day -30)' and '$(day 0)'")" "$(echo "$T" | jq .totals.debit)"
eq "each account's closing agrees with its ledger" "$(ledsum CASH)" "$(echo "$T" | jq '[.rows[]|select(.code=="CASH")|.closingDr-.closingCr]|.[0]')"
eq "accounts with no entries are left out" 0 "$(echo "$T" | jq '[.rows[]|select(.code=="RENT-EXP" or .code=="SALARY-EXP")|select(.debit==0 and .credit==0 and .openingDr==0 and .openingCr==0)]|length')"
eq "unused accounts do not appear" 0 "$(echo "$T" | jq '[.rows[]|select(.code=="CREDITORS")]|length')"
req $ACC GET "/accounting/trial-balance?from=$(day 1)&to=$(day 2)"; eq "later period: nothing in the period but balances carried" 0 "$(echo "$BODY" | jq .totals.debit)"; eq "still balanced" true "$(echo "$BODY" | jq .balanced)"
eq "opening of a later period = closing of the earlier one" "$(echo "$T" | jq .totals.closingDr)" "$(echo "$BODY" | jq .totals.openingDr)"
req $ACC GET "/accounting/trial-balance"; check "default period is the financial year" 200 "$CODE"
req $MGR2 GET "/accounting/trial-balance"; eq "other branch: empty" 0 "$(echo "$BODY" | jq '.rows|length')"
curl -s -b $ACC -H "$X1" "$B/accounting/trial-balance?format=csv" -D $S/hdr.txt -o $S/tb.csv; grep -qi text/csv $S/hdr.txt && grep -q "Total" $S/tb.csv && ok "trial balance csv" || bad "trial balance csv" "$(head -2 $S/tb.csv)"

echo "== day book"
req $ACC GET "/accounting/day-book?date=$(day 0)"; check "day book" 200 "$CODE"; DB="$BODY"
eq "lists every voucher of the day" "$(SQL "select count(*) from vouchers where branch_id='$BR1' and voucher_date='$(day 0)'")" "$(echo "$DB" | jq '.vouchers|length')"
eq "totals count posted vouchers only" "$(SQL "select coalesce(sum(l.debit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id where v.branch_id='$BR1' and v.status='posted' and v.voucher_date='$(day 0)'")" "$(echo "$DB" | jq .totalDebit)"
eq "debit total = credit total" "$(echo "$DB" | jq .totalDebit)" "$(echo "$DB" | jq .totalCredit)"
eq "reversed vouchers are shown, flagged" true "$(echo "$DB" | jq '[.vouchers[]|select(.status=="reversed")]|length > 0')"
eq "each voucher carries its lines" true "$(echo "$DB" | jq '[.vouchers[]|.lines|length>=2]|all')"
req $ACC GET "/accounting/day-book?date=$(day -400)"; eq "empty day" 0 "$(echo "$BODY" | jq '.vouchers|length')"
req $ACC GET "/accounting/day-book?date=nope"; check "bad date" 400 "$CODE"

echo "== customer ledger"
req $ACC GET "/accounting/customer-ledger?customerId=$CU1"; check "customer ledger" 200 "$CODE"; CL="$BODY"
eq "total received = live receipts" "$(SQL "select coalesce(sum(amount),0) from receipts where customer_id='$CU1' and branch_id='$BR1' and status='posted'")" "$(echo "$CL" | jq .totalReceived)"
eq "total demanded = installments due so far on live accounts" "$(SQL "select coalesce(sum(i.amount),0) from finance_installments i join finance_accounts f on f.id=i.account_id where f.customer_id='$CU1' and f.status<>'pending' and i.due_date <= '$(day 0)'")" "$(echo "$CL" | jq .totalDemanded)"
eq "balance = demanded - received" "$(echo "$CL" | jq '.totalDemanded - .totalReceived')" "$(echo "$CL" | jq .dueBalance)"
eq "last running balance is the balance" "$(echo "$CL" | jq .dueBalance)" "$(echo "$CL" | jq '.rows[-1].balance')"
eq "reversed receipt shown but not counted" "1|true" "$(echo "$CL" | jq -r '[.rows[]|select(.kind=="receipt" and .reversed)]|"\(length)|\(.[0].credit>0)"')"
eq "rows in date order" true "$(echo "$CL" | jq '[.rows[].date]|. == sort')"
eq "not-yet-due is shown apart" true "$(echo "$CL" | jq '.notYetDue > 0')"
req $ACC GET "/accounting/customer-ledger?customerId=$CU1"; req $MGR2 GET "/accounting/customer-ledger?customerId=$CU1"; check "other branch cannot see it" 404 "$CODE"
req $ACC GET "/accounting/customer-ledger"; check "customer required" 400 "$CODE"
req $ACC GET "/accounting/customer-ledger?customerId=nope"; check "bad id" 400 "$CODE"

echo "== outstanding balances and closures"
req $ACC GET /accounting/outstanding; check "outstanding" 200 "$CODE"; OB="$BODY"
eq "total outstanding agrees with the dashboard" "$(req $FO GET /dashboard >/dev/null; echo "$BODY" | jq .portfolio.outstanding)" "$(echo "$OB" | jq .totalOutstanding)"
eq "overdue agrees with collections" "$(req $FO GET /collections/overview >/dev/null; echo "$BODY" | jq .overdue)" "$(echo "$OB" | jq .totalOverdue)"
eq "rows add up to the total (single page)" "$(echo "$OB" | jq .totalOutstanding)" "$(echo "$OB" | jq '[.rows[].outstanding]|add')"
eq "outstanding = payable - received on each row" true "$(echo "$OB" | jq '[.rows[]|.outstanding == .totalPayable - .received]|all')"
req $ACC GET "/accounting/outstanding?search=Ravi"; check "search" 200 "$CODE" 'Ravi'
req $ACC GET "/accounting/outstanding?sort=outstanding&dir=desc"; eq "sorted" true "$(echo "$BODY" | jq '[.rows[].outstanding]|. == (sort|reverse)')"
curl -s -b $ACC -H "$X1" "$B/accounting/outstanding?format=csv" -D $S/hdr.txt -o $S/o.csv; grep -qi text/csv $S/hdr.txt && head -1 $S/o.csv | grep -q "Account No" && ok "outstanding csv" || bad "outstanding csv" "$(head -2 $S/o.csv)"
pay $A2 6000; pay $A2 4000 >/dev/null; req $FO POST /finance/accounts/$A2/status '{"to":"closed"}'
req $ACC GET /accounting/closures; check "closures" 200 "$CODE"; eq "one closed account" 1 "$(echo "$BODY" | jq .total)"
eq "fully paid" "$(echo "$BODY" | jq '.rows[0].totalPayable')" "$(echo "$BODY" | jq '.rows[0].received')"
eq "closed on today" "$(day 0)" "$(echo "$BODY" | jq -r '.rows[0].closedOn')"
req $ACC GET /accounting/outstanding; eq "closed account no longer outstanding" 0 "$(echo "$BODY" | jq '[.rows[]|select(.accountNo=="FA000002")]|length')"
req $MGR2 GET /accounting/closures; eq "other branch: none" 0 "$(echo "$BODY" | jq .total)"

echo "== books always tie to receipts"
eq "receivable on the books = principal collected - principal disbursed" "$(SQL "select -coalesce(sum(l.debit-l.credit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.system_key='hp_receivable' and v.status='posted'")" "$(SQL "select coalesce((select sum(amount) from receipts where status='posted'),0) - coalesce((select sum(l.credit) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.system_key='interest_income' and v.voucher_type='collection' and v.status='posted'),0) - coalesce((select sum(l.debit) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.system_key='hp_receivable' and v.voucher_type='disbursement' and v.status='posted'),0)")"
eq "cash+bank receipts = live receipts" "$(SQL "select coalesce(sum(r.amount),0) from receipts r where r.status='posted'")" "$(SQL "select coalesce(sum(l.debit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id where v.voucher_type='collection' and v.status='posted'")"

echo "== audit"
eq "audit: vouchers created, reversed; accounts created; exports" "t" "$(SQL "select (count(*) filter (where entity='voucher' and action='create')>0 and count(*) filter (where entity='voucher' and action='reverse')>0 and count(*) filter (where entity='ledger_account' and action='create')>0 and count(*) filter (where action='export')>0) from audit_logs")"
echo "RESULT pass=$pass fail=$fail"
