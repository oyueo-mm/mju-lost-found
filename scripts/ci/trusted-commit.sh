#!/usr/bin/env bash
# Trusted-commit check for the deploy/rollback workflows' secret-free gate job
# (docs/CI_CD.md, "신뢰된 커밋"). A job that will receive deploy secrets may
# only start for a commit that
#   1. was dispatched on refs/heads/vercel (ruleset: PR + CI + code-owner
#      review, no direct or force push),
#   2. is still the tip of vercel (nothing newer, unreviewed, slipped in), and
#   3. passed the full CI workflow (ci.yml, build included) for that exact SHA.
# Needs GH_TOKEN = github.token with `actions: read`, GITHUB_REPOSITORY,
# GITHUB_REF and GITHUB_SHA (set by Actions).
#
# TRUSTED_BRANCH: vercel (default; Preview) or production (Production and
# rollback workflows after Preview isolation, docs/operations/PREVIEW-ISOLATION.md).
set -euo pipefail

fail() { echo "::error::$1" >&2; exit 1; }

branch="${TRUSTED_BRANCH:-vercel}"
case "$branch" in vercel|production) ;; *) fail "TRUSTED_BRANCH must be vercel or production";; esac

[ "${GITHUB_REF:-}" = "refs/heads/${branch}" ] || fail "this run is allowed only from the ${branch} branch (got ${GITHUB_REF:-unset})"

tip=$(gh api "repos/${GITHUB_REPOSITORY}/git/ref/heads/${branch}" --jq .object.sha)
[ "$tip" = "$GITHUB_SHA" ] || fail "commit ${GITHUB_SHA} is not the current tip of ${branch} (${tip}); re-run from the latest commit"

# event=push: a merge-test run (ci.yml dispatched on vercel by the auto-merge executor) also sits on the vercel tip but
# tested the tip WITH a PR merged in, so only the push run of the commit itself counts (AUTO-MERGE.md 9장)
passed=$(gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?head_sha=${GITHUB_SHA}&status=success&event=push&per_page=1" --jq .total_count)
[ "${passed:-0}" -ge 1 ] || fail "CI (ci.yml) has not passed for ${GITHUB_SHA}; wait for it or re-run it"

echo "trusted: ${GITHUB_SHA} is the ${branch} tip and passed CI"
{
  echo "### Trusted commit"
  echo "- \`${GITHUB_SHA}\` = tip of \`${branch}\`, CI passed"
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
