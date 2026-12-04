#!/usr/bin/env bash
# Fresh throwaway Postgres + migrated DB + seeded admin + running API (and optionally the built web app).
# usage: env_up.sh [web]
# Needs PostgreSQL 16 binaries (PG_BIN) runnable as the postgres user. It DELETES VFE_PGDIR, so never point it at real data.
S=${VFE_TMP:-/tmp/vfe-tests}; mkdir -p "$S"
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
D=${VFE_PGDIR:-/var/lib/postgresql/vfe_test}
R=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
pkill -f "tsx src/server.ts" 2>/dev/null; pkill -f "vite preview" 2>/dev/null
su postgres -c "$PG_BIN/pg_ctl -D $D/data -m immediate stop" >/dev/null 2>&1
rm -rf $D
su postgres -c "mkdir -p $D && $PG_BIN/initdb -D $D/data -A trust >/dev/null && $PG_BIN/pg_ctl -D $D/data -o '-p 5433 -k $D' -l $D/log -w start" >/dev/null 2>&1 || { echo "postgres failed to start"; exit 1; }
psql -h $D -p 5433 -U postgres -qc "CREATE DATABASE vehicle_finance" || exit 1
export DATABASE_URL="postgres://postgres@localhost:5433/vehicle_finance"
cd $R/apps/api || exit 1
echo "migrations applied: $(npm run migrate 2>&1 | grep -c applied)"
SEED_ADMIN_PASSWORD='ChangeMe#12345' npx tsx src/db/seed.ts 2>&1 | tail -1
export FIELD_ENCRYPTION_KEY=$(openssl rand -base64 32)
(PORT=4000 RATE_LIMIT_PER_MINUTE=${RATE_LIMIT_PER_MINUTE:-100000} NODE_OPTIONS=--trace-deprecation nohup npx tsx src/server.ts > /tmp/vfe_api.log 2>&1 &)
if [ "$1" = "web" ]; then
  cd $R/apps/web && npx vite build 2>&1 | grep -E "error|built in"
  (nohup npx vite preview --port 5173 --strictPort > /tmp/vfe_web.log 2>&1 &)
fi
for i in $(seq 1 30); do curl -s -o /dev/null http://localhost:4000/api/health && break; sleep 1; done
curl -s http://localhost:4000/api/health; echo
