#!/usr/bin/env bash
# Runs every integration suite against a fresh database each time and prints one line per suite.
#   tests/run_all.sh            API suites, then browser suites
#   tests/run_all.sh api        API suites only
#   tests/run_all.sh ui         browser suites only (needs Playwright: NODE_PATH=$(npm root -g))
# Exits non-zero if any check fails.
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
which="${1:-all}"; failed=0
if [ "$which" = all ] || [ "$which" = api ]; then
  for t in master customers vehicles finance recovery receipts documents accounting yearend autopost search twofactor reports admin security; do
    bash tests/env_up.sh >/dev/null 2>&1
    out=$(bash "tests/api/$t.sh" 2>&1); line=$(echo "$out" | grep -E '^RESULT' | tail -1)
    printf 'api %-11s %s\n' "$t" "${line:-NO RESULT (suite crashed)}"
    echo "$out" | grep -E '^FAIL' | head -5
    case "$line" in *"fail=0") ;; *) failed=1 ;; esac
  done
fi
if [ "$which" = all ] || [ "$which" = ui ]; then
  for t in smoke vehicles finance recovery receipts documents dashboard accounting yearend topbar reports admin; do
    bash tests/env_up.sh web >/dev/null 2>&1; sleep 4
    out=$(NODE_PATH=${NODE_PATH:-$(npm root -g)} node "tests/ui/$t.cjs" 2>&1); line=$(echo "$out" | grep -E '^RESULT' | tail -1)
    printf 'ui  %-11s %s\n' "$t" "${line:-NO RESULT (suite crashed)}"
    echo "$out" | grep -E '^FAIL|CRASH' | head -5
    case "$line" in *"fail=0") ;; *) failed=1 ;; esac
  done
fi
pkill -f "tsx src/server.ts" 2>/dev/null; pkill -f "vite preview" 2>/dev/null
[ $failed -eq 0 ] && echo "ALL SUITES PASSED" || echo "SOME SUITES FAILED"
exit $failed
