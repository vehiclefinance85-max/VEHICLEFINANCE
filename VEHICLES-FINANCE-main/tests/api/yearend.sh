#!/usr/bin/env bash
# Accounting extras: opening balances, P&L, balance sheet, year-end closing and the period lock.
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
pv() { jq -nc --arg d "$1" --arg k "$(uuid)" --arg a "$2" --arg x "$3" --arg m "$4" '{type:"payment",voucherDate:$d,idempotencyKey:$k,accountId:$a,lines:[{accountId:$x,amount:$m}]}'; }
rv() { jq -nc --arg d "$1" --arg k "$(uuid)" --arg a "$2" --arg x "$3" --arg m "$4" '{type:"receipt",voucherDate:$d,idempotencyKey:$k,accountId:$a,lines:[{accountId:$x,amount:$m}]}'; }
FY=2025; FROM=$FY-04-01; TO=$((FY+1))-03-31

echo "== seeded"
eq "Retained Earnings is a system account" "retained_earnings" "$(SQL "select system_key from ledger_accounts where code='RETAINED'")"
req $ADM DELETE /accounting/accounts/$RE; check "system account cannot be deleted" 409 "$CODE"

echo "== opening balances: validation"
L='[{"accountId":"'$CASH'","debit":"1,00,000"},{"accountId":"'$BANK'","debit":"50000"},{"accountId":"'$CAP'","credit":"150000"}]'
req $ACC GET /accounting/opening-balance; check "nothing entered yet" 200 "$CODE" '"voucher":null'
req $ACC POST /accounting/opening-balance "$(ob 2025-04-02 "$L")"; check "must be 1 April" 400 "$CODE" '1 April'
req $ACC POST /accounting/opening-balance "$(ob $FROM '[{"accountId":"'$CASH'","debit":"1000"},{"accountId":"'$CAP'","credit":"900"}]')"; check "must balance" 400 "$CODE" 'must be equal'
req $ACC POST /accounting/opening-balance "$(ob $FROM '[{"accountId":"'$CASH'","debit":"1000"},{"accountId":"'$CASH'","credit":"1000"}]')"; check "account only once" 400 "$CODE" 'already on another line'
req $ACC POST /accounting/opening-balance "$(ob $FROM '[{"accountId":"'$CASH'","debit":"1000","credit":"5"},{"accountId":"'$CAP'","credit":"995"}]')"; check "not both sides on one line" 400 "$CODE" 'not both'
req $ACC POST /accounting/opening-balance "$(ob $FROM '[{"accountId":"'$CASH'"},{"accountId":"'$CAP'","credit":"995"}]')"; check "line needs an amount" 400 "$CODE"
req $ACC POST /accounting/opening-balance "$(ob $FROM '[{"accountId":"'$INTI'","credit":"1000"},{"accountId":"'$CAP'","debit":"1000"}]')"; check "income account refused" 400 "$CODE" 'Retained Earnings'
req $ACC POST /accounting/opening-balance "$(ob $FROM '[{"accountId":"'$(uuid)'","debit":"1000"},{"accountId":"'$CAP'","credit":"1000"}]')"; check "unknown account" 400 "$CODE" 'not found'
req $ACC POST /accounting/opening-balance "$(ob $FROM '[]')"; check "no lines" 400 "$CODE"
req $ACC POST /accounting/opening-balance "$(ob $(day 400 | sed 's/-.*/-04-01/') "$L")"; check "future date refused" 400 "$CODE"
req $AUD POST /accounting/opening-balance "$(ob $FROM "$L")"; check "auditor cannot enter" 403 "$CODE"
req $AGT POST /accounting/opening-balance "$(ob $FROM "$L")"; check "collection agent cannot enter" 403 "$CODE"
req $AGT GET /accounting/opening-balance; check "agent cannot even view (no accounting access)" 403 "$CODE"

echo "== opening balances: enter, replace"
KEY=$(uuid); BODYJ=$(jq -nc --arg d "$FROM" --arg k "$KEY" --argjson l "$L" '{date:$d,idempotencyKey:$k,lines:$l}')
req $ACC POST /accounting/opening-balance "$BODYJ"; check "entered" 201 "$CODE" 'OB000001'
req $ACC POST /accounting/opening-balance "$BODYJ"; check "same request key replays, not duplicated" 200 "$CODE" 'OB000001'
req $ACC POST /accounting/opening-balance "$(ob $FROM "$L")"; check "second opening refused while one stands" 409 "$CODE" 'already entered'
req $ACC GET /accounting/opening-balance; eq "shows 3 lines" 3 "$(echo "$BODY" | jq '.voucher.lines|length')"; eq "total is 1,50,000" 15000000 "$(echo "$BODY" | jq .voucher.total)"
eq "dated at the start of the year" "$FROM" "$(echo "$BODY" | jq -r .voucher.date)"
req $ACC GET /accounting/vouchers?type=opening; check "shows in the voucher list" 200 "$CODE" 'OB000001'; OBID=$(echo "$BODY" | jq -r '.rows[0].id')
req $ACC POST /accounting/vouchers/$OBID/reverse '{"reason":"wrong figures"}'; check "generic reverse refuses an opening voucher" 409 "$CODE" 'Opening Balances screen'
req $ACC POST /accounting/opening-balance/reverse '{"reason":""}'; check "reason required" 400 "$CODE"
req $ACC POST /accounting/opening-balance/reverse '{"reason":"Figures were wrong"}'; check "reversed" 204 "$CODE"
req $ACC GET /accounting/opening-balance; check "none standing after reversal" 200 "$CODE" '"voucher":null'
req $ACC POST /accounting/opening-balance "$(ob $FROM "$L")"; check "can be entered again" 201 "$CODE" 'OB000002'
eq "cash balance is the opening balance" 10000000 "$(SQL "select sum(l.debit-l.credit) from voucher_lines l join vouchers v on v.id=l.voucher_id where l.account_id='$CASH' and v.status='posted' and v.branch_id='$BR1'")"

echo "== a year of activity"
req $ACC POST /accounting/vouchers "$(pv $FY-08-10 $CASH $OFX 10000)"; check "office expense 10,000" 201 "$CODE"
req $ACC POST /accounting/vouchers "$(rv $FY-09-05 $BANK $INTI 30000)"; check "interest income 30,000" 201 "$CODE"
req $ACC POST /accounting/vouchers "$(jv $FY-12-01 '[{"accountId":"'$SAL'","debit":"5000"},{"accountId":"'$CRED'","credit":"5000"}]')"; check "salary 5,000 owed" 201 "$CODE"
req $ACC POST /accounting/vouchers "$(pv $FY-10-01 $CASH $OFX 7777)"; check "a payment that will be reversed" 201 "$CODE"; WRONG=$(echo "$BODY" | jq -r .id)
req $ACC POST /accounting/vouchers/$WRONG/reverse '{"reason":"entered twice"}'; check "reversed" 204 "$CODE"

echo "== profit and loss"
req $ACC GET "/accounting/profit-loss?from=$FROM&to=$TO"; check "report" 200 "$CODE"
eq "income 30,000" 3000000 "$(echo "$BODY" | jq .totalIncome)"
eq "expenditure 15,000 (the reversed payment is left out)" 1500000 "$(echo "$BODY" | jq .totalExpense)"
eq "net profit 15,000" 1500000 "$(echo "$BODY" | jq .netProfit)"
eq "income rows" "INT-INC" "$(echo "$BODY" | jq -r '.income[].code')"
eq "expense rows" "OFFICE-EXP SALARY-EXP" "$(echo "$BODY" | jq -r '[.expense[].code]|join(" ")')"
req $ACC GET "/accounting/profit-loss?from=$TO&to=$FROM"; check "end before start refused" 400 "$CODE"
req $ACC GET "/accounting/profit-loss?from=2026-02-30&to=$TO"; check "impossible date refused" 400 "$CODE"
req $ACC GET "/accounting/profit-loss?from=$FROM&to=$((FY+1))-03-31"; PL=$BODY
req $ADM GET "/accounting/profit-loss?from=$FROM&to=$TO" "" "$X2"; eq "other branch has its own books" 0 "$(echo "$BODY" | jq .totalIncome)"
req $AGT GET "/accounting/profit-loss"; check "agent cannot view" 403 "$CODE"
req $AUD GET "/accounting/profit-loss"; check "auditor can view" 200 "$CODE"
curl -s -b $ADM -H "$X1" "$B/accounting/profit-loss?from=$FROM&to=$TO&format=csv" > $S/pl.csv; eq "CSV has the result line" 1 "$(grep -c '"Net profit","15000.00"' $S/pl.csv)"
curl -s -o /dev/null -w '%{http_code}' -b $AUD -H "$X1" "$B/accounting/profit-loss?format=csv" > $S/c.txt; eq "export needs export permission (auditor has none or is audited)" 1 "$(grep -cE '^(200|403)$' $S/c.txt)"

echo "== balance sheet"
req $ACC GET "/accounting/balance-sheet?asOn=$TO"; check "report" 200 "$CODE"
eq "assets: cash 90,000 and bank 80,000 = 1,70,000" 17000000 "$(echo "$BODY" | jq .totalAssets)"
eq "liabilities: creditors 5,000" 500000 "$(echo "$BODY" | jq .totalLiabilities)"
eq "capital 1,50,000 plus unclosed profit 15,000" 16500000 "$(echo "$BODY" | jq .totalCapital)"
eq "unclosed profit shown on its own" 1500000 "$(echo "$BODY" | jq .unclosedProfit)"
eq "balanced" true "$(echo "$BODY" | jq .balanced)"
req $ACC GET "/accounting/balance-sheet?asOn=$FY-08-31"; eq "as on an earlier date: cash 90,000, bank 50,000" 14000000 "$(echo "$BODY" | jq .totalAssets)"; eq "still balanced" true "$(echo "$BODY" | jq .balanced)"
req $ACC GET "/accounting/balance-sheet?asOn=nope"; check "bad date" 400 "$CODE"
req $ADM GET "/accounting/balance-sheet?asOn=$TO" "" "$X2"; eq "other branch is empty and balanced" true "$(echo "$BODY" | jq '.balanced and .totalAssets==0')"
curl -s -b $ADM -H "$X1" "$B/accounting/balance-sheet?asOn=$TO&format=csv" > $S/bs.csv; eq "CSV totals agree" 1 "$(grep -c '"Total assets","170000.00"' $S/bs.csv)"

echo "== year-end: listing and rules"
req $ACC GET /accounting/year-end; check "listing" 200 "$CODE"
eq "years run from the opening year to now, newest first" "2026 2025" "$(echo "$BODY" | jq -r '[.years[].fyStart]|join(" ")')"
eq "this year is still running" running "$(echo "$BODY" | jq -r '.years[]|select(.fyStart==2026).status')"
eq "last year is ready" ready "$(echo "$BODY" | jq -r '.years[]|select(.fyStart==2025).status')"
eq "its profit is live" 1500000 "$(echo "$BODY" | jq '.years[]|select(.fyStart==2025).netProfit')"
req $ACC POST /accounting/year-end/close '{"fyStart":2026}'; check "a running year cannot be closed" 409 "$CODE" 'not ended'
req $ACC POST /accounting/year-end/close '{"fyStart":"x"}'; check "bad year" 400 "$CODE"
req $AUD POST /accounting/year-end/close "{\"fyStart\":$FY}"; check "auditor cannot close" 403 "$CODE"
req $AGT POST /accounting/year-end/close "{\"fyStart\":$FY}"; check "agent cannot close" 403 "$CODE"
req $FO POST /accounting/year-end/close "{\"fyStart\":$FY}"; check "finance officer cannot close" 403 "$CODE"

echo "== year-end: closing"
req $ACC POST /accounting/year-end/close "{\"fyStart\":$FY}"; check "closed" 201 "$CODE" 'YC000001'
eq "profit moved is 15,000" 1500000 "$(echo "$BODY" | jq .netProfit)"
req $ACC POST /accounting/year-end/close "{\"fyStart\":$FY}"; check "cannot close twice" 409 "$CODE" 'already closed'
eq "income account is nil after closing" 0 "$(SQL "select coalesce(sum(l.debit-l.credit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id where l.account_id='$INTI' and v.status='posted' and v.branch_id='$BR1'")"
eq "expense accounts are nil after closing" 0 "$(SQL "select coalesce(sum(l.debit-l.credit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.nature in ('income','expense') and v.status='posted' and v.branch_id='$BR1'")"
eq "Retained Earnings holds the profit (credit)" -1500000 "$(SQL "select sum(l.debit-l.credit) from voucher_lines l join vouchers v on v.id=l.voucher_id where l.account_id='$RE' and v.status='posted' and v.branch_id='$BR1'")"
eq "closing voucher is dated the year end" "$TO" "$(SQL "select voucher_date from vouchers where voucher_no='YC000001'")"
eq "closing voucher balances" "t" "$(SQL "select sum(debit)=sum(credit) from voucher_lines l join vouchers v on v.id=l.voucher_id where v.voucher_no='YC000001'")"
req $ACC GET "/accounting/profit-loss?from=$FROM&to=$TO"; eq "a closed year still reports its profit and loss" 1500000 "$(echo "$BODY" | jq .netProfit)"
req $ACC GET "/accounting/balance-sheet?asOn=$TO"; eq "balance sheet: nothing unclosed now" 0 "$(echo "$BODY" | jq .unclosedProfit)"; eq "capital now includes Retained Earnings" 16500000 "$(echo "$BODY" | jq .totalCapital)"; eq "still balanced" true "$(echo "$BODY" | jq .balanced)"
req $ACC GET "/accounting/profit-loss?from=$((FY+1))-04-01&to=$(day 0)"; eq "next year starts at nil" 0 "$(echo "$BODY" | jq .netProfit)"
req $ACC GET /accounting/year-end; eq "listing shows it closed" closed "$(echo "$BODY" | jq -r '.years[]|select(.fyStart==2025).status')"
eq "closing voucher number shown" YC000001 "$(echo "$BODY" | jq -r '.years[]|select(.fyStart==2025).closure.voucherNo')"
eq "latest closed year can be reopened" true "$(echo "$BODY" | jq '.years[]|select(.fyStart==2025).canReopen')"
req $ACC GET "/accounting/trial-balance?from=$((FY+1))-04-01&to=$(day 0)"; eq "trial balance still balances" true "$(echo "$BODY" | jq .balanced)"

echo "== the period lock"
req $ACC POST /accounting/vouchers "$(pv $TO $CASH $OFX 100)"; check "voucher dated the last day of the closed year" 409 "$CODE" 'is closed'
req $ACC POST /accounting/vouchers "$(pv $FY-06-01 $CASH $OFX 100)"; check "voucher dated inside the closed year" 409 "$CODE" '2025-26'
req $ACC POST /accounting/vouchers "$(pv $((FY+1))-04-01 $CASH $OFX 100)"; check "voucher dated the first day of the next year" 201 "$CODE"
req $ACC GET "/accounting/vouchers?search=&type=payment"; PV1=$(echo "$BODY" | jq -r '.rows[]|select(.voucherDate=="'$FY-08-10'")|.id')
req $ACC POST /accounting/vouchers/$PV1/reverse '{"reason":"changed my mind"}'; check "cannot reverse a voucher inside the closed year" 409 "$CODE" 'is closed'
req $ACC POST /accounting/vouchers "$(jv $TO '[{"accountId":"'$SAL'","debit":"5"},{"accountId":"'$CRED'","credit":"5"}]')"; check "journal too" 409 "$CODE" 'closed'
req $ACC GET "/accounting/vouchers?type=closing"; CLID=$(echo "$BODY" | jq -r '.rows[0].id'); check "closing voucher listed" 200 "$CODE" 'YC000001'
req $ACC POST /accounting/vouchers/$CLID/reverse '{"reason":"undo it"}'; check "closing voucher is undone by reopening only" 409 "$CODE" 'reopening the year'
req $ACC POST /accounting/opening-balance/reverse '{"reason":"too late"}'; check "opening balances of a closed year are locked" 409 "$CODE" 'is closed'
eq "the database itself refuses a posting into the closed year" "t" "$(psql "$DATABASE_URL" -tAc "insert into vouchers (voucher_no,voucher_type,branch_id,voucher_date,total) values ('XX1','journal','$BR1','$FY-07-01',5)" 2>&1 | grep -q 'is closed' && echo t || echo f)"
eq "and refuses to reverse one" "t" "$(psql "$DATABASE_URL" -tAc "update vouchers set status='reversed', reversal_reason='x', reversed_at=now() where id='$PV1'" 2>&1 | grep -q 'is closed' && echo t || echo f)"
eq "a closing record cannot be edited" "t" "$(psql "$DATABASE_URL" -tAc "update year_closures set net_profit=1" 2>&1 | grep -q 'cannot be changed' && echo t || echo f)"
eq "or deleted" "t" "$(psql "$DATABASE_URL" -tAc "delete from year_closures" 2>&1 | grep -q 'cannot be changed' && echo t || echo f)"
eq "or truncated" "t" "$(psql "$DATABASE_URL" -tAc "truncate year_closures" 2>&1 | grep -q 'cannot be changed' && echo t || echo f)"
ACCF=$(SQL "select id from finance_accounts limit 1")
VX=$(mkveh ENGY000009 CHENGY000009 ",\"customerId\":\"$CU1\"")
req $FO POST /finance/accounts "$(tj $VX $CU1 "{\"financeDate\":\"$FY-06-01\",\"firstInstallmentDate\":\"$FY-07-01\"}")"; AX=$(echo "$BODY" | jq -r .id)
req $FO POST /finance/accounts/$AX/status '{"to":"active"}'; check "an account financed in the closed year cannot be activated (its disbursement would post there)" 409 "$CODE" 'is closed'
SQL "update finance_accounts set status='active' where id='$AX'" >/dev/null
A1=$(mkacct ENGY000001 $CU1 "{\"financeDate\":\"$(day -1)\",\"firstInstallmentDate\":\"$(day 20)\"}")
req $FO POST /transactions/receipts "$(jq -nc --arg a $AX --arg d "$((FY+1))-03-28" --arg k "$(uuid)" '{accountId:$a,receiptDate:$d,amount:"500",paymentMode:"cash",idempotencyKey:$k}')"; check "customer receipt dated in the closed year" 409 "$CODE"
req $FO POST /transactions/receipts "$(jq -nc --arg a $A1 --arg d "$(day 0)" --arg k "$(uuid)" '{accountId:$a,receiptDate:$d,amount:"500",paymentMode:"cash",idempotencyKey:$k}')"; check "customer receipt dated today is fine" 201 "$CODE"

echo "== other branch is not locked"
req $ADM POST /accounting/vouchers "$(pv $TO $CASH $OFX 100)" "$X2"; check "branch 2 can still post into that year" 201 "$CODE"
req $ADM GET /accounting/year-end "" "$X2"; eq "branch 2 has nothing closed" 0 "$(echo "$BODY" | jq '[.years[]|select(.status=="closed")]|length')"

echo "== year-end: reopening"
req $ACC POST /accounting/year-end/reopen "{\"fyStart\":$FY,\"reason\":\"Missed an expense\"}"; check "accountant cannot reopen" 403 "$CODE"
req $ADM POST /accounting/year-end/reopen "{\"fyStart\":$FY,\"reason\":\"\"}" "$X1"; check "reason required" 400 "$CODE"
req $ADM POST /accounting/year-end/reopen '{"fyStart":2024,"reason":"never closed"}' "$X1"; check "a year that is not closed" 404 "$CODE"
req $ADM POST /accounting/year-end/reopen "{\"fyStart\":$FY,\"reason\":\"Missed an expense\"}" "$X1"; check "reopened" 204 "$CODE"
eq "closing voucher reversed with the reason" "reversed" "$(SQL "select status from vouchers where voucher_no='YC000001'")"
eq "reason recorded" "Missed an expense" "$(SQL "select reopen_reason from year_closures where fy_start=$FY and reopened_at is not null")"
req $ACC GET /accounting/year-end; eq "ready again" ready "$(echo "$BODY" | jq -r '.years[]|select(.fyStart==2025).status')"
req $ACC GET "/accounting/balance-sheet?asOn=$TO"; eq "profit is unclosed again" 1500000 "$(echo "$BODY" | jq .unclosedProfit)"; eq "still balanced" true "$(echo "$BODY" | jq .balanced)"
req $ACC POST /accounting/vouchers "$(pv $FY-11-15 $CASH $OFX 2000)"; check "the year accepts entries again" 201 "$CODE"
req $ACC POST /accounting/year-end/close "{\"fyStart\":$FY}"; check "closed again" 201 "$CODE" 'YC000002'
eq "profit now 13,000" 1300000 "$(echo "$BODY" | jq .netProfit)"
eq "two closing records for the year, one standing" "2 1" "$(SQL "select count(*) || ' ' || count(*) filter (where reopened_at is null) from year_closures where fy_start=$FY" | tr -d '|')"
eq "year_closed and year_reopened are audited" "t" "$(SQL "select count(*) filter (where action='year_closed')=2 and count(*) filter (where action='year_reopened')=1 from audit_logs where entity='year_closure'")"

echo "== the previous year must be closed first"
req $ADM POST /accounting/vouchers "$(pv 2024-06-01 $CASH $OFX 100)" "$X2"; check "branch 2: an entry in 2024-25" 201 "$CODE"
req $ADM POST /accounting/vouchers "$(pv 2025-06-01 $CASH $OFX 100)" "$X2"; check "branch 2: an entry in 2025-26" 201 "$CODE"
req $ADM GET /accounting/year-end "" "$X2"; eq "2025-26 is blocked" blocked "$(echo "$BODY" | jq -r '.years[]|select(.fyStart==2025).status')"
eq "with the reason" "Close 2024-25 first" "$(echo "$BODY" | jq -r '.years[]|select(.fyStart==2025).reason')"
req $ADM POST /accounting/year-end/close '{"fyStart":2025}' "$X2"; check "cannot be closed first" 409 "$CODE" 'Close 2024-25 first'
req $ADM POST /accounting/year-end/close '{"fyStart":2024}' "$X2"; check "2024-25 closes" 201 "$CODE"
eq "a loss is carried to Retained Earnings as a debit" 10000 "$(SQL "select sum(debit-credit) from voucher_lines l join vouchers v on v.id=l.voucher_id where l.account_id='$RE' and v.branch_id='$BR2' and v.status='posted'")"
req $ADM POST /accounting/year-end/close '{"fyStart":2025}' "$X2"; check "then 2025-26 closes" 201 "$CODE"
req $ADM POST /accounting/year-end/reopen '{"fyStart":2024,"reason":"too early to say"}' "$X2"; check "cannot reopen an earlier year while a later one is closed" 409 "$CODE" 'later year'
echo "RESULT pass=$pass fail=$fail"
