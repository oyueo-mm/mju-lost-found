#!/usr/bin/env bash
# Install what the deploy/rollback jobs run, WITHOUT any secret in the
# environment and WITHOUT package install scripts (docs/CI_CD.md, "공급망").
#
#   --app   also `npm ci --ignore-scripts` the app (deploy.mjs needs the
#           Prisma CLI/client, pg and the repo's own modules; prisma generate
#           runs later inside deploy.mjs). Rollback needs only the CLI.
#
# The Vercel CLI comes from .github/tools/vercel-cli/package-lock.json, which
# pins vercel and its whole dependency tree with integrity hashes. It is
# installed outside the checkout (no untracked files for deploy.mjs's git
# status check, nothing extra for `vercel deploy` to upload) and laid out as
# the npm global prefix, so every `npx --no-install vercel ...` in
# scripts/deployments resolves to this pinned copy and never downloads one.
set -euo pipefail

if [ -n "${VERCEL_TOKEN:-}${DATABASE_URL:-}${DIRECT_URL:-}" ]; then
  echo "::error::install-deploy-tools.sh must run without secrets in the environment" >&2
  exit 1
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tools="${RUNNER_TEMP:?RUNNER_TEMP is not set}/vercel-cli"
prefix="${RUNNER_TEMP}/npm-global"

if [ "${1:-}" = "--app" ]; then
  (cd "$root" && npm ci --ignore-scripts --no-audit --no-fund)
fi

rm -rf "$tools" "$prefix"
mkdir -p "$tools" "$prefix/lib"
cp "$root/.github/tools/vercel-cli/package.json" "$root/.github/tools/vercel-cli/package-lock.json" "$tools/"
(cd "$tools" && npm ci --ignore-scripts --no-audit --no-fund)
ln -s "$tools/node_modules" "$prefix/lib/node_modules"
ln -s "$tools/node_modules/.bin" "$prefix/bin"

echo "NPM_CONFIG_PREFIX=$prefix" >> "${GITHUB_ENV:?}"
echo "$prefix/bin" >> "${GITHUB_PATH:?}"
NPM_CONFIG_PREFIX="$prefix" PATH="$prefix/bin:$PATH" npx --no-install vercel --version
