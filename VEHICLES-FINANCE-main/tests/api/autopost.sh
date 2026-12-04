#!/usr/bin/env bash
# Auto-posting: loan disbursement vouchers and the interest/principal split of customer receipts.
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
rup() { awk -v p="$1" 'BEGIN{printf "%.2f", p/100}'; }   # paise -> rupees text
rcpt() { req $FO POST /transactions/receipts "$(jq -nc --arg a "$1" --arg d "$(day 0)" --arg m "$(rup $2)" --arg k "$(uuid)" '{accountId:$a,receiptDate:$d,amount:$m,paymentMode:"cash",idempotencyKey:$k}')"; }
vlines() { SQL "select string_agg(a.code||':'||l.debit||'/'||l.credit, ',' order by l.seq) from voucher_lines l join ledger_accounts a on a.id=l.account_id where l.voucher_id='$1'"; }

echo "== seeded system accounts"
eq "interest, charges and RTO accounts are system accounts" "doc_income,hp_charges_income,interest_income,rto_payable" "$(SQL "select string_agg(system_key, ',' order by system_key) from ledger_accounts where system_key in ('interest_income','doc_income','hp_charges_income','rto_payable')")"

echo "== activation posts the disbursement"
V1=$(mkveh ENGAP00001 CHENGAP00001 ",\"customerId\":\"$CU1\"")
req $FO POST /finance/accounts "$(tj $V1 $CU1)"; A1=$(echo "$BODY" | jq -r .id)
eq "a pending account has no disbursement" 0 "$(SQL "select count(*) from vouchers where finance_account_id='$A1'")"
req $FO POST /finance/accounts/$A1/status '{"to":"active"}'; check "activate" 204 "$CODE"
DV=$(SQL "select id from vouchers where finance_account_id='$A1' and voucher_type='disbursement'")
eq "one disbursement voucher" 1 "$(SQL "select count(*) from vouchers where finance_account_id='$A1'")"
eq "numbered DV000001" DV000001 "$(SQL "select voucher_no from vouchers where id='$DV'")"
eq "dated the finance date" "$(day -1)" "$(SQL "select voucher_date from vouchers where id='$DV'")"
eq "Dr receivable, Cr bank, Dr cash for charges, Cr documentation and hypothecation income" "HPREC:10000000/0,BANK:0/10000000,CASH:150000/0,DOC-INC:0/100000,HP-INC:0/50000" "$(vlines $DV)"
eq "total is the debit side" 10150000 "$(SQL "select total from vouchers where id='$DV'")"
eq "receivable line names the account" "$A1" "$(SQL "select finance_account_id from voucher_lines l join ledger_accounts a on a.id=l.account_id where l.voucher_id='$DV' and a.code='HPREC'")"
req $FO POST /finance/accounts/$A1/status '{"to":"defaulted","reason":"missed"}'; req $FO POST /finance/accounts/$A1/status '{"to":"active","reason":"paid up"}'; check "back to active" 204 "$CODE"
eq "going active again does not post twice" 1 "$(SQL "select count(*) from vouchers where finance_account_id='$A1'")"
DUP=$(psql "$DATABASE_URL" -tAc "insert into vouchers (voucher_no,voucher_type,branch_id,voucher_date,total,finance_account_id) values ('DVX','disbursement','$BR1','$(day 0)',5,'$A1')" 2>&1)
eq "the database allows one disbursement per account" "t" "$(echo "$DUP" | grep -q 'duplicate key' && echo t || echo f)"
req $ACC POST /accounting/vouchers/$DV/reverse '{"reason":"wrong loan"}'; check "a disbursement cannot be reversed on its own" 409 "$CODE" 'disbursement'
req $ACC GET "/accounting/vouchers?type=disbursement"; check "listed by type" 200 "$CODE" 'DV000001'
req $MGR2 GET /accounting/vouchers/$DV; check "another branch cannot open it" 404 "$CODE"

echo "== financed charges"
V2=$(mkveh ENGAP00002 CHENGAP00002 ",\"customerId\":\"$CU1\"")
req $FO POST /finance/accounts "$(tj $V2 $CU1 '{"chargesFinanced":true}')"; A2=$(echo "$BODY" | jq -r .id)
req $FO POST /finance/accounts/$A2/status '{"to":"active"}'
DV2=$(SQL "select id from vouchers where finance_account_id='$A2'")
eq "financed charges join the receivable; no cash line" "HPREC:10150000/0,BANK:0/10000000,DOC-INC:0/100000,HP-INC:0/50000" "$(vlines $DV2)"

echo "== receipts split principal and interest"
read -r EMI INT1 PRI1 <<<"$(SQL "select amount, interest, principal from finance_installments where account_id='$A1' and seq=1" | tr '|' ' ')"
eq "flat 12% on 1,00,000 over 12 months is 1,000 interest a month" 100000 "$INT1"
rcpt $A1 $EMI; check "pay installment 1 in full" 201 "$CODE"; R1=$(echo "$BODY" | jq -r .id)
RV1=$(SQL "select id from vouchers where receipt_id='$R1'")
eq "Dr cash; Cr receivable by the principal; Cr interest income by the interest" "CASH:$EMI/0,HPREC:0/$PRI1,INT-INC:0/$INT1" "$(vlines $RV1)"
eq "voucher total is the receipt" "$EMI" "$(SQL "select total from vouchers where id='$RV1'")"
req $ADM POST /transactions/receipts/$R1/reverse '{"reason":"cheque bounced"}' "$X1"; check "reverse it" 204 "$CODE"
eq "its voucher is reversed with it" reversed "$(SQL "select status from vouchers where id='$RV1'")"
eq "interest income from reversed receipts is not counted" 0 "$(SQL "select coalesce(sum(l.credit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.code='INT-INC' and v.status='posted'")"

echo "== part payments add up exactly"
H1=$((EMI/3)); H2=$((EMI/3+7)); H3=$((EMI-H1-H2))
for h in $H1 $H2 $H3; do rcpt $A1 $h; check "part payment $h" 201 "$CODE"; done
eq "interest recognised over three part payments is the installment's interest" "$INT1" "$(SQL "select coalesce(sum(l.credit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.code='INT-INC' and v.status='posted'")"
eq "and every part payment is balanced" 0 "$(SQL "select count(*) from vouchers v where v.status='posted' and v.total <> (select sum(debit) from voucher_lines where voucher_id=v.id)")"

echo "== paying the whole loan leaves a clear receivable and all the interest earned"
REM=$(SQL "select sum(amount-paid_amount) from finance_installments where account_id='$A1'")
rcpt $A1 $REM; check "pay the balance" 201 "$CODE"
TI=$(SQL "select total_interest from finance_accounts where id='$A1'")
eq "interest income = the loan's total interest" "$TI" "$(SQL "select coalesce(sum(l.credit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.code='INT-INC' and v.status='posted'")"
eq "receivable for the account is nil" 0 "$(SQL "select coalesce(sum(l.debit-l.credit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.code='HPREC' and l.finance_account_id='$A1' and v.status='posted'")"
eq "cash = charges collected + every collection" "$((150000 + $(SQL "select total_payable from finance_accounts where id='$A1'")))" "$(SQL "select coalesce(sum(l.debit),0) from voucher_lines l join vouchers v on v.id=l.voucher_id join ledger_accounts a on a.id=l.account_id where a.code='CASH' and v.status='posted' and (v.finance_account_id='$A1' or v.receipt_id in (select id from receipts where account_id='$A1' and status='posted'))")"

echo "== the books"
req $ACC GET "/accounting/trial-balance?from=$(day -30)&to=$(day 0)"; check "trial balance" 200 "$CODE"; eq "balances" true "$(echo "$BODY" | jq .balanced)"
req $ACC GET "/accounting/profit-loss?from=$(day -30)&to=$(day 0)"; check "profit and loss" 200 "$CODE"
eq "profit includes interest and charges" "t" "$(echo "$BODY" | jq '.netProfit > 0' | sed 's/true/t/')"
req $ACC GET "/accounting/balance-sheet?asOn=$(day 0)"; check "balance sheet" 200 "$CODE"; eq "balance sheet balances" true "$(echo "$BODY" | jq '.balanced')"

echo "== migration backfill rebuilds the same postings from the old shape"
SIG="select v.voucher_no||'='||string_agg(a.code||':'||l.debit||'/'||l.credit, ',' order by l.seq) from vouchers v join voucher_lines l on l.voucher_id=v.id join ledger_accounts a on a.id=l.account_id where v.voucher_type in ('collection','disbursement') group by v.voucher_no order by 1"
BEFORE=$(SQL "$SIG")
MIG="$ROOT/apps/api/src/db/migrations/014_autoposting.sql"
{ echo "BEGIN; SET session_replication_role=replica; DELETE FROM year_closures;
DELETE FROM voucher_lines WHERE voucher_id IN (SELECT id FROM vouchers WHERE voucher_type='disbursement');
DELETE FROM voucher_lines WHERE voucher_id IN (SELECT id FROM vouchers WHERE voucher_type='collection') AND account_id NOT IN (SELECT id FROM ledger_accounts WHERE system_key IN ('cash','bank'));
INSERT INTO voucher_lines (voucher_id,seq,account_id,debit,credit,finance_account_id) SELECT v.id,2,(SELECT id FROM ledger_accounts WHERE system_key='hp_receivable'),0,v.total,r.account_id FROM vouchers v JOIN receipts r ON r.id=v.receipt_id WHERE v.voucher_type='collection';
DELETE FROM vouchers WHERE voucher_type='disbursement'; ALTER SEQUENCE disbursement_voucher_seq RESTART; SET session_replication_role=origin;"
  sed -n '/bring existing data into line/,$p' "$MIG"; echo "$SIG;"; echo "ROLLBACK;"; } > "$S/backfill_test.sql"
AFTER=$(psql "$DATABASE_URL" -tA -f "$S/backfill_test.sql" 2>&1 | grep -E '^(DV|R)[0-9]+=')
eq "old-shape data is brought into line exactly as the live postings" "$BEFORE" "$AFTER"
echo "== closed years"
SQL "insert into year_closures (branch_id,fy_start,closed_through,net_profit) values ('$BR1',2020,'2021-03-31',0)" >/dev/null
V3=$(mkveh ENGAP00003 CHENGAP00003 ",\"customerId\":\"$CU1\"")
req $FO POST /finance/accounts "$(tj $V3 $CU1 '{"financeDate":"2020-06-01","firstInstallmentDate":"2020-07-01"}')"; A3=$(echo "$BODY" | jq -r .id)
req $FO POST /finance/accounts/$A3/status '{"to":"active"}'; check "activation into a closed year is refused" 409 "$CODE" 'closed'
eq "and the account stays pending" pending "$(SQL "select status from finance_accounts where id='$A3'")"

echo "RESULT pass=$pass fail=$fail"
