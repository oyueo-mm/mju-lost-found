#!/usr/bin/env bash
# End-to-end self-test of the cloud backup on this machine only (production-backup-selftest.yml). Uses the same cli.mjs,
# restore-check.sh and release-migrate.mjs as the real workflows, a throwaway PostgreSQL 18 and made-up rows.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$root"
export PG_BIN="${PG_BIN:-/usr/lib/postgresql/18/bin}" MJU_BACKUP_SELFTEST=1
unset GITHUB_OUTPUT GITHUB_STEP_SUMMARY || true
umask 077
WORK="$(mktemp -d "${RUNNER_TEMP:-/tmp}/mjufind-selftest.XXXXXX")"
PORT=55440
ADMIN="postgresql://postgres@127.0.0.1:$PORT/source"
cleanup() {
  "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate -w stop >/dev/null 2>&1 || true
  case "$WORK" in */mjufind-selftest.??????) rm -rf -- "$WORK" ;; esac
}
trap cleanup EXIT
step() { echo "== $1"; }
cli() { node .github/tools/production-backup/cli.mjs "$@"; }
refuses() { local what="$1"; shift; if "$@" >"$WORK/refused.log" 2>&1; then echo "::error::not refused: $what"; exit 1; fi; echo "ok: refused, $what"; }

step "source database"
"$PG_BIN/initdb" -D "$WORK/data" -U postgres -A trust -E UTF8 --no-locale --no-sync >/dev/null
"$PG_BIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $WORK -c listen_addresses=127.0.0.1" -l "$WORK/server.log" -w start >/dev/null
"$PG_BIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres source
"$PG_BIN/psql" -q "$ADMIN" -c 'ALTER DATABASE source SET search_path = "$user", public, extensions'
PENDING="$(node .github/tools/production-backup/selftest-seed.mjs seed "$ADMIN" "$WORK/storage" 3 | tail -1)"
read -ra names <<< "$PENDING"
dirs=(); for n in "${names[@]}"; do dirs+=("$PWD/prisma/migrations/$n"); done
echo "pending in the source: $PENDING"

export MJU_SELFTEST_STORAGE="$WORK/storage" BACKUP_STORE_DIR="$WORK/store"
export AGE_IDENTITY_FILE="$WORK/owner.key"
AGE_RECIPIENTS="$(cli keygen "$AGE_IDENTITY_FILE")"; export AGE_RECIPIENTS

LOG="$WORK/public.log"
{
  step "dump"
  reader="postgresql://backup_reader@127.0.0.1:$PORT/source" # loopback, no password
  BACKUP_DATABASE_URL="${reader}" cli dump "$WORK/plain"
  step "restore check and rehearsal"
  bash scripts/backup/restore-check.sh "$WORK/plain" "${dirs[@]}"
} 2>&1 | tee "$LOG"

step "a damaged backup is refused"
cp -a "$WORK/plain" "$WORK/damaged"
printf 'x' >> "$WORK/damaged/storage/post-images/found/1/a.png"
refuses "changed file" bash scripts/backup/restore-check.sh "$WORK/damaged"

{
  step "seal"
  cli seal "$WORK/plain" "$WORK/sealed" release
  test ! -e "$WORK/plain" && test ! -e "$WORK/plain.summary.json" && echo "ok: plaintext removed"
  step "store"
  cli publish "$WORK/sealed"
} 2>&1 | tee -a "$LOG"
TAG="$(cli list | tail -1)"

step "fetch, decrypt, restore again"
cli fetch "$TAG" "$WORK/fetched"
if grep -aq "selftest-marker" "$WORK/fetched/backup.tar.age" "$WORK/fetched/manifest.json"; then echo "::error::plaintext in the stored files"; exit 1; fi
cli open "$WORK/fetched/backup.tar.age" "$WORK/opened"
bash scripts/backup/restore-check.sh "$WORK/opened"
cli keygen "$WORK/other.key" >/dev/null
refuses "another private key" env AGE_IDENTITY_FILE="$WORK/other.key" node .github/tools/production-backup/cli.mjs open "$WORK/fetched/backup.tar.age" "$WORK/opened2"

step "migration step of a release"
export DATABASE_URL="$ADMIN" DIRECT_URL="$ADMIN"
"$PG_BIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres -T source locked
"$PG_BIN/psql" -q "$ADMIN" -c 'ALTER DATABASE locked SET search_path = "$user", public, extensions'
migrate() { node scripts/deployments/release-migrate.mjs "$@"; }
refuses "a pending migration that was not approved" migrate apply "${names[0]}"
{
  migrate status "${names[@]}"
  migrate apply "${names[@]}"
  migrate apply "${names[@]}"
} 2>&1 | tee -a "$LOG"
grep -q "이미 적용됨" "$LOG"

step "a locked table must not hang the migration"
LOCKED="postgresql://postgres@127.0.0.1:$PORT/locked"
node .github/tools/production-backup/selftest-seed.mjs hold-lock "$LOCKED" 45 > "$WORK/lock.log" &
holder=$!
for _ in $(seq 20); do grep -q locked "$WORK/lock.log" 2>/dev/null && break; sleep 0.5; done
t0=$SECONDS
status=0
env DATABASE_URL="$LOCKED" DIRECT_URL="$LOCKED" node scripts/deployments/release-migrate.mjs apply "${names[@]}" || status=$?
took=$((SECONDS - t0)); echo "exit $status after ${took}s"
if [ "$status" = 0 ] || [ "$took" -ge 35 ]; then echo "::error::the migration waited for the lock"; exit 1; fi
rows="$("$PG_BIN/psql" -At "$LOCKED" -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL")"
echo "unfinished rows left for a person to look at: $rows"
wait "$holder"
refuses "a second try before the unfinished row is resolved" env DATABASE_URL="$LOCKED" DIRECT_URL="$LOCKED" node scripts/deployments/release-migrate.mjs apply "${names[@]}"

step "the public log holds no row data"
if grep -Eq "selftest-marker|example\.invalid|[0-9]+ rows|backup [0-9]+, restored" "$LOG"; then echo "::error::row data in the log"; exit 1; fi
echo "SELF-TEST PASSED"
