#!/usr/bin/env bash
# MJU Find quality gate for Linux: GitHub Actions, Claude Code Web and WSL.
#
# Needs no secrets and no database. Unit tests never connect to a real DB
# (scripts/db/test-setup.ts strips inherited DB URLs and service keys), and a
# build without secrets is allowed (docs/operations/database-safety.md).
#
# Usage:
#   bash scripts/ci/verify.sh                # install + all checks + build
#   bash scripts/ci/verify.sh --skip-install # reuse node_modules
#   bash scripts/ci/verify.sh --skip-build   # no `next build` (it downloads ~200 MB of models)
#
# Network: registry.npmjs.org (install, Prisma engines), huggingface.co and
# its file CDN (build only: scripts/downloadModel.mjs, pinned SHA-256).
set -euo pipefail

cd "$(dirname "$0")/../.."

install=1
build=1
for arg in "$@"; do
  case "$arg" in
    --skip-install) install=0 ;;
    --skip-build) build=0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

# Never let a developer shell's database or deploy credentials reach the checks.
unset DATABASE_URL DIRECT_URL SUPABASE_SERVICE_ROLE_KEY VERCEL_TOKEN || true

group() { if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::group::$1"; else echo "== $1"; fi; }
endgroup() { if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::endgroup::"; fi; }
run() { local name="$1"; shift; group "$name"; local t0=$SECONDS; "$@"; endgroup; echo "ok: $name ($((SECONDS - t0)) s)"; }

# Claude Code Web project threads start outside the repository, so the SessionStart hook (which puts Node 24 first)
# does not run there; the cloud image still ships Node 24 under /opt/node24 (docs/CLOUD_DEVELOPMENT.md 2장).
if [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" != "24" ] && [ -x /opt/node24/bin/node ]; then
  export PATH="/opt/node24/bin:$PATH"
fi
echo "node $(node -v), npm $(npm -v), $(uname -sm)"
major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$major" != "24" ]; then echo "warning: Vercel runs Node 24.x; this is Node $major" >&2; fi

# onnxruntime-node's install script otherwise downloads GPU (CUDA) libraries from nuget.org, which the app never loads
# (scripts/pruneOnnxRuntime.mjs); that download timing out failed CI. The CPU runtime is inside the npm package.
export ONNXRUNTIME_NODE_INSTALL=skip
if [ "$install" = 1 ]; then run "npm ci" npm ci --no-audit --no-fund; fi
# src/generated/prisma is gitignored and `next build` does not create it.
run "prisma generate" npx --no-install prisma generate --config prisma7.config.ts
run "QR registry" npm run --silent operations:validate
run "task records" node scripts/context/task-state.mjs check
# Global route types (LayoutProps, PageProps) live in .next/types, which only a
# previous dev/build run creates: a fresh clone fails tsc without this step.
run "route types" npx --no-install next typegen
run "typecheck" npx --no-install tsc --noEmit
run "lint (source scope)" npx --no-install eslint src scripts next.config.ts vitest.config.ts
if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
  echo "error: shallow clone. Policy archive tests read past revisions; run 'git fetch --unshallow' (Actions: checkout with fetch-depth: 0)." >&2
  exit 1
fi
run "unit tests" npx --no-install vitest run --maxWorkers=2
# Session sandbox (docs/operations/HARDENING.md 2장): no network, and `next build` needs it (next/font/google and the
# model download; Turbopack's next/font has no offline mode, measured 2026-12-17). The build is left to CI's required
# `verify` and said so, never reported as passed.
if [ "$build" = 1 ] && [ "${MJU_SANDBOXED:-}" = 1 ]; then
  echo "skipped: build (session sandbox has no network: CI verify runs the build)"
  build=0
fi
if [ "$build" = 1 ]; then run "build" npm run build; fi
echo "verify.sh: all checks passed"
