#!/usr/bin/env bash
# Restore a dump made by backup.sh into an EMPTY database.
#   scripts/restore.sh <dump-file> <target-database-url>
# The target must already exist and hold no tables; this script never overwrites existing data.
# After restoring, it prints record counts so you can compare them with the source before pointing the application at it.
set -euo pipefail

[ $# -eq 2 ] || { echo "Usage: $0 <dump-file> <target-database-url>" >&2; exit 2; }
file="$1"; target="$2"
[ -f "$file" ] || { echo "No such file: $file" >&2; exit 2; }
pg_restore --list "$file" >/dev/null || { echo "$file is not a readable dump" >&2; exit 1; }

existing=$(psql "$target" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
if [ "$existing" != "0" ]; then
  echo "Refusing to restore: the target database already has $existing tables. Create a new empty database." >&2
  exit 1
fi

pg_restore --no-owner --no-privileges --exit-on-error --single-transaction --dbname="$target" "$file"
echo "Restored. Record counts:"
psql "$target" -tA -F ' : ' -c "
  SELECT 'users', count(*) FROM users UNION ALL SELECT 'customers', count(*) FROM customers
  UNION ALL SELECT 'finance_accounts', count(*) FROM finance_accounts UNION ALL SELECT 'receipts', count(*) FROM receipts
  UNION ALL SELECT 'vouchers', count(*) FROM vouchers UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs ORDER BY 1"
