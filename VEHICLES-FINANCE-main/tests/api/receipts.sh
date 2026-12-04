#!/usr/bin/env bash
# Phase 8 API checks (receipts and collections).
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

echo "== lookups"
req $FO GET /transactions/books; check "active books for the branch" 200 "$CODE" '"code":"B1"'; BOOK=$(echo "$BODY" | jq -r '.books[0].id')
eq "other branch's book not listed" 0 "$(echo "$BODY" | jq '[.books[]|select(.code=="OB")]|length')"
req $MGR2 GET /transactions/books; OBOOK=$(echo "$BODY" | jq -r '.books[0].id')
req $FO GET /transactions/collectors; check "collectors" 200 "$CODE" 'agt1 user'
req $ADM GET /transactions/receipts; check "global role must pick a branch" 400 "$CODE" 'Select a branch'
req $FO GET /transactions/accounts/$A1/dues; D="$BODY"; check "dues" 200 "$CODE"
eq "dues: 12 unpaid installments" 12 "$(echo "$D" | jq '.dues.installments|length')"
eq "dues: overdue count matches the schedule" "$(SQL "select count(*) from finance_installments where account_id='$A1' and due_date < '$(day 0)'")" "$(echo "$D" | jq .dues.overdueCount)"
eq "dues: outstanding is the full payable" 11200000 "$(echo "$D" | jq .dues.outstanding)"
eq "dues: next due is installment 1" 1 "$(echo "$D" | jq .dues.nextDue.seq)"
req $MGR2 GET /transactions/accounts/$A1/dues; check "other branch cannot see dues" 404 "$CODE"

echo "== validation"
pay $A1 ""; check "amount required" 400 "$CODE" 'Amount is required'
pay $A1 "0"; check "amount must be positive" 400 "$CODE" 'more than zero'
pay $A1 "10.555"; check "amount precision" 400 "$CODE" '2 decimals'
req $FO POST /transactions/receipts "$(rj $A1 100 | jq -c 'del(.idempotencyKey)')"; check "request key required" 400 "$CODE" 'request key'
pay $A1 100 "{\"receiptDate\":\"$(day 2)\"}"; check "future date refused" 400 "$CODE" 'future'
pay $A1 100 "{\"receiptDate\":\"$(day -200)\"}"; check "before finance date refused" 400 "$CODE" 'before the finance date'
pay $A1 100 '{"paymentMode":"cheque"}'; check "cheque needs a number" 400 "$CODE" 'Cheque number is required'
pay $A1 100 '{"paymentMode":"cheque","instrumentNo":"555"}'; check "cheque needs a bank" 400 "$CODE" 'Bank name'
pay $A1 100 '{"paymentMode":"upi"}'; check "upi needs a reference" 400 "$CODE" 'Reference number'
pay $A1 100 "{\"bookId\":\"$BOOK\"}"; check "book needs a number" 400 "$CODE" 'receipt number from the book'
pay $A1 100 "{\"bookId\":\"$BOOK\",\"bookReceiptNo\":\"500\"}"; check "book number must be in range" 400 "$CODE" 'between 1 and 100'
pay $A1 100 "{\"bookId\":\"$OBOOK\",\"bookReceiptNo\":\"5\"}"; check "book from another branch" 400 "$CODE" 'book not found'
pay $A1 100 "{\"collectedBy\":\"$CU1\"}"; check "collector must be a branch user" 400 "$CODE" 'Collector'
pay $AP 100; check "pending account refused" 400 "$CODE" 'pending account'
pay not-a-uuid 100; check "bad account id" 400 "$CODE"
req $MGR2 POST /transactions/receipts "$(rj $A1 100)"; check "other branch cannot post" 400 "$CODE" 'not found'
eq "nothing was posted by any refused request" 0 "$(SQL "select count(*) from receipts")"

echo "== posting and allocation"
pay $A1 5000; check "part payment" 201 "$CODE" 'R000001'; R1=$(rid)
eq "first installment part-paid" 500000 "$(paid $A1 1)"
eq "later installments untouched" 0 "$(paid $A1 2)"
req $FO GET /transactions/receipts/$R1; D="$BODY"
eq "balance after = payable - paid" 10700000 "$(echo "$D" | jq .receipt.balanceAfter)"
eq "allocation recorded" 1 "$(echo "$D" | jq '.receipt.allocations|length')"
req $FO GET /finance/accounts/$A1; eq "account shows the receipt" 500000 "$(echo "$BODY" | jq .account.paidAmount)"
eq "installment 1 is part paid/overdue" overdue "$(echo "$BODY" | jq -r '.account.installments[0].state')"
pay $A1 5000; check "same amount again shortly after: duplicate warning" 409 "$CODE" 'R000001'
eq "duplicate warning names the receipt" R000001 "$(echo "$BODY" | jq -r .details.duplicateOf)"
eq "nothing posted by the warning" 1 "$(SQL "select count(*) from receipts")"
pay $A1 5000 '{"confirmDuplicate":true}'; check "confirmed duplicate posts" 201 "$CODE" 'R000002'; R2=$(rid)
eq "installment 1 now full" 933333 "$(paid $A1 1)"
eq "excess ran into installment 2" 66667 "$(paid $A1 2)"
KEY=$(uuid)
req $FO POST /transactions/receipts "$(rj $A1 123.45 "{\"idempotencyKey\":\"$KEY\"}")"; check "post with a key" 201 "$CODE"; R3=$(rid)
req $FO POST /transactions/receipts "$(rj $A1 123.45 "{\"idempotencyKey\":\"$KEY\"}")"; check "same key replays (200, not a second receipt)" 200 "$CODE" '"replayed":true'
eq "replay returns the same receipt" "$R3" "$(rid)"
eq "only one receipt for that key" 1 "$(SQL "select count(*) from receipts where idempotency_key='$KEY'")"
req $FO POST /transactions/receipts "$(rj $A1 999 "{\"idempotencyKey\":\"$KEY\"}")"; check "key reused for another amount refused" 409 "$CODE" 'different receipt'
echo "-- concurrent identical requests"
CK=$(uuid); BODYC="$(rj $A1 88.88 "{\"idempotencyKey\":\"$CK\"}")"
for i in 1 2 3 4; do curl -s -o /dev/null -b $FO -X POST $B/transactions/receipts -H "$H" -d "$BODYC" & done; wait
eq "four simultaneous identical requests post exactly one receipt" 1 "$(SQL "select count(*) from receipts where idempotency_key='$CK'")"

pay $A1 30000; check "advance payment" 201 "$CODE"; R4=$(rid)
req $FO GET /transactions/receipts/$R4; D="$BODY"
eq "advance = part applied to installments not yet due" "$(SQL "select coalesce(sum(a.amount),0) from receipt_allocations a join finance_installments i on i.id=a.installment_id where a.receipt_id='$R4' and i.due_date > '$(day 0)'")" "$(echo "$D" | jq .receipt.advance)"
eq "advance is more than zero" true "$(echo "$D" | jq '.receipt.advance > 0')"
eq "allocation spans installments" true "$(echo "$D" | jq '.receipt.allocations|length >= 3')"
eq "allocations add up to the receipt" 3000000 "$(echo "$D" | jq '[.receipt.allocations[].amount]|add')"
eq "words" "Rupees Thirty Thousand Only" "$(echo "$D" | jq -r .receipt.inWords)"
eq "customer address for printing" true "$(echo "$D" | jq '.receipt.customerAddress|length>10')"
eq "branch name for printing" true "$(echo "$D" | jq '.receipt.branchName|length>0')"
OUT=$(echo "$(req $FO GET /transactions/accounts/$A1/dues; echo "$BODY")" | jq .dues.outstanding)
pay $A1 "$(jq -n "($OUT+1)/100")"; check "more than outstanding refused" 400 "$CODE" 'still outstanding'; eq "amount field flagged" amount "$(echo "$BODY" | jq -r '.details.field')"

echo "== cheque, book, duplicates by reference"
pay $A1 1000 '{"paymentMode":"cheque","instrumentNo":"123456","bankName":"SBI"}'; check "cheque receipt" 201 "$CODE"; R5=$(rid)
pay $A1 1001 '{"paymentMode":"cheque","instrumentNo":"123456","bankName":"SBI"}'; check "same cheque twice refused" 409 "$CODE" '"field":"instrumentNo"'
pay $A1 1002 '{"paymentMode":"cheque","instrumentNo":"123457","bankName":"SBI"}'; check "different cheque ok" 201 "$CODE"
pay $A1 1003 "{\"bookId\":\"$BOOK\",\"bookReceiptNo\":\"5\"}"; check "book receipt number" 201 "$CODE"; R6=$(rid)
pay $A1 1004 "{\"bookId\":\"$BOOK\",\"bookReceiptNo\":\"5\"}"; check "book number reuse refused" 409 "$CODE" '"field":"bookReceiptNo"'
req $FO GET /transactions/receipts/$R6; eq "book label shown" "B1 / 5" "$(echo "$BODY" | jq -r .receipt.bookLabel)"
pay $A1 1005 "{\"collectedBy\":\"$AGID\",\"narration\":\"collected at shop\"}"; check "collector + narration" 201 "$CODE"; R7=$(rid)

echo "== reversal"
req $FO POST /transactions/receipts/$R5/reverse '{"reason":"bounced"}'; check "finance officer cannot reverse" 403 "$CODE"
req $AGT POST /transactions/receipts/$R5/reverse '{"reason":"bounced"}'; check "agent cannot reverse" 403 "$CODE"
req $ACC POST /transactions/receipts/$R5/reverse '{}'; check "reason required" 400 "$CODE" 'Reason is required'
BEFORE=$(SQL "select coalesce(sum(paid_amount),0) from finance_installments where account_id='$A1'")
req $ACC POST /transactions/receipts/$R5/reverse '{"reason":"Cheque bounced"}'; check "accountant reverses" 204 "$CODE"
eq "money returned to the installments" "$((BEFORE-100000))" "$(SQL "select coalesce(sum(paid_amount),0) from finance_installments where account_id='$A1'")"
req $ACC POST /transactions/receipts/$R5/reverse '{"reason":"again"}'; check "cannot reverse twice" 409 "$CODE"
req $FO GET /transactions/receipts/$R5; eq "reversed status + reason kept" "reversed|Cheque bounced" "$(echo "$BODY" | jq -r '.receipt.status+"|"+.receipt.reversalReason')"
eq "reversed by recorded" true "$(echo "$BODY" | jq '.receipt.reversedByName != null')"
eq "reversed receipt still has its allocations" true "$(echo "$BODY" | jq '.receipt.allocations|length>0')"
pay $A1 1000 '{"paymentMode":"cheque","instrumentNo":"123456","bankName":"SBI"}'; check "bounced cheque number can be entered again" 201 "$CODE"
pay $A1 1006 "{\"bookId\":\"$BOOK\",\"bookReceiptNo\":\"5\"}"; check "reversed receipt's book number stays used" 409 "$CODE" '"field":"bookReceiptNo"'

echo "== database-level rules"
dberr() { psql "$DATABASE_URL" -tAc "$1" 2>&1 | grep -c "$2"; }
eq "DB blocks editing a receipt's amount" 1 "$(dberr "update receipts set amount = amount + 1 where id='$R1'" 'only be reversed')"
eq "DB blocks un-reversing" 1 "$(dberr "update receipts set status='posted', reversed_at=null, reversal_reason=null, reversed_by=null where id='$R5'" 'only be reversed')"
eq "DB blocks deleting receipts" 1 "$(dberr "delete from receipts where id='$R1'" 'cannot be deleted')"
eq "DB blocks truncating receipts" 1 "$(dberr "truncate receipts cascade" 'cannot be deleted')"
eq "DB blocks changing allocations" 1 "$(dberr "update receipt_allocations set amount = amount + 1" 'cannot be changed')"
eq "DB blocks deleting allocations" 1 "$(dberr "delete from receipt_allocations" 'cannot be changed')"
eq "DB blocks hand-posting to a pending account" 1 "$(dberr "insert into receipts(receipt_no,branch_id,account_id,customer_id,receipt_date,amount,payment_mode,collected_by,balance_after,idempotency_key) select 'ZZ1',branch_id,id,customer_id,'$(day 0)',1,'cash',(select id from users limit 1),0,gen_random_uuid() from finance_accounts where id='$AP'" 'active, defaulted or seized')"
eq "DB blocks allocation to another account's installment" 1 "$(dberr "insert into receipt_allocations(receipt_id,installment_id,amount) select '$R1', id, 1 from finance_installments where account_id='$A2' limit 1" 'does not belong')"
eq "DB refuses a receipt whose allocations do not add up" 1 "$(dberr "begin; insert into receipts(receipt_no,branch_id,account_id,customer_id,receipt_date,amount,payment_mode,collected_by,balance_after,idempotency_key) select 'ZZ2',branch_id,id,customer_id,'$(day 0)',5,'cash',(select id from users limit 1),0,gen_random_uuid() from finance_accounts where id='$A1'; commit;" 'do not add up')"
eq "installments never hold more than their amount" 1 "$(dberr "update finance_installments set paid_amount = amount + 1 where account_id='$A1' and seq=12" 'violates')"
eq "paid_amount equals posted allocations on every installment" 0 "$(SQL "select count(*) from finance_installments i where i.paid_amount <> coalesce((select sum(a.amount) from receipt_allocations a join receipts r on r.id=a.receipt_id where a.installment_id=i.id and r.status='posted'),0)")"
eq "no gaps: every posted receipt's allocations add up" 0 "$(SQL "select count(*) from receipts r where r.amount <> (select coalesce(sum(amount),0) from receipt_allocations where receipt_id=r.id)")"

echo "== paying an account off, then closing it"
pay $A2 6000; check "A2 part 1" 201 "$CODE"; RA=$(rid)
pay $A2 4000; check "A2 pays off" 201 "$CODE" '"fullyPaid":true'
pay $A2 1; check "nothing left to collect" 400 "$CODE" 'still outstanding'
req $FO POST /finance/accounts/$A2/status '{"to":"closed"}'; check "fully paid account can be closed" 204 "$CODE"
pay $A2 1; check "receipts refused on a closed account" 400 "$CODE" 'closed account'
req $ACC POST /transactions/receipts/$RA/reverse '{"reason":"oops"}'; check "receipt on a closed account cannot be reversed" 409 "$CODE" 'closed'
req $FO GET /finance/accounts/$A2; eq "all installments paid" 4 "$(echo "$BODY" | jq '[.account.installments[]|select(.state=="paid")]|length')"

echo "== permissions + isolation"
pay $A4 100.5; check "FO posts" 201 "$CODE"
req $AGT POST /transactions/receipts "$(rj $A4 200.25)"; check "agent can post a receipt" 201 "$CODE"; eq "agent recorded as collector" "agt1 user" "$(req $AGT GET /transactions/receipts/$(rid) >/dev/null; echo "$BODY" | jq -r .receipt.collectedByName)"
req $AUD POST /transactions/receipts "$(rj $A4 300)"; check "auditor cannot post" 403 "$CODE"
req $AUD GET /transactions/receipts; check "auditor can view" 200 "$CODE"
req $ACC POST /transactions/receipts "$(rj $A4 300.75)"; check "accountant can post" 201 "$CODE"
req $MGR2 GET /transactions/receipts/$R1; check "other branch gets 404" 404 "$CODE"
req $MGR2 POST /transactions/receipts/$R1/reverse '{"reason":"hack"}'; check "cross-branch reversal blocked" 404 "$CODE"
req $FO GET /transactions/receipts/not-a-uuid; check "bad id" 404 "$CODE"
req $MGR2 GET /transactions/receipts; check "other branch list is empty" 200 "$CODE" '"total":0'

echo "== history list"
req $FO GET "/transactions/receipts?pageSize=3&page=2&sort=receiptNo&dir=asc"; check "pagination" 200 "$CODE" '"pageSize":3'
req $FO GET "/transactions/receipts?search=R000001"; check "search by receipt no" 200 "$CODE" '"total":1'
req $FO GET "/transactions/receipts?search=Ravi"; check "search by customer" 200 "$CODE" 'Ravi Kumar'
req $FO GET "/transactions/receipts?search=123457"; check "search by cheque no" 200 "$CODE" '"total":1'
req $FO GET "/transactions/receipts?search=%25"; check "wildcard literal" 200 "$CODE" '"total":0'
req $FO GET "/transactions/receipts?status=reversed"; check "filter reversed" 200 "$CODE" '"total":1'
req $FO GET "/transactions/receipts?mode=cheque"; check "filter by mode" 200 "$CODE" '"total":3'
req $FO GET "/transactions/receipts?collectedBy=$AGID"; check "filter by collector" 200 "$CODE" '"total":2'
req $FO GET "/transactions/receipts?from=$(day 0)&to=$(day 0)"; check "date range" 200 "$CODE" 'R0000'
req $FO GET "/transactions/receipts?from=$(day 1)"; check "future range is empty" 200 "$CODE" '"total":0'
req $FO GET "/transactions/receipts?accountId=$A2"; check "filter by account" 200 "$CODE" '"total":2'
req $FO GET "/transactions/receipts?sort=x;drop&dir=asc"; check "sort injection safe" 200 "$CODE" '"rows"'
req $FO GET "/transactions/receipts?from=bad"; check "bad date" 400 "$CODE"
req $FO GET "/transactions/receipts?pageSize=100"
eq "posted total equals the database" "$(SQL "select coalesce(sum(amount),0) from receipts where status='posted' and branch_id='$BR1'")" "$(echo "$BODY" | jq .postedAmount)"
curl -s -b $ACC -H "$X1" "$B/transactions/receipts/export" -D $S/hdr.txt -o $S/rcp.csv
grep -qi "text/csv" $S/hdr.txt && head -1 $S/rcp.csv | grep -q "Receipt No" && grep -q "R000001" $S/rcp.csv && ok "csv export" || bad "csv export" "$(head -3 $S/rcp.csv)"
req $AGT GET /transactions/receipts/export; check "agent cannot export" 403 "$CODE"
req $AUD GET /transactions/receipts/export; check "auditor can export" 200 "$CODE"

echo "== collections: overview"
req $FO GET /collections/overview; check "overview" 200 "$CODE"; O="$BODY"
eq "collected today = posted receipts dated today" "$(SQL "select coalesce(sum(amount),0) from receipts where branch_id='$BR1' and status='posted' and receipt_date='$(day 0)'")" "$(echo "$O" | jq .collectedToday)"
eq "receipts today count" "$(SQL "select count(*) from receipts where branch_id='$BR1' and status='posted' and receipt_date='$(day 0)'")" "$(echo "$O" | jq .receiptsToday)"
eq "due today = unpaid today on live accounts" "$(SQL "select coalesce(sum(i.amount-i.paid_amount),0) from finance_installments i join finance_accounts f on f.id=i.account_id where f.branch_id='$BR1' and f.status in ('active','defaulted','seized') and i.due_date='$(day 0)'")" "$(echo "$O" | jq .dueToday)"
eq "due today is the A4 installment minus its small receipts" "$((250000-10050-20025-30075))" "$(echo "$O" | jq .dueToday)"
eq "upcoming 7 days covers A5" 250000 "$(echo "$O" | jq .upcoming7)"
eq "overdue = unpaid before today on live accounts" "$(SQL "select coalesce(sum(i.amount-i.paid_amount),0) from finance_installments i join finance_accounts f on f.id=i.account_id where f.branch_id='$BR1' and f.status in ('active','defaulted','seized') and i.due_date<'$(day 0)'")" "$(echo "$O" | jq .overdue)"
eq "overdue accounts" "$(SQL "select count(distinct f.id) from finance_installments i join finance_accounts f on f.id=i.account_id where f.branch_id='$BR1' and f.status in ('active','defaulted','seized') and i.paid_amount<i.amount and i.due_date<'$(day 0)'")" "$(echo "$O" | jq .overdueAccounts)"
eq "closed accounts are not in the overview" 0 "$(SQL "select count(*) from finance_installments i join finance_accounts f on f.id=i.account_id where f.id='$A2' and i.paid_amount<i.amount")"
req $MGR2 GET /collections/overview; eq "other branch sees none of it" 0 "$(echo "$BODY" | jq .collectedToday)"

echo "== collections: due list"
req $FO GET "/collections/due-list"; check "due list" 200 "$CODE"; DL="$BODY"
eq "default shows everything already due" "$(SQL "select count(*) from finance_installments i join finance_accounts f on f.id=i.account_id where f.branch_id='$BR1' and f.status in ('active','defaulted','seized') and i.paid_amount<i.amount and i.due_date<='$(day 0)'")" "$(echo "$DL" | jq .total)"
eq "total remaining matches" "$(SQL "select coalesce(sum(i.amount-i.paid_amount),0) from finance_installments i join finance_accounts f on f.id=i.account_id where f.branch_id='$BR1' and f.status in ('active','defaulted','seized') and i.paid_amount<i.amount and i.due_date<='$(day 0)'")" "$(echo "$DL" | jq .totalRemaining)"
eq "oldest first" true "$(echo "$DL" | jq '[.rows[].dueDate]|. == sort')"
eq "days overdue computed for every row" true "$(echo "$DL" | jq --arg t "$(day 0)" '[.rows[]|(.daysOverdue == ((($t+"T00:00:00Z")|fromdateiso8601) - ((.dueDate[0:10]+"T00:00:00Z")|fromdateiso8601))/86400)]|all')"
req $FO GET "/collections/due-list?overdueOnly=true"; check "overdue only" 200 "$CODE"; eq "overdue only excludes today's" 0 "$(echo "$BODY" | jq '[.rows[]|select(.daysOverdue==0)]|length')"
req $FO GET "/collections/due-list?to=$(day 5)"; eq "end date includes upcoming" true "$(echo "$BODY" | jq '[.rows[].dueDate]|any(.>"'$(day 0)'")')"
req $FO GET "/collections/due-list?from=$(day 0)&to=$(day 0)"; eq "single day" "$(echo "$BODY" | jq '[.rows[]|select(.dueDate=="'$(day 0)'")]|length')" "$(echo "$BODY" | jq .total)"
req $FO GET "/collections/due-list?search=Ravi"; check "search" 200 "$CODE" 'Ravi Kumar'
req $FO GET "/collections/due-list?search=%25"; check "wildcard literal" 200 "$CODE" '"total":0'
req $FO GET "/collections/due-list?sort=remaining&dir=desc"; eq "sorted by remaining" true "$(echo "$BODY" | jq '[.rows[].remaining]|. == (sort|reverse)')"
req $FO GET "/collections/due-list?from=2026-02-31"; check "bad date refused" 400 "$CODE"
curl -s -b $ACC -H "$X1" "$B/collections/due-list/export" -D $S/hdr.txt -o $S/due.csv
grep -qi "text/csv" $S/hdr.txt && head -1 $S/due.csv | grep -q "Account No" && ok "due list csv" || bad "due list csv" "$(head -2 $S/due.csv)"
req $AGT GET /collections/due-list/export; check "agent cannot export" 403 "$CODE"

echo "== collections: demand and collection"
FROM=$(day -60); TO=$(day 0)
req $FO GET "/collections/demand?from=$FROM&to=$TO"; check "demand" 200 "$CODE"; DM="$BODY"
DEMAND=$(SQL "select coalesce(sum(i.amount),0) - coalesce((select sum(a.amount) from receipt_allocations a join receipts r on r.id=a.receipt_id join finance_installments i2 on i2.id=a.installment_id join finance_accounts f2 on f2.id=i2.account_id where f2.branch_id='$BR1' and f2.status<>'pending' and i2.due_date<='$TO' and r.status='posted' and r.receipt_date<'$FROM'),0) from finance_installments i join finance_accounts f on f.id=i.account_id where f.branch_id='$BR1' and f.status<>'pending' and i.due_date<='$TO'")
COLL=$(SQL "select coalesce(sum(a.amount),0) from receipt_allocations a join receipts r on r.id=a.receipt_id join finance_installments i on i.id=a.installment_id join finance_accounts f on f.id=i.account_id where f.branch_id='$BR1' and r.status='posted' and r.receipt_date between '$FROM' and '$TO' and i.due_date<='$TO'")
ADV=$(SQL "select coalesce(sum(a.amount),0) from receipt_allocations a join receipts r on r.id=a.receipt_id join finance_installments i on i.id=a.installment_id join finance_accounts f on f.id=i.account_id where f.branch_id='$BR1' and r.status='posted' and r.receipt_date between '$FROM' and '$TO' and i.due_date>'$TO'")
eq "total demand (independent calculation)" "$DEMAND" "$(echo "$DM" | jq .totalDemand)"
eq "collected against demand" "$COLL" "$(echo "$DM" | jq .collected)"
eq "advance kept apart from demand" "$ADV" "$(echo "$DM" | jq .advance)"
eq "advance is more than zero" true "$(echo "$DM" | jq '.advance>0')"
eq "remaining = demand - collected" "$((DEMAND-COLL))" "$(echo "$DM" | jq .remaining)"
eq "demand = arrears b/f + due in period" "$DEMAND" "$(echo "$DM" | jq '.arrearsBroughtForward+.dueInPeriod')"
eq "percentage" "$(python3 -c "print(round($COLL/$DEMAND*100,1))")" "$(echo "$DM" | jq .percentage)"
eq "overdue amount (as of today)" "$(echo "$O" | jq .overdue)" "$(echo "$DM" | jq .overdueAmount)"
req $FO GET "/collections/demand?from=$(day 300)&to=$(day 305)"; check "period with no demand" 200 "$CODE"; eq "no demand then" 0 "$(echo "$BODY" | jq '.dueInPeriod')"
req $FO GET "/collections/demand"; check "defaults to this month" 200 "$CODE" '"from":'
req $FO GET "/collections/demand?from=$(day 0)&to=$(day -5)"; check "end before start refused" 400 "$CODE" 'cannot be before'
req $FO GET "/collections/demand?from=$(day -500)&to=$(day 0)"; check "over a year refused" 400 "$CODE" 'one year'
req $MGR2 GET "/collections/demand?from=$FROM&to=$TO"; eq "other branch has no demand" 0 "$(echo "$BODY" | jq .totalDemand)"

echo "== collections: agent performance"
req $FO GET "/collections/agents?from=$FROM&to=$TO"; check "agents" 200 "$CODE"; AG="$BODY"
eq "totals equal posted receipts in the period" "$(SQL "select coalesce(sum(amount),0) from receipts where branch_id='$BR1' and status='posted' and receipt_date between '$FROM' and '$TO'")" "$(echo "$AG" | jq .totalCollected)"
eq "agt1 collected" "$(SQL "select coalesce(sum(amount),0) from receipts where collected_by='$AGID' and status='posted'")" "$(echo "$AG" | jq '[.agents[]|select(.name=="agt1 user")][0].collected')"
eq "reversals counted per collector" 1 "$(echo "$AG" | jq '[.agents[].reversed]|add')"
eq "best collector first" true "$(echo "$AG" | jq '[.agents[].collected]|. == (sort|reverse)')"
req $AUD GET "/collections/agents"; check "auditor can view" 200 "$CODE"
req $AGT GET "/collections/overview"; check "agent can view collections" 200 "$CODE"

echo "== dashboard"
req $ADM GET /dashboard; check "global role must pick a branch" 400 "$CODE" 'Select a branch'
req $FO GET /dashboard; check "dashboard" 200 "$CODE"; DB="$BODY"
eq "as-of date is the India date" "$(day 0)" "$(echo "$DB" | jq -r .asOf)"
eq "outstanding = payable - paid on live accounts" "$(SQL "select coalesce(sum(f.total_payable - (select coalesce(sum(paid_amount),0) from finance_installments i where i.account_id=f.id)),0) from finance_accounts f where f.branch_id='$BR1' and f.status in ('active','defaulted','seized')")" "$(echo "$DB" | jq .portfolio.outstanding)"
eq "financed on live accounts" "$(SQL "select coalesce(sum(finance_amount),0) from finance_accounts where branch_id='$BR1' and status in ('active','defaulted','seized')")" "$(echo "$DB" | jq .portfolio.financed)"
eq "active accounts" "$(SQL "select count(*) from finance_accounts where branch_id='$BR1' and status='active'")" "$(echo "$DB" | jq .portfolio.activeAccounts)"
eq "pending accounts" "$(SQL "select count(*) from finance_accounts where branch_id='$BR1' and status='pending'")" "$(echo "$DB" | jq .portfolio.pendingAccounts)"
eq "collected today agrees with the collections overview" "$(req $FO GET /collections/overview >/dev/null; echo "$BODY" | jq .collectedToday)" "$(echo "$DB" | jq .collections.collectedToday)"
req $FO GET /dashboard; DB="$BODY"
eq "overdue agrees with the collections overview" "$(req $FO GET /collections/overview >/dev/null; echo "$BODY" | jq .overdue)" "$(echo "$DB" | jq .collections.overdue)"
eq "month collected" "$(SQL "select coalesce(sum(amount),0) from receipts where branch_id='$BR1' and status='posted' and receipt_date >= date_trunc('month','$(day 0)'::date) and receipt_date <= '$(day 0)'")" "$(echo "$DB" | jq .collections.collectedMonth)"
eq "trend covers exactly 30 days ending today" "30|$(day 0)|$(day -29)" "$(echo "$DB" | jq -r '"\(.collections.trend|length)|\(.collections.trend[-1].date)|\(.collections.trend[0].date)"')"
eq "trend adds up to receipts in those 30 days" "$(SQL "select coalesce(sum(amount),0) from receipts where branch_id='$BR1' and status='posted' and receipt_date between '$(day -29)' and '$(day 0)'")" "$(echo "$DB" | jq '[.collections.trend[].amount]|add')"
eq "trend excludes reversed receipts" "$(SQL "select coalesce(sum(amount),0) from receipts where branch_id='$BR1' and receipt_date = '$(day 0)' and status='posted'")" "$(echo "$DB" | jq '.collections.trend[-1].amount')"
eq "top overdue is biggest first" true "$(echo "$DB" | jq '[.collections.topOverdue[].overdue] | . == (sort|reverse)')"
eq "recent receipts are posted ones only" 0 "$(echo "$DB" | jq -r '[.collections.recentReceipts[].receiptNo]|join(" ")' | grep -c "$(SQL "select receipt_no from receipts where status='reversed' limit 1")")"
eq "customers" "$(SQL "select count(*) from customers where branch_id='$BR1'")" "$(echo "$DB" | jq .customers.total)"
eq "vehicles" "$(SQL "select count(*) from vehicles where branch_id='$BR1'")" "$(echo "$DB" | jq .vehicles.total)"
req $MGR2 GET /dashboard; check "other branch dashboard" 200 "$CODE"; eq "other branch sees none of this branch's money" 0 "$(echo "$BODY" | jq .collections.collectedMonth)"
req $AUD GET /dashboard; check "auditor can view" 200 "$CODE"
req $AGT GET /dashboard; check "agent can view" 200 "$CODE"
curl -s -o /dev/null -w "%{http_code}" $B/dashboard | grep -q 401 && ok "dashboard needs sign-in" || bad "dashboard needs sign-in" ""

echo "-- dashboard date range"
req $FO GET "/dashboard?from=$(day 0)&to=$(day 0)"; check "today only" 200 "$CODE"; T1="$BODY"
eq "one bar for one day" 1 "$(echo "$T1" | jq '.collections.trend|length')"
eq "period collected = collected today" "$(echo "$T1" | jq .collections.collectedToday)" "$(echo "$T1" | jq .period.collected)"
req $FO GET "/dashboard?from=$(day -100)&to=$(day 0)"; T2="$BODY"
eq "long range is grouped by month" month "$(echo "$T2" | jq -r .collections.trendBy)"
eq "monthly bars add up to the receipts in the range" "$(SQL "select coalesce(sum(amount),0) from receipts where branch_id='$BR1' and status='posted' and receipt_date between '$(day -100)' and '$(day 0)'")" "$(echo "$T2" | jq '[.collections.trend[].amount]|add')"
eq "period collected equals the bars" "$(echo "$T2" | jq .period.collected)" "$(echo "$T2" | jq '[.collections.trend[].amount]|add')"
eq "short range is grouped by day" day "$(echo "$DB" | jq -r .collections.trendBy)"
eq "disbursed in range = accounts activated in range" "$(SQL "select coalesce(sum(finance_amount),0) from finance_accounts where branch_id='$BR1' and activated_at is not null and (activated_at at time zone 'Asia/Kolkata')::date between '$(day -100)' and '$(day 0)'")" "$(echo "$T2" | jq .period.disbursed)"
eq "disbursed is more than zero" true "$(echo "$T2" | jq '.period.disbursed > 0')"
eq "new customers in range" "$(SQL "select count(*) from customers where branch_id='$BR1' and (created_at at time zone 'Asia/Kolkata')::date between '$(day -100)' and '$(day 0)'")" "$(echo "$T2" | jq .period.newCustomers)"
req $FO GET "/dashboard?from=$(day -100)&to=$(day -90)"; eq "a past range has no collections" 0 "$(echo "$BODY" | jq .period.collected)"
eq "upcoming installments: at most 5, all within 7 days" true "$(echo "$DB" | jq --arg a "$(day 0)" --arg b "$(day 7)" '([.collections.upcoming[]|.dueDate > $a and .dueDate <= $b]|all) and ((.collections.upcoming|length) <= 5)')"
eq "upcoming includes the account whose first installment is 3 days away" "$(SQL "select account_no from finance_accounts where id='$A5'")" "$(echo "$DB" | jq -r '.collections.upcoming[0].accountNo // ""')"
req $FO GET "/dashboard?from=$(day 0)&to=$(day -3)"; check "end before start refused" 400 "$CODE" 'cannot be before'
req $FO GET "/dashboard?from=$(day -900)&to=$(day 0)"; check "over two years refused" 400 "$CODE" 'two years'
req $FO GET "/dashboard?from=bad"; check "bad date refused" 400 "$CODE"
req $FO GET "/dashboard?from=2026-02-31"; check "impossible date refused" 400 "$CODE"

echo "== audit"
eq "audit: receipts created, reversed, exported" "t" "$(SQL "select (count(*) filter (where action='create')>0 and count(*) filter (where action='reverse')>0 and count(*) filter (where action='export')>0) from audit_logs where entity in ('receipt','receipts')")"
eq "audit of a receipt holds no bank detail beyond mode" 0 "$(SQL "select count(*) from audit_logs where entity='receipt' and after_data::text like '%SBI%'")"
echo "RESULT pass=$pass fail=$fail"
