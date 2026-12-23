/**
 * GET-only GitHub REST reader shared by the agent status tools (docs/operations/AI-RESOURCE-POLICY.md).
 * Ported from YachtLab scripts/ci/delivery-api.mjs WITHOUT its write helper: nothing in the MJU Find status tools can
 * merge, update a branch, approve, enable auto-merge or dispatch a workflow. Every request is `gh api -X GET`.
 *
 * REST only (the cloud GitHub proxy refuses GraphQL) and explicit `page=N` paging (`--paginate` can stop silently).
 * Only repositories under oyueo-mm/ are read. The token stays inside `gh`; nothing here prints it.
 */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { pickInheritable, samePrChange } from "./verification.mjs";
import { dependsOn } from "./merge-readiness.mjs";

export const DEFAULT_REPO = "oyueo-mm/mju-lost-found";
const execFileAsync = promisify(execFile);

export function repoFromArgs(args) {
  const i = args.indexOf("--repo");
  const repo = i >= 0 ? args[i + 1] : process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO;
  if (!/^oyueo-mm\/[A-Za-z0-9._-]+$/.test(repo ?? "")) throw new Error(`repository must be oyueo-mm/<name>, got ${repo}`);
  return repo;
}

function assertPath(path) {
  if (!/^repos\/oyueo-mm\/[^\s]+$/.test(path)) throw new Error(`refusing to read ${path}: only repos/oyueo-mm/... paths`);
}

const rowsOf = (data) => (Array.isArray(data) ? data : data && typeof data === "object" ? (Object.values(data).find(Array.isArray) ?? [data]) : []);
const pageUrl = (path, page) => `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`;

export function ghGet(path, { maxPages = 1 } = {}) {
  assertPath(path);
  if (maxPages === 1) return JSON.parse(execFileSync("gh", ["api", "-X", "GET", path], { encoding: "utf8", maxBuffer: 64 << 20 }));
  const out = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const rows = rowsOf(JSON.parse(execFileSync("gh", ["api", "-X", "GET", pageUrl(path, page)], { encoding: "utf8", maxBuffer: 64 << 20 })));
    out.push(...rows);
    if (rows.length < 100) break;
  }
  return out;
}

export async function ghGetAsync(path, { maxPages = 1 } = {}) {
  assertPath(path);
  const read = async (url) => JSON.parse((await execFileAsync("gh", ["api", "-X", "GET", url], { encoding: "utf8", maxBuffer: 64 << 20 })).stdout);
  if (maxPages === 1) return read(path);
  const out = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const rows = rowsOf(await read(pageUrl(path, page)));
    out.push(...rows);
    if (rows.length < 100) break;
  }
  return out;
}

/** Raw text (job logs). GET only. */
export function ghGetText(path) {
  assertPath(path);
  return execFileSync("gh", ["api", "-X", "GET", path], { encoding: "utf8", maxBuffer: 128 << 20 });
}

/** Run `fn` over `items` with at most `limit` in flight; results keep the input order. */
export async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Everything merge-readiness.evaluate needs for one PR, read in parallel. */
export async function loadPr(repo, n) {
  const pr = await ghGetAsync(`repos/${repo}/pulls/${n}`);
  const [files, checkRunsPage, comments, reviews] = await Promise.all([
    ghGetAsync(`repos/${repo}/pulls/${n}/files`, { maxPages: 30 }),
    ghGetAsync(`repos/${repo}/commits/${pr.head.sha}/check-runs?filter=latest&per_page=100`),
    ghGetAsync(`repos/${repo}/issues/${n}/comments`, { maxPages: COMMENT_PAGES }),
    ghGetAsync(`repos/${repo}/pulls/${n}/reviews`, { maxPages: 2 }),
  ]);
  // Anyone can comment on a public repository: if not every comment was read, a later owner `fail` record could be
  // missing, so the verification is treated as unreadable (merge-readiness: waiting, never ready).
  const commentsComplete = comments.length < COMMENT_PAGES * 100 && comments.length >= (Number.isInteger(pr.comments) ? pr.comments : 0);
  // prerequisite PRs named in the body (merge-readiness.dependsOn); a read error is reported, never treated as merged
  const dependencies = await Promise.all(dependsOn(pr.body, pr.number).map(async (number) => {
    try {
      const d = await ghGetAsync(`repos/${repo}/pulls/${number}`);
      return { number, state: d.state, merged: d.merged === true };
    } catch {
      return { number, error: true };
    }
  }));
  return { pr, files, checkRuns: checkRunsPage.check_runs ?? [], comments, reviews, commentsComplete, dependencies, inherited: commentsComplete ? await inheritedRecord(repo, pr, comments) : null };
}

export const COMMENT_PAGES = 30;

/**
 * The newest clean record for an earlier head of this PR, when the later head only merged the base branch in: the
 * current head descends from the recorded one and the PR's own diff (three-dot compare against the base, hunk headers
 * ignored) is identical at both heads with fully readable patches. Any error, truncation or difference ⇒ null.
 */
export async function inheritedRecord(repo, pr, comments) {
  const older = pickInheritable(comments, pr.head.sha);
  if (!older) return null;
  try {
    const between = await ghGetAsync(`repos/${repo}/compare/${older.sha}...${pr.head.sha}`);
    if (between.status !== "ahead") return null;
    // Only merge commits (the base merged in) may sit between the recorded head and now: an ordinary commit that
    // moves the same +/- lines elsewhere would otherwise inherit the record.
    const commits = between.commits ?? [];
    if (!commits.length || commits.length !== between.total_commits || commits.some((c) => (c.parents?.length ?? 0) < 2)) return null;
    const [then, now] = await Promise.all([
      ghGetAsync(`repos/${repo}/compare/${pr.base.ref}...${older.sha}`),
      ghGetAsync(`repos/${repo}/compare/${pr.base.ref}...${pr.head.sha}`),
    ]);
    const complete = (c) => Array.isArray(c.files) && c.files.length < 300;
    return samePrChange(then.files, now.files, { complete: complete(then) && complete(now) }) ? { ...older } : null;
  } catch {
    return null;
  }
}
