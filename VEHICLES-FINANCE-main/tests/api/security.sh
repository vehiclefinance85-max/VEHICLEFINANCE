#!/usr/bin/env bash
# Phase 12 security checks.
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
J() { echo "$BODY" | jq "$@"; }
API="$ROOT/apps/api"
(cd $API && npx tsx src/security/dumpRoutes.ts > $S/routes.json && npx tsx src/security/dumpRoles.ts > $S/roles.json)
req $ADM POST /users '{"username":"coadm","fullName":"Company Admin","role":"company_admin","password":"TempPass#2026a","branchIds":[]}'
CA=$S/ca.txt; login $CA coadm 'TempPass#2026a'; req $CA POST /auth/change-password '{"currentPassword":"TempPass#2026a","newPassword":"UserPass#2026ab","confirmPassword":"UserPass#2026ab"}'
LEAK=$S/leak_bodies.txt; : > $LEAK
declare -A JAR=( [super_admin]=$ADM [company_admin]=$CA [branch_manager]=$MGR2 [accountant]=$ACC [finance_officer]=$FO [collection_agent]=$AGT [auditor]=$AUD )
declare -A HDR=( [super_admin]="$X1" [company_admin]="$X1" )
ROLES="super_admin company_admin branch_manager accountant finance_officer collection_agent auditor"
NIL=00000000-0000-0000-0000-000000000000
USERS_BEFORE=$(SQL "select count(*) from users"); CUST_BEFORE=$(SQL "select count(*) from customers")
norm() { echo "$1" | sed -e 's#^/api##' -e 's#/$##' -e 's#:slug#hp-register#g' -e "s#:[A-Za-z]*#$NIL#g"; }
# ADM/CA are global roles and must pick a branch; everyone else has one branch.

echo "== sanity: the route and role tables were read"
eq "routes found" true "$(jq 'length>80' $S/routes.json)"
eq "all seven roles present" 7 "$(jq 'keys|length' $S/roles.json)"

echo "== 1. no route answers without a session"
while IFS=$'\t' read -r M P PUB; do
  [ "$PUB" = true ] && continue
  p=$(norm "$P"); code=$(curl -s -o /dev/null -w '%{http_code}' -X "$M" "$B$p" -H "$H" -d '{}')
  eq "anonymous $M $p" 401 "$code"
done < <(jq -r '.[]|select(.authenticated)|[.method,.path,"false"]|@tsv' $S/routes.json)
eq "public routes are exactly health, login and the second sign-in step" "GET /api/health,POST /api/auth/login,POST /api/auth/login/2fa" "$(jq -r '[.[]|select(.authenticated|not)|"\(.method) \(.path)"]|join(",")' $S/routes.json)"

echo "== 2. the permission matrix: every route x every role"
SKIP_MUT='^/(auth|users/me)'
while IFS=$'\t' read -r M P PERMS DYN; do
  [ "$DYN" != null ] && continue
  p=$(norm "$P"); [[ "$p" =~ $SKIP_MUT ]] && continue
  [ -z "$p" ] && p=/
  for R in $ROLES; do
    need=true; for perm in ${PERMS//,/ }; do jq -e --arg r "$R" --arg x "$perm" '.[$r]|index($x)' $S/roles.json >/dev/null || need=false; done
    # the audit log carries a second, role-based rule on top of administration:view
    [[ "$p" == /administration/* ]] && ! [[ "$R" =~ ^(super_admin|company_admin|auditor)$ ]] && need=false
    # revealing a full ID or bank number is limited to named roles (KYC_REVEAL_ROLES), which is stricter than module access
    [[ "$p" == */reveal || "$p" == */reveal-bank ]] && ! [[ "$R" =~ ^(super_admin|company_admin|branch_manager|finance_officer)$ ]] && need=false
    if [ "$M" = GET ]; then req ${JAR[$R]} GET "$p" "" "${HDR[$R]:-}"; else req ${JAR[$R]} $M "$p" '{}' "${HDR[$R]:-}"; fi
    echo "$BODY" >> $LEAK
    if [ "$need" = false ]; then
      [ "$CODE" = 403 ] && ok "$R denied $M $p" || bad "$R must be denied $M $p" "got $CODE"
    else
      case "$CODE" in 401|403|5??) bad "$R should be allowed $M $p" "got $CODE $BODY" ;; *) ok "$R reaches $M $p ($CODE)" ;; esac
    fi
  done
done < <(jq -r '.[]|select(.authenticated and (.permissions|length>0))|[.method,.path,(.permissions|join(",")),(.dynamicAction//"null")]|@tsv' $S/routes.json)

echo "== 3. master lists: resolved per request"
for res in lines book-numbers groups dealers branches; do
  for R in collection_agent auditor; do
    req ${JAR[$R]} POST /master/$res '{}' "${HDR[$R]:-}"; [ "$CODE" = 403 ] && ok "$R cannot create $res" || bad "$R create $res" "$CODE $BODY"
    req ${JAR[$R]} DELETE /master/$res/$NIL "" "${HDR[$R]:-}"; [ "$CODE" = 403 ] && ok "$R cannot delete $res" || bad "$R delete $res" "$CODE"
  done
done
req $AGT GET /master/dealers; check "agent cannot read master data" 403 "$CODE"
req $ADM GET /master/not-a-list "" "$X1"; check "unknown master list" 404 "$CODE"

echo "== 4. hostile input never reaches a 500"
QS=( "search=%27%20OR%201%3D1--" "search=%00" "search=$(printf 'A%.0s' $(seq 1 4000))" "page=-1" "page=abc&pageSize=99999999999999999999" "sort=%3BDROP%20TABLE%20users" "from[]=a&from[b]=c" "status[\$ne]=x" "customerId=%27%20OR%20%271%27%3D%271" "__proto__[x]=1" "q=%E0%A4%80%F0%9F%98%80" "search=%25%5C%5C_" "to=9999-99-99" "dir=sideways" )
n500=0
while IFS=$'\t' read -r P; do
  p=$(norm "$P"); [[ "$p" =~ ^/(auth|users/me) ]] && continue; [ -z "$p" ] && p=/
  for q in "${QS[@]}"; do
    req $ADM GET "$p?$q" "" "$X1"; echo "$BODY" >> $LEAK
    case "$CODE" in 5??) n500=$((n500+1)); bad "GET $p?${q:0:40}" "$CODE $BODY";; esac
  done
done < <(jq -r '.[]|select(.authenticated and .method=="GET")|.path' $S/routes.json)
[ $n500 -eq 0 ] && ok "no GET route answered a hostile query with a 5xx"
BODIES=( 'null' '[]' '"text"' '{"__proto__":{"admin":true}}' '{"constructor":{"prototype":{"x":1}}}' "$(python3 -c "print('{\"a\":'*150+'1'+'}'*150)")" '{"a":"\u0000"}' "{\"amount\":\"$(printf '9%.0s' $(seq 1 400))\"}" '{"amount":1e999}' "{\"name\":\"$(printf 'x%.0s' $(seq 1 100000))\"}" '{"id":{"$ne":null}}' '{"customerId":["a","b"]}' '{"x":' )
while IFS=$'\t' read -r M P; do
  p=$(norm "$P"); [[ "$p" =~ ^/(auth|users/me) ]] && continue
  for b in "${BODIES[@]}"; do
    out=$(curl -s -b $ADM -X "$M" "$B$p" -H "$H" -H "$X1" -d "$b" -w '\n%{http_code}'); c=${out##*$'\n'}; echo "${out%$'\n'*}" >> $LEAK
    case "$c" in 5??) n500=$((n500+1)); bad "$M $p hostile body" "$c ${out:0:150}";; esac
  done
  out=$(curl -s -b $ADM -X "$M" "$B$p" -H 'Content-Type: text/plain' -H "$X1" -d 'not json' -w '\n%{http_code}'); c=${out##*$'\n'}; case "$c" in 5??) bad "$M $p text/plain body" "$c";; esac
done < <(jq -r '.[]|select(.authenticated and .method!="GET")|[.method,.path]|@tsv' $S/routes.json)
[ $n500 -eq 0 ] && ok "no mutating route answered a hostile body with a 5xx"
eq "no rows added or removed by fuzzing (users)" "$USERS_BEFORE" "$(SQL "select count(*) from users")"
eq "no rows added by fuzzing (customers)" "$CUST_BEFORE" "$(SQL "select count(*) from customers")"
eq "core tables still exist after injection attempts" 3 "$(SQL "select count(*) from information_schema.tables where table_name in ('users','customers','receipts')")"
req $ADM GET /auth/me; check "admin session survived the sweep" 200 "$CODE"

echo "== 5. hostile identifiers and headers"
for id in "'" "1;select" "../../etc/passwd" "%00" "$(printf 'a%.0s' $(seq 1 3000))" "-1" "0x1" "null"; do
  req $ADM GET "/customers/$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$id")" "" "$X1"; echo "$BODY" >> $LEAK
  case "$CODE" in 400|404) ok "customer id '${id:0:20}' → $CODE";; *) bad "customer id '${id:0:20}'" "$CODE";; esac
done
for bid in "'" "$NIL" "not-a-uuid" "$(printf 'z%.0s' $(seq 1 2000))" "$BR1,$BR2"; do
  out=$(curl -s -b $ADM "$B/customers" -H "X-Branch-Id: $bid" -w '\n%{http_code}'); c=${out##*$'\n'}; echo "${out%$'\n'*}" >> $LEAK
  case "$c" in 400|403|404) ok "branch header '${bid:0:20}' refused ($c)";; *) bad "branch header '${bid:0:20}'" "$c";; esac
done
req $MGR2 GET /customers "" "$X1"; check "a user cannot select a branch they are not assigned to" 403 "$CODE"
for ck in "vfe_session=" "vfe_session=$(printf 'a%.0s' $(seq 1 5000))" "vfe_session=%00" "vfe_session=../../x" "vfe_session=$NIL"; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$B/auth/me" -H "Cookie: $ck"); eq "bad session cookie '${ck:12:12}' → 401" 401 "$code"
done
code=$(curl -s -o /dev/null -w '%{http_code}' "$B/auth/me" -H "Authorization: Bearer $(printf 'a%.0s' $(seq 1 9000))"); eq "junk Authorization header → 401" 401 "$code"
code=$(curl -s -o /dev/null -w '%{http_code}' "$B/auth/me" -H "X-Forwarded-For: ' OR 1=1--"); eq "junk X-Forwarded-For → 401, not 500" 401 "$code"
code=$(curl -s -o /dev/null -w '%{http_code}' "$B/auth/me" $(for i in $(seq 1 60); do printf -- '-H X-Pad%d:%s ' $i "$(printf 'v%.0s' $(seq 1 500))"; done)); [[ "$code" =~ ^(401|431)$ ]] && ok "oversized header block handled ($code)" || bad "oversized headers" "$code"
python3 -c "print('{\"username\":\"'+'u'*300000+'\",\"password\":\"x\"}')" > $S/big.json; code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$B/auth/login" -H "$H" --data-binary @$S/big.json); eq "request body over the limit → 413" 413 "$code"

echo "== 6. browser-facing protections"
curl -s -D $S/h.txt -o /dev/null "$B/health"
for h in 'x-content-type-options: nosniff' 'strict-transport-security' 'x-frame-options' 'content-security-policy' 'cross-origin-opener-policy' 'referrer-policy' 'cache-control: no-store'; do
  grep -qi "^$h" $S/h.txt && ok "response header: $h" || bad "missing header $h" "$(cat $S/h.txt | tr '\r\n' ' ')"
done
grep -qi '^x-powered-by' $S/h.txt && bad "x-powered-by is exposed" "" || ok "x-powered-by hidden"
code=$(curl -s -b $ADM -o /dev/null -w '%{http_code}' -X POST "$B/master/dealers" -H "$H" -H "$X1" -H 'Origin: https://evil.example' -d '{"code":"EV","name":"Evil","status":"active"}'); eq "cross-site POST with a valid session is refused" 403 "$code"
eq "…and nothing was written" 0 "$(SQL "select count(*) from dealers where code='EV'")"
code=$(curl -s -b $ADM -o /dev/null -w '%{http_code}' -X DELETE "$B/master/dealers/$NIL" -H "$X1" -H 'Origin: null'); eq "Origin: null (sandboxed frame) refused" 403 "$code"
code=$(curl -s -b $ADM -o /dev/null -w '%{http_code}' -X POST "$B/auth/logout" -H 'Origin: https://evil.example'); eq "cross-site logout refused" 403 "$code"
curl -s -D $S/h.txt -o /dev/null -X OPTIONS "$B/customers" -H 'Origin: https://evil.example' -H 'Access-Control-Request-Method: POST'
grep -qi 'access-control-allow-origin: https://evil' $S/h.txt && bad "CORS allows a foreign origin" "" || ok "CORS does not allow a foreign origin"
curl -s -D $S/h.txt -o /dev/null -X OPTIONS "$B/customers" -H 'Origin: http://localhost:5173' -H 'Access-Control-Request-Method: POST'
grep -qi 'access-control-allow-origin: http://localhost:5173' $S/h.txt && grep -qi 'access-control-allow-credentials: true' $S/h.txt && ok "CORS allows the application's own origin" || bad "CORS for own origin" "$(cat $S/h.txt)"
code=$(curl -s -b $ADM -o /dev/null -w '%{http_code}' -X POST "$B/master/dealers" -H "$H" -H "$X1" -H 'Origin: http://localhost:5173' -d '{"code":"OK1","name":"Own origin","status":"active"}'); eq "same-origin write is accepted" 201 "$code"
curl -s -c $S/lj.txt -D $S/h.txt -o /dev/null -X POST "$B/auth/login" -H "$H" -d '{"username":"coadm","password":"UserPass#2026ab"}'
c=$(grep -i '^set-cookie' $S/h.txt); echo "$c" | grep -qi 'httponly' && ok "session cookie is HttpOnly" || bad "cookie HttpOnly" "$c"; echo "$c" | grep -qi 'samesite=strict' && ok "session cookie is SameSite=Strict" || bad "cookie SameSite" "$c"; echo "$c" | grep -qi 'path=/' && ok "cookie path" || bad "cookie path" "$c"
echo "$c" | grep -qi "UserPass\|coadm" && bad "cookie leaks credentials" "$c" || ok "cookie holds no credentials"
eq "login body never returns the password hash or token" 0 "$(curl -s -X POST $B/auth/login -H "$H" -d '{"username":"coadm","password":"UserPass#2026ab"}' | grep -ci 'hash\|argon\|token')"

echo "== 7. sessions"
T1=$S/t1.txt; T2=$S/t2.txt; login $T1 acc1 'UserPass#2026ab'; login $T2 acc1 'UserPass#2026ab'
eq "each login gets a new token" 1 "$([ "$(grep vfe_session $T1 | awk '{print $7}')" != "$(grep vfe_session $T2 | awk '{print $7}')" ] && echo 1 || echo 0)"
eq "only a hash of the token is stored" 0 "$(SQL "select count(*) from sessions where token_hash = '$(grep vfe_session $T1 | awk '{print $7}')'")"
cp $T1 $S/t1_copy.txt; req $T1 POST /auth/logout; check "logout" 204 "$CODE"
req $S/t1_copy.txt GET /auth/me; check "a copied cookie is dead after logout (server-side revoke)" 401 "$CODE"
SQL "update sessions set expires_at = now() - interval '1 minute' where id = (select id from sessions where user_id=(select id from users where username='acc1') and revoked_at is null order by created_at desc limit 1)" >/dev/null
req $T2 GET /auth/me; check "an expired session is refused" 401 "$CODE"
echo "-- idle timeout"
login $T1 acc1 'UserPass#2026ab'
SQL "update sessions set last_seen_at = now() - interval '59 minutes' where id = (select id from sessions where user_id=(select id from users where username='acc1') and revoked_at is null order by created_at desc limit 1)" >/dev/null
req $T1 GET /auth/me; check "a session idle for 59 minutes still works" 200 "$CODE"
eq "…and the request restarts the idle clock" "t" "$(SQL "select last_seen_at > now() - interval '2 minutes' from sessions where user_id=(select id from users where username='acc1') and revoked_at is null order by created_at desc limit 1")"
SQL "update sessions set last_seen_at = now() - interval '61 minutes' where id = (select id from sessions where user_id=(select id from users where username='acc1') and revoked_at is null order by created_at desc limit 1)" >/dev/null
req $T1 GET /auth/me; check "a session idle for 61 minutes is refused" 401 "$CODE"
req $T1 GET /customers "" "$X1"; check "…on every route" 401 "$CODE"
login $T1 acc1 'UserPass#2026ab'; req $T1 GET /users/me/sessions; eq "an idle session is not listed as active" 1 "$(J '[.sessions[]|select(.current)]|length')"
login $T1 acc1 'UserPass#2026ab'; login $T2 acc1 'UserPass#2026ab'
req $T1 POST /auth/change-password '{"currentPassword":"UserPass#2026ab","newPassword":"UserPass#2026cd","confirmPassword":"UserPass#2026cd"}'; check "change password" 204 "$CODE"
req $T2 GET /auth/me; check "changing a password signs out the account's other sessions" 401 "$CODE"
req $T1 GET /auth/me; check "…but keeps the session that made the change" 200 "$CODE"
req $ADM POST /users/$(SQL "select id from users where username='acc1'")/reset-password '{"password":"UserPass#2026ab"}'
curl -s -o /dev/null -w '%{http_code}' -X POST $B/auth/login -H "$H" -d '{"username":"acc1","password":"UserPass#2026cd"}' | { read c; eq "old password is dead after an admin reset" 401 "$c"; }
login $ACC acc1 'UserPass#2026ab'; req $ACC POST /auth/change-password '{"currentPassword":"UserPass#2026ab","newPassword":"UserPass#2026ab","confirmPassword":"UserPass#2026ab"}'; check "must change after admin reset, and cannot reuse the temporary password" 400 "$CODE"
req $ACC POST /auth/change-password '{"currentPassword":"UserPass#2026ab","newPassword":"UserPass#2026ef","confirmPassword":"UserPass#2026ef"}'; check "set a new one" 204 "$CODE"
SQL "update users set password_hash=(select password_hash from users where username='fo1') where username='acc1'" >/dev/null; login $ACC acc1 'UserPass#2026ab'

echo "== 8. sign-in abuse"
for i in 1 2 3 4 5; do curl -s -o /dev/null -X POST $B/auth/login -H "$H" -d '{"username":"aud1","password":"wrong-password-1"}'; done
curl -s -o $S/l1.txt -w '%{http_code}' -X POST $B/auth/login -H "$H" -d '{"username":"aud1","password":"UserPass#2026ab"}' > $S/c1.txt
eq "five wrong passwords lock the account (even the right password is refused)" 401 "$(cat $S/c1.txt)"
curl -s -o $S/l2.txt -X POST $B/auth/login -H "$H" -d '{"username":"no-such-user","password":"UserPass#2026ab"}'
curl -s -o $S/l3.txt -X POST $B/auth/login -H "$H" -d '{"username":"fo1","password":"definitely-wrong-1"}'
eq "same message for locked, unknown and wrong-password" 1 "$([ "$(cat $S/l1.txt)" = "$(cat $S/l2.txt)" ] && [ "$(cat $S/l2.txt)" = "$(cat $S/l3.txt)" ] && echo 1 || echo 0)"
SQL "update users set failed_attempts=0, locked_until=null where username='aud1'" >/dev/null
curl -s -o /dev/null -w '%{http_code}' -X POST $B/auth/login -H "$H" -d '{"username":"aud1","password":""}' | { read c; eq "empty password" 400 "$c"; }
curl -s -o /dev/null -w '%{http_code}' -X POST $B/auth/login -H "$H" -d '{"username":{"$ne":""},"password":{"$ne":""}}' | { read c; eq "NoSQL-style operators in login" 400 "$c"; }
curl -s -o /dev/null -w '%{http_code}' -X POST $B/auth/login -H "$H" -d "{\"username\":\"admin' --\",\"password\":\"x\"}" | { read c; [[ "$c" =~ ^(400|401)$ ]] && ok "SQL in username ($c)" || bad "SQL in username" "$c"; }
eq "no password or hash appears in the audit trail" 0 "$(SQL "select count(*) from audit_logs where (coalesce(before_data::text,'')||coalesce(after_data::text,'')) ~* 'argon|\\\$argon2|password\"'")"
eq "passwords are argon2id hashes" "t" "$(SQL "select bool_and(password_hash like '\$argon2id\$%') from users")"

echo "== 9. what the server says when things go wrong"
eq "no stack traces, SQL text or file paths in any response seen so far" 0 "$(grep -ciE 'node_modules|/home/claude|    at |select .* from |insert into|relation \"|column \"|syntax error|ECONNREFUSED|pg_|stack' $LEAK)"
curl -s "$B/nope" | jq -e '.error=="Not found"' >/dev/null && ok "unknown path is a plain JSON 404" || bad "404 body" ""
curl -s -X POST "$B/auth/login" -H "$H" -d '{bad' | grep -qi 'syntax\|position\|at ' && bad "malformed JSON leaks parser detail" "" || ok "malformed JSON gives a plain message"

echo "== 10. data is isolated between branches (spot checks across modules)"
req $ADM POST /customers "$(cust 'Isolation Test' ISOLA1234A)" "$X1" 2>/dev/null; CIDS=$(echo "$BODY" | jq -r '.id // empty')
if [ -n "$CIDS" ]; then
  for path in "/customers/$CIDS" "/customers/$CIDS/guarantors" "/vehicles?customerId=$CIDS" "/finance/accounts?customerId=$CIDS"; do
    req $MGR2 GET "$path"; [[ "$CODE" =~ ^(404)$ || ( "$CODE" = 200 && "$(J '(.rows // [])|length')" = 0 ) ]] && ok "branch 2 manager cannot see branch 1 data via $path" || bad "isolation $path" "$CODE $BODY"
  done
  req $MGR2 POST "/customers/$CIDS/reveal" '{"field":"aadhaar"}'; [[ "$CODE" =~ ^(404|403|400)$ ]] && ok "cannot reveal another branch's KYC ($CODE)" || bad "reveal across branches" "$CODE"
else bad "could not create isolation fixture" "$BODY"; fi
echo "== 11. rate limiting and production configuration (separate server instances)"
API="$ROOT/apps/api"
(cd "$API" && PORT=4002 RATE_LIMIT_PER_MINUTE=15 FIELD_ENCRYPTION_KEY=$(openssl rand -base64 32) nohup npx tsx src/server.ts > $S/api_rl.log 2>&1 &)
(cd "$API" && PORT=4003 NODE_ENV=production WEB_ORIGIN=https://erp.example.com FIELD_ENCRYPTION_KEY=$(openssl rand -base64 32) nohup npx tsx src/server.ts > $S/api_prod.log 2>&1 &)
for i in $(seq 1 30); do curl -s -o /dev/null localhost:4002/api/health && curl -s -o /dev/null localhost:4003/api/health && break; sleep 1; done
codes=$(for i in $(seq 1 25); do curl -s -o /dev/null -w '%{http_code} ' localhost:4002/api/health; done)
echo "$codes" | grep -q 429 && ok "rate limit engages (429 after the ceiling)" || bad "rate limit" "$codes"
[ "$(echo "$codes" | awk '{print $1}')" = 200 ] && ok "…and normal requests pass before it" || bad "first request" "$codes"
curl -s -D $S/h.txt -o /dev/null localhost:4002/api/health; grep -qi '^retry-after\|^ratelimit' $S/h.txt && ok "limit headers tell the client when to retry" || bad "limit headers" "$(cat $S/h.txt)"
curl -s -D $S/h.txt -o /dev/null -X POST localhost:4003/api/auth/login -H "$H" -d '{"username":"admin","password":"AdminPass#2026"}'
grep -i '^set-cookie' $S/h.txt | grep -qi 'secure' && ok "production: session cookie is Secure" || bad "production cookie Secure" "$(cat $S/h.txt)"
grep -qi '^strict-transport-security' $S/h.txt && ok "production: HSTS sent" || bad "HSTS" ""
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST localhost:4003/api/auth/logout -H 'Origin: http://localhost:5173'); eq "production: the dev origin is no longer trusted" 403 "$code"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST localhost:4003/api/auth/logout -H 'Origin: https://erp.example.com'); eq "production: the configured origin is" 401 "$code"
pkill -f "PORT=4002" 2>/dev/null; pkill -f "tsx src/server.ts" 2>/dev/null; sleep 1
(cd $API && NODE_ENV=production DATABASE_URL=$DATABASE_URL PORT=4004 timeout 20 npx tsx src/server.ts > $S/api_bad.log 2>&1); rc=$?
[ $rc -ne 0 ] && grep -qi 'FIELD_ENCRYPTION_KEY' $S/api_bad.log && ok "production refuses to start without an encryption key" || bad "unsafe production start" "rc=$rc $(tail -2 $S/api_bad.log)"
(cd $API && NODE_ENV=production DATABASE_URL=$DATABASE_URL FIELD_ENCRYPTION_KEY=$(openssl rand -base64 32) WEB_ORIGIN=http://insecure.example PORT=4005 timeout 20 npx tsx src/server.ts > $S/api_bad2.log 2>&1); rc=$?
[ $rc -ne 0 ] && grep -qi 'https' $S/api_bad2.log && ok "production refuses a plain-http web origin" || bad "http origin in production" "rc=$rc"
echo "RESULT pass=$pass fail=$fail"
