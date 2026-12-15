/**
 * The ONLY GitHub writes the MJU Find delivery automation makes (docs/operations/AUTO-MERGE.md §4). Everything else in
 * scripts/ci is GET-only (github-read.mjs). Each helper is narrow on purpose and refuses anything outside its job:
 *
 *   postGuardStatus   commit status `merge-guard` on one SHA                      (merge-guard.yml, GITHUB_TOKEN)
 *   disableAutoMerge  turn GitHub auto-merge OFF for one PR                       (merge-guard.yml, GITHUB_TOKEN)
 *   enableAutoMerge   turn GitHub auto-merge ON (merge commit) for one PR         (agent session, owner identity)
 *   closeSuperseded   close one Dependabot PR with an explanatory comment         (dependabot-cleanup.yml, GITHUB_TOKEN)
 *
 * Nothing here merges, approves, pushes, updates a branch, dispatches a workflow, approves a deployment or touches
 * settings, rulesets, environments, secrets or collaborators. Auto-merge is never turned on from Actions: a merge made
 * by GITHUB_TOKEN does not start the `vercel` push workflows (CI, Preview), so it is always the owner identity.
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

/** state: success | pending | failure | error. Description is cut to GitHub's 140 characters. */
export function postGuardStatus(repo, sha, { state, description, targetUrl = null }) {
  assertRepo(repo);
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error(`bad sha ${sha}`);
  if (!["success", "pending", "failure", "error"].includes(state)) throw new Error(`bad state ${state}`);
  const body = { state, context: GUARD_CONTEXT, description: String(description ?? "").slice(0, 140) };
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

/** Close one Dependabot PR that is already applied on `vercel`. Reversible (reopen). */
export function closeSuperseded(repo, pr, comment) {
  assertRepo(repo);
  if (pr?.user?.login !== "dependabot[bot]") throw new Error(`#${pr?.number}: only Dependabot PRs are closed automatically`);
  rest("POST", `repos/${repo}/issues/${pr.number}/comments`, { body: comment });
  return rest("PATCH", `repos/${repo}/pulls/${pr.number}`, { state: "closed" });
}
