#!/usr/bin/env node
// 확인 창 동작 실측(SDK 모드). Claude Code Web 세션은 CLI를 stream-json(SDK) 모드로 돌리고, 확인이 필요한 호출을
// control_request(can_use_tool)로 화면에 보낸다. 이 스크립트는 같은 모드로 실제 CLI를 가짜 Messages API에 붙여
// 가드의 ask·ask 규칙이 확인 창으로 가는지, denyInsteadOfPrompting·PermissionRequest 훅이 그것을 어떻게 바꾸는지 잰다.
// 모델·로그인·비밀값이 필요 없고, git·gh·npm·npx는 가짜 실행 파일로 가려 실제로 실행되지 않는다.
//
//   node scripts/cloud/permissions/sdk-probe.mjs [default|auto] [denyInsteadOfPrompting 0|1] [PermissionRequest 훅 0|1|hold:<초>] [화면 응답 지연 ms|never]
//   hold:<초> = 저장소 가드의 자동 보류(--hold-seconds, PERMISSIONS.md 12장). never = 사람이 답하지 않음(무인).
//
// 출력: prompts_sent_to_client(확인 창이 떴을 호출), permission_request_hook_calls, tool_results(Claude가 받은 결과).
// 2026-12-11 실측(CLI 2.1.345): docs/operations/PERMISSIONS.md 7장.
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const [mode = "default", dip = "0", prh = "0", delay = "0"] = process.argv.slice(2);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const CLAUDE = process.env.CLAUDE_BIN || (process.env.PATH || "").split(":").map((d) => join(d, "claude")).find((p) => existsSync(p)) || "claude";
const root = mkdtempSync(join(tmpdir(), "mju-sdk-probe-"));
const home = join(root, "home"), work = join(root, "work", "mju-lost-found"), shim = join(root, "shim");
for (const d of [home, work, shim]) mkdirSync(d, { recursive: true });
spawnSync("git", ["init", "-q", "-b", "claude/probe", work]);
writeFileSync(join(work, "a.txt"), "hello\n");
for (const b of ["git", "gh", "npx", "npm"]) { writeFileSync(join(shim, b), `#!/bin/sh\necho SHIM ${b} "$@"\n`); chmodSync(join(shim, b), 0o755); }
const permReqLog = join(root, "permreq.log");
const permReqHook = join(root, "permreq.sh");
writeFileSync(permReqHook, `#!/bin/sh\ncat >> ${permReqLog}\necho >> ${permReqLog}\necho '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"PRHOOK deny"}}}'\n`);
chmodSync(permReqHook, 0o755);
// 자동 보류 훅은 HTTP 훅으로 붙인다: 격리된 클라우드 세션 안에서는 관리 설정의 셸 접두어가 고정 훅이 아닌 명령 훅을 중첩 격리로 보내
// 실행하지 못한다(nsenter 실패). 판정과 대기는 저장소 가드 프로세스를 그대로 띄워 잰다. 그래서 명령 훅의 종료 방식은 재지 못한다.
let holdPort = 0;
const holdHooks = { called: 0, answered: 0, closed_by_cli: 0 };
if (/^hold:\d+$/.test(prh)) {
  const hs = createServer((req, res) => {
    let body = ""; req.on("data", (d) => (body += d));
    req.on("end", () => {
      holdHooks.called++;
      const g = spawn(process.execPath, [join(repo, "scripts/cloud/managed/permission-guard.mjs"), "--hold-seconds", prh.slice(5)], { env: { ...process.env, MJU_GUARD_AUDIT_DIR: join(root, "audit") }, stdio: ["pipe", "pipe", "ignore"] });
      let o = ""; g.stdout.on("data", (d) => (o += d));
      res.on("close", () => { if (!res.writableEnded) { holdHooks.closed_by_cli++; g.kill(); } });
      g.on("close", () => { if (res.destroyed) return; holdHooks.answered++; res.writeHead(200, { "content-type": "application/json" }); res.end(o || "{}"); });
      g.stdin.end(body);
    });
  });
  await new Promise((r) => hs.listen(0, "127.0.0.1", r));
  hs.unref();
  holdPort = hs.address().port;
}
const settings = {
  permissions: { ask: ["Bash(git push *--force*)", "Bash(git push -f *)", "Bash(git push * -f *)"], ...(dip === "1" ? { denyInsteadOfPrompting: true } : {}) },
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `node ${join(repo, "scripts/cloud/managed/permission-guard.mjs")}`, timeout: 10 }] }],
    ...(/^hold:\d+$/.test(prh) ? { PermissionRequest: [{ matcher: "*", hooks: [{ type: "http", url: `http://127.0.0.1:${holdPort}/hold`, timeout: Number(prh.slice(5)) + 30 }] }] } : {}),
    ...(prh === "1" ? { PermissionRequest: [{ matcher: "Bash", hooks: [{ type: "command", command: permReqHook, timeout: 10 }] }] } : {}),
  },
};
const sfile = join(root, "settings.json");
writeFileSync(sfile, JSON.stringify(settings));

const toolUses = [
  { id: "toolu_sed", name: "Bash", input: { command: "sed -i 's/hello/bye/' a.txt", description: "sed -i" } },
  { id: "toolu_force", name: "Bash", input: { command: "git push -u -f origin claude/probe", description: "force" } },
  { id: "toolu_ls", name: "Bash", input: { command: "ls", description: "ls" } },
];
const results = new Map();
let served = false;
const server = createServer((req, res) => {
  let body = ""; req.on("data", (d) => (body += d));
  req.on("end", () => {
    if (req.url.startsWith("/v1/messages/count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); res.end('{"input_tokens":1}'); return; }
    if (!req.url.startsWith("/v1/messages")) { res.writeHead(404); res.end("{}"); return; }
    let b = {}; try { b = JSON.parse(body); } catch {}
    const tools = (b.tools || []).map((t) => t.name);
    const last = (b.messages || []).at(-1);
    const trs = Array.isArray(last?.content) ? last.content.filter((x) => x.type === "tool_result") : [];
    let blocks, stop = "end_turn";
    if (tools.includes("Bash") && !trs.length && !served) { served = true; blocks = toolUses.map((t) => ({ type: "tool_use", ...t })); stop = "tool_use"; }
    else { for (const t of trs) results.set(t.tool_use_id, typeof t.content === "string" ? t.content : (t.content || []).map((x) => x.text || "").join("")); blocks = [{ type: "text", text: "done" }]; }
    const msg = { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!b.stream) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ...msg, content: blocks, stop_reason: stop })); return; }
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
const env = { HOME: home, PATH: `${shim}:/opt/node24/bin:/usr/local/bin:/usr/bin:/bin`, LANG: "C.UTF-8",
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: "sk-ant-probe-dummy",
  CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", NO_PROXY: "127.0.0.1,localhost" };
const cli = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-prompt-tool", "stdio",
  "--permission-mode", mode, "--setting-sources", "", "--settings", sfile, "--max-turns", "3"];
const child = spawn(CLAUDE, cli, { cwd: work, env, stdio: ["pipe", "pipe", "pipe"] });
const prompts = [];
let cancelled = 0;
const started = Date.now();
let buf = "", err = "";
child.stderr.on("data", (d) => (err += d));
child.stdout.on("data", (d) => {
  buf += d; let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.type === "control_request" && m.request?.subtype === "can_use_tool") {
      // 화면(사람)의 응답을 흉내 낸다: 지연 뒤 거부
      prompts.push({ id: m.request.tool_use_id, cmd: m.request.input?.command, reason: m.request.decision_reason ?? m.request.hook_ask_reason ?? null });
      const ans = JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { behavior: "deny", message: "probe client deny" } } }) + "\n";
      if (delay !== "never") setTimeout(() => { try { child.stdin.write(ans); } catch {} }, Number(delay));
    }
    if (m.type === "control_cancel_request") cancelled++; // CLI가 화면의 확인 창을 거둬들임
    if (m.type === "result") child.stdin.end();
  }
});
child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: "probe" } }) + "\n");
const code = await new Promise((r) => { const t = setTimeout(() => { child.kill("SIGKILL"); r("timeout"); }, Number(process.env.PROBE_TIMEOUT_MS || 60000)); child.on("close", (c) => { clearTimeout(t); r(c); }); });
server.close();
let prlog = ""; try { prlog = readFileSync(permReqLog, "utf8"); } catch {}
console.log(JSON.stringify({ mode, denyInsteadOfPrompting: dip === "1", permissionRequestHook: prh === "1", exit: code,
  prompts_sent_to_client: prompts, prompts_cancelled_by_cli: cancelled, hold_hook: holdHooks, elapsed_ms: Date.now() - started,
  audit_events: (() => { try { return readdirSync(join(root, "audit")).flatMap((f) => readFileSync(join(root, "audit", f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).ev)); } catch { return []; } })(),
  permission_request_hook_calls: prlog.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l).tool_input?.command; } catch { return l.slice(0, 80); } }),
  tool_results: Object.fromEntries(toolUses.map((t) => [t.input.command, (results.get(t.id) ?? "missing").replace(/\s+/g, " ").slice(0, 700)])),
  stderr_tail: err.slice(-300) }, null, 1));
rmSync(root, { recursive: true, force: true });
