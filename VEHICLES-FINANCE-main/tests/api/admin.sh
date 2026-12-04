#!/usr/bin/env bash
# Phase 11 API checks (administration and settings).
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

J() { echo "$BODY" | jq "$@"; }
FOID=$(SQL "select id from users where username='fo1'"); AGID=$(SQL "select id from users where username='agt1'"); ADMID=$(SQL "select id from users where username='admin'"); ACCID=$(SQL "select id from users where username='acc1'"); MGRID=$(SQL "select id from users where username='mgr2'")
patch() { req $1 PATCH /users/$2 "$3"; }
body() { jq -nc --arg n "$1" --arg r "$2" --argjson b "$3" '{fullName:$n,email:"",role:$r,branchIds:$b}'; }

echo "== user list"
req $ADM GET /users; check "admin lists users" 200 "$CODE" '"fullName"'
eq "fields are camelCase and typed" "true" "$(J '[.users[]|has("isActive","lockedUntil","branches","activeSessions","mustChangePassword")]|all')"
eq "fo1 has its branch" "$BR1" "$(J -r '.users[]|select(.username=="fo1")|.branches[0].id')"
eq "no password hash exposed" 0 "$(echo "$BODY" | grep -ci 'hash\|argon')"
req $MGR2 GET /users; check "branch manager can view" 200 "$CODE"; eq "…only users of their branch" 1 "$(J '.users|length')"; eq "…which is themselves" mgr2 "$(J -r '.users[0].username')"
req $FO GET /users; check "finance officer blocked" 403 "$CODE"
req $AGT GET /users; check "agent blocked" 403 "$CODE"
req $ACC GET /users; check "accountant blocked" 403 "$CODE"
req $AUD GET /users; check "auditor can view" 200 "$CODE"

echo "== edit user"
patch $ADM $FOID "$(body 'Fiona Officer' finance_officer "[\"$BR1\"]")"; check "admin edits name" 200 "$CODE"
eq "name saved" "Fiona Officer" "$(SQL "select full_name from users where id='$FOID'")"
eq "same access: not signed out" false "$(J .signedOut)"
req $FO GET /auth/me; check "session survives a name change" 200 "$CODE"
eq "audit: before/after recorded" "t" "$(SQL "select (before_data->>'fullName'='fo1 user' and after_data->>'fullName'='Fiona Officer') from audit_logs where action='user_updated' and entity_id='$FOID' order by id desc limit 1")"
patch $ACC $FOID "$(body X finance_officer "[\"$BR1\"]")"; check "accountant cannot edit" 403 "$CODE"
patch $MGR2 $FOID "$(body X finance_officer "[\"$BR1\"]")"; check "branch manager cannot edit" 403 "$CODE"
patch $ADM $FOID "$(body '' finance_officer "[\"$BR1\"]")"; check "name required" 400 "$CODE" '"fullName"'
patch $ADM $FOID "$(body 'Fiona Officer' god_mode "[\"$BR1\"]")"; check "unknown role" 400 "$CODE" '"role"'
patch $ADM $FOID "$(body 'Fiona Officer' finance_officer '[]')"; check "branch required for branch roles" 400 "$CODE" 'at least one branch'
patch $ADM $FOID "$(body 'Fiona Officer' finance_officer '["00000000-0000-0000-0000-000000000000"]')"; check "unknown branch refused" 403 "$CODE"
patch $ADM not-a-uuid "$(body 'Nobody Here' finance_officer "[\"$BR1\"]")"; check "bad id" 404 "$CODE"
patch $ADM 00000000-0000-0000-0000-000000000000 "$(body 'Nobody Here' finance_officer "[\"$BR1\"]")"; check "missing user" 404 "$CODE"
patch $ADM $ADMID "$(body 'System Administrator' company_admin "[]")"; check "cannot change own role" 400 "$CODE" 'own role'
patch $ADM $FOID "$(body 'Fiona Officer' finance_officer "[\"$BR1\",\"$BR2\"]")"; check "add a second branch" 200 "$CODE"; eq "signed out on access change" true "$(J .signedOut)"
req $FO GET /auth/me; check "old session revoked at once" 401 "$CODE"
eq "two branches" 2 "$(SQL "select count(*) from user_branches where user_id='$FOID'")"
login $FO fo1 'UserPass#2026ab'; req $FO GET /auth/me; eq "fresh login sees both branches" 2 "$(J '.user.branches|length')"
patch $ADM $FOID "$(body 'Fiona Officer' accountant "[\"$BR1\"]")"; check "role change" 200 "$CODE"
login $FO fo1 'UserPass#2026ab'; req $FO GET /reports/catalog; check "new role takes effect (accountant has reports)" 200 "$CODE"; req $FO GET /accounting/accounts; check "…and accounting" 200 "$CODE"
patch $ADM $FOID "$(body 'Fiona Officer' finance_officer "[\"$BR1\"]")"
login $FO fo1 'UserPass#2026ab'

echo "== administrators are protected"
req $ADM POST /users '{"username":"coadm","fullName":"Company Admin","role":"company_admin","password":"TempPass#2026a","branchIds":[]}'; check "super admin creates company admin" 201 "$CODE"
CA=$S/ca.txt; login $CA coadm 'TempPass#2026a'; req $CA POST /auth/change-password '{"currentPassword":"TempPass#2026a","newPassword":"UserPass#2026ab","confirmPassword":"UserPass#2026ab"}'
patch $CA $ADMID "$(body 'System Administrator' super_admin '[]')"; check "company admin cannot edit the super admin" 403 "$CODE"
patch $CA $FOID "$(body 'Fiona Officer' company_admin '[]')"; check "company admin cannot grant an admin role" 403 "$CODE"
patch $CA $FOID "$(body 'Fiona Officer' super_admin '[]')"; check "…nor super admin" 403 "$CODE"
req $CA POST /users/$ADMID/reset-password '{"password":"Hacked#Pass2026"}'; check "cannot reset the super admin's password" 403 "$CODE"
req $CA POST /users/$ADMID/deactivate; check "cannot deactivate the super admin" 403 "$CODE"
CAID=$(SQL "select id from users where username='coadm'")
patch $CA $CAID "$(body 'Company Admin' company_admin '[]')"; check "company admin cannot edit a peer admin" 403 "$CODE"
patch $CA $FOID "$(body 'Fiona Officer' branch_manager "[\"$BR1\"]")"; check "company admin can manage ordinary users" 200 "$CODE"
patch $ADM $FOID "$(body 'Fiona Officer' finance_officer "[\"$BR1\"]")"
login $FO fo1 'UserPass#2026ab'

echo "== reset password, unlock"
req $FO GET /auth/me; check "fo1 signed in" 200 "$CODE"
req $ADM POST /users/$FOID/reset-password '{"password":"weak"}'; check "weak password refused" 400 "$CODE" '"password"'
req $ADM POST /users/$FOID/reset-password '{"password":"NewTemp#Pass2026"}'; check "reset" 204 "$CODE"
req $FO GET /auth/me; check "their sessions were revoked" 401 "$CODE"
curl -s -o /dev/null -w '%{http_code}' -X POST $B/auth/login -H "$H" -d '{"username":"fo1","password":"UserPass#2026ab"}' | { read c; eq "old password stops working" 401 "$c"; }
login $FO fo1 'NewTemp#Pass2026'; req $FO GET /customers "" "$X1"; check "new password works but must be changed first" 403 "$CODE" 'change your password'
req $FO POST /auth/change-password '{"currentPassword":"NewTemp#Pass2026","newPassword":"UserPass#2026ab","confirmPassword":"UserPass#2026ab"}'; check "user sets their own" 204 "$CODE"
eq "audit: reset recorded, password never stored in it" "0" "$(SQL "select count(*) from audit_logs where (before_data::text || after_data::text) ilike '%NewTemp%'")"
eq "reset audited" 1 "$(SQL "select count(*) from audit_logs where action='user_password_reset' and entity_id='$FOID'")"
req $ADM POST /users/$ADMID/reset-password '{"password":"Another#Pass2026"}'; check "cannot reset own password here" 400 "$CODE"
req $ACC POST /users/$FOID/reset-password '{"password":"Another#Pass2026"}'; check "accountant cannot reset" 403 "$CODE"
SQL "update users set failed_attempts=5, locked_until=now()+interval '30 minutes' where id='$AGID'" >/dev/null
req $ADM GET /users; eq "list shows the lock" true "$(J '[.users[]|select(.username=="agt1")|.lockedUntil!=null]|first')"
curl -s -o /dev/null -w '%{http_code}' -X POST $B/auth/login -H "$H" -d '{"username":"agt1","password":"UserPass#2026ab"}' | { read c; [ "$c" != 200 ] && ok "locked account cannot sign in" || bad "locked account signed in" "$c"; }
req $ADM POST /users/$AGID/unlock; check "unlock" 204 "$CODE"
login $AGT agt1 'UserPass#2026ab'; req $AGT GET /auth/me; check "agent signs in after unlock" 200 "$CODE"

echo "== deactivate and reactivate"
req $ADM POST /users/$AGID/deactivate; check "deactivate" 204 "$CODE"
req $AGT GET /auth/me; check "session ended" 401 "$CODE"
req $ADM POST /users/$AGID/deactivate; check "already inactive" 409 "$CODE"
curl -s -o /dev/null -w '%{http_code}' -X POST $B/auth/login -H "$H" -d '{"username":"agt1","password":"UserPass#2026ab"}' | { read c; eq "inactive user cannot sign in" 401 "$c"; }
req $ADM POST /users/$AGID/reactivate; check "reactivate" 204 "$CODE"; req $ADM POST /users/$AGID/reactivate; check "already active" 409 "$CODE"
login $AGT agt1 'UserPass#2026ab'; req $AGT GET /auth/me; check "back in" 200 "$CODE"
req $ADM POST /users/$ADMID/deactivate; check "cannot deactivate yourself" 400 "$CODE"
eq "audited: deactivated, reactivated, unlocked" 3 "$(SQL "select count(distinct action) from audit_logs where action in ('user_deactivated','user_reactivated','user_unlocked')")"

echo "== my sessions"
S2=$S/s2.txt; login $S2 acc1 'UserPass#2026ab'
req $ACC GET /users/me/sessions; check "list my sessions" 200 "$CODE"; eq "two sessions" 2 "$(J '.sessions|length')"; eq "current one is marked" 1 "$(J '[.sessions[]|select(.current)]|length')"
OTHER=$(J -r '[.sessions[]|select(.current|not)][0].id'); CUR=$(J -r '[.sessions[]|select(.current)][0].id')
req $ACC POST /users/me/sessions/$CUR/revoke; check "cannot revoke the current one here" 400 "$CODE" 'Sign out'
req $ACC POST /users/me/sessions/$OTHER/revoke; check "revoke the other" 204 "$CODE"
req $S2 GET /auth/me 2>/dev/null; req $S2 GET /auth/me; check "other session is dead" 401 "$CODE"
req $FO POST /users/me/sessions/$CUR/revoke; check "cannot revoke someone else's session" 404 "$CODE"
login $S2 acc1 'UserPass#2026ab'; req $ACC POST /users/me/sessions/revoke-others; check "sign out other sessions" 204 "$CODE"
req $ACC GET /auth/me; check "this one stays" 200 "$CODE"; req $S2 GET /auth/me; check "others gone" 401 "$CODE"
login $S2 acc1 'UserPass#2026ab'
req $ADM POST /users/$ACCID/sessions/revoke; check "admin revokes all of a user's sessions" 204 "$CODE"; req $S2 GET /auth/me; check "…they are signed out" 401 "$CODE"
req $FO POST /users/$ACCID/sessions/revoke; check "non-admin cannot" 403 "$CODE"
login $ACC acc1 'UserPass#2026ab'

echo "== audit log"
req $ADM GET /administration/audit; check "admin reads the audit log" 200 "$CODE" '"action"'; TOTAL=$(J .total)
eq "newest first" "true" "$(J '[.rows[].at]|. == (.|sort|reverse)')"
req $ADM GET "/administration/audit?action=user_updated"; eq "filter by action" "true" "$(J '[.rows[].action]|all(.=="user_updated")')"; eq "…has rows" "true" "$(J '.total>0')"
req $ADM GET "/administration/audit?entity=user&action=login"; eq "entity + action" "true" "$(J '[.rows[]|.entity=="user" and .action=="login"]|all')"
req $ADM GET "/administration/audit?userId=$ADMID"; eq "by user" "true" "$(J '[.rows[].userId]|all(.=="'$ADMID'")')"
req $ADM GET "/administration/audit?search=$FOID"; eq "search by record id" "true" "$(J '[.rows[].entityId]|all(.=="'$FOID'")')"; eq "…finds some" "true" "$(J '.total>0')"
req $ADM GET "/administration/audit?search=%25"; eq "search treats % literally" 0 "$(J '.total')"
req $ADM GET "/administration/audit?from=$(day 1)"; eq "future start: nothing" 0 "$(J .total)"
req $ADM GET "/administration/audit?from=$(day 0)&to=$(day 0)"; eq "today covers everything so far" "$TOTAL" "$(J .total)"
req $ADM GET "/administration/audit?from=$(day 3)&to=$(day 0)"; check "from after to" 400 "$CODE"
req $ADM GET "/administration/audit?from=2026-02-31"; check "bad date" 400 "$CODE"
req $ADM GET "/administration/audit?sort=action&dir=asc&pageSize=5"; eq "sort by action" "true" "$(J '[.rows[].action]|. == (.|sort)')"; eq "page size" 5 "$(J '.rows|length')"
req $ADM GET "/administration/audit?sort=id;drop"; check "sort is whitelisted" 400 "$CODE"
req $ADM GET "/administration/audit?pageSize=500"; check "page size cap" 400 "$CODE"
req $ADM GET "/administration/audit?userId=nope"; check "bad user id" 400 "$CODE"
req $ADM GET /administration/audit/facets; check "facets" 200 "$CODE" 'user_updated'
req $AUD GET /administration/audit; check "auditor can read" 200 "$CODE"; eq "…a subset of what the admin sees" true "$(J ".total <= $TOTAL")"
req $AUD GET /administration/audit/facets; check "auditor facets" 200 "$CODE"
for U in MGR2 FO AGT ACC; do req ${!U} GET /administration/audit; check "$U cannot read the audit log" 403 "$CODE"; done
curl -s -o /dev/null -w '%{http_code}' $B/administration/audit | { read c; eq "unauthenticated" 401 "$c"; }
SQL "insert into audit_logs (user_id, action, entity, entity_id, after_data) values (null,'probe','probe','=cmd|calc','{\"password\":\"plain-secret\",\"nested\":{\"token\":\"abc\",\"ok\":1},\"pan\":\"ABCDE1234F\"}')" >/dev/null
req $ADM GET "/administration/audit?action=probe"; eq "secrets redacted" "[hidden]" "$(J -r '.rows[0].after.password')"; eq "nested secrets redacted" "[hidden]" "$(J -r '.rows[0].after.nested.token')"; eq "ordinary values kept" 1 "$(J '.rows[0].after.nested.ok')"; absent "plain secrets never leave the server" 'plain-secret'
curl -s -b $ADM -D $S/hdr.txt -o $S/audit.csv "$B/administration/audit?format=csv&action=probe"
grep -qi 'attachment; filename="audit-log-' $S/hdr.txt && ok "csv download" || bad "csv download" "$(cat $S/hdr.txt)"
grep -q "\"'=cmd|calc\"" $S/audit.csv && ok "csv formula neutralised" || bad "csv formula" "$(cat $S/audit.csv)"
grep -q 'plain-secret' $S/audit.csv && bad "csv leaks secret" "" || ok "csv redacted too"
eq "csv export is itself audited" 1 "$(SQL "select count(*) from audit_logs where action='export' and entity='audit_log'")"
curl -s -b $MGR2 -o /dev/null -w '%{http_code}' "$B/administration/audit?format=csv" | { read c; eq "manager cannot export" 403 "$c"; }
eq "DB: audit entries cannot be edited" 1 "$(psql "$DATABASE_URL" -tAc "update audit_logs set action='x' where action='probe'" 2>&1 | grep -c 'append-only\|cannot\|not allowed\|immutable')"
eq "DB: audit entries cannot be deleted" 1 "$(psql "$DATABASE_URL" -tAc "delete from audit_logs where action='probe'" 2>&1 | grep -c 'append-only\|cannot\|not allowed\|immutable')"

echo "== company settings"
req $AGT GET /settings/company; check "every user can read the company profile" 200 "$CODE"; eq "blank by default" "" "$(J -r .company.companyName)"
curl -s -o /dev/null -w '%{http_code}' $B/settings/company | { read c; eq "…but not anonymously" 401 "$c"; }
CO='{"companyName":"Sri Lakshmi Finance","address":"Door 4-5, Main Road, Narava","phone":"0891-2345678","email":"office@srilakshmi.example","receiptFooter":"Subject to Visakhapatnam jurisdiction"}'
req $ADM PUT /settings/company "$CO"; check "admin saves" 200 "$CODE" 'Sri Lakshmi Finance'
req $AGT GET /settings/company; eq "everyone sees it" "Sri Lakshmi Finance" "$(J -r .company.companyName)"
for U in MGR2 ACC FO AGT AUD; do req ${!U} PUT /settings/company "$CO"; check "$U cannot change settings" 403 "$CODE"; done
req $CA PUT /settings/company "$(echo "$CO" | jq '.phone="0891-1111111"')"; check "company admin can" 200 "$CODE"
req $ADM PUT /settings/company "$(echo "$CO" | jq '.email="not-an-email"')"; check "bad email" 400 "$CODE" '"email"'
req $ADM PUT /settings/company "$(echo "$CO" | jq --arg n "$(printf 'x%.0s' $(seq 1 101))" '.companyName=$n')"; check "name too long" 400 "$CODE" '"companyName"'
req $ADM PUT /settings/company '{"companyName":"Only name"}'; check "all fields required" 400 "$CODE"
req $ADM PUT /settings/company "$CO"
eq "audited with before and after" "t" "$(SQL "select count(*) filter (where after_data->>'companyName'='Sri Lakshmi Finance')>0 and count(*) filter (where before_data->>'companyName'='')>0 from audit_logs where action='settings_updated'")"
eq "DB: the profile cannot be deleted" 1 "$(psql "$DATABASE_URL" -tAc "delete from company_settings" 2>&1 | grep -c 'single record')"
eq "DB: a second row is impossible" 1 "$(psql "$DATABASE_URL" -tAc "insert into company_settings (id) values (false)" 2>&1 | grep -c 'violates')"
req $ACC GET "/reports/hp-register" "" "$X1"; eq "reports carry the company name" "Sri Lakshmi Finance" "$(J -r .companyName)"
curl -s -b $ACC "$B/reports/hp-register?format=csv" -H "$X1" > $S/co.csv; head -1 $S/co.csv | grep -q 'Sri Lakshmi Finance' && ok "csv heading has the company" || bad "csv heading" "$(head -1 $S/co.csv)"
curl -s -b $ACC -o $S/co.pdf "$B/reports/hp-register?format=pdf" -H "$X1"; eq "pdf still builds" "%PDF" "$(head -c4 $S/co.pdf)"

echo "== system information"
req $ADM GET /settings/system; check "system info" 200 "$CODE"
eq "migrations counted" 15 "$(J .database.migrations)"; eq "latest migration" 015_two_factor.sql "$(J -r .database.latestMigration)"
eq "user count matches" "$(SQL "select count(*) from users")" "$(J .counts.users)"; eq "audit count is live" "true" "$(J '.counts.auditEntries>0')"
eq "session length from config" 12 "$(J .sessionHours)"; eq "database reported" "true" "$(J '.database.sizeBytes>0')"
absent "no connection string or secrets" 'postgres://\|FIELD_ENCRYPTION\|password'
for U in MGR2 ACC FO AGT AUD; do req ${!U} GET /settings/system; check "$U cannot read system info" 403 "$CODE"; done

echo "== input hardening"
curl -s -b $ADM -o /dev/null -w '%{http_code}' -X PUT $B/settings/company -H "$H" -d '{"companyName":' | { read c; eq "malformed JSON is a 400" 400 "$c"; }
curl -s -b $ADM -o /dev/null -w '%{http_code}' -X PATCH $B/users/$FOID -H "$H" -d '[]' | { read c; eq "array body is a 400" 400 "$c"; }
echo "RESULT pass=$pass fail=$fail"
