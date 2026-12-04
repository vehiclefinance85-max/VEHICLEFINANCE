#!/usr/bin/env bash
# Logical backup of the application database.
#   DATABASE_URL     connection string of the database to back up (required)
#   BACKUP_DIR       where dumps are written (default ./backups)
#   BACKUP_KEEP_DAYS dumps older than this are removed from BACKUP_DIR (default 14, 0 keeps everything)
# Writes vfe-YYYYMMDD-HHMMSS.dump (pg_dump custom format, compressed) and proves it is readable before reporting success.
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to the database to back up}"
dir="${BACKUP_DIR:-./backups}"
keep="${BACKUP_KEEP_DAYS:-14}"
[[ "$keep" =~ ^[0-9]+$ ]] || { echo "BACKUP_KEEP_DAYS must be a whole number" >&2; exit 2; }

umask 077
mkdir -p "$dir"
file="$dir/vfe-$(date -u +%Y%m%d-%H%M%S).dump"
tmp="$file.partial"
trap 'rm -f "$tmp"' EXIT

pg_dump --format=custom --no-owner --no-privileges --file="$tmp" "$DATABASE_URL"
# A dump that cannot be listed is not a backup.
tables=$(pg_restore --list "$tmp" | grep -c ' TABLE DATA ' || true)
[ "$tables" -gt 0 ] || { echo "Backup failed verification: no table data found" >&2; exit 1; }
mv "$tmp" "$file"
trap - EXIT

if [ "$keep" -gt 0 ]; then
  find "$dir" -maxdepth 1 -name 'vfe-*.dump' -type f -mtime "+$keep" -delete
fi
echo "Backup written: $file ($(du -h "$file" | cut -f1), $tables tables)"
