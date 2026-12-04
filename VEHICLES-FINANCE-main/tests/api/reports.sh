#!/usr/bin/env bash
# Phase 10 API checks (reports).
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
req $ADM GET /accounting/accounts/options; ACCTS="$BODY"
acct() { echo "$ACCTS" | jq -r --arg c "$1" '.accounts[]|select(.code==$c)|.id'; }
CASH=$(acct CASH); RENT=$(acct RENT-EXP); SAL=$(acct SALARY-EXP)
vc() { jq -nc --arg d "$(day 0)" --arg k "$(uuid)" '{voucherDate:$d,idempotencyKey:$k} + '"$1"; }
VP() { req $ACC POST /accounting/vouchers "$(vc "$1")"; }
rid() { echo "$BODY" | jq -r .id; }
req $FO GET /transactions/books; BOOK=$(echo "$BODY" | jq -r '.books[0].id')
req $MGR2 GET /transactions/books; OBOOK=$(echo "$BODY" | jq -r '.books[0].id')

echo "== set-up: receipts (with book leaves), a reversal, vouchers, a recovery case"
pay $A1 3000 "{\"bookId\":\"$BOOK\",\"bookReceiptNo\":\"1\"}"; check "r1" 201 "$CODE"; R1=$(rid)
pay $A1 1000 "{\"bookId\":\"$BOOK\",\"bookReceiptNo\":\"4\"}"; check "r2 (leaf 4: 2,3 skipped)" 201 "$CODE"; R2=$(rid)
pay $A1 500 "{\"paymentMode\":\"cheque\",\"instrumentNo\":\"CH9001\",\"bankName\":\"SBI\"}"; check "r3" 201 "$CODE"
pay $A1 700 "{\"bookId\":\"$BOOK\",\"bookReceiptNo\":\"5\"}"; check "r4" 201 "$CODE"; R4=$(rid)
req $ADM POST /transactions/receipts/$R4/reverse '{"reason":"Wrong account"}' "$X1"; check "reverse r4" 204 "$CODE"
pay $A2 2500; check "r5 on A2" 201 "$CODE"
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"1,000.50\"},{\"accountId\":\"$SAL\",\"amount\":\"99.50\"}],\"narration\":\"April rent and salary\"}"; check "payment voucher" 201 "$CODE"; PV1=$(rid)
VP "{\"type\":\"payment\",\"accountId\":\"$CASH\",\"lines\":[{\"accountId\":\"$RENT\",\"amount\":\"250\"}],\"narration\":\"Mistaken\"}"; PV2=$(rid)
req $ACC POST /accounting/vouchers/$PV2/reverse '{"reason":"Posted twice"}'; check "reverse voucher" 204 "$CODE"
req $FO POST /recovery/cases "{\"accountId\":\"$A1\",\"noticeDate\":\"$(day 0)\",\"reason\":\"3 installments missed\"}"; check "recovery case" 201 "$CODE"

echo "== catalog and permissions"
req $ACC GET /reports/catalog; check "accountant sees catalog" 200 "$CODE"
eq "ten new reports present" 10 "$(echo "$BODY" | jq '[.reports[]|select(.path==null)]|length')"
eq "six linked reports for accountant" 6 "$(echo "$BODY" | jq '[.reports[]|select(.path!=null)]|length')"
eq "every spec report is listed (16)" 16 "$(echo "$BODY" | jq '.reports|length')"
req $FO GET /reports/catalog; check "finance officer sees catalog" 200 "$CODE"
eq "finance officer: no accounting links" 0 "$(echo "$BODY" | jq '[.reports[]|select(.path|tostring|startswith("/accounting"))]|length')"
req $AGT GET /reports/catalog; check "collection agent blocked" 403 "$CODE"
req $AUD GET /reports/catalog; check "auditor can view" 200 "$CODE"
curl -s -o /dev/null -w '%{http_code}' $B/reports/catalog | { read c; eq "unauthenticated" 401 "$c"; }
req $ACC GET /reports/nope "" "$X1"; check "unknown report" 404 "$CODE"
req $ACC GET /reports/due-list "" "$X1"; check "linked report has no endpoint here" 404 "$CODE"
req $ADM GET /reports/hp-register; check "global role must pick a branch" 400 "$CODE" 'Select a branch'
req $FO GET "/reports/hp-register?format=csv"; check "finance officer holds reports:export" 200 "$CODE"
J() { echo "$BODY" | jq "$@"; }
echo "== collection details"
req $ACC GET /reports/collection-details "" "$X1"; check "default: posted receipts" 200 "$CODE" '"receiptNo"'
eq "4 posted receipts" 4 "$(J .total)"; eq "total collected" 700000 "$(J .totals.amount)"
eq "columns declared" "Receipt no." "$(J -r '.columns[0].label')"
eq "book leaf shown" "B1 / 1" "$(J -r '[.rows[]|select(.leaf!=null)][0].leaf')"
eq "collector shown" "fo1 user" "$(J -r '.rows[0].collectedBy')"
req $ACC GET "/reports/collection-details?status=reversed" "" "$X1"; eq "reversed receipts only" 1 "$(J .total)"; eq "reversed amount" 70000 "$(J .totals.amount)"
req $ACC GET "/reports/collection-details?mode=cheque" "" "$X1"; eq "mode filter" 1 "$(J .total)"
req $ACC GET "/reports/collection-details?mode=bogus" "" "$X1"; check "bad mode" 400 "$CODE"
req $ACC GET "/reports/collection-details?status=bogus" "" "$X1"; check "bad status" 400 "$CODE"
req $ACC GET "/reports/collection-details?accountId=$A2" "" "$X1"; eq "account filter" 1 "$(J .total)"
req $ACC GET "/reports/collection-details?customerId=$CU1" "" "$X1"; eq "customer filter" 4 "$(J .total)"
req $ACC GET "/reports/collection-details?customerId=$CU2" "" "$X1"; check "other branch's customer: 404" 404 "$CODE"
req $ACC GET "/reports/collection-details?customerId=nope" "" "$X1"; check "bad customer id" 400 "$CODE"
req $ACC GET "/reports/collection-details?sort=amount&dir=desc" "" "$X1"; eq "sort by amount desc" 300000 "$(J '.rows[0].amount')"
req $ACC GET "/reports/collection-details?sort=amount&dir=asc" "" "$X1"; eq "sort asc" 50000 "$(J '.rows[0].amount')"
req $ACC GET "/reports/collection-details?sort=x%3Bdrop%20table" "" "$X1"; check "unknown sort ignored" 200 "$CODE"
req $ACC GET "/reports/collection-details?search=CH9001" "" "$X1"; eq "search" 1 "$(J .total)"; eq "totals follow the search" 50000 "$(J .totals.amount)"
req $ACC GET "/reports/collection-details?pageSize=2&page=2" "" "$X1"; eq "paging: page size" 2 "$(J '.rows|length')"; eq "paging: total unaffected" 4 "$(J .total)"; eq "totals cover all pages" 700000 "$(J .totals.amount)"
req $ACC GET "/reports/collection-details?pageSize=1000" "" "$X1"; check "page size cap" 400 "$CODE"
req $ACC GET "/reports/collection-details?from=2026-13-40" "" "$X1"; check "bad date" 400 "$CODE" 'real date'
req $ACC GET "/reports/collection-details?from=$(day 5)&to=$(day 0)" "" "$X1"; check "from after to" 400 "$CODE" 'after'
req $ACC GET "/reports/collection-details?from=1900-01-01&to=2100-01-01" "" "$X1"; check "span over 20 years" 400 "$CODE" '20 years'
req $ACC GET "/reports/collection-details?from=$(day 1)&to=$(day 3)" "" "$X1"; eq "period excludes today" 0 "$(J .total)"
req $MGR2 GET /reports/collection-details; eq "branch isolation" 0 "$(J .total)"
req $MGR2 GET /reports/collection-details "" "$X1"; check "cannot pick someone else's branch" 403 "$CODE"

echo "== pay book"
req $ACC GET /reports/pay-book "" "$X1"; eq "one posted payment voucher" 1 "$(J .total)"; eq "amount" 110000 "$(J .totals.amount)"
eq "debit heads listed" "true" "$(J '.rows[0].paidFor|contains("Rent")')"; eq "paid from cash" "Cash in Hand" "$(J -r '.rows[0].paidFrom')"
req $ACC GET "/reports/pay-book?status=reversed" "" "$X1"; eq "reversed vouchers" 1 "$(J .total)"; eq "reversed amount" 25000 "$(J .totals.amount)"

echo "== receipt book checklist"
req $ACC GET /reports/receipt-book-checklist "" "$X1"; eq "summary: one book" 1 "$(J .total)"
eq "used" 2 "$(J '.rows[0].used')"; eq "reversed" 1 "$(J '.rows[0].reversed')"; eq "skipped (2,3)" 2 "$(J '.rows[0].skipped')"; eq "unused" 95 "$(J '.rows[0].unused')"; eq "last leaf" 5 "$(J '.rows[0].lastUsed')"
eq "leaves add up" 100 "$(J '.rows[0]|.used+.reversed+.skipped+.unused')"
req $ACC GET "/reports/receipt-book-checklist?bookId=$BOOK&pageSize=100" "" "$X1"; eq "leaf mode: 100 leaves" 100 "$(J .total)"
eq "leaf 1 used" Used "$(J -r '.rows[0].leafStatus')"; eq "leaf 2 skipped" Skipped "$(J -r '.rows[1].leafStatus')"; eq "leaf 5 reversed" Reversed "$(J -r '.rows[4].leafStatus')"; eq "leaf 6 unused" Unused "$(J -r '.rows[5].leafStatus')"
eq "leaf columns differ from summary" "Leaf no." "$(J -r '.columns[0].label')"; eq "posted amount" 400000 "$(J .totals.amount)"
req $ACC GET "/reports/receipt-book-checklist?bookId=$OBOOK" "" "$X1"; check "other branch's book" 404 "$CODE"
req $ACC GET "/reports/receipt-book-checklist?bookId=$BOOK&format=csv" "" "$X1"; check "leaf csv" 200 "$CODE" 'Skipped'
req $MGR2 GET /reports/receipt-book-checklist; eq "other branch sees its own book only" OB "$(J -r '.rows[0].book')"

echo "== HP register"
req $ACC GET /reports/hp-register "" "$X1"; eq "four active accounts (pending excluded)" 4 "$(J .total)"; eq "finance amount total" 13000000 "$(J .totals.financeAmount)"
eq "balance = payable - paid" "$(SQL "select sum(f.total_payable) - coalesce(sum(i.paid),0) from finance_accounts f left join (select account_id, sum(paid_amount) paid from finance_installments group by account_id) i on i.account_id=f.id where f.branch_id='$BR1' and f.status<>'pending'")" "$(J .totals.balance)"
eq "paid" 700000 "$(J .totals.paid)"
eq "vehicle details" ENGT000001 "$(J -r '[.rows[]|select(.engineNo=="ENGT000001")][0].engineNo')"
req $ACC GET "/reports/hp-register?from=$(day -50)&to=$(day 0)" "" "$X1"; eq "period filter excludes the older account" 3 "$(J .total)"
req $ACC GET "/reports/hp-register?status=closed" "" "$X1"; eq "status filter" 0 "$(J .total)"
req $ACC GET "/reports/hp-register?status=pending" "" "$X1"; check "pending is not a register status" 400 "$CODE"

echo "== interest calculations"
req $ACC GET /reports/interest-calculations "" "$X1"; eq "four accounts" 4 "$(J .total)"
eq "flat method" "Flat rate" "$(J -r '[.rows[]|select(.accountNo=="FA000001")][0].method')"; eq "rate" 12 "$(J '[.rows[]|select(.accountNo=="FA000001")][0].rate')"
eq "total interest" 1200000 "$(J '[.rows[]|select(.accountNo=="FA000001")][0].totalInterest')"
eq "due + to fall = total, every row" "true" "$(J '[.rows[]|(.dueToDate+.toFall==.totalInterest)]|all')"
eq "totals tie to DB" "$(SQL "select sum(total_interest) from finance_accounts where branch_id='$BR1' and status<>'pending'")" "$(J .totals.totalInterest)"
req $ACC GET "/reports/interest-calculations?to=2100-01-01" "" "$X1"; eq "far future: nothing left to fall due" 0 "$(J .totals.toFall)"
req $ACC GET "/reports/interest-calculations?to=2000-01-01" "" "$X1"; eq "before any account" 0 "$(J .total)"
req $ACC GET "/reports/interest-calculations?to=$(day -90)" "" "$X1"; eq "as on 90 days ago: only the older account" 1 "$(J .total)"
req $ACC GET "/reports/interest-calculations?to=$(day -20)" "" "$X1"; eq "partly fallen due" "true" "$(J '.rows[0]|(.dueToDate>0 and .toFall>0)')"

echo "== overdue"
req $ACC GET /reports/overdue-report "" "$X1"; eq "one overdue account" 1 "$(J .total)"; eq "which" FA000001 "$(J -r '.rows[0].accountNo')"
eq "3 installments overdue" 3 "$(J '.rows[0].count')"; eq "days overdue" 75 "$(J '.rows[0].days')"
eq "overdue amount matches DB" "$(SQL "select sum(amount-paid_amount) from finance_installments where account_id='$A1' and due_date < (now() at time zone 'Asia/Kolkata')::date")" "$(J '.rows[0].overdue')"
eq "last receipt date" "$(day 0)" "$(J -r '.rows[0].lastReceipt')"
req $ACC GET "/reports/overdue-report?bucket=61-90" "" "$X1"; eq "bucket 61-90 holds it" 1 "$(J .total)"
req $ACC GET "/reports/overdue-report?bucket=1-30" "" "$X1"; eq "bucket 1-30 does not" 0 "$(J .total)"
req $ACC GET "/reports/overdue-report?bucket=90%2B" "" "$X1"; eq "bucket over 90" 0 "$(J .total)"
req $ACC GET "/reports/overdue-report?to=$(day 40)" "" "$X1"; eq "as on later date: more accounts overdue" 4 "$(J '.total')"
req $ACC GET "/reports/overdue-report?bucket=bogus" "" "$X1"; check "bad bucket" 400 "$CODE"

echo "== vehicle seizing, monthly, branch-wise, customer details"
req $ACC GET /reports/vehicle-seizing-details "" "$X1"; eq "one case" 1 "$(J .total)"; eq "status label" "Notice issued" "$(J -r '.rows[0].status')"; eq "vehicle" ENGT000001 "$(SQL "select engine_no from vehicles v join finance_accounts f on f.vehicle_id=v.id where f.id='$A1'")"
eq "outstanding at notice > 0" true "$(J '.rows[0].outstanding>0')"
req $ACC GET "/reports/vehicle-seizing-details?status=seized" "" "$X1"; eq "status filter" 0 "$(J .total)"
req $MGR2 GET /reports/vehicle-seizing-details; eq "isolation" 0 "$(J .total)"
req $ACC GET "/reports/monthly-transactions?from=$(day -200)&to=$(day 0)" "" "$X1"; check "monthly" 200 "$CODE"
eq "collected across months" 700000 "$(J .totals.collected)"; eq "reversed" 70000 "$(J .totals.reversed)"; eq "payments (posted only)" 110000 "$(J .totals.payments)"; eq "receipts count" 4 "$(J .totals.receipts)"
eq "finance given" 13000000 "$(J .totals.disbursed)"; eq "months listed" "true" "$(J '[.rows[].month|test("^[0-9]{4}-[0-9]{2}$")]|all')"
eq "one row per month" "$(J '.total')" "$(J '[.rows[].month]|unique|length')"
req $ACC GET "/reports/monthly-transactions?from=$(day 0)&to=$(day 0)" "" "$X1"; eq "single day: one month" 1 "$(J .total)"
req $ADM GET /reports/branch-wise-report; check "branch-wise needs no branch" 200 "$CODE"; eq "admin sees every branch" "$(SQL "select count(*) from branches")" "$(J .total)"
eq "open accounts for branch 1" 4 "$(J --arg b "Main" '[.rows[]|select(.openAccounts>0)][0].openAccounts')"
eq "collected total" 700000 "$(J .totals.collected)"
req $MGR2 GET /reports/branch-wise-report; eq "branch manager: own branch only" 1 "$(J .total)"; eq "no leakage" 0 "$(J '.totals.openAccounts')"
req $ACC GET /reports/customer-details "" "$X1"; eq "customers of the branch" 1 "$(J '[.rows[]|select(.name=="Ravi Kumar")]|length')"; eq "accounts held" 4 "$(J '[.rows[]|select(.name=="Ravi Kumar")][0].accounts')"
eq "no Aadhaar/PAN exposed" 0 "$(echo "$BODY" | grep -ci 'aadhaar\|ABCDE1234F')"
req $ACC GET "/reports/customer-details?status=inactive" "" "$X1"; eq "inactive filter" 0 "$(J .total)"
req $MGR2 GET /reports/customer-details; eq "other branch's customers only" "Other Branch Person" "$(J -r '.rows[0].name')"

echo "== exports"
BEFORE=$(SQL "select count(*) from audit_logs where action='export' and entity='report'")
curl -s -b $ACC -D $S/hdr.txt -o $S/rep.csv "$B/reports/collection-details?format=csv" -H "$X1"
grep -qi 'content-disposition: attachment; filename="collection-details-' $S/hdr.txt && ok "csv download headers" || bad "csv download headers" "$(cat $S/hdr.txt)"
eq "csv BOM" "efbbbf" "$(head -c3 $S/rep.csv | od -An -tx1 | tr -d " \n")"; grep -q '^"Total"' $S/rep.csv && ok "csv total row" || bad "csv total row" "$(tail -3 $S/rep.csv)"
grep -q '"Receipt no."' $S/rep.csv && ok "csv header row" || bad "csv header" ""
grep -q '"7000.00"\|7000.00' $S/rep.csv && ok "money as plain decimals" || bad "money decimals" "$(tail -2 $S/rep.csv)"
eq "csv row count (title+blank+header+4+total)" 8 "$(wc -l < $S/rep.csv | tr -d ' ')"
curl -s -b $ACC -o $S/rep.xlsx -D $S/hdr.txt "$B/reports/hp-register?format=xlsx" -H "$X1"
eq "xlsx is a zip" "PK" "$(head -c2 $S/rep.xlsx)"; grep -qi 'spreadsheetml' $S/hdr.txt && ok "xlsx content type" || bad "xlsx type" ""
curl -s -b $ACC -o $S/rep.pdf -D $S/hdr.txt "$B/reports/hp-register?format=pdf" -H "$X1"
eq "pdf header" "%PDF" "$(head -c4 $S/rep.pdf)"; grep -qi 'application/pdf' $S/hdr.txt && ok "pdf content type" || bad "pdf type" ""
eq "pdf has a page" "true" "$(python3 -c "import re;d=open('$S/rep.pdf','rb').read();print('true' if re.search(rb'/Type /Page\b',d) else 'false')")"
curl -s -b $ACC -o $S/rep2.pdf "$B/reports/overdue-report?format=pdf&customerId=$CU1" -H "$X1"; eq "pdf for filtered report" "%PDF" "$(head -c4 $S/rep2.pdf)"
curl -s -b $ACC -o $S/rep3.pdf "$B/reports/receipt-book-checklist?format=pdf&bookId=$BOOK" -H "$X1"; eq "multi-page pdf (100 leaves)" "true" "$(python3 -c "import re;d=open('$S/rep3.pdf','rb').read();print('true' if len(re.findall(rb'/Type /Page\b',d))>=2 else 'false')")"
curl -s -b $ACC -o $S/empty.pdf "$B/reports/vehicle-seizing-details?format=pdf&status=seized" -H "$X1"; eq "empty report still exports" "%PDF" "$(head -c4 $S/empty.pdf)"
curl -s -b $ACC -o /dev/null -w '%{http_code}' "$B/reports/hp-register?format=docx" -H "$X1" | { read c; eq "unknown format" 400 "$c"; }
curl -s -b $AUD -o /dev/null -w '%{http_code}' "$B/reports/hp-register?format=csv" -H "$X1" | { read c; eq "auditor may export" 200 "$c"; }
AFTER=$(SQL "select count(*) from audit_logs where action='export' and entity='report'")
eq "every export audited (all 7 exports in this section)" "true" "$([ $((AFTER-BEFORE)) -ge 7 ] && echo true || echo "false:$((AFTER-BEFORE))")"
eq "audit records the filters and row count" "t" "$(SQL "select bool_and(after_data ? 'report' and after_data ? 'rows' and after_data ? 'format') from audit_logs where entity='report'")"
eq "json view is not audited" "$AFTER" "$(req $ACC GET /reports/hp-register "" "$X1" >/dev/null; SQL "select count(*) from audit_logs where action='export' and entity='report'")"

echo "== malformed input"
curl -s -b $ACC -o /dev/null -w '%{http_code}' -X POST $B/accounting/vouchers -H "$H" -d '{"bad' | { read c; eq "malformed JSON is a 400, not a 500" 400 "$c"; }

echo "== csv formula injection"
req $ADM POST /customers "$(cust '=HYPERLINK(1)' ZZZZZ9999Z)" "$X1"; check "customer with formula-like name" 201 "$CODE"
curl -s -b $ACC -o $S/inj.csv "$B/reports/customer-details?format=csv" -H "$X1"
grep -q "\"'=HYPERLINK" $S/inj.csv && ok "formula neutralised in csv" || bad "formula neutralised" "$(grep HYPER $S/inj.csv)"
curl -s -b $ACC -o $S/inj.xlsx "$B/reports/customer-details?format=xlsx" -H "$X1"
eq "no formula cells in xlsx" 0 "$(cd $S && rm -rf xx && mkdir xx && cd xx && unzip -q ../inj.xlsx && grep -c '<f>' xl/worksheets/sheet1.xml)"

echo "RESULT pass=$pass fail=$fail"
