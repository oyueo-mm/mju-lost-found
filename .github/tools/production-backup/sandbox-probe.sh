#!/usr/bin/env bash
# Feasibility probe: does the cloud backup pipeline run inside a Vercel Sandbox (PRODUCTION-OPS.md 9장)?
# Made-up rows only, no credentials, nothing read from Production. Run inside the sandbox, from a clone of this repository.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
for v in BACKUP_DATABASE_URL BACKUP_STORE_TOKEN SUPABASE_S3_SECRET_ACCESS_KEY DATABASE_URL DIRECT_URL VERCEL_TOKEN; do
  [ -z "${!v:-}" ] || { echo "sandbox-probe.sh must run without credentials ($v is set)" >&2; exit 2; }
done
timed() { local label="$1" t0=$SECONDS; shift; "$@"; echo "PROBE $label ok $((SECONDS - t0))s"; }
# plain TCP to the database port, no credentials: only whether the shared pooler host answers (pg_isready 0 or 1)
pooler_answers() {
  local status=0
  /usr/lib/postgresql/18/bin/pg_isready -h aws-0-ap-northeast-2.pooler.supabase.com -p 5432 -t 10 || status=$?
  [ "$status" -le 1 ]
}

. /etc/os-release
echo "PROBE os $ID $VERSION_ID, node $(node --version), cpus $(nproc), user $(id -un), region ${VERCEL_REGION:-unknown}"
echo "PROBE disk $(df -h . | awk 'NR==2 {print $4}') free, memory $(free -h | awk '/^Mem:/ {print $2}')"
timed install bash .github/actions/production-backup/install.sh
timed selftest bash .github/tools/production-backup/selftest.sh
timed pooler pooler_answers
echo "PROBE PASSED"
