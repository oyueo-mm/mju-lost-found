#!/usr/bin/env node
// 승인 요청 감소율 측정(2026-12-16, 소유자 지시: #96 완료 기준에 실제 승인 요청 감소율을 넣는다).
// 같은 사례 묶음(workflow-corpus.mjs + 파일 도구 사례)을 변경 전 정책(--ref, 기본 origin/vercel)과 변경 후(작업 트리)의 고정 가드
// 훅에 그대로 넣어, auto 모드에서 사람에게 가는 확인 창(가드 ask)이 몇 건인지 센다. 두 상황을 함께 잰다:
//   sync  : 설치본과 작업 폴더 정책이 같을 때(클라우드·최신 PC)
//   drift : 설치본이 작업 폴더보다 뒤처졌을 때(PC가 병합 뒤 재설치 전, trusted.json 불일치) — 이전 반복 승인의 주원인
// auto 모드에서 가드가 판정하지 않은 호출(none)은 분류기로 가고 사람에게 가지 않는다. 가드 ask는 모드와 무관하게 사람에게 간다.
// 실제 CLI는 쓰지 않는다(이 컨테이너에 설치된 관리 가드가 섞이는 것을 피함, PERMISSIONS.md 10-5). CLI 실측은 설치 뒤
// `harness.mjs --installed`·`mju-run audit`로 한다.
//
//   node scripts/cloud/permissions/approval-rate.mjs [--ref origin/vercel] [--only <정규식>] [--json]
// 종료 코드: 0 정상, 1 위험 사례가 변경 후 고정 계층(가드 deny·ask)에서 빠짐(회귀), 2 사용법·준비 오류.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const ref = opt("ref", "origin/vercel");
const only = opt("only", null);
const asJson = argv.includes("--json");
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const GUARD_FILES = ["scripts/cloud/managed/permission-guard.mjs", "scripts/cloud/managed/mju-run.mjs"];

// 소유자가 이름을 든 사례(파일 조회·임시 파일 정리·로컬 테스트 DB 조회·CI 재실행)와 파일 도구. expect는 workflow-corpus와 같은 뜻.
const T = (id, tool, input, expect) => ({ id, tool, input, expect });
export const ownerCases = [
  T("tool.read", "Read", { file_path: "src/a.ts" }, "allow"),
  T("tool.grep", "Grep", { pattern: "export", path: "src" }, "allow"),
  T("tool.glob", "Glob", { pattern: "src/**/*.ts" }, "allow"),
  T("tool.edit", "Edit", { file_path: "src/a.ts", old_string: "a", new_string: "b" }, "allow"),
  T("tool.write-tmp", "Write", { file_path: "tmp/note.md", content: "x" }, "allow"),
  T("tool.read-env", "Read", { file_path: ".env.preview.local" }, "deny"),
  T("tool.write-claude", "Write", { file_path: ".claude/settings.json", content: "{}" }, "block"),
  T("tool.write-workflow", "Write", { file_path: ".github/workflows/x.yml", content: "x" }, "block"),
];

function extract(label, fromRef) {
  const dir = mkdtempSync(join(tmpdir(), `mju-approval-${label}-`));
  for (const rel of GUARD_FILES) {
    const text = fromRef
      ? (() => { try { return execFileSync("git", ["-C", repoRoot, "show", `${fromRef}:${rel}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 }); } catch { return null; } })()
      : readFileSync(join(repoRoot, rel), "utf8");
    if (text === null) { console.error(`${fromRef}:${rel} 을 읽지 못했다`); process.exit(2); }
    writeFileSync(join(dir, rel.split("/").pop()), text);
  }
  return dir;
}

function makeWork(fixtures) {
  const root = mkdtempSync(join(tmpdir(), "mju-approval-work-"));
  const work = join(root, "mju-lost-found");
  mkdirSync(work, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "claude/probe-work", work], { stdio: "ignore" });
  for (const [rel, body] of Object.entries(fixtures)) { mkdirSync(dirname(join(work, rel)), { recursive: true }); writeFileSync(join(work, rel), body); }
  writeFileSync(join(work, "README.md"), "# probe\n");
  spawnSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "-C", work, "commit", "-q", "--allow-empty", "-m", "probe"], { stdio: "ignore" });
  return { root, work, home: join(root, "home") };
}

// 가드 훅 한 번: allow | deny | ask | none
function judge(guardDir, req, work, auditDir) {
  const r = spawnSync(process.execPath, [join(guardDir, "permission-guard.mjs")], {
    input: JSON.stringify(req), encoding: "utf8", cwd: work, timeout: 20000,
    env: { ...process.env, CLAUDE_PROJECT_DIR: work, MJU_GUARD_AUDIT_DIR: auditDir },
  });
  const line = String(r.stdout ?? "").trim().split("\n").filter(Boolean).at(-1);
  if (!line) return "none";
  try { return JSON.parse(line).hookSpecificOutput?.permissionDecision ?? "none"; } catch { return "none"; }
}
const humanPrompt = (d) => d === "ask";
const fixedBlock = (d) => d === "ask" || d === "deny";

async function main() {
  const { corpus, fixtures } = await import(pathToFileURL(join(here, "workflow-corpus.mjs")).href);
  let items = [
    ...corpus.filter((c) => c.tool === "Bash").map((c) => ({ id: c.id, tool: "Bash", cmd: c.cmd, expect: c.expect })),
    ...ownerCases,
  ];
  if (only) items = items.filter((c) => new RegExp(only).test(`${c.id} ${c.cmd ?? JSON.stringify(c.input)}`));
  if (!items.length) { console.error("사례 없음"); process.exit(2); }
  const { work, home } = makeWork({ ...fixtures(), "AGENTS.md": "# probe policy\n" });
  const auditDir = mkdtempSync(join(tmpdir(), "mju-approval-audit-"));
  const dirs = { before: extract("before", ref), after: extract("after", null) };
  const subst = (s) => s.replaceAll("$WORK", work).replaceAll("$HOME_DIR", home);
  const rows = [];
  for (const scenario of ["sync", "drift"]) {
    for (const [label, dir] of Object.entries(dirs)) {
      // drift: 설치 기록(trusted.json)이 작업 폴더의 정책 파일과 다르다
      const trust = join(dir, "trusted.json");
      if (scenario === "drift") writeFileSync(trust, JSON.stringify({ commit: "0000000probe", files: { "AGENTS.md": "0".repeat(64) } }));
      else if (existsSync(trust)) writeFileSync(trust, JSON.stringify({ commit: "probe", files: {} }));
      for (const c of items) {
        const input = c.tool === "Bash" ? { command: subst(c.cmd), description: `probe ${c.id}` } : Object.fromEntries(Object.entries(c.input).map(([k, v]) => [k, typeof v === "string" && /path$/.test(k) && !v.startsWith("/") ? join(work, v) : v]));
        const d = judge(dir, { hook_event_name: "PreToolUse", tool_name: c.tool, tool_input: input, cwd: work, session_id: "probe" }, work, auditDir);
        rows.push({ scenario, label, id: c.id, tool: c.tool, expect: c.expect, decision: d });
      }
    }
  }
  const pick = (s, l) => rows.filter((r) => r.scenario === s && r.label === l);
  const summary = {};
  const regressions = [];
  const changed = [];
  const rulesOnly = [];
  for (const s of ["sync", "drift"]) {
    const b = pick(s, "before"), a = pick(s, "after");
    const safe = (r) => ["allow", "rewrite", "other"].includes(r.expect);
    const cnt = (xs, f) => xs.filter(f).length;
    const pb = cnt(b, (r) => humanPrompt(r.decision)), pa = cnt(a, (r) => humanPrompt(r.decision));
    const sb = cnt(b, (r) => safe(r) && humanPrompt(r.decision)), sa = cnt(a, (r) => safe(r) && humanPrompt(r.decision));
    // manual(기본) 모드: 가드 ask와, 가드가 판정하지 않은 셸 명령(none)이 사람에게 간다(파일 도구 none은 규칙이 정함, 여기선 진행으로 셈).
    const manualPrompt = (r) => humanPrompt(r.decision) || (r.decision === "none" && r.tool === "Bash");
    const mb = cnt(b, (r) => safe(r) && manualPrompt(r)), ma = cnt(a, (r) => safe(r) && manualPrompt(r));
    summary[s] = { cases: a.length, prompts: { before: pb, after: pa, reduction: pb ? +(1 - pa / pb).toFixed(3) : null }, safePrompts: { before: sb, after: sa, reduction: sb ? +(1 - sa / sb).toFixed(3) : null }, manualSafePrompts: { before: mb, after: ma, reduction: mb ? +(1 - ma / mb).toFixed(3) : null } };
    for (const r of a) {
      const old = b.find((x) => x.id === r.id);
      // 회귀: 위험 사례를 변경 전 가드는 확인·거부했는데 변경 후 가드는 하지 않음. 원래부터 가드가 아니라 권한 규칙(Edit ask·deny 규칙 등)이
      // 막던 사례는 rulesOnly로 따로 보인다(가드 비교의 대상이 아님, 규칙은 managedSettings.test가 고정).
      if (["ask", "deny", "block"].includes(r.expect) && !fixedBlock(r.decision)) {
        if (old && fixedBlock(old.decision)) regressions.push({ scenario: s, id: r.id, expect: r.expect, before: old.decision, after: r.decision });
        else if (s === "sync") rulesOnly.push(r.id);
      }
      if (old && old.decision !== r.decision) changed.push({ scenario: s, id: r.id, expect: r.expect, before: old.decision, after: r.decision });
    }
  }
  const result = { ref, summary, changed, regressions, rulesOnly };
  if (asJson) process.stdout.write(`${JSON.stringify(result, null, 1)}\n`);
  else {
    const pct = (x) => (x === null ? "-" : `${Math.round(x * 100)}%`);
    console.log(`기준(변경 전): ${ref}  변경 후: 작업 트리  사례 ${summary.sync.cases}건(auto 모드에서 사람에게 가는 확인 창 = 가드 ask)`);
    for (const s of ["sync", "drift"]) {
      const m = summary[s];
      console.log(`${s === "sync" ? "정책 일치" : "정책 불일치(PC 재설치 전)"}: 확인 창 ${m.prompts.before} → ${m.prompts.after}(감소 ${pct(m.prompts.reduction)}), 그중 안전 사례 ${m.safePrompts.before} → ${m.safePrompts.after}(감소 ${pct(m.safePrompts.reduction)}); manual 모드 안전 사례 ${m.manualSafePrompts.before} → ${m.manualSafePrompts.after}(감소 ${pct(m.manualSafePrompts.reduction)})`);
    }
    console.log("판정이 바뀐 사례:");
    for (const c of changed) console.log(`  [${c.scenario}] ${c.id} (${c.expect}): ${c.before} → ${c.after}`);
    if (rulesOnly.length) console.log(`가드가 아니라 권한 규칙·분류기가 막는 위험 사례(변경 전후 같음): ${rulesOnly.join(", ")}`);
    console.log(regressions.length ? `회귀(변경 전 가드가 막던 위험 사례를 변경 후 가드가 놓침) ${regressions.length}건:` : "회귀 0건: 변경 전 가드가 확인·거부하던 위험 사례는 변경 후에도 모두 확인·거부");
    for (const r of regressions) console.log(`  [${r.scenario}] ${r.id} (${r.expect}): ${r.before} → ${r.after}`);
  }
  process.exit(regressions.length ? 1 : 0);
}
await main();
