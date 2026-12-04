#!/usr/bin/env bash
# Phase 4 API checks. Prints PASS/FAIL per assertion.
B=http://localhost:4000/api
H='Content-Type: application/json'
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
S=${VFE_TMP:-/tmp/vfe-tests}; mkdir -p "$S"
pass=0; fail=0
check() { # name expected_code actual_code [body_contains] [body]
  if [ "$2" = "$3" ] && { [ -z "$4" ] || echo "$BODY" | grep -q -- "$4"; }; then pass=$((pass+1)); echo "PASS $1"; else fail=$((fail+1)); echo "FAIL $1 (want $2 got $3) $BODY" | cut -c1-220; fi
}
# req <jar> <method> <path> [json] [extra header]
req() { local jar=$1 m=$2 p=$3 d=${4:-} x=${5:-}; local args=(-s -b "$jar" -c "$jar" -X "$m" "$B$p" -w '\n%{http_code}'); [ -n "$d" ] && args+=(-H "$H" -d "$d"); [ -n "$x" ] && args+=(-H "$x"); local out; out=$(curl "${args[@]}"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
login() { rm -f "$1"; curl -s -c "$1" -X POST $B/auth/login -H "$H" -d "{\"username\":\"$2\",\"password\":\"$3\"}" -o /dev/null; }
newuser() { # jar username role branchIdsJson
  req $ADM POST /users "{\"username\":\"$2\",\"fullName\":\"$2 user\",\"role\":\"$3\",\"password\":\"TempPass#2026a\",\"branchIds\":$4}"
  login "$1" "$2" 'TempPass#2026a'
  req "$1" POST /auth/change-password '{"currentPassword":"TempPass#2026a","newPassword":"UserPass#2026ab","confirmPassword":"UserPass#2026ab"}'
}

ADM=$S/adm.txt
login $ADM admin 'ChangeMe#12345'
req $ADM POST /auth/change-password '{"currentPassword":"ChangeMe#12345","newPassword":"AdminPass#2026","confirmPassword":"AdminPass#2026"}'
req $ADM GET /auth/me; BR1=$(echo "$BODY" | sed -E 's/.*"branches":\[\{"id":"([^"]+)".*/\1/')

# second branch via the branches resource
req $ADM POST /master/branches '{"code":"VZG","name":"Vizag Branch","manager":"R. Rao","phone":"9000000001","email":"vzg@example.com","address":"Main Rd","status":"active"}'; check "create branch" 201 "$CODE"
req $ADM GET "/master/branches?search=vzg"; BR2=$(echo "$BODY" | sed -E 's/.*"rows":\[\{"id":"([^"]+)".*/\1/'); check "branch list search" 200 "$CODE" '"total":1'
req $ADM POST /master/branches '{"code":"BAD","name":"X","email":"not-an-email","status":"active"}'; check "branch invalid email" 400 "$CODE" 'valid email'
req $ADM DELETE /master/branches/$BR2; check "branches cannot be deleted" 405 "$CODE"

# users
MGR=$S/mgr.txt; AGT=$S/agt.txt; AUD=$S/aud.txt
newuser $MGR mgr1 branch_manager "[\"$BR2\"]"
newuser $AGT agt1 collection_agent "[\"$BR1\"]"
newuser $AUD aud1 auditor "[\"$BR1\"]"

# ---- lines CRUD
req $ADM POST /master/lines '{"code":"L01","name":"Town Line","description":"","status":"active"}'; check "create line" 201 "$CODE"; LID=$(echo "$BODY" | sed -E 's/.*"id":"([^"]+)".*/\1/')
req $ADM POST /master/lines '{"code":"l01","name":"Dup","status":"active"}'; check "duplicate code (case-insensitive)" 409 "$CODE"
req $ADM POST /master/lines '{"code":"","name":"","status":"active"}'; check "required fields" 400 "$CODE" 'is required'
req $ADM POST /master/lines '{"code":"L02","name":"x","status":"hacked"}'; check "bad enum" 400 "$CODE"
for i in 03 04 05; do req $ADM POST /master/lines "{\"code\":\"L$i\",\"name\":\"Line $i\",\"status\":\"active\"}" ; done
req $ADM GET "/master/lines?pageSize=2&page=2&sort=code&dir=desc"; check "pagination" 200 "$CODE" '"pageSize":2'
req $ADM GET "/master/lines?search=Town"; check "search" 200 "$CODE" '"total":1'
req $ADM GET "/master/lines?search=%25"; check "wildcard search is literal" 200 "$CODE" '"total":0'
req $ADM GET "/master/lines?sort=code;DROP%20TABLE%20lines&dir=asc"; check "sort injection falls back safely" 200 "$CODE" '"rows"'
req $ADM GET "/master/lines?pageSize=1000"; check "pageSize cap" 400 "$CODE"
req $ADM GET /master/lines/$LID; check "get one" 200 "$CODE" 'Town Line'
req $ADM GET /master/lines/not-a-uuid; check "bad id" 404 "$CODE"
req $ADM PUT /master/lines/$LID '{"code":"L01","name":"Town Line 2","description":"edited","status":"inactive"}'; check "update" 204 "$CODE"
req $ADM GET "/master/lines?status=inactive"; check "status filter" 200 "$CODE" 'Town Line 2'
req $ADM GET /master/nothing; check "unknown resource" 404 "$CODE"

# ---- permissions
req $AGT POST /master/lines '{"code":"Z1","name":"z","status":"active"}'; check "agent cannot create" 403 "$CODE"
req $AGT GET /master/lines; check "agent cannot view master" 403 "$CODE"
req $AUD POST /master/lines '{"code":"Z1","name":"z","status":"active"}'; check "auditor cannot create" 403 "$CODE"
req $AUD GET /master/lines; check "auditor can view" 200 "$CODE"
req $AUD PUT /master/lines/$LID '{"code":"L01","name":"hack","status":"active"}'; check "auditor cannot edit" 403 "$CODE"
req $MGR POST /master/lines '{"code":"M1","name":"mgr line","status":"active"}'; check "manager can create" 201 "$CODE"; MLID=$(echo "$BODY" | sed -E 's/.*"id":"([^"]+)".*/\1/')
req $MGR DELETE /master/lines/$MLID; check "manager cannot delete" 403 "$CODE"
req $MGR POST /master/branches '{"code":"NEW","name":"n","status":"active"}'; check "manager cannot create branch" 403 "$CODE"
req $MGR GET /master/branches; check "manager sees only own branch" 200 "$CODE" '"total":1'
req $ADM DELETE /master/lines/$MLID; check "admin can delete" 204 "$CODE"
req $ADM GET /master/lines/$MLID; check "deleted is gone" 404 "$CODE"

# ---- branch scoping on book numbers
req $ADM GET /master/book-numbers; check "global role w/o branch header is told to pick a branch" 400 "$CODE" 'Select a branch'
req $ADM POST /master/book-numbers '{"code":"B1","description":"d","receiptFrom":"1","receiptTo":"100","status":"active"}' "X-Branch-Id: $BR1"; check "create book (branch 1)" 201 "$CODE"; BID=$(echo "$BODY" | sed -E 's/.*"id":"([^"]+)".*/\1/')
req $ADM POST /master/book-numbers '{"code":"B2","receiptFrom":"50","receiptTo":"10","status":"active"}' "X-Branch-Id: $BR1"; check "range validation" 400 "$CODE" 'greater than'
req $ADM POST /master/book-numbers '{"code":"B3","receiptFrom":"abc","receiptTo":"10","status":"active"}' "X-Branch-Id: $BR1"; check "number validation" 400 "$CODE" 'must be a number'
req $ADM POST /master/book-numbers '{"code":"b1","receiptFrom":"1","receiptTo":"5","status":"active"}' "X-Branch-Id: $BR1"; check "dup code same branch" 409 "$CODE"
req $ADM POST /master/book-numbers '{"code":"B1","receiptFrom":"1","receiptTo":"5","status":"active"}' "X-Branch-Id: $BR2"; check "same code allowed in other branch" 201 "$CODE"
req $ADM GET /master/book-numbers "" "X-Branch-Id: $BR2"; check "branch 2 sees only its own" 200 "$CODE" '"total":1'
req $ADM GET /master/book-numbers/$BID "" "X-Branch-Id: $BR2"; check "cross-branch read blocked" 404 "$CODE"
req $ADM PUT /master/book-numbers/$BID '{"code":"B1","receiptFrom":"1","receiptTo":"999","status":"active"}' "X-Branch-Id: $BR2"; check "cross-branch edit blocked" 404 "$CODE"
req $ADM DELETE /master/book-numbers/$BID "" "X-Branch-Id: $BR2"; check "cross-branch delete blocked" 404 "$CODE"
req $MGR GET /master/book-numbers "" "X-Branch-Id: $BR1"; check "unassigned-branch header rejected" 403 "$CODE"
req $MGR POST /master/book-numbers '{"code":"MB1","receiptFrom":"1","receiptTo":"5","status":"active"}'; check "single-branch user auto-scoped" 201 "$CODE"
req $ADM PUT /master/book-numbers/$BID '{"code":"B1","description":"","receiptFrom":"1","receiptTo":"500","status":"active"}' "X-Branch-Id: $BR1"; check "edit in own branch" 204 "$CODE"

# ---- CSV export safety
req $ADM POST /master/lines '{"code":"EVIL","name":"=HYPERLINK(\"http://x\")","status":"active"}'
curl -s -b $ADM "$B/master/lines/export?search=EVIL" -D $S/hdr.txt -o $S/out.csv
grep -qi "text/csv" $S/hdr.txt && grep -q "'=HYPERLINK" $S/out.csv && { pass=$((pass+1)); echo "PASS csv export neutralises formulas"; } || { fail=$((fail+1)); echo "FAIL csv export"; cat $S/out.csv; }
req $AGT GET /master/lines/export; check "agent cannot export" 403 "$CODE"

# ---- audit trail
echo "audit:"; psql "$DATABASE_URL" -tAc "select action||' '||entity, count(*) from audit_logs where entity like 'master:%' group by 1 order by 1"
echo "RESULT pass=$pass fail=$fail"
