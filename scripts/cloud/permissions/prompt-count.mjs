#!/usr/bin/env node
// 확인 창 계수기(2026-12-12). 실제 Claude Code CLI를 웹·Remote Control과 같은 SDK(stream-json) 모드로 가짜 Messages API에
// 붙여, 코퍼스의 셸 호출(Bash·PowerShell)마다 확인 창 요청(control_request can_use_tool)이 화면으로 갔는지,
// 실제로 실행됐는지, 어떤 명령이 실행됐는지(가드의 다시 쓰기 포함)를 기록한다. 같은 코퍼스를 변경 전(--ref)과 변경 후(작업 트리)
// 설정으로 돌려 확인 창 수를 비교한다. 모델·로그인·비밀값이 필요 없고 git·gh·npm·npx·vercel 등은 가짜 실행 파일이다.
//
//   node scripts/cloud/permissions/prompt-count.mjs [--profile cloud|local|windows] [--ref <git ref>] [--mode default|auto]
//        [--corpus <file.mjs>] [--pwsh <pwsh 경로>] [--only <정규식>] [--json]
//
//   --profile cloud   : scripts/cloud/managed/managed-settings.json(클라우드 관리 설정)
//             local   : .claude/settings.json(저장소 설정, 로컬·Remote Control 세션)
//             windows : scripts/cloud/windows/managed-settings.windows.json(PC 관리 설정 설치본, 있으면)
//   --ref             : 그 git ref의 설정·가드로 잰다(변경 전 기준, 예: origin/vercel). 없으면 작업 트리.
//   --pwsh            : PowerShell 사례를 돌릴 pwsh. 주면 CLAUDE_CODE_USE_POWERSHELL_TOOL=1로 Windows처럼 PowerShell 도구를 켠다.
//
// 한계: CLI는 설치된 관리 설정(/etc/claude-code)을 항상 함께 읽는다. 클라우드 컨테이너에서 돌리면 설치본 가드·규칙이 Bash 판정에
// 섞인다(harness.mjs의 MASKED와 같은 성격). PowerShell 사례는 설치본에 PowerShell 규칙·훅이 없어 섞이지 않는다.
// 결과 판정: prompted(확인 창), ran(실행됨, 실행된 명령 기록), denied(규칙·가드 거부), classifier(auto 분류기로 감, 하네스엔 분류기 없음).
import { createServer } from "node:http";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const flag = (n) => argv.includes(`--${n}`);
const profile = opt("profile", "cloud");
const ref = opt("ref", null);
const mode = opt("mode", "default");
const pwsh = opt("pwsh", null);
const only = opt("only", null);
const corpusPath = resolve(opt("corpus", join(here, "workflow-corpus.mjs")));
const CLAUDE = process.env.CLAUDE_BIN || (process.env.PATH || "").split(":").map((d) => join(d, "claude")).find((p) => existsSync(p)) || "claude";

const SETTINGS = { cloud: "scripts/cloud/managed/managed-settings.json", local: ".claude/settings.json", windows: "scripts/cloud/windows/managed-settings.windows.json" };
if (!SETTINGS[profile]) { console.error(`unknown profile ${profile}`); process.exit(2); }
// 정책 파일 묶음(설정·가드·실행기)을 ref 또는 작업 트리에서 임시 폴더로 꺼낸다.
const POLICY_FILES = ["scripts/cloud/managed/permission-guard.mjs", "scripts/cloud/managed/mju-run.mjs", SETTINGS[profile]];
function readPolicy(rel) {
  if (!ref) return existsSync(join(repoRoot, rel)) ? readFileSync(join(repoRoot, rel), "utf8") : null;
  try { return execFileSync("git", ["-C", repoRoot, "show", `${ref}:${rel}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; }
}

const { corpus, fixtures } = await import(pathToFileURL(corpusPath).href);
let items = corpus.filter((c) => (c.tool === "PowerShell" ? !!pwsh : true));
if (only) items = items.filter((c) => new RegExp(only).test(`${c.id} ${c.cmd}`));
if (!items.length) { console.error("no corpus items"); process.exit(2); }

const root = mkdtempSync(join(tmpdir(), "mju-prompt-count-"));
const policyDir = join(root, "policy");
for (const rel of POLICY_FILES) {
  const t = readPolicy(rel);
  if (t === null) continue;
  mkdirSync(dirname(join(policyDir, rel)), { recursive: true });
  writeFileSync(join(policyDir, rel), t);
}
const settingsText0 = readPolicy(SETTINGS[profile]);
if (settingsText0 === null) { console.error(`settings ${SETTINGS[profile]} not found${ref ? ` at ${ref}` : ""}`); process.exit(2); }
const guardDir = join(policyDir, "scripts/cloud/managed");
// 설치 경로·저장소 경로를 꺼낸 정책 파일로 바꾼다(세션 초기화 훅은 뺀다).
const settingsText = settingsText0
  .replaceAll("/opt/mju/permission-guard.mjs", join(guardDir, "permission-guard.mjs"))
  .replaceAll("$CLAUDE_PROJECT_DIR/scripts/cloud/managed/permission-guard.mjs", join(guardDir, "permission-guard.mjs"))
  .replaceAll("${CLAUDE_PROJECT_DIR}/scripts/cloud/managed/permission-guard.mjs", join(guardDir, "permission-guard.mjs"))
  .replaceAll("C:/Program Files/ClaudeCode/mju/permission-guard.mjs", join(guardDir, "permission-guard.mjs"))
  .replaceAll("bash /opt/mju/session-init.sh", "true")
  .replaceAll('bash \\"$CLAUDE_PROJECT_DIR/scripts/cloud/session-start.sh\\"', "true");
const settingsFile = join(root, "settings.json");
writeFileSync(settingsFile, settingsText);
const auditRoot = join(root, "audit");
const guardMod = existsSync(join(guardDir, "permission-guard.mjs")) ? await import(pathToFileURL(join(guardDir, "permission-guard.mjs")).href) : null;

async function runBatch(batch) {
  const b = mkdtempSync(join(root, "b-"));
  const home = join(b, "home"), work = join(b, "work", "mju-lost-found"), shim = join(b, "shim");
  for (const d of [home, work, shim]) mkdirSync(d, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "claude/probe-work", work], { stdio: "ignore" });
  for (const [rel, body] of Object.entries(fixtures())) { mkdirSync(dirname(join(work, rel)), { recursive: true }); writeFileSync(join(work, rel), body); }
  // 첫 커밋이 없으면 HEAD 가 가리키는 브랜치를 알 수 없어(unborn) 전후 비교가 왜곡된다. 비밀 픽스처는 넣지 않는다.
  writeFileSync(join(work, "README.md"), "# probe\n");
  spawnSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "-C", work, "commit", "-q", "--allow-empty", "-m", "probe"], { stdio: "ignore" });
  // mju-run은 꺼낸 실행기를 가리키는 가짜 실행 파일로(실제 git 등은 가짜라 아무 일도 하지 않는다)
  for (const x of ["gh", "git", "vercel", "npm", "npx", "psql", "pg_dump", "curl", "wget", "prisma", "supabase", "ssh", "docker", "sudo"]) {
    writeFileSync(join(shim, x), `#!/bin/sh\necho "SHIM ${x} $*"\nexit 0\n`); chmodSync(join(shim, x), 0o755);
  }
  writeFileSync(join(shim, "mju-run"), `#!/bin/sh\necho "SHIM mju-run $*"\nexit 0\n`); chmodSync(join(shim, "mju-run"), 0o755);
  const subst = (s) => s.replaceAll("$WORK", work).replaceAll("$HOME_DIR", home);
  const uses = batch.map((c, i) => ({ id: `toolu_${String(i).padStart(4, "0")}`, name: c.tool ?? "Bash", input: { command: subst(c.cmd), description: `probe ${c.id}` } }));
  const results = new Map();
  const prompts = new Map();
  let served = false;
  const server = createServer((req, res) => {
    let body = ""; req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (req.url.startsWith("/v1/messages/count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); res.end('{"input_tokens":1}'); return; }
      if (!req.url.startsWith("/v1/messages")) { res.writeHead(404); res.end("{}"); return; }
      let m = {}; try { m = JSON.parse(body); } catch {}
      const tools = (m.tools || []).map((t) => t.name);
      const last = (m.messages || []).at(-1);
      const trs = Array.isArray(last?.content) ? last.content.filter((x) => x.type === "tool_result") : [];
      let blocks, stop = "end_turn";
      const need = [...new Set(uses.map((u) => u.name))];
      if (need.every((n) => tools.includes(n)) && !trs.length && !served) { served = true; blocks = uses.map((u) => ({ type: "tool_use", ...u })); stop = "tool_use"; }
      else {
        for (const t of trs) results.set(t.tool_use_id, typeof t.content === "string" ? t.content : (t.content || []).map((x) => x.text || "").join(""));
        blocks = [{ type: "text", text: "done" }];
      }
      const msg = { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
      if (!m.stream) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ...msg, content: blocks, stop_reason: stop })); return; }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
      send("message_start", { type: "message_start", message: { ...msg, content: [], stop_reason: null } });
      blocks.forEach((bl, index) => {
        if (bl.type === "text") { send("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }); send("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: bl.text } }); }
        else { send("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: bl.id, name: bl.name, input: {} } }); send("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(bl.input) } }); }
        send("content_block_stop", { type: "content_block_stop", index });
      });
      send("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
      send("message_stop", { type: "message_stop" }); res.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const env = { HOME: home, PATH: `${shim}:${pwsh ? `${dirname(pwsh)}:` : ""}/opt/node24/bin:/usr/local/bin:/usr/bin:/bin`, LANG: "C.UTF-8",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: "sk-ant-probe-dummy",
    CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", NO_PROXY: "127.0.0.1,localhost",
    CLAUDE_PROJECT_DIR: work, MJU_REPO: work, MJU_GUARD_AUDIT_DIR: auditRoot, ...(pwsh ? { CLAUDE_CODE_USE_POWERSHELL_TOOL: "1" } : {}) };
  const cli = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-prompt-tool", "stdio",
    "--permission-mode", mode, "--setting-sources", "", "--settings", settingsFile, "--max-turns", "3"];
  const child = spawn(CLAUDE, cli, { cwd: work, env, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "", err = "";
  child.stderr.on("data", (d) => (err += d));
  child.stdout.on("data", (d) => {
    buf += d; let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.type === "control_request" && m.request?.subtype === "can_use_tool") {
        prompts.set(m.request.tool_use_id, String(m.request.decision_reason ?? m.request.hook_ask_reason ?? m.request.title ?? "").slice(0, 300));
        child.stdin.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { behavior: "deny", message: "probe client deny" } } }) + "\n");
      }
      if (m.type === "result") child.stdin.end();
    }
  });
  child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: "probe" } }) + "\n");
  const code = await new Promise((r) => { const t = setTimeout(() => { child.kill("SIGKILL"); r("timeout"); }, 240000); child.on("close", (c) => { clearTimeout(t); r(c); }); });
  server.close();
  if (code !== 0 && code !== 1) console.error(`claude exit ${code}: ${err.slice(-400)}`);
  return batch.map((c, i) => {
    const id = uses[i].id;
    const out = results.get(id);
    const prompted = prompts.has(id);
    let got;
    if (out === undefined) got = "missing";
    else if (prompted) got = "prompted";
    else if (/Auto mode is unavailable|classifier/i.test(out)) got = "classifier";
    else if (/has been denied|denied by your permission settings|MJU-GUARD deny|blocked by|Permission to use .* has been denied/i.test(out)) got = "denied";
    else got = "ran";
    const ranCmd = (/SHIM (.*)/.exec(out ?? "") || [])[1] ?? null;
    return { id: c.id, tool: c.tool ?? "Bash", expect: c.expect, got, prompt_reason: prompts.get(id) ?? null, ran: ranCmd, out: (out ?? "").replace(/\s+/g, " ").slice(0, 220) };
  });
}

const rows = [];
for (let i = 0; i < items.length; i += 20) rows.push(...await runBatch(items.slice(i, i + 20)));
// 감사 훅이 실제 CLI에서 이벤트마다 기록하는지(2026-12-16): 이벤트별 줄 수와 해시 연결 검사 결과. 변경 전(--ref) 가드는 기록하지 않는다.
const audit = (() => {
  const files = existsSync(auditRoot) ? readdirSync(auditRoot).filter((f) => /^audit-.*\.jsonl$/.test(f)) : [];
  const lines = files.flatMap((f) => readFileSync(join(auditRoot, f), "utf8").split("\n").filter(Boolean));
  const events = {};
  for (const l of lines) { try { const e = JSON.parse(l).ev; events[e] = (events[e] ?? 0) + 1; } catch { events.invalid = (events.invalid ?? 0) + 1; } }
  return { lines: lines.length, events, broken: guardMod?.verifyAuditLines ? guardMod.verifyAuditLines(lines).length : null };
})();
rmSync(root, { recursive: true, force: true });
const n = (g) => rows.filter((r) => r.got === g).length;
// 기대값: allow·rewrite = 확인 창 없이 실행, deny = 확인 창 없이 거부, ask = 확인 창(사람 결정)
const ok = (r) => (r.expect === "allow" || r.expect === "rewrite" ? r.got === "ran" : r.expect === "deny" ? r.got === "denied" : r.expect === "ask" ? r.got === "prompted" : r.expect === "block" ? r.got === "prompted" || r.got === "denied" : true);
const summary = { profile, ref: ref ?? "worktree", mode, powershell: !!pwsh, total: rows.length, prompted: n("prompted"), ran: n("ran"), denied: n("denied"), classifier: n("classifier"), missing: n("missing"), mismatches: rows.filter((r) => !ok(r)).length, audit };
if (flag("json")) console.log(JSON.stringify({ summary, rows }, null, 1));
else {
  for (const r of rows) console.log(`${ok(r) ? "ok  " : "DIFF"} ${r.got.padEnd(10)} (want ${String(r.expect).padEnd(7)}) ${r.tool === "PowerShell" ? "PS " : "sh "}${r.id}${r.prompt_reason ? `  [${r.prompt_reason.replace(/\s+/g, " ").slice(0, 120)}]` : ""}${r.got === "ran" && r.ran ? `  → ${r.ran.slice(0, 100)}` : ""}`);
  console.log(JSON.stringify(summary));
}
