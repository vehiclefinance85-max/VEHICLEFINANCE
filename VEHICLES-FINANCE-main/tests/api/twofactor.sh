#!/usr/bin/env bash
# Two-step sign-in.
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
code() { node "$ROOT/tests/totp.mjs" "$1" "${2:-0}"; }
# raw sign-in that does not follow the session: prints body, sets CODE
rawlogin() { local out; out=$(curl -s -c "$1" -X POST $B/auth/login -H "$H" -d "{\"username\":\"$2\",\"password\":\"$3\"}" -w '\n%{http_code}'); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
tfa() { local out; out=$(curl -s -c "$1" -b "$1" -X POST $B/auth/login/2fa -H "$H" -d "{\"challenge\":\"$2\",\"code\":\"$3\"}" -w '\n%{http_code}'); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
PW='UserPass#2026ab'

echo "== before enrolling"
req $FO GET /auth/2fa; check "status" 200 "$CODE"; eq "off by default" false "$(echo "$BODY" | jq .enabled)"
req $FO GET /auth/me; eq "session shows it is off" false "$(echo "$BODY" | jq .user.twoFactorEnabled)"
req $FO POST /auth/2fa/setup '{"password":"wrong password"}'; check "setup needs the password" 400 "$CODE"
req $FO POST /auth/2fa/enable '{"code":"123456"}'; check "cannot enable before setup" 409 "$CODE"
curl -s -X POST $B/auth/2fa/setup -H "$H" -d '{"password":"x"}' -o /dev/null -w '%{http_code}' | { read c; eq "signed-out is refused" 401 "$c"; }

echo "== enrolling"
req $FO POST /auth/2fa/setup "{\"password\":\"$PW\"}"; check "setup" 200 "$CODE" 'otpauth://totp/'; SEC=$(echo "$BODY" | jq -r .secret)
eq "secret is 32 base32 characters" 32 "${#SEC}"
eq "link carries the secret and the username" "t" "$(echo "$BODY" | jq -r --arg s "$SEC" '.otpauthUri|(contains("secret="+$s) and contains("fo1"))' | sed 's/true/t/')"
eq "secret is encrypted at rest" "t" "$(SQL "select totp_secret_enc like 'v1.%' and totp_secret_enc not like '%$SEC%' from users where username='fo1'")"
eq "not required until confirmed" f "$(SQL "select totp_enabled from users where username='fo1'")"
rawlogin $S/p.txt fo1 "$PW"; check "sign-in is unchanged until then" 200 "$CODE" '"user"'
req $FO POST /auth/2fa/enable '{"code":"000000"}'; check "wrong code does not enable" 400 "$CODE"
eq "still off" f "$(SQL "select totp_enabled from users where username='fo1'")"
FO2=$S/fo_other.txt; login $FO2 fo1 "$PW"
req $FO POST /auth/2fa/enable "{\"code\":\"$(code $SEC)\"}"; check "right code enables" 200 "$CODE" 'backupCodes'; BC=$(echo "$BODY" | jq -r '.backupCodes|join(" ")')
eq "ten backup codes" 10 "$(echo "$BODY" | jq '.backupCodes|length')"
eq "in the form xxxxx-xxxxx" 10 "$(echo "$BODY" | jq '[.backupCodes[]|select(test("^[a-z0-9]{5}-[a-z0-9]{5}$"))]|length')"
eq "only hashes are stored" 0 "$(SQL "select count(*) from user_backup_codes where code_hash like '%-%'")"
eq "ten unused codes on file" 10 "$(SQL "select count(*) from user_backup_codes b join users u on u.id=b.user_id where u.username='fo1' and b.used_at is null")"
req $FO GET /auth/2fa; eq "status: on, 10 codes" "true,10" "$(echo "$BODY" | jq -r '[.enabled,.backupCodesRemaining]|join(",")')"
req $FO2 GET /auth/me; check "other devices are signed out when it is turned on" 401 "$CODE"
req $FO GET /auth/me; check "this device stays signed in" 200 "$CODE"
req $FO POST /auth/2fa/setup "{\"password\":\"$PW\"}"; check "cannot set up twice" 409 "$CODE"
req $FO POST /auth/2fa/enable "{\"code\":\"$(code $SEC)\"}"; check "cannot enable twice" 409 "$CODE"

echo "== signing in with a code"
J=$S/j1.txt; rawlogin $J fo1 "$PW"; check "password alone is not a session" 200 "$CODE" 'twoFactorRequired'; CH=$(echo "$BODY" | jq -r .challenge)
absent "no user in the response" '"user"'
eq "no cookie was issued" 0 "$(grep -c vfe_session $J 2>/dev/null || true)"
req $J GET /auth/me; check "so nothing is reachable" 401 "$CODE"
eq "challenge is stored hashed" "t" "$(SQL "select count(*)=1 and bool_and(token_hash<>'$CH') from login_challenges")"
rawlogin $S/jw.txt fo1 "wrong password"; check "wrong password still gets the generic message" 401 "$CODE" 'Incorrect username or password'
tfa $J "$CH" "000000"; check "wrong code" 401 "$CODE" 'not correct'
tfa $J "$CH" "12345"; check "five digits is refused" 400 "$CODE"
tfa $J "garbage-garbage-garbage-garbage" "$(code $SEC)"; check "unknown challenge" 401 "$CODE" 'expired'
NEXT=$(code $SEC 1); tfa $J "$CH" "$NEXT"; check "the right code signs in" 200 "$CODE" '"user"'
req $J GET /auth/me; check "session works" 200 "$CODE"; eq "and says two-step is on" true "$(echo "$BODY" | jq .user.twoFactorEnabled)"
tfa $S/j2.txt "$CH" "$(code $SEC 1)"; check "the challenge is single-use" 401 "$CODE"
rawlogin $S/j3.txt fo1 "$PW"; CH3=$(echo "$BODY" | jq -r .challenge)
tfa $S/j3.txt "$CH3" "$NEXT"; check "the same code cannot be used again (replay)" 401 "$CODE"
tfa $S/j3.txt "$CH3" "$(code $SEC 0)"; check "nor an earlier one after a later one was used" 401 "$CODE"
rawlogin $S/j4.txt fo1 "$PW"; CH4=$(echo "$BODY" | jq -r .challenge)
SQL "update login_challenges set expires_at = now() - interval '1 second' where token_hash <> ''" >/dev/null
tfa $S/j4.txt "$CH4" "$(code $SEC 1)"; check "an expired challenge is refused" 401 "$CODE" 'expired'
SQL "update users set totp_last_step = null where username='fo1'" >/dev/null; SQL "update users set failed_attempts=0, locked_until=null where username='fo1'" >/dev/null

echo "== backup codes"
B1=$(echo $BC | cut -d' ' -f1); B2=$(echo $BC | cut -d' ' -f2)
rawlogin $S/b1.txt fo1 "$PW"; CB=$(echo "$BODY" | jq -r .challenge)
tfa $S/b1.txt "$CB" "$B1"; check "a backup code signs in" 200 "$CODE" '"user"'
eq "and is now used up" 9 "$(SQL "select count(*) from user_backup_codes b join users u on u.id=b.user_id where u.username='fo1' and b.used_at is null")"
rawlogin $S/b2.txt fo1 "$PW"; CB=$(echo "$BODY" | jq -r .challenge)
tfa $S/b2.txt "$CB" "$B1"; check "a used backup code does not work again" 401 "$CODE"
rawlogin $S/b3.txt fo1 "$PW"; CB=$(echo "$BODY" | jq -r .challenge)
UPB=$(echo "$B2" | tr a-z A-Z | tr -d '-'); tfa $S/b3.txt "$CB" "$UPB"; check "case and the dash do not matter" 200 "$CODE" '"user"'
eq "backup use is audited" 2 "$(SQL "select count(*) from audit_logs where action='login_backup_code_used'")"

echo "== guessing"
CF0=$(SQL "select count(*) from audit_logs where action='login_code_failed'")
rawlogin $S/g.txt fo1 "$PW"; CG=$(echo "$BODY" | jq -r .challenge)
for i in 1 2 3 4; do tfa $S/g.txt "$CG" "00000$i"; done
check "fourth wrong guess" 401 "$CODE" 'not correct'
tfa $S/g.txt "$CG" "000005"; check "fifth wrong guess" 401 "$CODE"
GOOD=$(code $SEC 1); tfa $S/g.txt "$CG" "$GOOD"; check "after five misses even the right code is refused" 401 "$CODE"
rawlogin $S/g2.txt fo1 "$PW"; check "and the account is locked like for passwords" 401 "$CODE" 'Incorrect username or password'
eq "each wrong code is audited" 5 "$(( $(SQL "select count(*) from audit_logs where action='login_code_failed'") - CF0 ))"
req $ADM POST /users/$(SQL "select id from users where username='fo1'")/unlock "" "$X1"; check "administrator unlocks" 204 "$CODE"

echo "== regenerate and disable"
req $FO POST /auth/2fa/backup-codes "{\"password\":\"$PW\"}"; check "needs a code too" 400 "$CODE"
req $FO POST /auth/2fa/backup-codes "{\"password\":\"nope nope nope\",\"code\":\"$(code $SEC 1)\"}"; check "and the right password" 400 "$CODE"
SQL "update users set totp_last_step = null where username='fo1'" >/dev/null
req $FO POST /auth/2fa/backup-codes "{\"password\":\"$PW\",\"code\":\"$(code $SEC 1)\"}"; check "re-issue" 200 "$CODE" 'backupCodes'; NB=$(echo "$BODY" | jq -r '.backupCodes|join(" ")')
eq "ten new codes replace the old" 10 "$(SQL "select count(*) from user_backup_codes b join users u on u.id=b.user_id where u.username='fo1' and b.used_at is null")"
eq "old codes are gone" 0 "$(SQL "select count(*) from user_backup_codes where code_hash='$(printf 'vfe-backup:%s' "$(echo $BC | cut -d' ' -f3 | tr -d -)" | sha256sum | cut -d' ' -f1)'")"
req $FO POST /auth/2fa/disable "{\"password\":\"$PW\",\"code\":\"000000\"}"; check "disable: wrong code" 400 "$CODE"
req $FO POST /auth/2fa/disable "{\"password\":\"bad bad bad\",\"code\":\"$(code $SEC 1)\"}"; check "disable: wrong password" 400 "$CODE"
eq "still on" t "$(SQL "select totp_enabled from users where username='fo1'")"
NB1=$(echo $NB | cut -d' ' -f1)
req $FO POST /auth/2fa/disable "{\"password\":\"$PW\",\"code\":\"$NB1\"}"; check "disable with password and a backup code" 204 "$CODE"
eq "secret and codes removed" "false,,0" "$(SQL "select totp_enabled||','||coalesce(totp_secret_enc,'')||','||(select count(*) from user_backup_codes where user_id=u.id) from users u where username='fo1'")"
rawlogin $S/d.txt fo1 "$PW"; check "sign-in is password-only again" 200 "$CODE" '"user"'
req $FO POST /auth/2fa/disable "{\"password\":\"$PW\",\"code\":\"123456\"}"; check "disable when off" 409 "$CODE"

echo "== administrator reset"
req $AGT POST /auth/2fa/setup "{\"password\":\"$PW\"}"; SA=$(echo "$BODY" | jq -r .secret)
req $AGT POST /auth/2fa/enable "{\"code\":\"$(code $SA)\"}"; check "agent enrols" 200 "$CODE"
AG=$(SQL "select id from users where username='agt1'"); FOID=$(SQL "select id from users where username='fo1'")
req $ADM GET /users "" "$X1"; eq "user list shows who has two-step on" "true" "$(echo "$BODY" | jq -r '.users[]|select(.username=="agt1")|.twoFactorEnabled')"
req $FO POST /users/$AG/two-factor/reset; check "finance officer cannot reset" 403 "$CODE"
req $MGR2 POST /users/$AG/two-factor/reset; check "a branch manager has no user administration" 403 "$CODE"
req $ADM POST /users/$FOID/two-factor/reset "" "$X1"; check "reset when it is off" 409 "$CODE"
req $ADM POST /users/$(SQL "select id from users where username='admin'")/two-factor/reset "" "$X1"; check "not your own" 400 "$CODE"
req $ADM POST /users/$AG/two-factor/reset "" "$X1"; check "administrator resets it" 200 "$CODE"
eq "agent: off, secret and codes gone, must change password" "false,,0,true" "$(SQL "select totp_enabled||','||coalesce(totp_secret_enc,'')||','||(select count(*) from user_backup_codes where user_id=u.id)||','||must_change_password from users u where username='agt1'")"
req $AGT GET /auth/me; check "their sessions were ended" 401 "$CODE"
eq "audited" 1 "$(SQL "select count(*) from audit_logs where action='two_factor_reset' and entity_id='$AG'")"

echo "== audit and secrecy"
eq "enable, disable, re-issue and reset are in the audit log" 4 "$(SQL "select count(distinct action) from audit_logs where action in ('two_factor_enabled','two_factor_disabled','two_factor_backup_codes_reissued','two_factor_reset')")"
eq "no secret or code is in the audit log" 0 "$(SQL "select count(*) from audit_logs where after_data::text like '%$SEC%' or before_data::text like '%$SEC%' or after_data::text like '%$B1%' or after_data::text like '%$(echo $B1 | tr -d -)%'")"
echo "RESULT pass=$pass fail=$fail"
