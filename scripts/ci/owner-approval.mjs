/**
 * Owner approval (docs/operations/HARDENING.md). Runs only in .github/workflows/owner-approval.yml on vercel.
 *
 * With the hardening in force no identity can merge without the auto-merge App's `merge-guard` status, so a PR that only
 * the owner may merge (reserved paths, policy, owner classes, release to production) waits for the owner's approval in
 * environment `owner-approval` instead of the former admin bypass. The owner taps "Approve" in GitHub (web or mobile);
 * sessions cannot (the cloud proxy refuses Actions approval paths, the session sandbox's broker refuses them too, and
 * the environment has no admin bypass).
 *
 *   node scripts/ci/owner-approval.mjs review   before the gate: is the request still valid? writes what is approved
 *   node scripts/ci/owner-approval.mjs apply    after the gate (environment automerge, App token): re-checks, then
 *                                               merge   → App record MJU-FIND-OWNER-APPROVED for that head + executor run
 *                                               release → App merge-guard success + App record MJU-FIND-RELEASE-APPROVED;
 *                                                         the owner merges on the PR page (the App cannot update production)
 *                                               clear   → App record MJU-INTEGRITY clear on the alert issue (unfreeze)
 * Inputs (env, validated): INPUT_KIND merge|release|clear, INPUT_PR number, INPUT_SHA 40 hex (merge/release).
 */
import { appendFileSync } from "node:fs";
import { evaluate } from "./merge-readiness.mjs";
import { guardDecision, loadApprovalChanges, loadWorkflowAudit, readIsolation } from "./merge-guard.mjs";
import { delegationOn, loadDelegationInput } from "./delegation.mjs";
import { awaitsOwnerOnly, frozenState } from "./hardening.mjs";

/** Pure. Validated inputs or an error string. */
export function parseInputs(env) {
  const kind = env.INPUT_KIND, pr = Number(env.INPUT_PR), sha = String(env.INPUT_SHA ?? "");
  if (!["merge", "release", "clear"].includes(kind)) return { error: `kind ${kind}` };
  if (!Number.isInteger(pr) || pr <= 0 || pr > 1e9) return { error: `pr ${env.INPUT_PR}` };
  if (kind !== "clear" && !/^[0-9a-f]{40}$/.test(sha)) return { error: "sha" };
  return { kind, pr, sha };
}

/** Pure. Release PR eligibility: same repository, base production, head unchanged, not draft, `verify` passed on it. */
/** Pure. The App's release approval record (hardening.RELEASE_APPROVED) with the owner's merge steps. */
export function releaseApprovedRecord(repo, n, sha, run) {
  return [
    `MJU-FIND-RELEASE-APPROVED pr=${n} sha=${sha} run=${run}`,
    "",
    `소유자가 환경 \`owner-approval\`에서 이 HEAD(${sha.slice(0, 7)})의 production 릴리스를 승인했습니다. 필수 \`merge-guard\`는 통과했습니다.`,
    `자동 병합 App은 production을 바꿀 수 없으므로(관리자 전용 규칙) 소유자가 직접 병합합니다: https://github.com/${repo}/pull/${n}`,
    `1. Commits 탭의 마지막 커밋이 ${sha.slice(0, 7)}인지 확인 2. "Merge pull request" → Create a merge commit(squash·rebase 금지) 3. 병합 커밋의 두 번째 부모가 ${sha.slice(0, 7)}인지 확인`,
    "HEAD가 바뀌면 이 승인은 무효이고 무결성 감시가 그 병합을 경보로 올립니다. Production 배포는 종전 절차대로입니다.",
  ].join("\n");
}

export function releaseProblems(pr, checkRuns, repo, sha) {
  const out = [];
  if (pr?.state !== "open") out.push("not-open");
  if (pr?.head?.repo?.full_name !== repo) out.push("fork");
  if (pr?.base?.ref !== "production") out.push(`base-${pr?.base?.ref}`);
  if (pr?.head?.sha !== sha) out.push("head-moved");
  if (pr?.draft) out.push("draft");
  const verify = (checkRuns ?? []).filter((c) => c.name === "verify").sort((a, b) => String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")))[0];
  if (verify?.status !== "completed" || verify?.conclusion !== "success") out.push("verify-not-passed");
  return out;
}

async function check(repo, gh, inp) {
  if (inp.kind === "clear") {
    const is = await gh.ghGetAsync(`repos/${repo}/issues/${inp.pr}`);
    if (!(is.labels ?? []).some((l) => l.name === "mju-integrity")) return { problems: ["not-integrity-issue"], lines: [] };
    const comments = await gh.ghGetAsync(`repos/${repo}/issues/${inp.pr}/comments?per_page=100`);
    const fz = frozenState([{ ...is, comments }], process.env.MJU_AUTOMERGE_BOT_LOGIN);
    return { problems: fz.frozen ? [] : ["not-frozen"], lines: [`무결성 경보 #${inp.pr}: ${is.title}`, `마지막 동결 기록: ${fz.freeze?.key ?? "-"}`, "승인하면 자동 병합 동결을 풉니다. 경보 내용(검사 없는 병합·규칙 변경)을 확인한 뒤 승인하세요."] };
  }
  const l = await gh.loadPr(repo, inp.pr);
  const head = [`PR #${inp.pr} ${l.pr.title}`, `https://github.com/${repo}/pull/${inp.pr}`, `base ${l.pr.base?.ref} ← ${l.pr.head?.ref} head ${String(l.pr.head?.sha).slice(0, 12)}`, `변경 파일 ${(l.files ?? []).length}개`];
  if (inp.kind === "release") return { problems: releaseProblems(l.pr, l.checkRuns, repo, inp.sha), lines: [...head, "승인하면 이 HEAD의 merge-guard를 통과시키고 승인 기록을 남깁니다. 병합은 소유자가 PR 페이지에서 직접 합니다(Create a merge commit, 배포는 종전대로 소유자 PC 절차)."] };
  const problems = [];
  if (l.pr.state !== "open") problems.push("not-open");
  if (l.pr.head?.repo?.full_name !== repo) problems.push("fork");
  if (l.pr.base?.ref !== "vercel") problems.push(`base-${l.pr.base?.ref}`);
  if (l.pr.head?.sha !== inp.sha) problems.push("head-moved");
  const readiness = evaluate(l);
  const isolation = await readIsolation(repo, gh.ghGetAsync);
  const approvals = await loadApprovalChanges(repo, l.pr, l.files, gh.ghGetAsync);
  const workflows = await loadWorkflowAudit(repo, l.pr, l.files, gh.ghGetAsync);
  const delegation = delegationOn(process.env.MJU_DELEGATION) ? await loadDelegationInput(repo, l, gh.ghGetAsync) : null;
  const guard = guardDecision(readiness, { author: l.pr.user?.login, files: l.files, approvals, isolation, workflows, delegation });
  if (!awaitsOwnerOnly(guard, readiness)) problems.push(`not-owner-only:${guard.state}`);
  return { problems, lines: [...head, `소유자 결정 사유: ${guard.owner.join(", ") || "-"}`, `merge-guard: ${guard.description}`, "승인하면 자동 병합 실행기가 최신 vercel과의 merge-test 뒤 이 HEAD로 병합합니다."] };
}

/**
 * The writes of an approved request, after check() passed. Exported so the tests run it against the real
 * github-write.mjs (2026-12-23 #179: a mock hid that postAppComment refused the release record). Returns the summary.
 */
export function applyApproval(repo, inp, run, write, lines) {
    if (inp.kind === "merge") {
    write.postAppComment(repo, inp.pr, `MJU-FIND-OWNER-APPROVED pr=${inp.pr} sha=${inp.sha} run=${run}\n\n소유자가 환경 \`owner-approval\`에서 이 HEAD의 병합을 승인했습니다. 자동 병합 실행기가 최신 \`vercel\`과의 merge-test 뒤 병합합니다. HEAD가 바뀌면 다시 승인이 필요합니다.`);
    write.dispatchExecutor(repo);
    return [...lines, "승인 기록 게시, 실행기 시작"];
  } else if (inp.kind === "release") {
    // The App cannot update production (ruleset "delivery: branches admin-only": admins only; 2026-12-23 #162 got HTTP
    // 405), so it does not try: it passes the required merge-guard for this head and records the approval; the owner
    // merges on the PR page. integrity-watch accepts that merge only when it is exactly this head (hardening.approvedRelease).
    write.postAppGuardStatus(repo, inp.sha, { state: "success", description: `소유자 승인 릴리스 run=${run} (head ${inp.sha.slice(0, 7)})` });
    write.postAppComment(repo, inp.pr, releaseApprovedRecord(repo, inp.pr, inp.sha, run));
    return [...lines, `릴리스 승인 기록 게시: 소유자가 https://github.com/${repo}/pull/${inp.pr} 에서 직접 병합(Create a merge commit)`];
  } else {
    write.postAppComment(repo, inp.pr, `MJU-INTEGRITY clear run=${run}\n\n소유자가 무결성 경보를 확인하고 동결을 해제했습니다.`);
    // 2026-12-21: without this the executor stayed idle after a clear until some later CI event woke it
    let started = "실행기 시작";
    try { write.dispatchExecutor(repo); } catch (e) { started = `실행기 시작 실패(다음 CI 이벤트에서 시작): ${String(e?.message ?? e).split("\n")[0].slice(0, 120)}`; }
    return [...lines, `동결 해제 기록 게시, ${started}`];
  }
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const gh = await import("./github-read.mjs");
  const repo = gh.repoFromArgs(process.argv.slice(3));
  const mode = process.argv[2];
  const inp = parseInputs(process.env);
  const out = (lines) => { console.log(lines.join("\n")); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["### 소유자 승인", "", ...lines.map((x) => `- ${x}`), ""].join("\n")); };
  if (inp.error) { out([`잘못된 입력: ${inp.error}`]); process.exit(1); }
  const c = await check(repo, gh, inp);
  if (c.problems.length) { out([...c.lines, `승인 대상 아님: ${c.problems.join(", ")}`]); process.exit(1); }
  if (mode === "review") { out(c.lines); process.exit(0); }
  if (mode !== "apply") { out([`알 수 없는 단계 ${mode}`]); process.exit(2); }
  const write = await import("./github-write.mjs");
  out(applyApproval(repo, inp, process.env.GITHUB_RUN_ID, write, c.lines));
}
