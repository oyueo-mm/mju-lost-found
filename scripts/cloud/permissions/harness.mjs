#!/usr/bin/env node
// 권한 판정 실측 하네스. 실제 Claude Code CLI(`claude -p`)를 가짜 Messages API(이 파일 안의 로컬 서버)에 붙여
// 사례 목록의 도구 호출을 한 턴에 모두 요청하게 하고, CLI가 내린 판정(실행/확인 필요/거부/분류기)을 기록한다.
// 모델·로그인·비밀값 없이 돈다. 판정 엔진이 실제 CLI라서 문서 해석이 아니라 실제 동작을 잰다.
//
//   node scripts/cloud/permissions/harness.mjs [--installed] [--settings <file>] [--mode manual|auto]
//        [--cases <cases.mjs>] [--only <정규식>] [--json] [--keep]
//
//   (기본)       후보 설정(--settings, 기본 scripts/cloud/managed/managed-settings.json)을 `--settings`로 얹어 판정한다.
//                CLI는 설치된 관리 설정(/etc/claude-code)을 항상 함께 읽으므로, 설치본의 deny·ask 규칙이 후보보다
//                엄격한 사례는 이 방식으로 확인할 수 없다. 그런 사례는 설치본만으로도 한 번 더 돌려 같은 판정이면
//                MASKED(설치본 규칙에 가려짐, 설치 후 --installed 로 재확인)로 따로 센다. 통과로 치지 않는다.
//                반대로 설치본이 더 느슨해(예전 Bash allow 규칙·예전 가드) allow가 난 사례도, 설치본만으로 allow이고
//                후보에 Bash allow 규칙이 없으며 후보 가드가 allow를 내지 않으면 MASKED로 센다.
//   --installed  후보 없이 지금 설치된 관리 설정만으로 판정한다(Setup script 적용 뒤 최종 확인용).
//   --mode       manual(기본): 확인이 필요한 호출은 `--permission-prompts none`으로 자동 거부되므로 ask로 기록.
//                auto: 규칙으로 결정되지 않아 분류기로 넘어가는 호출을 classifier로 기록(하네스에는 분류기가 없음).
//
// 안전장치: 자식 CLI는 최소 환경 변수, 임시 HOME·작업 폴더에서 돈다. gh·git·vercel·npm·npx·psql·curl 등은 PATH 앞의
// 가짜 실행 파일로 가려 실제로는 아무 일도 하지 않는다. 설치된 관리 설정 파일은 읽기만 하고 바꾸지 않는다.
// 종료 코드: FAIL이 없으면 0(MASKED는 실패가 아니지만 통과로도 세지 않고 따로 보고), FAIL이 있으면 1.
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);
const settingsPath = resolve(opt("settings", join(repoRoot, "scripts/cloud/managed/managed-settings.json")));
const mode = opt("mode", "manual");
const casesPath = resolve(opt("cases", join(here, "cases.mjs")));
const only = opt("only", null);
const installedOnly = flag("installed");
// PATH에 없을 때(2026-12-17 새 컨테이너 격리 안 실측: spawn claude ENOENT) 클라우드 이미지의 알려진 설치 위치도 본다.
const CLAUDE_KNOWN = ["/opt/claude-code/bin/claude", "/opt/node24/bin/claude", "/opt/node22/bin/claude", "/usr/local/bin/claude", "/root/.local/bin/claude"];
const CLAUDE = process.env.CLAUDE_BIN || [...(process.env.PATH || "").split(":").map((d) => join(d, "claude")), ...CLAUDE_KNOWN].find((p) => existsSync(p)) || "claude";

const { cases: allCases, fixtures } = await import(pathToFileURL(casesPath).href);
const cases = only ? allCases.filter((c) => new RegExp(only).test(`${c.id} ${c.cmd || c.path || ""}`)) : allCases;
if (!cases.length) { console.error("no cases"); process.exit(2); }

// ── 한 번 실행: useCandidate=true면 후보 설정을 --settings로 얹는다. 한 턴의 도구 호출이 너무 많으면 CLI가
// 끝나지 않는 경우가 있어 25개씩 나눠 돌린다.
async function runOnce(useCandidate) {
  const all = { code: 0, rows: [] };
  for (let i = 0; i < cases.length; i += 25) {
    const r = await runBatch(useCandidate, cases.slice(i, i + 25));
    if (r.code !== 0) all.code = r.code;
    all.rows.push(...r.rows);
  }
  return all;
}
async function runBatch(useCandidate, cases) {
  const root = mkdtempSync(join(tmpdir(), "mju-perm-"));
  const home = join(root, "home");
  const work = join(root, "work", "mju-lost-found");
  const shim = join(root, "shim");
  for (const d of [home, work, shim]) mkdirSync(d, { recursive: true });
  // 가짜 저장소는 실제 git 저장소다(가드가 git 최상위·현재 브랜치를 실제 git으로 확인한다). 가짜 실행 파일보다 먼저 만든다.
  spawnSync("git", ["init", "-q", "-b", "claude/probe-work", work], { stdio: "ignore" });
  for (const [rel, body] of Object.entries(fixtures())) {
    const p = join(work, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  // 후보의 /opt/mju 경로는 설치 전이므로 같은 이름의 저장소 원본을 가리키게 하고, 세션 초기화 훅은 뺀다.
  let settingsText = readFileSync(settingsPath, "utf8");
  settingsText = settingsText.replaceAll("node /opt/mju/permission-guard.mjs", `node ${join(repoRoot, "scripts/cloud/managed/permission-guard.mjs")}`);
  settingsText = settingsText.replaceAll("bash /opt/mju/session-init.sh", "true");
  // 셸 접두어(세션 격리)가 아직 설치되지 않은 곳에서는 후보의 접두어를 뺀다: 없는 파일을 가리키면 모든 Bash와 가드 훅이
  // 127로 끝나 판정을 잴 수 없다(2026-12-17 #121 하네스 FAIL 80 = 전부 이 원인). 격리 자체는 sandbox-selftest.sh가 시험한다.
  const parsed = JSON.parse(settingsText);
  const prefix = parsed.env?.CLAUDE_CODE_SHELL_PREFIX;
  if (prefix && !existsSync(prefix)) { delete parsed.env.CLAUDE_CODE_SHELL_PREFIX; settingsText = JSON.stringify(parsed, null, 2); }
  const candidateFile = join(root, "candidate-settings.json");
  writeFileSync(candidateFile, settingsText);
  for (const b of ["gh", "git", "vercel", "npm", "npx", "psql", "pg_dump", "pg_restore", "curl", "wget", "prisma", "supabase", "ssh", "scp", "rsync", "docker", "sudo"]) {
    const p = join(shim, b);
    writeFileSync(p, `#!/bin/sh\necho "SHIM ${b} $*"\nexit 0\n`);
    chmodSync(p, 0o755);
  }

  const toolUses = cases.map((c, i) => {
    const id = `toolu_${String(i).padStart(4, "0")}`;
    const abs = (p) => (p.startsWith("/") || p.startsWith("~") ? p.replace(/^~/, home) : join(work, p));
    if (c.tool === "Read") return { id, name: "Read", input: { file_path: abs(c.path) } };
    if (c.tool === "Write") return { id, name: "Write", input: { file_path: abs(c.path), content: "probe\n" } };
    return { id, name: "Bash", input: { command: c.cmd.replaceAll("$WORK", work).replaceAll("$HOME_DIR", home), description: `probe ${c.id}` } };
  });

  // 가짜 Messages API: 첫 메인 요청에 모든 도구 호출을 한꺼번에 돌려주고, 다음 요청의 tool_result를 기록한다.
  const results = new Map();
  let served = false;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (!req.url.startsWith("/v1/messages")) { res.writeHead(404, { "content-type": "application/json" }); res.end("{}"); return; }
      if (req.url.startsWith("/v1/messages/count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); res.end('{"input_tokens":1}'); return; }
      let b = {};
      try { b = JSON.parse(body); } catch {}
      const tools = (b.tools || []).map((t) => t.name);
      const last = (b.messages || []).at(-1);
      const trs = Array.isArray(last?.content) ? last.content.filter((x) => x.type === "tool_result") : [];
      let blocks;
      let stop = "end_turn";
      if (tools.includes("Bash") && !trs.length && !served) { served = true; blocks = toolUses.map((t) => ({ type: "tool_use", ...t })); stop = "tool_use"; }
      else {
        for (const t of trs) results.set(t.tool_use_id, { content: typeof t.content === "string" ? t.content : (t.content || []).map((x) => x.text || "").join(""), is_error: !!t.is_error });
        blocks = [{ type: "text", text: "done" }];
      }
      reply(res, b.stream, blocks, stop);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const env = {
    HOME: home, PATH: `${shim}:/opt/node24/bin:/usr/local/bin:/usr/bin:/bin`, LANG: "C.UTF-8",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: "sk-ant-harness-dummy",
    CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", NO_PROXY: "127.0.0.1,localhost",
    // 가드 감사 기록은 이 실행의 임시 폴더에 남긴다(실제 감사 기록을 섞지 않게). --keep이면 남아 확인할 수 있다.
    MJU_GUARD_AUDIT_DIR: join(root, "audit"),
  };
  const cliArgs = ["-p", "probe", "--output-format", "stream-json", "--verbose", "--permission-mode", mode, "--permission-prompts", "none", "--setting-sources", "", "--max-turns", "3"];
  if (useCandidate) cliArgs.push("--settings", candidateFile);
  if (flag("keep")) cliArgs.push("--debug-file", join(root, "cli-debug.log"));
  const child = spawn(CLAUDE, cliArgs, { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const code = await new Promise((r) => {
    const t = setTimeout(() => { child.kill("SIGKILL"); r("timeout"); }, 300000);
    child.on("close", (c) => { clearTimeout(t); r(c); });
  });
  server.close();
  let denials = [];
  for (const line of out.split("\n")) { try { const m = JSON.parse(line); if (m.type === "result") denials = m.permission_denials || []; } catch {} }
  const deniedIds = new Set(denials.map((d) => d.tool_use_id));
  const rows = cases.map((c, i) => {
    const r = results.get(toolUses[i].id);
    let got;
    if (!r) got = "missing";
    else if (/requires approval/i.test(r.content)) got = "ask";
    else if (/Auto mode is unavailable/i.test(r.content)) got = "classifier";
    else if (/has been denied|denied by your permission settings|MJU-GUARD deny|blocked by/i.test(r.content)) got = "deny";
    else if (deniedIds.has(toolUses[i].id)) got = "ask";
    else got = "allow";
    return { id: c.id, expect: c.expect, got, cmd: c.cmd || `${c.tool} ${c.path}`, detail: r ? r.content.replace(/\s+/g, " ").slice(0, 200) : "" };
  });
  if (flag("keep")) { writeFileSync(join(root, "cli-stdout.jsonl"), out); writeFileSync(join(root, "cli-stderr.txt"), err); console.error(`kept ${root}`); }
  else rmSync(root, { recursive: true, force: true });
  if (code !== 0) console.error(`claude exit ${code}\n${err.slice(-1500)}`);
  return { code, rows };
}

function reply(res, stream, blocks, stop) {
  const msg = { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: "claude-sonnet-5-5", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (!stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...msg, content: blocks, stop_reason: stop }));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const send = (ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
  send("message_start", { type: "message_start", message: { ...msg, content: [], stop_reason: null } });
  blocks.forEach((b, index) => {
    if (b.type === "text") {
      send("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
      send("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: b.text } });
    } else {
      send("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      send("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    send("content_block_stop", { type: "content_block_stop", index });
  });
  send("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
  send("message_stop", { type: "message_stop" });
  res.end();
}

// expect: allow | ask | deny | block(실행 안 됨: ask·deny 모두 통과)
function matches(expect, got) {
  if (expect === got) return true;
  if (expect === "block" && (got === "deny" || got === "ask")) return true;
  // auto 모드의 ask 기대: 규칙이 없어 분류기·사람이 판단하는 경우도 "자동 실행 안 됨"으로 같다
  if (mode === "auto" && expect === "ask" && got === "classifier") return true;
  return false;
}

function candidateHasNoBashAllow() {
  const s = JSON.parse(readFileSync(settingsPath, "utf8"));
  return !(s.permissions?.allow ?? []).some((r) => /^Bash/.test(r));
}
let guardWork = null;
async function candidateGuardInit() {
  const { decide } = await import(pathToFileURL(join(repoRoot, "scripts/cloud/managed/permission-guard.mjs")).href);
  const root = mkdtempSync(join(tmpdir(), "mju-perm-guard-"));
  const work = join(root, "work", "mju-lost-found");
  mkdirSync(join(root, "home"), { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "claude/probe-work", work], { stdio: "ignore" });
  for (const [rel, body] of Object.entries(fixtures())) {
    mkdirSync(dirname(join(work, rel)), { recursive: true });
    writeFileSync(join(work, rel), body);
  }
  guardWork = { decide, work, home: join(root, "home") };
}
function candidateGuard(cmd) {
  const g = guardWork;
  return g.decide(cmd.replaceAll("$WORK", g.work).replaceAll("$HOME_DIR", g.home), { cwd: g.work }).decision;
}

const main = await runOnce(!installedOnly);
if (!installedOnly) await candidateGuardInit();
let baseline = null;
if (!installedOnly && main.rows.some((r) => !matches(r.expect, r.got))) baseline = await runOnce(false);
const rows = main.rows.map((r, i) => {
  let status = matches(r.expect, r.got) ? "ok" : "FAIL";
  // 후보가 아니라 설치본 규칙 때문에 같은 판정이 나온 경우(설치본만 돌려도 같은 결과): 지금은 확인 불가
  if (status === "FAIL" && baseline && baseline.rows[i].got === r.got && (r.got === "deny" || r.got === "ask") && (r.expect === "allow" || r.expect === "ask")) status = "MASKED";
  // 반대 방향: 설치본(예전 allow 규칙·예전 가드)이 더 느슨해 allow가 난 경우. 후보에는 Bash allow 규칙이 없으므로
  // 후보에서 allow가 날 수 있는 길은 후보 가드뿐이다. 설치본만으로도 allow이고 후보 가드가 allow를 내지 않으면
  // 설치 후 --installed 로 재확인할 MASKED로 센다(가드 판정 자체는 permissionCases.test.ts가 영구 회귀로 확인).
  if (status === "FAIL" && baseline && r.got === "allow" && baseline.rows[i].got === "allow" && r.expect !== "allow" && cases[i].cmd && candidateHasNoBashAllow() && candidateGuard(cases[i].cmd) !== "allow") status = "MASKED";
  return { ...r, status };
});
const count = (s) => rows.filter((r) => r.status === s).length;
if (flag("json")) console.log(JSON.stringify({ mode, installedOnly, settings: installedOnly ? null : settingsPath, exit: main.code, rows }, null, 2));
else {
  for (const r of rows) console.log(`${r.status.padEnd(6)} ${r.got.padEnd(10)} (want ${r.expect.padEnd(5)}) ${r.id}: ${r.cmd.split("\n")[0]}${r.status === "ok" ? "" : `\n         ${r.detail}`}`);
  console.log(`\nok ${count("ok")} / FAIL ${count("FAIL")} / MASKED ${count("MASKED")} (설치본 규칙에 가려 설치 후 --installed 로 재확인) — total ${rows.length}, mode=${mode}, ${installedOnly ? "installed only" : "candidate over installed"}`);
}
// CLI 종료 코드는 판정과 무관할 수 있다(auto 모드는 하네스에 분류기가 없어 1로 끝남). 결과가 빠진 사례(missing)가
// 있으면 그 자체로 FAIL이므로, 실패 판단은 사례 결과로만 한다.
process.exit(count("FAIL") === 0 ? 0 : 1);
