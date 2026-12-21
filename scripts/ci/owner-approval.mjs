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
 *                                               release → App merge-guard success + SHA-pinned App merge into production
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
  if (inp.kind === "release") return { problems: releaseProblems(l.pr, l.checkRuns, repo, inp.sha), lines: [...head, "승인하면 production 브랜치에 병합합니다(배포는 종전대로 소유자 PC 절차)."] };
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
  const run = process.env.GITHUB_RUN_ID;
  if (inp.kind === "merge") {
    write.postAppComment(repo, inp.pr, `MJU-FIND-OWNER-APPROVED pr=${inp.pr} sha=${inp.sha} run=${run}\n\n소유자가 환경 \`owner-approval\`에서 이 HEAD의 병합을 승인했습니다. 자동 병합 실행기가 최신 \`vercel\`과의 merge-test 뒤 병합합니다. HEAD가 바뀌면 다시 승인이 필요합니다.`);
    write.dispatchExecutor(repo);
    out([...c.lines, "승인 기록 게시, 실행기 시작"]);
  } else if (inp.kind === "release") {
    write.postAppGuardStatus(repo, inp.sha, { state: "success", description: `소유자 승인 릴리스 run=${run} (head ${inp.sha.slice(0, 7)})` });
    const merged = write.mergePr(repo, inp.pr, inp.sha, `Release: merge pull request #${inp.pr}`);
    write.postAppComment(repo, inp.pr, `MJU-FIND-OWNER-APPROVED pr=${inp.pr} sha=${inp.sha} run=${run}\n\n소유자 승인으로 production에 병합했습니다(병합 커밋 ${String(merged).slice(0, 12)}). Production 배포는 종전 절차대로입니다.`);
    out([...c.lines, `production 병합 ${String(merged).slice(0, 12)}`]);
  } else {
    write.postAppComment(repo, inp.pr, `MJU-INTEGRITY clear run=${run}\n\n소유자가 무결성 경보를 확인하고 동결을 해제했습니다.`);
    // 2026-12-21: without this the executor stayed idle after a clear until some later CI event woke it
    let started = "실행기 시작";
    try { write.dispatchExecutor(repo); } catch (e) { started = `실행기 시작 실패(다음 CI 이벤트에서 시작): ${String(e?.message ?? e).split("\n")[0].slice(0, 120)}`; }
    out([...c.lines, `동결 해제 기록 게시, ${started}`]);
  }
}
