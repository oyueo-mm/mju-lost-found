/**
 * Workflow change audit for auto-merge (docs/operations/AUTO-MERGE.md 9장, 2026-12-16 owner policy).
 *
 * A change to a GitHub Actions workflow may merge without the owner only when it does not widen what the workflow can
 * do. This module compares the base and head text of ONE workflow file and lists every reason it cannot (empty list =
 * mechanically harmless; the PR still needs a current HIGH independent verification, merge-readiness). Pure: no
 * network, no YAML library (merge-guard runs with no npm install), so it reads the text conservatively: anything it
 * cannot read for sure is a reason (fail-closed).
 *
 * Owner merge, always:
 *   - the workflows that gate merges or deploy (PROTECTED_WORKFLOWS), any file outside .github/workflows/*.y(a)ml,
 *     a removed or renamed workflow, an unreadable file
 * Owner merge when the head, compared with the base (a new file is compared with an empty base):
 *   - adds an event outside pull_request / push / workflow_dispatch (privileged triggers: pull_request_target,
 *     workflow_run, issue_comment, schedule, ...)
 *   - has no top-level `permissions:` or uses write-all / a bare `write` permission
 *   - has more `<scope>: write` lines for any scope than the base
 *   - references a secret, an environment, a self-hosted runner or an `id-token` the base does not
 *   - uses an action that is not pinned to a commit SHA, a docker:// action, or (outside GitHub's own actions/*) an
 *     action repository the base does not
 *   - checks out pull request code (head refs, refs/pull/, the fork repository, allow-unsafe-pr-checkout)
 *   - adds `continue-on-error: true` or (ci.yml) drops the required `verify` job or its quality gate step
 */

export const WORKFLOW_DIR = /^\.github\/workflows\/[^/]+\.ya?ml$/;

/** Workflows that decide merges, deploy, or close PRs: changing them is changing the policy itself. */
export const PROTECTED_WORKFLOWS = new Set([
  ".github/workflows/merge-guard.yml",
  ".github/workflows/auto-merge.yml",
  ".github/workflows/pr-events.yml",
  ".github/workflows/deploy-preview.yml",
  ".github/workflows/deploy-production.yml",
  ".github/workflows/rollback-production.yml",
  ".github/workflows/dependabot-cleanup.yml",
]);

/** Events a workflow change may add without the owner (they run without secrets and with the default read token). */
export const SAFE_EVENTS = new Set(["pull_request", "push", "workflow_dispatch"]);

/**
 * ci.yml must keep these lines: the required check `verify` and its full quality gate (AUTO-MERGE.md 3-2), and the
 * merge-test safeguards the auto-merge executor relies on (9장): its own check name, same-repository heads only, no
 * cache saved from a merge-test.
 */
export const CI_REQUIRED = [
  /^\s{2}verify:\s*$/m,
  /^\s+run:\s*bash scripts\/ci\/verify\.sh\s*$/m,
  /^\s{4}name: \$\{\{ inputs\.pr && format\('merge-test #\{0\} head=\{1\}', inputs\.pr, inputs\.head\) \|\| 'verify' \}\}\s*$/m,
  /^\s+git ls-remote --heads origin \| awk '\{print \$1\}' \| grep -qx "\$HEAD_SHA" \|\| \{/m,
  /^\s+cache: \$\{\{ inputs\.pr == '' && 'npm' \|\| '' \}\}\s*$/m,
];

const stripComments = (t) => String(t ?? "").split("\n").map((l) => l.replace(/(^|\s)#.*$/, "")).join("\n");

/** Top-level `on:` events. Handles `on: push`, `on: [a, b]` and the block form. Unreadable → null. */
export function workflowEvents(text) {
  const t = stripComments(text);
  const lines = t.split("\n");
  const i = lines.findIndex((l) => /^(on|"on"|'on'):/.test(l));
  if (i < 0) return null;
  const inline = lines[i].replace(/^(on|"on"|'on'):/, "").trim();
  if (inline) {
    const list = inline.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    return list.every((e) => /^[a-z_]+$/.test(e)) ? new Set(list) : null;
  }
  const out = new Set();
  for (const l of lines.slice(i + 1)) {
    if (/^\S/.test(l)) break;
    const m = /^ {2}([A-Za-z_]+):/.exec(l) ?? /^ {2}- ([a-z_]+)\s*$/.exec(l);
    if (m) out.add(m[1]);
  }
  return out.size ? out : null;
}

const count = (re, t) => [...t.matchAll(re)].length;
const setOf = (re, t, g = 1) => new Set([...t.matchAll(re)].map((m) => m[g]));
const minus = (a, b) => [...a].filter((x) => !b.has(x));

/** Per-scope count of `<scope>: write` lines. */
export function writeScopes(text) {
  const out = {};
  // not anchored: block style, flow style (`permissions: { contents: write }`) and quoted keys all count
  for (const m of String(text ?? "").matchAll(/([a-z][a-z-]*)["']?[ \t]*:[ \t]*["']?write\b(?!-)/g)) out[m[1]] = (out[m[1]] ?? 0) + 1;
  return out;
}

/** `owner/repo` of every remote action, plus the list of uses that are not pinned to a 40-hex SHA. */
export function actionUses(text) {
  const uses = [...String(text ?? "").matchAll(/^\s*(?:-\s*)?["']?uses["']?:\s*["']?([^\s"']+)/gm)].map((m) => m[1]);
  const remote = uses.filter((u) => !u.startsWith("./"));
  return {
    repos: new Set(remote.filter((u) => !u.startsWith("docker://")).map((u) => u.split("@")[0].split("/").slice(0, 2).join("/").toLowerCase())),
    unpinned: remote.filter((u) => u.startsWith("docker://") || !/@[0-9a-f]{40}$/.test(u)),
  };
}

/**
 * Reasons this workflow change needs the owner. `base`/`head` are file texts (null = absent).
 * @param {string} path @param {string|null} base @param {string|null} head @param {{status?: string, previous?: string}} [meta]
 * @returns {string[]}
 */
export function auditWorkflow(path, base, head, { status = "modified", previous } = {}) {
  const reasons = [];
  const add = (r) => { const line = `workflow:${r}:${path}`; if (!reasons.includes(line)) reasons.push(line); };
  if (!WORKFLOW_DIR.test(path) || (previous && previous !== path)) return [`workflow:not-auditable:${path}`];
  if (PROTECTED_WORKFLOWS.has(path)) return [`workflow:protected:${path}`];
  if (status === "removed" || head === null || head === undefined) return [`workflow:removed:${path}`];
  if (typeof head !== "string") return [`workflow:unreadable:${path}`];
  // Raw text on purpose: GitHub substitutes ${{ }} expressions even inside shell comments of a run block, so nothing
  // is stripped before looking for secrets, permissions or checkouts (a mention in a comment only errs to the owner).
  const b = String(base ?? ""), h = head;

  const hEvents = workflowEvents(head);
  const bEvents = base ? workflowEvents(base) : new Set();
  if (!hEvents || !bEvents) add("events-unreadable");
  else for (const e of minus(hEvents, bEvents)) if (!SAFE_EVENTS.has(e)) add(`event+${e}`);

  if (!/^permissions:/m.test(h)) add("no-top-level-permissions");
  if (/permissions:\s*(write-all|write)\s*$/m.test(h) || /:\s*write-all\b/.test(h)) add("write-all");
  const bw = writeScopes(b), hw = writeScopes(h);
  for (const [scope, n] of Object.entries(hw)) if (n > (bw[scope] ?? 0)) add(`permission+${scope}`);

  for (const s of minus(setOf(/secrets\.([A-Za-z0-9_]+)/g, h), setOf(/secrets\.([A-Za-z0-9_]+)/g, b))) add(`secret+${s}`);
  for (const re of [/secrets\[/g, /toJSON\(\s*secrets\s*\)/g, /secrets:\s*inherit/g]) if (count(re, h) > count(re, b)) add("secret+dynamic");
  const env = (t) => setOf(/^\s*environment:\s*(?:name:\s*)?["']?([^\s"'#]+)/gm, t);
  for (const e of minus(env(h), env(b))) add(`environment+${e}`);
  if (count(/self-hosted/g, h) > count(/self-hosted/g, b)) add("self-hosted");

  const hu = actionUses(head), bu = actionUses(base ?? "");
  if (hu.unpinned.length) add(`unpinned:${hu.unpinned[0]}`);
  // GitHub's own actions (actions/*) are allowed in new places, still SHA-pinned; any other publisher must already be
  // used by this file's base version
  for (const r of minus(hu.repos, bu.repos)) if (!r.startsWith("actions/")) add(`action+${r}`);

  if (/pull_request\.head\.(sha|ref)|refs\/pull\/|head\.repo\.full_name|allow-unsafe-pr-checkout/.test(h)) add("pr-checkout");
  if (count(/continue-on-error:\s*true/g, h) > count(/continue-on-error:\s*true/g, b)) add("continue-on-error");

  if (path === ".github/workflows/ci.yml") {
    const live = h.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    for (const re of CI_REQUIRED) if (!re.test(live)) add("ci-gate-removed");
  }
  return reasons;
}
