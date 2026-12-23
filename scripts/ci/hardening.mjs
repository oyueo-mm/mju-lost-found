/**
 * Merge hardening (docs/operations/HARDENING.md, owner decision D of 2026-12-17). Pure helpers shared by the executor
 * (merge-executor.mjs), the owner approval workflow (owner-approval.mjs) and the integrity watch (integrity-watch.mjs).
 *
 * After the owner's one-time setup (.github/tools/setup/hardening-setup.mjs):
 *   - the `vercel` and `production` rulesets have NO bypass actors and require `merge-guard` from the auto-merge App's
 *     integration id (MJU_AUTOMERGE_APP_ID) plus `verify` from GitHub Actions;
 *   - the App posts `merge-guard` (MJU_GUARD_SOURCE=app), re-making the decision with vercel's code;
 *   - a PR that only the owner may merge gets an approval request in environment `owner-approval` (GitHub web/mobile:
 *     "Review deployments" → Approve). After the approval the App records `MJU-FIND-OWNER-APPROVED` for that exact head
 *     and the executor merges it like any other PR (merge-test on the current vercel tip, SHA-pinned merge);
 *   - integrity-watch checks every commit that reached vercel/production since the switch: each must be the merge commit
 *     of a PR the App merged, and the rules must still be in force. A finding freezes the executor until the owner clears
 *     it through the same approval environment.
 * Sessions hold the owner's identity (the cloud proxy adds it), but no identity can merge without the App's status, the
 * App's key lives only in environment `automerge` (deployment branch vercel), and approvals need the owner in person.
 */

export const OWNER_APPROVED = /^MJU-FIND-OWNER-APPROVED pr=(\d{1,9}) sha=([0-9a-f]{40}) run=(\d{1,15})(?:\s|$)/;
export const INTEGRITY_FREEZE = /^MJU-INTEGRITY freeze (?:key=)?([A-Za-z0-9:._,\/-]{1,200})/;
export const INTEGRITY_CLEAR = /^MJU-INTEGRITY clear run=(\d{1,15})/;
export const ACTIONS_APP_ID = 15368; // GitHub Actions (integration id of statuses and check runs posted by GITHUB_TOKEN)
export const GUARD_CONTEXT = "merge-guard";

/** Pure. Run id of the App's owner-approval record for this PR head, or null. */
export function ownerApprovedRun(comments, n, head, botLogin) {
  if (!botLogin) return null;
  for (const c of [...(comments ?? [])].reverse()) {
    if (c?.user?.login !== botLogin) continue;
    const m = OWNER_APPROVED.exec(String(c.body ?? ""));
    if (m && Number(m[1]) === n && m[2] === head) return Number(m[3]);
  }
  return null;
}

/** Pure. A PR the owner must merge and nothing else holds: only the owner's approval is missing. */
export function awaitsOwnerOnly(guard, readiness) {
  return guard?.state === "pending" && (guard.owner?.length ?? 0) > 0 && !(guard.ops?.length) && !(readiness?.blockers?.length) && !(readiness?.waiting?.length);
}

/**
 * Pure. Why a PR that has owner reasons gets no approval request (awaitsOwnerOnly is false): its state, operations codes,
 * readiness blockers and waits, in that order. [] when the PR has no owner reasons or awaits only the owner. The executor
 * logs it and ops-brief reports it, so a missing request is never silent (2026-12-22: #157 had none and the log showed
 * only the owner reasons).
 * @param {any} guard @param {any} readiness @returns {string[]}
 */
export function ownerOnlyGap(guard, readiness) {
  if (!(guard?.owner?.length)) return [];
  const code = (x) => String(x?.code ?? x);
  return [
    ...(guard.state === "pending" ? [] : [`state:${guard.state}`]),
    ...(guard.ops ?? []).map(String),
    ...(readiness?.blockers ?? []).map((b) => `blocker:${code(b)}`),
    ...(readiness?.waiting ?? []).map((w) => `waiting:${code(w)}`),
  ];
}

/** Pure. With the owner's approval for this exact head, the owner reasons are satisfied (the decision is re-made each run). */
export function withOwnerApproval(guard, readiness, run) {
  if (!run || !awaitsOwnerOnly(guard, readiness)) return guard;
  const head = ` (head ${String(readiness.head ?? "").slice(0, 7)})`;
  return { ...guard, state: "success", description: `소유자 승인 병합 가능 run=${run}${head}`, owner: [], approvedOwner: guard.owner, ownerApproved: run, autoEligible: true };
}

/** Pure. The App's newest `merge-guard` status on a commit (statuses list, newest first). */
export function appGuardStatus(statuses, botLogin) {
  return (statuses ?? []).find((s) => s?.context === GUARD_CONTEXT && s?.creator?.login === botLogin) ?? null;
}

/** Pure. Post again only when the App's status differs (GitHub keeps 1,000 statuses per commit and context). */
export function appStatusChanged(cur, guard) {
  return !cur || cur.state !== guard.state || cur.description !== guard.description;
}

/**
 * Pure. Freeze state from the integrity issues (label mju-integrity) and their comments. A freeze record by anyone counts
 * (freezing is the safe direction); only the App's clear record (posted after the owner's approval) lifts it.
 * @param {{ number: number, body?: string, user?: any, created_at?: string, comments?: any[] }[]} issues
 */
export function frozenState(issues, botLogin) {
  let freeze = null, clear = null;
  for (const is of issues ?? []) {
    const entries = [{ body: is.body, user: is.user, created_at: is.created_at }, ...(is.comments ?? [])];
    for (const c of entries) {
      const body = String(c?.body ?? "");
      const at = String(c?.created_at ?? "");
      const f = INTEGRITY_FREEZE.exec(body);
      if (f && (!freeze || at > freeze.at)) freeze = { at, key: f[1], issue: is.number };
      if (INTEGRITY_CLEAR.test(body) && c?.user?.login === botLogin && (!clear || at > clear.at)) clear = { at, issue: is.number };
    }
  }
  const frozen = Boolean(freeze && (!clear || clear.at < freeze.at));
  return { frozen, freeze, clear };
}

/**
 * Pure. The rules GitHub enforces on a branch (GET repos/{r}/rules/branches/{b}) still require a PR, `verify` from
 * GitHub Actions and `merge-guard` from the App. Bypass actors are not visible here; a bypass merge shows up in
 * integrityFindings as a merge the App did not make.
 */
export function rulesProblems(rules, appId) {
  const list = Array.isArray(rules) ? rules : [];
  const out = [];
  if (!list.some((r) => r.type === "pull_request")) out.push("pull-request-rule-missing");
  const checks = list.filter((r) => r.type === "required_status_checks").flatMap((r) => r.parameters?.required_status_checks ?? []);
  if (!checks.some((c) => c.context === "verify")) out.push("verify-not-required");
  const guard = checks.filter((c) => c.context === GUARD_CONTEXT);
  if (!guard.length) out.push("merge-guard-not-required");
  else if (appId && !guard.some((c) => Number(c.integration_id) === Number(appId))) out.push("merge-guard-source-not-app");
  if (!list.some((r) => r.type === "non_fast_forward")) out.push("force-push-allowed");
  if (!list.some((r) => r.type === "deletion")) out.push("deletion-allowed");
  return out;
}

/**
 * Pure. Every first-parent commit that reached the branch since the switch must be the merge commit of a PR that the
 * App merged (merged_by = the App's bot). Anything else is a merge without the checks (an admin bypass, a direct push,
 * a merge by another identity).
 * On production, the owner's merge of a release the owner approved (approvedRelease) is not a finding either.
 * @param {{ sha: string, date: string, parents: number, pr: null | { number: number, merged_by?: string, merge_commit_sha?: string, head_sha?: string }, release?: any }[]} commits
 */
export function integrityFindings(branch, commits, { botLogin, since }) {
  const out = [];
  for (const c of commits ?? []) {
    if (since && String(c.date) < since) continue;
    if (!c.pr) { out.push(`${branch}:${c.sha.slice(0, 12)}:no-pr`); continue; }
    if (c.pr.merge_commit_sha !== c.sha) { out.push(`${branch}:${c.sha.slice(0, 12)}:not-merge-commit#${c.pr.number}`); continue; }
    if (c.pr.merged_by !== botLogin && !approvedRelease(branch, c)) out.push(`${branch}:${c.sha.slice(0, 12)}:merged-by-${c.pr.merged_by ?? "unknown"}#${c.pr.number}`);
  }
  return out;
}

/**
 * The App's record that the owner approved a release in environment `owner-approval` (owner-approval.mjs apply). The
 * App cannot update `production` (ruleset "delivery: branches admin-only" lets only admins do that; 2026-12-23 #162:
 * the App's merge got HTTP 405), so the owner merges the release PR; this record is what makes that merge legitimate.
 */
export const RELEASE_APPROVED = /^MJU-FIND-RELEASE-APPROVED pr=(\d{1,9}) sha=([0-9a-f]{40}) run=(\d{1,15})(?:\s|$)/;

/**
 * Pure. A production merge commit that is exactly the release the owner approved: the App's RELEASE_APPROVED record
 * on that PR names the PR's head at merge, the merge commit has two parents and its second is that head, and its tree
 * is that head's tree (the release branch already contained production, so the merge changes nothing else). Anything
 * that differs, or a record that could not be read, is not an approved release and stays a finding.
 * c.release = { approvalPr, approvedSha, approvedTree, parentShas, tree } (integrity-watch.mjs loadBranch)
 */
export function approvedRelease(branch, c) {
  const r = c?.release;
  if (branch !== "production" || !r || !c.pr) return false;
  const p = r.parentShas ?? [];
  return r.approvalPr === c.pr.number && /^[0-9a-f]{40}$/.test(String(r.approvedSha)) && p.length === 2 && !!p[0] && p[1] === r.approvedSha
    && c.pr.head_sha === r.approvedSha && !!r.tree && r.tree === r.approvedTree;
}

/** Pure. The approved head named by the App's release record on a PR (the newest one), or null. */
export function releaseApprovalSha(comments, n, botLogin) {
  if (!botLogin) return null;
  for (const c of [...(comments ?? [])].reverse()) {
    if (c?.user?.login !== botLogin) continue;
    const m = RELEASE_APPROVED.exec(String(c.body ?? ""));
    if (m && Number(m[1]) === n) return m[2];
  }
  return null;
}

/** Findings a later read can disprove: a merge whose PR GitHub did not return, or rules it did not return. */
export const RECHECKABLE_FINDING = /^(vercel|production):(?:([0-9a-f]{12}):no-pr|rules-unreadable)$/;

/**
 * Pure. The current freeze, when every record of it is the integrity watch's own and every finding in it is a lookup
 * kind (RECHECKABLE_FINDING), so that a fresh read can show it was a false alarm (2026-12-21, issue #147: a transient
 * commits/{sha}/pulls answer froze all merging until the owner approved). Null otherwise: a freeze anyone else posted,
 * a merge by another identity, a merge that is not a PR's merge commit, or any rules problem stays for the owner.
 * @returns {{ issue: number, findings: string[] } | null}
 */
export function recheckableFreeze(issues, botLogin, watchBot) {
  const st = frozenState(issues, botLogin);
  if (!st.frozen) return null;
  const since = st.clear?.at ?? "";
  const findings = [];
  for (const is of issues ?? []) {
    for (const c of [{ body: is.body, user: is.user, created_at: is.created_at }, ...(is.comments ?? [])]) {
      const body = String(c?.body ?? "");
      if (!INTEGRITY_FREEZE.test(body) || String(c?.created_at ?? "") <= since) continue;
      if (c?.user?.login !== watchBot) return null;
      const lines = [...body.matchAll(/^- finding: (\S+)$/gm)].map((m) => m[1]);
      if (!lines.length || !lines.every((f) => RECHECKABLE_FINDING.test(f))) return null;
      findings.push(...lines);
    }
  }
  return findings.length ? { issue: st.freeze.issue, findings: [...new Set(findings)] } : null;
}

/**
 * Pure. Merging may go on: the freeze read right before the merge is none, or exactly the freeze this run disproved
 * (same record time and key). A freeze posted since (a real alert, or a new lookup alert) stops this run.
 */
export function freezeUnchanged(now, disproved) {
  if (!now?.frozen) return true;
  return Boolean(disproved && now.freeze?.at === disproved.at && now.freeze?.key === disproved.key);
}

/** Pure. A clear request for this alert issue was made at or after the freeze (one request per freeze). */
export function clearRequestedSince(runs, issue, at) {
  const name = approvalRunName("clear", issue, "");
  return (runs ?? []).some((r) => String(r?.display_title ?? r?.name ?? "").includes(name) && String(r?.created_at ?? "") >= String(at ?? ""));
}

/** Pure. A short run name the dedupe can find again: "소유자 승인 merge #12@abcdef1". */
export const approvalRunName = (kind, n, sha) => `소유자 승인 ${kind} #${n}@${String(sha).slice(0, 7)}`;
/**
 * Pure. An approval request for this PR head was already made (waiting, approved, rejected or expired): one request per
 * head, so a rejection is not asked again until the PR changes.
 */
export function approvalRequested(runs, kind, n, sha) {
  const name = approvalRunName(kind, n, sha);
  return (runs ?? []).some((r) => String(r?.display_title ?? r?.name ?? "").includes(name));
}

/**
 * Pure. Newest owner-approval run of this PR head, or null. An approval is asked once per head, so when that run's apply
 * job fails nothing else would say so (2026-12-23 #179: unnoticed for over an hour).
 */
export function failedApprovalCandidate(runs, kind, n, sha) {
  const name = approvalRunName(kind, n, sha);
  const run = (runs ?? []).filter((r) => String(r?.display_title ?? r?.name ?? "").includes(name))
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0];
  return run?.status === "completed" && run.conclusion !== "success" ? run : null;
}

/** Pure. The owner approved but the apply job did not finish (a rejected request skips apply, so it is not reported). */
export function applyFailed(jobs) {
  return (jobs ?? []).some((j) => j?.name === "apply" && ["failure", "timed_out", "cancelled"].includes(j.conclusion));
}

