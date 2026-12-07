#!/usr/bin/env bash
# SessionStart hook (.claude/settings.json). Does nothing outside Claude Code
# Web (CLAUDE_CODE_REMOTE != "true"), so local Windows/VS Code sessions are
# unaffected.
#
# In a cloud session it prepares what a fresh clone lacks:
#   1. Node 24 first on PATH (installed by scripts/cloud/setup.sh);
#   2. node_modules (npm ci, skipped while package-lock.json is unchanged);
#   3. the gitignored Prisma client (src/generated/prisma);
#   4. Next route types (.next/types: LayoutProps/PageProps for tsc).
# The ~200 MB AI models are NOT downloaded here: `npm run build`/`npm run dev`
# fetch them on demand (needs huggingface.co in the allowed domains).
#
# No secrets are read or needed. Always exits 0 so a slow network never blocks
# the session; problems are printed for Claude to see.
set -uo pipefail

[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0

if [ -x /opt/node24/bin/node ]; then
  export PATH="/opt/node24/bin:$PATH"
  [ -n "${CLAUDE_ENV_FILE:-}" ] && echo 'export PATH="/opt/node24/bin:$PATH"' >> "$CLAUDE_ENV_FILE"
fi
echo "node $(node -v 2>/dev/null || echo missing)"
case "$(node -v 2>/dev/null)" in v24.*) ;; *) echo "WARNING: Node 24 is not active; check the environment setup script (docs/CLOUD_DEVELOPMENT.md)";; esac

stamp=node_modules/.mju-lock-sha256
want=$(cat package-lock.json package.json | sha256sum | cut -d' ' -f1)
if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$want" ]; then
  if npm ci --no-audit --no-fund >/tmp/mju-npm-ci.log 2>&1; then
    echo "$want" > "$stamp"
    echo "npm ci: ok"
  else
    echo "WARNING: npm ci failed (see /tmp/mju-npm-ci.log)"; tail -20 /tmp/mju-npm-ci.log
    exit 0
  fi
else
  echo "npm ci: skipped (lockfile unchanged)"
fi

# Policy archive tests read past revisions (git rev-parse <sha>:<path>); a
# shallow clone fails them, so fetch the full history once.
if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
  git fetch --unshallow --quiet >/tmp/mju-unshallow.log 2>&1 \
    && echo "git history: unshallowed" || { echo "WARNING: git fetch --unshallow failed"; tail -5 /tmp/mju-unshallow.log; }
fi

npx --no-install prisma generate --config prisma7.config.ts >/tmp/mju-prisma.log 2>&1 \
  && echo "prisma generate: ok" || { echo "WARNING: prisma generate failed"; tail -20 /tmp/mju-prisma.log; }
npx --no-install next typegen >/tmp/mju-typegen.log 2>&1 \
  && echo "next typegen: ok" || { echo "WARNING: next typegen failed"; tail -20 /tmp/mju-typegen.log; }

echo "MJU Find cloud session ready. Quality gate: bash scripts/ci/verify.sh --skip-install [--skip-build]. Handover: docs/operations/handover.md"
exit 0
