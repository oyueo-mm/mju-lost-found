#!/usr/bin/env node
/**
 * Operations decision helper (docs/operations/DECISION-AUTHORITY.md). READ-ONLY: it never posts, merges or approves.
 * The rules are in delegation.mjs (kept separate so merge-guard can import them without an import cycle).
 *
 *   node scripts/ci/decision.mjs brief --pr <n> [--repo owner/name] [--json]
 *       the merge-guard decision WITH delegation: owner reasons, what the operations model still needs, the records
 *   node scripts/ci/decision.mjs format decision --sha <40> --session <id> --model <id> --basis "..." [--decision merge|hold|owner] [--owner none|<classes>]
 *   node scripts/ci/decision.mjs format security --sha <40> --session <id> --scope "..." [--result pass|fail] [--blockers 0] [--owner none|<classes>]
 *       one record line (preview). Post records with `mju-run record <verify|security|decision> --pr <n> …`: one allowed
 *       command that pins the current head, takes this session's id, refuses self-review and scans for secrets.
 *   node scripts/ci/decision.mjs ledger [--days 7] [--repo owner/name] [--json]
 *       decision log of PRs merged into vercel: decision, verification, security review, execution record
 */
import { collectRecords, formatDecision, formatSecurity, loadDelegationInput, recordPasses } from "./delegation.mjs";
import { ghGetAsync, loadPr, repoFromArgs } from "./github-read.mjs";
import { guardDecision, loadApprovalChanges, loadWorkflowAudit, readIsolation } from "./merge-guard.mjs";
import { evaluate } from "./merge-readiness.mjs";

/** The merge-guard decision for one PR with delegation on, plus the records it rested on. */
export async function brief(repo, n) {
  const l = await loadPr(repo, n);
  const readiness = evaluate(l);
  const approvals = await loadApprovalChanges(repo, l.pr, l.files, ghGetAsync);
  const workflows = await loadWorkflowAudit(repo, l.pr, l.files, ghGetAsync);
  const isolation = await readIsolation(repo, ghGetAsync);
  const input = await loadDelegationInput(repo, l, ghGetAsync);
  const d = guardDecision(readiness, { author: l.pr.user?.login, files: l.files, approvals, isolation, workflows, delegation: input });
  return {
    number: n, title: l.pr.title, head: l.pr.head.sha, risk: readiness.risk, state: d.state, description: d.description,
    owner: d.owner, ops: d.ops, delegated: d.delegated, waiting: readiness.waiting.map((w) => w.code), blockers: readiness.blockers.map((b) => b.code),
    implementers: input.implementers ? [...input.implementers] : null,
    records: input.records.filter((r) => input.shas.includes(r.sha)).map((r) => ({ kind: r.kind, session: r.session, at: r.at, url: r.url, pass: recordPasses(r) })),
  };
}

/** Merged PRs since `days` ago with their records at the merged head and the executor's execution record. */
export async function ledger(repo, days) {
  const since = Date.now() - days * 86400000;
  const closed = await ghGetAsync(`repos/${repo}/pulls?state=closed&base=vercel&sort=updated&direction=desc&per_page=100`);
  const rows = [];
  for (const p of (closed ?? []).filter((x) => x.merged_at && Date.parse(x.merged_at) >= since)) {
    const comments = await ghGetAsync(`repos/${repo}/issues/${p.number}/comments`, { maxPages: 30 });
    const recs = collectRecords(comments).filter((r) => r.sha === p.head.sha);
    const note = (comments ?? []).find((c) => /<!-- mju-automerge:merged:/.test(c.body ?? ""));
    rows.push({
      number: p.number, title: p.title, merged_at: p.merged_at, merged_by: p.merged_by?.login ?? null, head: p.head.sha,
      decision: recs.find((r) => r.kind === "decision") ?? null, verify: recs.find((r) => r.kind === "verify") ?? null,
      security: recs.find((r) => r.kind === "security") ?? null, result: note ? note.html_url : null,
    });
  }
  return rows;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const val = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);
  const cmd = args[0];
  if (cmd === "format") {
    console.log(args[1] === "decision"
      ? formatDecision({ sha: val("--sha"), decision: val("--decision") ?? "merge", owner: val("--owner") ?? "none", model: val("--model"), session: val("--session"), basis: val("--basis") })
      : formatSecurity({ sha: val("--sha"), result: val("--result") ?? "pass", blockers: val("--blockers") ?? 0, owner: val("--owner") ?? "none", session: val("--session"), scope: val("--scope") }));
  } else if (cmd === "brief") {
    const r = await brief(repoFromArgs(args), Number(val("--pr")));
    if (args.includes("--json")) console.log(JSON.stringify(r, null, 2));
    else {
      console.log(`#${r.number} ${r.state} risk=${r.risk} head=${r.head.slice(0, 7)}: ${r.description}`);
      if (r.owner.length) console.log(`  소유자: ${r.owner.join(", ")}`);
      if (r.ops.length) console.log(`  운영 판단 필요: ${r.ops.join(", ")}`);
      if (r.delegated) console.log(`  위임 병합 근거: ${JSON.stringify(r.delegated)}`);
      console.log(`  구현 세션: ${r.implementers ? r.implementers.join(", ") || "(트레일러 없음)" : "읽지 못함"}`);
      for (const x of r.records) console.log(`  기록 ${x.kind} ${x.pass ? "pass" : "not-pass"} ${x.session ?? "(session 없음)"} ${x.at} ${x.url ?? ""}`);
    }
  } else if (cmd === "ledger") {
    const rows = await ledger(repoFromArgs(args), Number(val("--days") ?? 7));
    if (args.includes("--json")) console.log(JSON.stringify(rows, null, 2));
    else for (const r of rows) console.log(`#${r.number} ${r.merged_at} by ${r.merged_by} decision=${r.decision?.decision ?? "-"}(${r.decision?.session?.slice(-6) ?? "-"}) verify=${r.verify?.result ?? "-"} security=${r.security?.result ?? "-"} ${r.result ?? ""} ${r.title}`);
  } else {
    console.error("usage: decision.mjs brief --pr <n> | format decision|security ... | ledger [--days 7]");
    process.exit(2);
  }
}
