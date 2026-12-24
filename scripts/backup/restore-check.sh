#!/usr/bin/env bash
# Restores a (decrypted) backup folder into a throwaway PostgreSQL 18 on this machine and verifies it, optionally
# rehearsing migrations on the restored copy. Linux version of wsl-restore-check.sh, for the cloud backup workflow:
#
#   PG_BIN=/usr/lib/postgresql/18/bin bash scripts/backup/restore-check.sh <backupDir> [<migrationDir> ...]
#
# The cluster listens on 127.0.0.1 only and is deleted on exit. The log of a GitHub Actions run is public, so the full
# output (row counts, image counts) stays in a private temporary file; only the verdict and fixed-form lines are printed.
set -euo pipefail

[ "$#" -ge 1 ] || { echo "usage: restore-check.sh <backupDir> [<migrationDir> ...]" >&2; exit 2; }
: "${PG_BIN:?PG_BIN must point at the PostgreSQL bin directory}"
for v in BACKUP_DATABASE_URL BACKUP_STORE_TOKEN SUPABASE_S3_SECRET_ACCESS_KEY DATABASE_URL DIRECT_URL VERCEL_TOKEN; do
  [ -z "${!v:-}" ] || { echo "restore-check.sh must run without credentials ($v is set)" >&2; exit 2; }
done
DIR="$(cd "$1" && pwd)"; shift
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PORT="${MJUFIND_RESTORE_PORT:-55439}"
umask 077
WORK="$(mktemp -d "${RUNNER_TEMP:-/tmp}/mjufind-restore.XXXXXX")"
cleanup() {
  "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate -w stop >/dev/null 2>&1 || true
  case "$WORK" in */mjufind-restore.??????) rm -rf -- "$WORK" ;; esac
}
trap cleanup EXIT

cd "$REPO"
node scripts/backup/checksums.mjs verify "$DIR" > "$WORK/checksums.log" 2>&1 || { echo "CHECKSUMS FAILED"; exit 1; }
echo "checksums ok"

"$PG_BIN/initdb" -D "$WORK/data" -U postgres -A trust -E UTF8 --no-locale --no-sync >/dev/null
"$PG_BIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $WORK -c listen_addresses=127.0.0.1" -l "$WORK/server.log" -w start >/dev/null
"$PG_BIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres verify

MIGRATIONS=()
for m in "$@"; do [ -f "$m/migration.sql" ] || { echo "no migration.sql in $(basename "$m")" >&2; exit 2; }; MIGRATIONS+=("$m"); done
status=0
scratch="postgresql://postgres@127.0.0.1:$PORT/verify" # the throwaway cluster above: loopback, no password
VERIFY_DATABASE_URL="${scratch}" \
  node scripts/backup/verify-restore.mjs "$DIR" ${MIGRATIONS[@]+--migrations "${MIGRATIONS[@]}"} > "$WORK/verify.log" 2>&1 || status=$?
grep -E '^(rehearsed migration [0-9]{14}_[a-z0-9_]+|D3 .*|RESTORE VERIFIED|RESTORE CHECK FAILED)$' "$WORK/verify.log" || true
# table names are public (prisma/schema.prisma); counts are not printed
grep -oE '^MISMATCH [A-Za-z_]+' "$WORK/verify.log" || true
if [ "$status" -ne 0 ] || ! grep -qx 'RESTORE VERIFIED' "$WORK/verify.log"; then
  echo "::error::restore check failed (details withheld: this log is public)"
  exit 1
fi
