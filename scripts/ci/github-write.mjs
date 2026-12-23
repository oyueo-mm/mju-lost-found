/**
 * The ONLY GitHub writes the MJU Find delivery automation makes (docs/operations/AUTO-MERGE.md §4). Everything else in
 * scripts/ci is GET-only (github-read.mjs). Each helper is narrow on purpose and refuses anything outside its job:
 *
 *   postGuardStatus   commit status `merge-guard` on one SHA                      (merge-guard.yml, GITHUB_TOKEN)
 *   disableAutoMerge  turn GitHub auto-merge OFF for one PR                       (merge-guard.yml, GITHUB_TOKEN)
 *   enableAutoMerge   turn GitHub auto-merge ON (merge commit) for one PR         (agent session, owner identity)
 *   closeSuperseded   close one Dependabot PR with an explanatory comment         (dependabot-cleanup.yml, GITHUB_TOKEN)
 *   mergePr           merge one eligible PR, pinned to its head SHA               (auto-merge.yml, auto-merge App token)
 *   retargetBase      stacked PR → base vercel once its old base is in vercel     (auto-merge.yml, auto-merge App token)
 *   postNotice        one marked PR comment (conflict, merge-test failed, ...)    (auto-merge.yml, GITHUB_TOKEN)
 *   dispatchMergeTest ci.yml merge-test of a PR head on the current vercel tip    (auto-merge.yml, GITHUB_TOKEN)
 *   rerunFailedJobs   re-run a cancelled / timed-out first CI attempt             (auto-merge.yml, GITHUB_TOKEN)
 *
 * Hardening (docs/operations/HARDENING.md, MJU_GUARD_SOURCE=app):
 *   postAppGuardStatus    required `merge-guard` from the App (ruleset pins its integration id) (auto-merge.yml, App)
 *   postAppProbeStatus    `merge-guard-probe` (never required): setup pre-check, statuses-only token (auto-merge.yml probe, App)
 *   dispatchOwnerApproval owner-approval.yml run that waits in environment `owner-approval`    (auto-merge.yml, GITHUB_TOKEN)
 *   dispatchClear         owner-approval.yml kind=clear for an integrity freeze               (integrity-watch.yml, GITHUB_TOKEN)
 *   dispatchExecutor      start auto-merge.yml once more after an owner approval              (owner-approval.yml, GITHUB_TOKEN)
 *   postAppComment        MJU-FIND-OWNER-APPROVED / -RELEASE-APPROVED / MJU-INTEGRITY clear record, as the App    (owner-approval.yml, App)
 *   postIntegrityAlert    mju-integrity issue + MJU-INTEGRITY freeze record                   (integrity-watch.yml, GITHUB_TOKEN)
 * With MJU_GUARD_SOURCE=app, merge-guard.yml posts `merge-guard/decision` (informational) instead of `merge-guard`.
 *
 * Nothing here approves, pushes, updates a branch, approves a deployment or touches settings, rulesets, environments,
 * secrets or collaborators. Merges happen only in auto-merge.yml, with the decision re-made there by vercel's code
 * (merge-executor.mjs) and GitHub's ruleset still enforcing `verify` + `merge-guard`. Auto-merge is never turned on
 * from Actions: a merge made by GITHUB_TOKEN does not start the `vercel` push workflows (CI, Preview), which is why the
 * executor merges with a GitHub App token and agents enable auto-merge with the owner identity.
 * Callers decide WHETHER to write (dry-run gates live in the callers and the workflows' `vars.*` switches).
 */
import { execFileSync } from "node:child_process";

export const GUARD_CONTEXT = "merge-guard";
export const MERGE_METHOD = "merge"; // merge commits keep verification inheritance (samePrChange) and the PR parent readable

const REPO = /^oyueo-mm\/[A-Za-z0-9._-]+$/;
function assertRepo(repo) {
  if (!REPO.test(repo ?? "")) throw new Error(`refusing to write outside oyueo-mm/: ${repo}`);
}

function gh(args, input) {
  return execFileSync("gh", ["api", ...args], { encoding: "utf8", input, stdio: [input ? "pipe" : "ignore", "pipe", "inherit"], maxBuffer: 16 << 20 });
}

function rest(method, path, body) {
  return gh(["-X", method, path, "--input", "-"], JSON.stringify(body ?? {}));
}

/**
 * Where the required `merge-guard` status comes from (docs/operations/HARDENING.md). With MJU_GUARD_SOURCE=app (set by
 * the owner's one-time hardening setup together with the ruleset that requires `merge-guard` from the auto-merge App's
 * integration id), the executor posts `merge-guard` with the App token and merge-guard.yml's GITHUB_TOKEN decision moves
 * to `merge-guard/decision`: a workflow pushed on any branch also holds a GITHUB_TOKEN that can post statuses as
 * GitHub Actions, so only the App's status can be required. Before the switch nothing changes.
 */
export const DECISION_CONTEXT = "merge-guard/decision";
export const guardSourceApp = (env = process.env) => env.MJU_GUARD_SOURCE === "app";
export const decisionContext = (env = process.env) => (guardSourceApp(env) ? DECISION_CONTEXT : GUARD_CONTEXT);

/** state: success | pending | failure | error. Description is cut to GitHub's 140 characters. GITHUB_TOKEN. */
export function postGuardStatus(repo, sha, { state, description, targetUrl = null, context = GUARD_CONTEXT }) {
  assertRepo(repo);
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error(`bad sha ${sha}`);
  if (!["success", "pending", "failure", "error"].includes(state)) throw new Error(`bad state ${state}`);
  if (![GUARD_CONTEXT, DECISION_CONTEXT].includes(context)) throw new Error(`bad context ${context}`);
  const body = { state, context, description: String(description ?? "").slice(0, 140) };
  if (targetUrl) body.target_url = targetUrl;
  return rest("POST", `repos/${repo}/statuses/${sha}`, body);
}

/** Actions only (GraphQL works there; the cloud-session proxy refuses GraphQL). */
export function disableAutoMerge(repo, nodeId) {
  assertRepo(repo);
  if (process.env.GITHUB_ACTIONS !== "true") throw new Error("disableAutoMerge runs only inside GitHub Actions (merge-guard.yml)");
  if (!/^[A-Za-z0-9_=-]+$/.test(nodeId ?? "")) throw new Error("bad node id");
  return gh(["graphql", "-f", "query=mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){clientMutationId}}", "-f", `id=${nodeId}`]);
}

/** `gh api` with stderr captured (to tell a 404 from other failures); stderr is echoed on failure. */
function ghQuiet(args, input) {
  try {
    return execFileSync("gh", ["api", ...args], { encoding: "utf8", input, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"], maxBuffer: 16 << 20 });
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err?.stderr) process.stderr.write(String(err.stderr));
    throw e;
  }
}

/** A gh failure that is GitHub's (or the proxy's) "this route does not exist here". Pure. @param {unknown} e */
export const isRouteMissing = (e) => /HTTP 404|Not Found/.test(String(/** @type {any} */ (e)?.stderr ?? /** @type {any} */ (e)?.message ?? ""));

/**
 * Agent session only. The cloud GitHub proxy offers a REST route for auto-merge (GraphQL is refused there); on the
 * owner's PC that route does not exist (404), and plain GitHub turns auto-merge on only through GraphQL, which works
 * there. Same PR, same merge method either way; the caller (merge-watch enable) has already checked eligibility.
 */
export function enableAutoMerge(repo, n) {
  assertRepo(repo);
  if (process.env.GITHUB_ACTIONS === "true") throw new Error("auto-merge is never enabled from Actions: a GITHUB_TOKEN merge starts no vercel workflows");
  if (!Number.isInteger(n) || n <= 0) throw new Error("bad PR number");
  try {
    return ghQuiet(["-X", "PUT", `repos/${repo}/pulls/${n}/ccr/auto_merge`, "--input", "-"], JSON.stringify({ merge_method: MERGE_METHOD }));
  } catch (e) {
    if (!isRouteMissing(e)) throw e;
  }
  const nodeId = JSON.parse(ghQuiet(["-X", "GET", `repos/${repo}/pulls/${n}`])).node_id;
  if (!/^[A-Za-z0-9_=-]+$/.test(nodeId ?? "")) throw new Error("bad node id");
  return ghQuiet(["graphql", "-f", `query=mutation($id:ID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:${MERGE_METHOD.toUpperCase()}}){clientMutationId}}`, "-f", `id=${nodeId}`]);
}

// ------------------------------------------------------------------ auto-merge executor (merge-executor.mjs)
// Called only from .github/workflows/auto-merge.yml (GITHUB_ACTIONS=true), never from an agent session. Two tokens:
//   GH_TOKEN          the job's GITHUB_TOKEN: notices (PR comments), merge-test dispatch, CI re-run
//   MJU_MERGE_TOKEN   the auto-merge GitHub App installation token (environment `automerge`): merge, retarget.
//                     A merge by a GitHub App starts the vercel push workflows (CI → Preview); GITHUB_TOKEN would not.
// The App is NOT a ruleset bypass actor: GitHub still enforces PR + `verify` + `merge-guard` on every merge.

function actionsOnly(what) {
  if (process.env.GITHUB_ACTIONS !== "true") throw new Error(`${what} runs only inside GitHub Actions (auto-merge.yml)`);
}

function ghApp(args, input) {
  const token = process.env.MJU_MERGE_TOKEN;
  if (!token) throw new Error("MJU_MERGE_TOKEN (auto-merge App token) is not set");
  return execFileSync("gh", ["api", ...args], { encoding: "utf8", input, env: { ...process.env, GH_TOKEN: token }, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"], maxBuffer: 16 << 20 });
}

const sha40 = (s) => /^[0-9a-f]{40}$/.test(s ?? "");

/**
 * Merge one PR into vercel with a merge commit, pinned to the head SHA the executor evaluated: GitHub refuses (409)
 * when the head moved, and refuses (405) when the ruleset's required checks are not met. Returns the merge commit SHA.
 */
export function mergePr(repo, n, headSha, title) {
  assertRepo(repo);
  actionsOnly("mergePr");
  if (!Number.isInteger(n) || n <= 0 || !sha40(headSha)) throw new Error("bad merge request");
  const body = { sha: headSha, merge_method: MERGE_METHOD, commit_title: String(title ?? `Merge pull request #${n}`).slice(0, 250) };
  return JSON.parse(ghApp(["-X", "PUT", `repos/${repo}/pulls/${n}/merge`, "--input", "-"], JSON.stringify(body))).sha;
}

/** Point a stacked PR at vercel once its old base is fully contained in vercel (the executor checked that). */
export function retargetBase(repo, n) {
  assertRepo(repo);
  actionsOnly("retargetBase");
  if (!Number.isInteger(n) || n <= 0) throw new Error("bad PR number");
  return ghApp(["-X", "PATCH", `repos/${repo}/pulls/${n}`, "--input", "-"], JSON.stringify({ base: "vercel" }));
}

/** One PR comment carrying a hidden marker (so it is posted once per key). GITHUB_TOKEN. */
export function postNotice(repo, n, key, text) {
  assertRepo(repo);
  actionsOnly("postNotice");
  if (!/^[a-z-]+:[0-9a-f:]+$/.test(key ?? "")) throw new Error(`bad notice key ${key}`);
  return rest("POST", `repos/${repo}/issues/${n}/comments`, { body: `${text}\n\n<!-- mju-automerge:${key} -->` });
}

/** Start ci.yml on vercel in merge-test mode: PR head merged onto the current vercel tip, full quality gate. */
export function dispatchMergeTest(repo, n, headSha) {
  assertRepo(repo);
  actionsOnly("dispatchMergeTest");
  if (!Number.isInteger(n) || n <= 0 || !sha40(headSha)) throw new Error("bad merge-test request");
  return rest("POST", `repos/${repo}/actions/workflows/ci.yml/dispatches`, { ref: "vercel", inputs: { pr: String(n), head: headSha } });
}

/** Re-run the failed jobs of one CI run (only for cancelled / timed-out first attempts, the executor checks). */
export function rerunFailedJobs(repo, runId) {
  assertRepo(repo);
  actionsOnly("rerunFailedJobs");
  if (!Number.isInteger(runId) || runId <= 0) throw new Error("bad run id");
  return rest("POST", `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`, {});
}

/** Close one Dependabot PR that is already applied on `vercel`. Reversible (reopen). */
export function closeSuperseded(repo, pr, comment) {
  assertRepo(repo);
  if (pr?.user?.login !== "dependabot[bot]") throw new Error(`#${pr?.number}: only Dependabot PRs are closed automatically`);
  rest("POST", `repos/${repo}/issues/${pr.number}/comments`, { body: comment });
  return rest("PATCH", `repos/${repo}/pulls/${pr.number}`, { state: "closed" });
}

// ------------------------------------------------------------------ hardening (docs/operations/HARDENING.md)
// App-sourced merge-guard, owner approval through environment `owner-approval`, integrity freeze. Actions only.

/**
 * The required `merge-guard` status, posted with the auto-merge App token (MJU_GUARD_SOURCE=app). The ruleset requires
 * it from the App's integration id, so neither a session (owner identity, Claude App) nor any workflow's GITHUB_TOKEN can
 * stand in for it. The state is the executor's own decision, re-made by vercel's code.
 */
export function postAppGuardStatus(repo, sha, { state, description, targetUrl = null }) {
  assertRepo(repo);
  actionsOnly("postAppGuardStatus");
  if (!sha40(sha)) throw new Error(`bad sha ${sha}`);
  if (!["success", "pending", "failure"].includes(state)) throw new Error(`bad state ${state}`);
  const body = { state, context: GUARD_CONTEXT, description: String(description ?? "").slice(0, 140) };
  if (targetUrl) body.target_url = targetUrl;
  return ghApp(["-X", "POST", `repos/${repo}/statuses/${sha}`, "--input", "-"], JSON.stringify(body));
}

/** Context of the App's status-posting probe: never required by a ruleset, so it decides nothing. */
export const PROBE_CONTEXT = "merge-guard-probe";

/**
 * The setup's pre-check (hardening-setup.mjs, before any variable or ruleset change): the App posts one success status
 * with PROBE_CONTEXT on the vercel commit of the run. Called by auto-merge.yml's `probe` job, whose App token has
 * statuses write only (it cannot merge), so the probe never needs the hardened rules the executor insists on.
 */
export function postAppProbeStatus(repo, sha, { runId, targetUrl = null }) {
  assertRepo(repo);
  actionsOnly("postAppProbeStatus");
  if (!sha40(sha)) throw new Error(`bad sha ${sha}`);
  if (!/^[0-9]{1,20}$/.test(String(runId ?? ""))) throw new Error(`bad run id ${runId}`);
  const body = { state: "success", context: PROBE_CONTEXT, description: `App 상태 게시 시험 (run ${runId}), 병합 판정과 무관` };
  if (targetUrl) body.target_url = targetUrl;
  return ghApp(["-X", "POST", `repos/${repo}/statuses/${sha}`, "--input", "-"], JSON.stringify(body));
}

/** Owner approval request (owner-approval.yml waits for the owner in environment `owner-approval`). GITHUB_TOKEN. */
export function dispatchOwnerApproval(repo, n, sha, kind = "merge") {
  assertRepo(repo);
  actionsOnly("dispatchOwnerApproval");
  if (!Number.isInteger(n) || n <= 0 || !sha40(sha) || !["merge", "release"].includes(kind)) throw new Error("bad owner approval request");
  return rest("POST", `repos/${repo}/actions/workflows/owner-approval.yml/dispatches`, { ref: "vercel", inputs: { kind, pr: String(n), sha } });
}

/** Ask the owner to lift an integrity freeze (owner-approval.yml kind=clear on the alert issue). GITHUB_TOKEN. */
export function dispatchClear(repo, issue) {
  assertRepo(repo);
  actionsOnly("dispatchClear");
  if (!Number.isInteger(issue) || issue <= 0) throw new Error("bad issue number");
  return rest("POST", `repos/${repo}/actions/workflows/owner-approval.yml/dispatches`, { ref: "vercel", inputs: { kind: "clear", pr: String(issue), sha: "" } });
}

/** Start the executor once more (after an owner approval). GITHUB_TOKEN. */
export function dispatchExecutor(repo) {
  assertRepo(repo);
  actionsOnly("dispatchExecutor");
  return rest("POST", `repos/${repo}/actions/workflows/auto-merge.yml/dispatches`, { ref: "vercel" });
}

/**
 * One comment written as the auto-merge App (owner approval, release approval and integrity clear records). Only owner-approval.yml's
 * job after the environment approval calls it; the executor trusts these markers only from the App's bot account.
 */
export function postAppComment(repo, n, body) {
  assertRepo(repo);
  actionsOnly("postAppComment");
  if (!Number.isInteger(n) || n <= 0) throw new Error("bad issue number");
  if (!/^MJU-(FIND-OWNER-APPROVED|FIND-RELEASE-APPROVED|INTEGRITY) /.test(String(body ?? ""))) throw new Error("App comments carry an owner approval or integrity record only");
  return ghApp(["-X", "POST", `repos/${repo}/issues/${n}/comments`, "--input", "-"], JSON.stringify({ body }));
}

/** Integrity alert (integrity-watch.mjs): open or reuse the alert issue and add a freeze record. GITHUB_TOKEN. */
export function postIntegrityAlert(repo, issue, title, body) {
  assertRepo(repo);
  actionsOnly("postIntegrityAlert");
  if (!/^MJU-INTEGRITY freeze /.test(String(body ?? ""))) throw new Error("integrity alerts carry a freeze record");
  if (issue) return rest("POST", `repos/${repo}/issues/${issue}/comments`, { body });
  return rest("POST", `repos/${repo}/issues`, { title: String(title).slice(0, 200), body, labels: ["mju-integrity"], assignees: [repo.split("/")[0]] });
}
