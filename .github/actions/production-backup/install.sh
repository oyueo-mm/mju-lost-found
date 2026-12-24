#!/usr/bin/env bash
# Installs what the cloud backup needs on an ubuntu-24.04 runner: PostgreSQL 18 with pgvector (apt.postgresql.org, signed
# repository), the app's packages (pg for the restore check) and the backup tool, both from lockfiles and without
# install scripts. Must run before any credential is in the environment.
set -euo pipefail

for v in BACKUP_DATABASE_URL BACKUP_STORE_TOKEN SUPABASE_S3_SECRET_ACCESS_KEY DATABASE_URL DIRECT_URL VERCEL_TOKEN; do
  [ -z "${!v:-}" ] || { echo "::error::install.sh must run without credentials ($v is set)" >&2; exit 1; }
done
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"

if [ ! -x /usr/lib/postgresql/18/bin/initdb ] || [ ! -f /usr/share/postgresql/18/extension/vector.control ]; then
  # no default cluster: the scripts start their own on 127.0.0.1
  sudo mkdir -p /etc/postgresql-common
  echo "create_main_cluster = false" | sudo tee /etc/postgresql-common/createcluster.conf >/dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq --no-install-recommends postgresql-common ca-certificates >/dev/null
  sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y >/dev/null
  sudo apt-get install -y -qq --no-install-recommends postgresql-18 postgresql-18-pgvector >/dev/null
fi
/usr/lib/postgresql/18/bin/pg_dump --version

(cd "$root" && npm ci --ignore-scripts --no-audit --no-fund --silent)
(cd "$root/.github/tools/production-backup" && npm ci --ignore-scripts --no-audit --no-fund --silent)
echo "backup tools installed"
