#!/usr/bin/env bash
# Phase 7 API checks (finance accounts).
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

# ---- fixtures
mkveh() { req $ADM POST /vehicles "$(vj '' "$1" "$2" "${3:-}")" "$X1"; echo "$BODY" | jq -r '.id'; }
VA=$(mkveh ENGA000001 CHASA000001 ",\"customerId\":\"$CU1\"")
VB=$(mkveh ENGB000001 CHASB000001)                       # unlinked
VC=$(mkveh ENGC000001 CHASC000001 ",\"customerId\":\"$CU1\"")
VD=$(mkveh ENGD000001 CHASD000001 ",\"customerId\":\"$CU1\"")
VE=$(mkveh ENGE000001 CHASE000001 ",\"customerId\":\"$CU1\"")
VF=$(mkveh ENGF000001 CHASF000001 ",\"customerId\":\"$CU1\"")
VG=$(mkveh ENGG000001 CHASG000001 ",\"customerId\":\"$CU1\"")
VH=$(mkveh ENGH000001 CHASH000001 ",\"customerId\":\"$CU1\"")
VI=$(mkveh ENGI000001 CHASI000001 ",\"customerId\":\"$CU1\",\"status\":\"inactive\"")
req $MGR2 POST /vehicles "$(vj '' ENGZ000001 CHASZ000001)"; VZ=$(echo "$BODY" | jq -r '.id')
req $ADM POST /customers "$(cust 'Second Person' KLMNO4321P)" "$X1"; CU3=$(echo "$BODY" | jq -r '.id')

# terms builder: tj <vehicle> <customer> [jq-merge-object]
tj() { jq -nc --arg v "$1" --arg c "$2" --arg fd "$(day -1)" --arg fi "$(day 29)" \
  '{customerId:$c,vehicleId:$v,financeDate:$fd,initialPayment:"",downPayment:"20,000",financeAmount:"1,00,000",docCharges:"1000",rtoCharges:"",hpCharges:"500",chargesFinanced:false,interestRate:"12",interestMethod:"flat",frequency:"monthly",installments:"12",firstInstallmentDate:$fi,paymentMode:"cash"} + ('"${3:-{\}}"')'; }

echo "== reference data"
req $FO GET /finance/methods; check "methods list" 200 "$CODE" 'reducing_balance'
req $FO GET /finance/officers "" "$X1"; check "officers in branch" 200 "$CODE" 'fo1 user'
req $ADM GET /finance/accounts; check "global role must pick a branch" 400 "$CODE" 'Select a branch'
rm -f $S/none.txt; req $S/none.txt GET /finance/accounts; check "unauthenticated" 401 "$CODE"

echo "== create + engine"
req $FO POST /finance/accounts "$(tj $VA $CU1)"; check "create flat account" 201 "$CODE" 'FA000001'; F1=$(echo "$BODY" | jq -r '.id')
req $FO GET /finance/accounts/$F1; check "detail" 200 "$CODE"
D="$BODY"
eq "starts pending" pending "$(echo "$D" | jq -r .account.status)"
eq "emi in paise" 933333 "$(echo "$D" | jq -r .account.emi)"
eq "total payable" 11200000 "$(echo "$D" | jq -r .account.totalPayable)"
eq "total interest" 1200000 "$(echo "$D" | jq -r .account.totalInterest)"
eq "12 installments" 12 "$(echo "$D" | jq '.account.installments|length')"
eq "last installment absorbs rounding" 933337 "$(echo "$D" | jq '.account.installments[11].amount')"
eq "schedule sums to total payable" 11200000 "$(echo "$D" | jq '[.account.installments[].amount]|add')"
eq "principal sums to finance amount" 10000000 "$(echo "$D" | jq '[.account.installments[].principal]|add')"
eq "charges not financed: principal basis" 10000000 "$(echo "$D" | jq .account.principal)"
eq "down payment stored as paise" 2000000 "$(echo "$D" | jq .account.downPayment)"
eq "bank account absent" null "$(echo "$D" | jq .account.bankAccountMasked)"
req $FO POST /finance/accounts "$(tj $VB $CU1 '{"totalPayable":"1","emi":"1","interestMethod":"reducing_balance"}')"; check "create reducing (client totals ignored)" 201 "$CODE"; F2=$(echo "$BODY" | jq -r '.id')
req $FO GET /finance/accounts/$F2
eq "reducing EMI computed server-side" 888488 "$(echo "$BODY" | jq .account.emi)"
eq "reducing final balance paid off" 12 "$(echo "$BODY" | jq '.account.installments|length')"
req $FO GET /vehicles/$VB; eq "unlinked vehicle auto-linked to customer" "$CU1" "$(echo "$BODY" | jq -r .vehicle.customerId)"
req $FO POST /finance/accounts "$(tj $VC $CU1 '{"chargesFinanced":true}')"; F3=$(echo "$BODY" | jq -r '.id'); req $FO GET /finance/accounts/$F3
eq "financed charges join the principal" 10150000 "$(echo "$BODY" | jq .account.principal)"
req $FO POST /finance/accounts "$(tj $VD $CU1 '{"frequency":"weekly","installments":"20","interestRate":"0"}')"; check "weekly, zero rate" 201 "$CODE"; F4=$(echo "$BODY" | jq -r '.id'); req $FO GET /finance/accounts/$F4
eq "zero rate: no interest" 0 "$(echo "$BODY" | jq .account.totalInterest)"
eq "weekly spacing is 7 days" 7 "$(echo "$BODY" | jq -r '(.account.installments[1].dueDate|strptime("%Y-%m-%d")|mktime) - (.account.installments[0].dueDate|strptime("%Y-%m-%d")|mktime) | ./86400')"

echo "== validation + links"
req $FO POST /finance/accounts "$(tj $VE $CU1 '{"financeAmount":""}')"; check "finance amount required" 400 "$CODE" 'Finance amount is required'
req $FO POST /finance/accounts "$(tj $VE $CU1 '{"financeAmount":"12.345"}')"; check "paise precision" 400 "$CODE" '2 decimals'
req $FO POST /finance/accounts "$(tj $VE $CU1 '{"installments":"0"}')"; check "installments min" 400 "$CODE"
req $FO POST /finance/accounts "$(tj $VE $CU1 '{"interestRate":"75"}')"; check "rate cap" 400 "$CODE" 'cannot be more'
req $FO POST /finance/accounts "$(tj $VE $CU1 "{\"firstInstallmentDate\":\"$(day -10)\"}")"; check "first date before finance date" 400 "$CODE" 'before the finance date'
req $FO POST /finance/accounts "$(tj $VE $CU1 '{"paymentMode":"cheque"}')"; check "bank name needed for cheque" 400 "$CODE" 'Bank name is required'
req $FO POST /finance/accounts "$(tj $VE $CU1 '{"paymentMode":"cheque","bankName":"SBI","ifsc":"BAD"}')"; check "ifsc format" 400 "$CODE" 'IFSC'
req $FO POST /finance/accounts "$(tj $VE $CU1 '{"interestMethod":"compound"}')"; check "unknown interest method" 400 "$CODE"
req $FO POST /finance/accounts "$(tj $VE $CU1 '{"financeOfficerId":"'$CU1'"}')"; check "officer must be a branch user" 400 "$CODE" 'Finance officer'
req $FO POST /finance/accounts "$(tj $VA $CU1)"; check "vehicle already financed" 409 "$CODE" '"field":"vehicleId"'
req $FO POST /finance/accounts "$(tj $VE $CU3)"; check "vehicle owned by another customer" 400 "$CODE" 'different customer'
req $FO POST /finance/accounts "$(tj $VE $CU2)"; check "customer from another branch" 400 "$CODE" 'Customer not found'
req $FO POST /finance/accounts "$(tj $VZ $CU1)"; check "vehicle from another branch" 400 "$CODE" 'Vehicle not found'
req $FO POST /finance/accounts "$(tj $VI $CU1)"; check "inactive vehicle" 400 "$CODE" 'inactive'
req $FO POST /finance/accounts "$(tj $VE not-a-uuid)"; check "bad customer id" 400 "$CODE"
req $ADM POST /customers/$CU3 "{}" "$X1"
SQL "update customers set status='inactive' where id='$CU3'" >/dev/null
req $FO POST /finance/accounts "$(tj $VE $CU3)"; check "inactive customer" 400 "$CODE" 'inactive'

echo "== bank details"
req $FO POST /finance/accounts "$(tj $VE $CU1 '{"paymentMode":"ecs_nach","bankName":"HDFC Bank","ifsc":"hdfc0001234","bankAccountNo":"1234 5678 9012","financeOfficerId":"'$(SQL "select id from users where username='fo1'")'"}')"; check "create with bank" 201 "$CODE"; F5=$(echo "$BODY" | jq -r '.id')
req $FO GET /finance/accounts/$F5
eq "account number masked" "XXXX9012" "$(echo "$BODY" | jq -r .account.bankAccountMasked)"
absent "full account number never in detail" '123456789012'
eq "ifsc normalised" HDFC0001234 "$(echo "$BODY" | jq -r .account.bankIfsc)"
eq "officer name joined" "fo1 user" "$(echo "$BODY" | jq -r .account.financeOfficerName)"
eq "stored encrypted" "t" "$(SQL "select (bank_account_enc like 'v1.%' and bank_account_enc not like '%123456789012%') from finance_accounts where id='$F5'")"
req $FO POST /finance/accounts/$F5/reveal-bank; check "officer reveals" 200 "$CODE" '123456789012'
req $AGT POST /finance/accounts/$F5/reveal-bank; check "agent cannot reveal" 403 "$CODE"
req $AUD POST /finance/accounts/$F5/reveal-bank; check "auditor cannot reveal" 403 "$CODE"
eq "reveal audited without value" "1" "$(SQL "select count(*) from audit_logs where action='reveal_bank' and entity_id='$F5' and after_data::text not like '%123456789012%'")"
eq "no plain account number anywhere in audit" 0 "$(SQL "select count(*) from audit_logs where before_data::text like '%123456789012%' or after_data::text like '%123456789012%'")"
req $FO PUT /finance/accounts/$F5 "$(tj $VE $CU1 '{"paymentMode":"ecs_nach","bankName":"HDFC Bank","ifsc":"HDFC0001234","remarks":"edit keeps bank"}')"; check "edit pending w/o number keeps it" 204 "$CODE"
req $FO GET /finance/accounts/$F5; eq "number kept after edit" XXXX9012 "$(echo "$BODY" | jq -r .account.bankAccountMasked)"

echo "== edit while pending"
req $FO PUT /finance/accounts/$F1 "$(tj $VA $CU1 '{"installments":"6","financeAmount":"60000"}')"; check "edit terms" 204 "$CODE"
req $FO GET /finance/accounts/$F1
eq "schedule regenerated" 6 "$(echo "$BODY" | jq '.account.installments|length')"
eq "sum matches new terms" "$(echo "$BODY" | jq .account.totalPayable)" "$(echo "$BODY" | jq '[.account.installments[].amount]|add')"
req $FO PUT /finance/accounts/$F1 "$(tj $VA $CU1)"; check "restore terms" 204 "$CODE"
req $FO PUT /finance/accounts/$F1 "$(tj $VA $CU1 '{"financeAmount":"x"}')"; check "edit validates" 400 "$CODE"

echo "== workflow"
req $FO POST /finance/accounts/$F1/status '{"to":"seized","reason":"x"}'; check "pending cannot be seized" 409 "$CODE"
req $FO POST /finance/accounts/$F1/status '{"to":"closed"}'; check "pending cannot be closed" 409 "$CODE"
req $FO POST /finance/accounts/$F1/status '{"to":"bogus"}'; check "bad status" 400 "$CODE"
req $FO POST /finance/accounts/$F1/status '{"to":"active"}'; check "activate" 204 "$CODE"
req $FO GET /finance/accounts/$F1
eq "active" active "$(echo "$BODY" | jq -r .account.status)"
eq "history written" "pending>active" "$(echo "$BODY" | jq -r '.account.history[0].fromStatus + ">" + .account.history[0].toStatus')"
eq "activated_at set" true "$(echo "$BODY" | jq '.account.activatedAt != null')"
eq "next due is first installment" "$(day 29)" "$(echo "$BODY" | jq -r .account.nextDueDate)"
req $FO PUT /finance/accounts/$F1 "$(tj $VA $CU1 '{"financeAmount":"5000"}')"; check "financial edit blocked once active (strict)" 400 "$CODE"
req $FO PUT /finance/accounts/$F1 '{"paymentMode":"upi","remarks":"now UPI"}'; check "meta edit allowed" 204 "$CODE"
req $FO GET /finance/accounts/$F1; eq "meta updated" upi "$(echo "$BODY" | jq -r .account.paymentMode)"
eq "terms untouched by meta edit" 933333 "$(echo "$BODY" | jq .account.emi)"
req $FO DELETE /finance/accounts/$F1; check "FO cannot delete" 403 "$CODE"
req $ADM DELETE /finance/accounts/$F1 "" "$X1"; check "active account cannot be deleted" 409 "$CODE"
req $FO POST /finance/accounts/$F1/status '{"to":"defaulted"}'; check "default needs reason" 400 "$CODE" 'reason'
req $FO POST /finance/accounts/$F1/status '{"to":"defaulted","reason":"3 EMIs missed"}'; check "mark defaulted" 204 "$CODE"
req $FO POST /finance/accounts/$F1/status '{"to":"active"}'; check "reinstate needs reason" 400 "$CODE"
req $FO POST /finance/accounts/$F1/status '{"to":"active","reason":"paid arrears"}'; check "reinstate" 204 "$CODE"
req $FO POST /finance/accounts/$F1/status '{"to":"closed"}'; check "cannot close with unpaid installments" 409 "$CODE" 'Every installment'
req $FO POST /finance/accounts/$F1/status '{"to":"seized","reason":"repossessed"}'; check "mark seized" 204 "$CODE"
req $FO POST /finance/accounts/$F1/status '{"to":"defaulted","reason":"x"}'; check "seized cannot go to defaulted" 409 "$CODE"
req $FO GET /finance/accounts/$F1; eq "history trail length" 4 "$(echo "$BODY" | jq '.account.history|length')"
SQL "update finance_installments set paid_amount = amount where account_id='$F1'" >/dev/null
req $FO POST /finance/accounts/$F1/status '{"to":"closed"}'; check "close when fully paid" 204 "$CODE"
req $FO GET /finance/accounts/$F1; eq "closed" closed "$(echo "$BODY" | jq -r .account.status)"
eq "closed_at set" true "$(echo "$BODY" | jq '.account.closedAt != null')"
req $FO POST /finance/accounts/$F1/status '{"to":"active","reason":"oops"}'; check "closed is final" 409 "$CODE"
req $FO POST /finance/accounts "$(tj $VA $CU1)"; check "closed account frees the vehicle" 201 "$CODE"

echo "== database-level immutability"
dberr() { psql "$DATABASE_URL" -tAc "$1" 2>&1 | grep -c "$2"; }
req $FO POST /finance/accounts/$F2/status '{"to":"active"}'
eq "DB blocks amount change on active" 1 "$(dberr "update finance_accounts set finance_amount = finance_amount + 1 where id='$F2'" 'cannot be changed')"
eq "DB blocks rate change on active" 1 "$(dberr "update finance_accounts set interest_rate_milli = 1 where id='$F2'" 'cannot be changed')"
eq "DB blocks schedule date change" 1 "$(dberr "update finance_installments set due_date = due_date + 1 where account_id='$F2' and seq=1" 'cannot be changed')"
eq "DB blocks schedule amount change" 1 "$(dberr "update finance_installments set principal = principal+1, interest = interest-1 where account_id='$F2' and seq=1" 'cannot be changed')"
eq "DB blocks installment delete" 1 "$(dberr "delete from finance_installments where account_id='$F2' and seq=12" 'Cannot delete')"
eq "DB blocks installment insert" 1 "$(dberr "insert into finance_installments(account_id,seq,due_date,principal,interest,amount) values ('$F2',99,'2030-01-01',1,0,1)" 'Cannot add')"
eq "DB blocks account delete when installments exist" 1 "$(dberr "delete from finance_accounts where id='$F2'" 'violates')"
eq "DB blocks history edits" 1 "$(dberr "update finance_status_history set reason='x'" 'append-only')"
eq "DB blocks history truncate" 1 "$(dberr "truncate finance_status_history" 'append-only')"
eq "DB blocks overpayment" 1 "$(dberr "update finance_installments set paid_amount = amount + 1 where account_id='$F2' and seq=1" 'violates')"
eq "receipts may update paid_amount" "UPDATE 1" "$(psql "$DATABASE_URL" -c "update finance_installments set paid_amount = 100 where account_id='$F2' and seq=1" | head -1)"
eq "DB blocks reopening closed" 1 "$(dberr "update finance_accounts set status='active' where id='$F1'" 'cannot be reopened')"
eq "DB blocks activation of inconsistent schedule" 1 "$(
  req $FO POST /finance/accounts "$(tj $VF $CU1)"; FX=$(echo "$BODY" | jq -r .id)
  SQL "update finance_installments set principal=principal+5, interest=interest-5 where account_id='$FX' and seq=1" >/dev/null
  dberr "update finance_accounts set status='active' where id='$FX'" 'does not match')"
req $FO POST /finance/accounts "$(tj $VF $CU1)"; check "(fresh pending for later)" 409 "$CODE"

echo "== overdue is derived"
req $FO POST /finance/accounts "$(tj $VG $CU1 "{\"financeDate\":\"$(day -90)\",\"firstInstallmentDate\":\"$(day -60)\"}")"; check "back-dated account" 201 "$CODE"; F6=$(echo "$BODY" | jq -r .id)
req $FO GET /finance/accounts/$F6; eq "pending is never overdue" pending "$(echo "$BODY" | jq -r .account.status)"
req $FO POST /finance/accounts/$F6/status '{"to":"active"}'
req $FO GET /finance/accounts/$F6
eq "active with missed installments reads overdue" overdue "$(echo "$BODY" | jq -r .account.status)"
eq "stored status stays active" active "$(echo "$BODY" | jq -r .account.storedStatus)"
eq "overdue count = installments due before today" "$(SQL "select count(*) from finance_installments where account_id='$F6' and due_date < '$(day 0)'")" "$(echo "$BODY" | jq .account.overdueCount)"
eq "overdue amount" "$(echo "$BODY" | jq '[.account.installments[]|select(.state=="overdue")|.amount]|add')" "$(echo "$BODY" | jq .account.overdueAmount)"
req $FO GET "/finance/accounts?status=overdue"; check "filter overdue" 200 "$CODE" '"total":1'
req $FO GET "/finance/accounts?status=active"; eq "filter active excludes overdue" 0 "$(echo "$BODY" | jq '[.rows[]|select(.accountNo=="'$(SQL "select account_no from finance_accounts where id='$F6'")'")]|length')" 
SQL "update finance_installments set paid_amount=amount where account_id='$F6' and due_date < '$(day 0)'" >/dev/null
req $FO GET /finance/accounts/$F6; eq "paying arrears clears overdue" active "$(echo "$BODY" | jq -r .account.status)"
eq "paid installments show as paid" paid "$(echo "$BODY" | jq -r '.account.installments[0].state')"

echo "== list, search, summary, export"
req $FO GET "/finance/accounts?pageSize=2&page=2&sort=accountNo&dir=asc"; check "pagination" 200 "$CODE" '"pageSize":2'
req $FO GET "/finance/accounts?search=Ravi"; check "search by customer" 200 "$CODE" 'Ravi Kumar'
req $FO GET "/finance/accounts?search=FA000002"; check "search by account no" 200 "$CODE" '"total":1'
req $FO GET "/finance/accounts?search=ENGB"; check "engine no is not searched" 200 "$CODE" '"total":0'
req $FO GET "/finance/accounts?search=%25"; check "wildcard is literal" 200 "$CODE" '"total":0'
req $FO GET "/finance/accounts?sort=emi;drop%20table%20x&dir=asc"; check "sort injection safe" 200 "$CODE" '"rows"'
req $FO GET "/finance/accounts?customerId=$CU1"; check "filter by customer" 200 "$CODE" 'FA0000'
req $FO GET "/finance/accounts?vehicleId=$VB"; check "filter by vehicle" 200 "$CODE" '"total":1'
req $FO GET "/finance/accounts?status=bogus"; check "bad status filter" 400 "$CODE"
req $FO GET /finance/accounts/summary; check "summary" 200 "$CODE"
eq "summary counts add up" "$(SQL "select count(*) from finance_accounts where branch_id='$BR1'")" "$(echo "$BODY" | jq '.pending+.active+.overdue+.defaulted+.seized+.closed')"
eq "summary outstanding = payable - received (open)" "$(SQL "select coalesce(sum(a.total_payable - (select coalesce(sum(paid_amount),0) from finance_installments i where i.account_id=a.id)),0) from finance_accounts a where a.branch_id='$BR1' and a.status<>'closed'")" "$(echo "$BODY" | jq .outstanding)"
curl -s -b $FO -H "$X1" "$B/finance/accounts/export" -D $S/hdr.txt -o $S/fin.csv
grep -qi "text/csv" $S/hdr.txt && head -1 $S/fin.csv | grep -q "Account No" && grep -q "FA000001" $S/fin.csv && ok "csv export" || bad "csv export" "$(head -3 $S/fin.csv)"
grep -q "123456789012" $S/fin.csv && bad "csv leaks bank account" x || ok "csv has no bank account number"
req $AGT GET /finance/accounts/export; check "agent cannot export" 403 "$CODE"
req $AUD GET /finance/accounts/export; check "auditor can export" 200 "$CODE"

echo "== permissions + isolation"
req $AGT GET /finance/accounts; check "agent can view" 200 "$CODE"
req $AGT POST /finance/accounts "$(tj $VH $CU1)"; check "agent cannot create" 403 "$CODE"
req $ACC GET /finance/accounts; check "accountant can view" 200 "$CODE"
req $ACC POST /finance/accounts "$(tj $VH $CU1)"; check "accountant cannot create" 403 "$CODE"
req $AUD POST /finance/accounts/$F6/status '{"to":"defaulted","reason":"x"}'; check "auditor cannot change status" 403 "$CODE"
req $AGT PUT /finance/accounts/$F5 '{"paymentMode":"cash"}'; check "agent cannot edit" 403 "$CODE"
req $MGR2 GET /finance/accounts/$F6; check "other branch manager gets 404" 404 "$CODE"
req $MGR2 POST /finance/accounts/$F6/status '{"to":"defaulted","reason":"x"}'; check "cross-branch status change blocked" 404 "$CODE"
req $MGR2 GET /finance/accounts; check "other branch list is empty" 200 "$CODE" '"total":0'
req $MGR2 GET /finance/accounts/$F6 "" "$X1"; check "unassigned-branch header rejected" 403 "$CODE"
req $FO GET /finance/accounts/not-a-uuid; check "bad id" 404 "$CODE"
req $FO POST /finance/accounts/$F6/reveal-bank; check "reveal with nothing on file" 404 "$CODE"

echo "== admin delete of pending + vehicle/customer protection"
req $FO POST /finance/accounts "$(tj $VH $CU1)"; FH=$(echo "$BODY" | jq -r .id)
req $ADM DELETE /finance/accounts/$FH "" "$X1"; check "admin deletes pending" 204 "$CODE"
req $FO GET /finance/accounts/$FH; check "deleted is gone" 404 "$CODE"
req $ADM DELETE /vehicles/$VB "" "$X1"; check "financed vehicle cannot be deleted" 409 "$CODE"
req $ADM DELETE /customers/$CU1 "" "$X1"; check "customer with finance cannot be deleted" 409 "$CODE"
eq "audit: create/update/status/delete recorded" "t" "$(SQL "select (count(*) filter (where action='create')>0 and count(*) filter (where action='update')>0 and count(*) filter (where action='status_change')>0 and count(*) filter (where action='delete')>0) from audit_logs where entity='finance_account'")"

echo "== vehicle guards"
req $FO GET "/vehicles?available=true&forCustomer=$CU1&pageSize=100"
eq "available excludes financed vehicles" 0 "$(echo "$BODY" | jq '[.rows[]|select(.id=="'$VB'")]|length')"
eq "available excludes inactive vehicles" 0 "$(echo "$BODY" | jq '[.rows[]|select(.id=="'$VI'")]|length')"
eq "available includes a free vehicle" 1 "$(echo "$BODY" | jq '[.rows[]|select(.id=="'$VH'")]|length')"
req $FO GET "/vehicles?available=true&forCustomer=$CU3&pageSize=100"
eq "forCustomer hides vehicles owned by others" 0 "$(echo "$BODY" | jq '[.rows[]|select(.id=="'$VH'")]|length')"
req $FO GET "/vehicles/$VB"; VBJ=$(echo "$BODY" | jq '.vehicle')
req $FO PUT /vehicles/$VB "$(echo "$VBJ" | jq -c '{category,manufacturer,model,wheels:(.wheels|tostring),vehicleType,condition,engineNo,chassisNo,status,customerId:"'$CU3'"}')"; check "financed vehicle's customer cannot change" 400 "$CODE" 'open finance account'
req $FO PUT /vehicles/$VB "$(echo "$VBJ" | jq -c '{category,manufacturer,model,wheels:(.wheels|tostring),vehicleType,condition,engineNo,chassisNo,status,customerId:"'$CU1'",registrationNo:"AP39ZZ9999"}')"; check "other edits still fine" 204 "$CODE"
echo "RESULT pass=$pass fail=$fail"
