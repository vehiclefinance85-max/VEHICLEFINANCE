#!/usr/bin/env bash
# Phase 8 API checks (documents and letters).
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
pay() { local amt; amt=$(awk "BEGIN{printf \"%.2f\", $2/100}"); req $FO POST /transactions/receipts "{\"accountId\":\"$1\",\"receiptDate\":\"$(day 0)\",\"amount\":\"$amt\",\"paymentMode\":\"cash\",\"idempotencyKey\":\"$(uuid)\"}"; }

# a real PDF, PNG and JPEG (smallest valid headers are enough: the server reads the leading bytes), plus fakes
PDF=$S/a.pdf; printf '%%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%%%EOF\n' > $PDF
PDF2=$S/b.pdf; printf '%%PDF-1.4\n%% second\n%%%%EOF\n' > $PDF2
PNG=$S/a.png; printf '\x89PNG\r\n\x1a\n\0\0\0\rIHDR' > $PNG
JPG=$S/a.jpg; printf '\xff\xd8\xff\xe0\0\x10JFIF\0' > $JPG
EXE=$S/evil.pdf; printf 'MZ\x90\0this is not a pdf' > $EXE
HTML=$S/x.html; printf '<script>alert(1)</script>' > $HTML
up() { # jar entityType entityId category title file mime [filename]
  local out; out=$(curl -s -b "$1" -c "$1" -X POST "$B/documents?entityType=$2&entityId=$3&category=$4&title=$(printf %s "$5" | jq -sRr @uri)&filename=$(printf %s "${8:-$(basename "$6")}" | jq -sRr @uri)" -H "Content-Type: $7" ${9:+-H "$9"} --data-binary @"$6" -w '\n%{http_code}')
  CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }

echo "== fixtures"
A1=$(mkacct ENGD000001 $CU1)
A2=$(mkacct ENGD000002 $CU1 "{\"financeDate\":\"$(day -70)\",\"firstInstallmentDate\":\"$(day -40)\"}")
A3=$(mkacct ENGD000003 $CU1)
VID=$(SQL "select vehicle_id from finance_accounts where id='$A1'")

echo "== upload: what is accepted"
up $FO customer $CU1 address_proof "Electricity bill" $PDF application/pdf "" "$X1"; check "PDF accepted" 201 "$CODE" '"title":"Electricity bill"'; D1=$(echo "$BODY" | jq -r .document.id)
eq "size and hash stored" "t" "$(SQL "select (size_bytes=octet_length(content) and sha256 ~ '^[0-9a-f]{64}\$') from documents where id='$D1'")"
up $FO vehicle $VID rc_book "RC photo" $PNG image/png "" "$X1"; check "PNG accepted on a vehicle" 201 "$CODE"
up $FO finance_account $A1 agreement "Signed agreement" $JPG image/jpeg "" "$X1"; check "JPEG accepted on an account" 201 "$CODE"
up $FO customer $CU1 other "Bill again" $PDF application/pdf "" "$X1"; check "identical file on the same record refused" 409 "$CODE" 'already attached'
up $FO customer $CU1 other "Fake" $EXE application/pdf "" "$X1"; check "file that is not a PDF is refused even when labelled one" 415 "$CODE" 'do not match'
up $FO customer $CU1 other "Page" $HTML text/html "" "$X1"; check "HTML refused" 415 "$CODE"
up $FO customer $CU1 other "PNG as pdf" $PNG application/pdf "" "$X1"; check "label that disagrees with the contents refused" 415 "$CODE"
up $FO customer $CU1 other "Empty" /dev/null application/pdf "" "$X1"; check "empty file refused" 400 "$CODE"
head -c 6000000 /dev/zero > $S/big.bin; printf '%%PDF-' | dd of=$S/big.bin conv=notrunc 2>/dev/null
up $FO customer $CU1 other "Big" $S/big.bin application/pdf "" "$X1"; check "file over 5 MB refused" 413 "$CODE"
up $FO customer $CU1 bogus "Bad cat" $PDF2 application/pdf "" "$X1"; check "unknown category refused" 400 "$CODE"
up $FO car $CU1 other "Bad type" $PDF2 application/pdf "" "$X1"; check "unknown record type refused" 400 "$CODE"
up $FO customer $CU1 other "" $PDF2 application/pdf "" "$X1"; check "title required" 400 "$CODE" 'title'
up $FO customer "$(uuid)" other "Nobody" $PDF2 application/pdf "" "$X1"; check "missing record" 404 "$CODE"
up $FO customer not-a-uuid other "Bad id" $PDF2 application/pdf "" "$X1"; check "bad record id" 400 "$CODE"
up $FO customer $CU1 other "Traversal" $PDF2 application/pdf "../../etc/passwd" "$X1"; check "path-like file name accepted but neutralised" 201 "$CODE" '"originalName":"_.._etc_passwd"'; D2=$(echo "$BODY" | jq -r .document.id)
req $FO POST /documents "{}" "$X1"; check "JSON body is not a file" 400 "$CODE"

echo "== permissions and branches"
up $MGR2 customer $CU1 other "Cross" $PDF2 application/pdf "" "$X2"; check "other branch cannot attach to this branch's customer" 404 "$CODE"
req $MGR2 GET "/documents?entityType=customer&entityId=$CU1" "" "$X2"; check "other branch sees none of them" 200 "$CODE" '"total":0'
req $MGR2 GET "/documents/$D1/download" "" "$X2"; check "other branch cannot download" 404 "$CODE"
req $MGR2 POST "/documents/$D1/void" '{"reason":"nope"}' "$X2"; check "other branch cannot void" 404 "$CODE"
req $MGR2 GET "/documents?entityType=customer&entityId=$CU1" "" "$X1"; check "branch header the user does not hold is refused" 403 "$CODE"
up $AGT customer $CU1 other "Agent" $PDF2 application/pdf "" "$X1"; check "collection agent cannot upload (no edit on customers)" 403 "$CODE"
up $AUD customer $CU1 other "Auditor" $PDF2 application/pdf "" "$X1"; check "auditor cannot upload" 403 "$CODE"
up $ACC finance_account $A1 other "Acc" $PDF2 application/pdf "" "$X1"; check "accountant cannot attach to an account (finance is view only)" 403 "$CODE"
req $AGT GET "/documents?entityType=customer&entityId=$CU1" "" "$X1"; check "agent can list customer documents (customers:view)" 200 "$CODE" 'Electricity bill'
req $AGT GET "/documents?entityType=recovery_case&entityId=$(uuid)" "" "$X1"; check "agent can list case documents" 200 "$CODE"
req $ADM GET "/documents" "" "$X1"; check "register lists everything the caller may view" 200 "$CODE" 'Signed agreement'
absent "list never carries file bytes" '"content"'
req $FO GET "/documents/$D1/download" "" "$X1"; check "download" 200 "$CODE"
eq "downloaded bytes equal uploaded" "$(sha256sum $PDF | cut -d' ' -f1)" "$(curl -s -b $FO -H "$X1" $B/documents/$D1/download | sha256sum | cut -d' ' -f1)"
hdr=$(curl -s -D - -o /dev/null -b $FO -H "$X1" $B/documents/$D1/download)
eq "served as an attachment" 1 "$(echo "$hdr" | grep -ci '^content-disposition: attachment')"
eq "nosniff and sandbox headers" 2 "$(echo "$hdr" | grep -ciE '^(x-content-type-options: nosniff|content-security-policy: sandbox)')"
eq "type comes from the sniffed value" 1 "$(echo "$hdr" | grep -ci '^content-type: application/pdf')"

echo "== identity documents follow the KYC reveal rule"
up $FO customer $CU1 identity "PAN card" $PNG image/png "" "$X1"; check "identity upload by finance officer" 201 "$CODE"; DID=$(echo "$BODY" | jq -r .document.id)
req $FO GET "/documents/$DID/download" "" "$X1"; check "finance officer may open it" 200 "$CODE"
req $AGT GET "/documents/$DID/download" "" "$X1"; check "collection agent may not" 403 "$CODE" 'identity'
req $AUD GET "/documents/$DID/download" "" "$X1"; check "auditor may not" 403 "$CODE"
req $AGT GET "/documents?entityType=customer&entityId=$CU1" "" "$X1"; check "but can see that it exists" 200 "$CODE" 'PAN card'

echo "== voiding keeps the record"
req $FO POST "/documents/$D2/void" '{"reason":""}' "$X1"; check "reason required" 400 "$CODE"
req $FO POST "/documents/$D2/void" '{"reason":"Wrong file attached"}' "$X1"; check "void" 200 "$CODE" 'Wrong file attached'
req $FO POST "/documents/$D2/void" '{"reason":"again please"}' "$X1"; check "cannot void twice" 409 "$CODE"
req $FO GET "/documents?entityType=customer&entityId=$CU1" "" "$X1"; absent "voided hidden from the normal list" 'Traversal'
req $FO GET "/documents?entityType=customer&entityId=$CU1&includeVoided=true" "" "$X1"; check "visible when asked for" 200 "$CODE" 'Traversal'
up $FO customer $CU1 other "Again" $PDF2 application/pdf "" "$X1"; check "a voided file's content can be uploaded again" 201 "$CODE"
eq "DB refuses deleting a document" "t" "$(psql "$DATABASE_URL" -tAc "delete from documents where id='$D1'" 2>&1 | grep -q 'cannot be deleted' && echo t || echo f)"
eq "document still there" 1 "$(SQL "select count(*) from documents where id='$D1'")"
eq "DB refuses editing a document" "t" "$(psql "$DATABASE_URL" -tAc "update documents set title='x' where id='$D1'" 2>&1 | grep -q 'cannot be changed' && echo t || echo f)"
eq "DB refuses un-voiding" "t" "$(psql "$DATABASE_URL" -tAc "update documents set voided_at=null, void_reason=null where id='$D2'" 2>&1 | grep -q 'cannot be changed' && echo t || echo f)"
eq "DB refuses truncate" "t" "$(psql "$DATABASE_URL" -tAc "truncate documents" 2>&1 | grep -q 'cannot be deleted' && echo t || echo f)"
eq "uploads, downloads and voids are audited" "t" "$(SQL "select (count(*) filter (where action='document_uploaded')>=4 and count(*) filter (where action='document_downloaded')>0 and count(*) filter (where action='document_voided')=1) from audit_logs where entity='document'")"
eq "audit never holds file bytes" 0 "$(SQL "select count(*) from audit_logs where entity='document' and (after_data::text ~ 'PDF-1.4')")"

echo "== letters: eligibility"
req $FO GET "/letters/options?accountId=$A1" "" "$X1"; check "options for a current account" 200 "$CODE"
eq "no overdue: demand refused" "No installment is overdue" "$(echo "$BODY" | jq -r '.options[]|select(.value=="demand_notice").reason')"
eq "no case: repossession refused" 1 "$(echo "$BODY" | jq '[.options[]|select(.value=="repossession_notice" and .reason!=null)]|length')"
eq "open account: NOC refused" "The account is not closed" "$(echo "$BODY" | jq -r '.options[]|select(.value=="noc").reason')"
req $FO GET "/letters/options?accountId=$A2" "" "$X1"; eq "overdue account may have a demand notice" null "$(echo "$BODY" | jq '.options[]|select(.value=="demand_notice").reason')"
req $MGR2 GET "/letters/options?accountId=$A2" "" "$X2"; check "options: other branch 404" 404 "$CODE"
req $FO POST /letters "{\"accountId\":\"$A1\",\"letterType\":\"demand_notice\"}" "$X1"; check "demand notice refused when nothing is overdue" 409 "$CODE" 'No installment is overdue'
req $FO POST /letters "{\"accountId\":\"$A1\",\"letterType\":\"noc\"}" "$X1"; check "NOC refused on an open account" 409 "$CODE" 'not closed'
req $FO POST /letters "{\"accountId\":\"$A1\",\"letterType\":\"repossession_notice\"}" "$X1"; check "repossession notice needs a case" 409 "$CODE" 'recovery case'
req $FO POST /letters "{\"accountId\":\"$A1\",\"letterType\":\"bogus\"}" "$X1"; check "bad type" 400 "$CODE"
req $FO POST /letters "{\"accountId\":\"not-a-uuid\",\"letterType\":\"noc\"}" "$X1"; check "bad account id" 400 "$CODE"
req $MGR2 POST /letters "{\"accountId\":\"$A2\",\"letterType\":\"demand_notice\"}" "$X2"; check "other branch cannot issue for this account" 404 "$CODE"
req $AGT POST /letters "{\"accountId\":\"$A2\",\"letterType\":\"demand_notice\"}" "$X1"; check "collection agent cannot issue" 403 "$CODE"
req $AUD POST /letters "{\"accountId\":\"$A2\",\"letterType\":\"demand_notice\"}" "$X1"; check "auditor cannot issue" 403 "$CODE"

echo "== letters: issue and re-render"
req $FO POST /letters "{\"accountId\":\"$A2\",\"letterType\":\"demand_notice\"}" "$X1"; check "demand notice issued" 201 "$CODE" 'LTR-000001'; L1=$(echo "$BODY" | jq -r .letter.id)
req $FO GET "/letters/$L1/pdf" "" "$X1"; check "PDF served" 200 "$CODE"
curl -s -b $FO -H "$X1" $B/letters/$L1/pdf -o $S/l1.pdf; eq "is a PDF" "%PDF-" "$(head -c5 $S/l1.pdf)"
if command -v pdftotext >/dev/null; then
  T=$(pdftotext -layout $S/l1.pdf - 2>/dev/null)
  eq "letter names the account" 1 "$(echo "$T" | grep -c "$(SQL "select account_no from finance_accounts where id='$A2'")")"
  eq "letter carries the reference" 1 "$(echo "$T" | grep -c 'LTR-000001')"
  eq "letter lists the overdue installments" "$(SQL "select count(*) from finance_installments where account_id='$A2' and paid_amount<amount and due_date<'$(day 0)'")" "$(echo "$T" | grep -c 'No\. [0-9]')"
  eq "letter says Ravi Kumar" 1 "$(echo "$T" | grep -c 'Ravi Kumar')"
else ok "pdftotext not installed: text checks skipped"; fi
req $FO PUT /settings/company '{"companyName":"Changed Name Ltd","address":"x","phone":"","email":"","receiptFooter":""}' 2>/dev/null; req $ADM PUT /settings/company '{"companyName":"Changed Name Ltd","address":"New address","phone":"","email":"","receiptFooter":""}'
curl -s -b $FO -H "$X1" $B/letters/$L1/pdf -o $S/l1b.pdf
eq "re-download is the issued letter, not today's company profile" 0 "$(pdftotext $S/l1b.pdf - 2>/dev/null | grep -c 'Changed Name')"
req $FO GET "/letters/$(uuid)/pdf" "" "$X1"; check "unknown letter" 404 "$CODE"
req $MGR2 GET "/letters/$L1/pdf" "" "$X2"; check "other branch cannot read it" 404 "$CODE"
req $AGT GET "/letters/$L1/pdf" "" "$X1"; check "agent may view letters (finance:view)" 200 "$CODE"
req $FO POST /letters "{\"accountId\":\"$A2\",\"letterType\":\"demand_notice\"}" "$X1"; check "a second notice gets a new number" 201 "$CODE" 'LTR-000002'
req $FO GET "/letters?accountId=$A2" "" "$X1"; eq "register lists both" 2 "$(echo "$BODY" | jq '.rows|length')"
req $FO GET "/letters?search=ravi&letterType=demand_notice" "" "$X1"; eq "search and type filter" 2 "$(echo "$BODY" | jq .total)"
req $MGR2 GET "/letters" "" "$X2"; eq "other branch's register is empty" 0 "$(echo "$BODY" | jq .total)"
req $FO POST /recovery/cases "{\"accountId\":\"$A2\",\"noticeDate\":\"$(day 0)\",\"reason\":\"3 installments missed\"}" "$X1"; CS=$(echo "$BODY" | jq -r .id)
req $FO POST /letters "{\"accountId\":\"$A2\",\"letterType\":\"repossession_notice\"}" "$X1"; check "repossession notice with an open case" 201 "$CODE"; L3=$(echo "$BODY" | jq -r .letter.id)
eq "linked to the case" "t" "$(SQL "select case_id is not null from letters where id='$L3'")"
req $FO POST "/recovery/cases/$CS/status" '{"to":"recovery_pending"}' "$X1"
req $FO POST /letters "{\"accountId\":\"$A2\",\"letterType\":\"repossession_notice\"}" "$X1"; check "still allowed while recovery is pending" 201 "$CODE"
up $FO recovery_case "$CS" notice "Letter copy" $PDF2 application/pdf "" "$X1"; check "documents attach to recovery cases" 201 "$CODE"

echo "== NOC on a closed account"
OUT=$(SQL "select sum(amount-paid_amount) from finance_installments where account_id='$A3'")
pay $A3 1; req $FO POST /finance/accounts/$A3/status '{"to":"closed"}'; check "cannot close with money owing" 409 "$CODE"
req $FO GET "/finance/accounts/$A3/schedule" "" "$X1"
for s in $(SQL "select seq from finance_installments where account_id='$A3' order by seq"); do :; done
pay $A3 $((OUT-1)); check "pays the balance" 201 "$CODE"
req $FO POST /finance/accounts/$A3/status '{"to":"closed"}'; check "account closes" 204 "$CODE"
req $FO POST /letters "{\"accountId\":\"$A3\",\"letterType\":\"noc\"}" "$X1"; check "NOC issued on a closed, fully paid account" 201 "$CODE" '"letterType":"noc"'; L4=$(echo "$BODY" | jq -r .letter.id)
req $FO POST /letters "{\"accountId\":\"$A3\",\"letterType\":\"demand_notice\"}" "$X1"; check "no demand notice on a closed account" 409 "$CODE"
curl -s -b $FO -H "$X1" $B/letters/$L4/pdf -o $S/noc.pdf; eq "NOC is a PDF" "%PDF-" "$(head -c5 $S/noc.pdf)"

echo "== letters are immutable"
eq "DB refuses editing a letter" "t" "$(psql "$DATABASE_URL" -tAc "update letters set letter_date='2000-01-01' where id='$L1'" 2>&1 | grep -q 'cannot be changed' && echo t || echo f)"
eq "DB refuses deleting a letter" "t" "$(psql "$DATABASE_URL" -tAc "delete from letters where id='$L1'" 2>&1 | grep -q 'cannot be changed' && echo t || echo f)"
eq "DB refuses truncating letters" "t" "$(psql "$DATABASE_URL" -tAc "truncate letters" 2>&1 | grep -q 'cannot be changed' && echo t || echo f)"
eq "issuing is audited" "t" "$(SQL "select count(*)>=4 from audit_logs where action='letter_issued'")"
echo "RESULT pass=$pass fail=$fail"
