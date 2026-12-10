#!/usr/bin/env node
// Offline check: does the pinned Vercel CLI work with a PROJECT-SCOPED token
// the way deploy.mjs and deploy-preview.yml call it? No token, no network
// beyond 127.0.0.1.
//
//   node scripts/deployments/cli-scope-check.mjs <path to vercel bin>
//   (CLI: cp .github/tools/vercel-cli/package*.json <tmp>/ && npm ci --ignore-scripts
//    in <tmp>; bin = <tmp>/node_modules/vercel/dist/vc.js)
//
// A local mock API answers like a project-scoped token (Vercel docs: denied
// user- and team-level resources): GET /v2/user -> 404 "User not found.",
// /teams/<id> -> 403 team_unauthorized (vercel/vercel#16999 test mock), its own
// project and deployment -> 200, deployment create -> READY. The CLI reads the
// API URL from its global config (XDG_DATA_HOME/com.vercel.cli/config.json):
// the `--api` flag would be forwarded to curl by `vercel curl`.
//
// Expected (vercel 59.11.7, 2026-12-10):
//   deploy --scope           exit 1, "User not found. (404)", no deployment (first CI Preview)
//   deploy (deploy.mjs)      exit 0, POST /v13/deployments reached
//   curl / --deployment URL  exit 1, "User not found." (account lookup first)
//   curl URL/ (deploy.mjs)   no account error; deployment and project looked up
//                            (the real request then fails offline: the host is fake)
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { vercelScopeArgs } from "./vercelScope.mjs";

const bin = process.argv[2];
if (!bin) { console.error("usage: cli-scope-check.mjs <path to vercel bin>"); process.exit(2); }
const TEAM = "team_TEST", PRJ = "prj_TEST";
const HOST = "mju-lost-found-vercel-abcdefghi-oyueo.vercel.app";

const requests = [];
const send = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const deployment = { id: "dpl_1", url: HOST, readyState: "READY", status: "READY", aliasAssigned: true, alias: [], ownerId: TEAM, projectId: PRJ, createdAt: 1, type: "LAMBDAS", version: 2, name: "mju-lost-found-vercel", meta: {} };
const server = http.createServer((req, res) => {
  req.resume().on("end", () => {
    const u = new URL(req.url, "http://x");
    requests.push(`${req.method} ${u.pathname}`);
    const p = u.pathname;
    if (p === "/v2/user") return send(res, 404, { error: { code: "not_found", message: "User not found." } });
    if (/^\/(v\d+\/)?teams(\/|$)/.test(p)) return send(res, 403, { error: { code: "team_unauthorized", message: "You are not authorized" } });
    if (p === `/v9/projects/${PRJ}`) return send(res, 200, { id: PRJ, name: "mju-lost-found-vercel", accountId: TEAM, rootDirectory: null, createdAt: 1, updatedAt: 1, protectionBypass: { mockbypass: { scope: "automation-bypass", createdAt: 1, createdBy: "x" } } });
    if (p === "/v2/files") return send(res, 200, {});
    if (p === "/v13/deployments" && req.method === "POST") return send(res, 200, deployment);
    if (p.startsWith("/v13/deployments/")) return send(res, 200, deployment);
    return send(res, 404, { error: { code: "not_found", message: `mock: no route ${p}` } });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const api = `http://127.0.0.1:${server.address().port}`;

// spawnSync would block the mock server's event loop: run the CLI asynchronously.
const runCli = (args) => new Promise((resolve) => {
  const app = mkdtempSync(join(tmpdir(), "mju-cli-scope-"));
  const home = mkdtempSync(join(tmpdir(), "mju-cli-home-"));
  mkdirSync(join(app, ".vercel"));
  writeFileSync(join(app, ".vercel/project.json"), JSON.stringify({ orgId: TEAM, projectId: PRJ }));
  writeFileSync(join(app, "index.html"), "ok\n");
  const xdg = join(home, "xdg");
  mkdirSync(join(xdg, "com.vercel.cli"), { recursive: true });
  writeFileSync(join(xdg, "com.vercel.cli/config.json"), JSON.stringify({ api }));
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_DATA_HOME: xdg, CI: "1", VERCEL_TELEMETRY_DISABLED: "1", VERCEL_TOKEN: "dummytoken123", VERCEL_ORG_ID: TEAM, VERCEL_PROJECT_ID: PRJ };
  const child = spawn(process.execPath, [bin, ...args], { cwd: app, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
  const timer = setTimeout(() => child.kill(), 120_000);
  child.on("close", (code) => { clearTimeout(timer); rmSync(app, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); resolve({ code, out }); });
});

const scope = vercelScopeArgs({ VERCEL_TOKEN: "x" }, TEAM);
const curlTail = ["--", "--silent", "--max-time", "2", "-o", process.platform === "win32" ? "NUL" : "/dev/null", "-D", "-"];
const cases = [
  { name: "deploy with --scope (before the fix)", args: ["deploy", "--yes", "--scope", TEAM], check: (r) => r.code !== 0 && !r.reqs.includes("POST /v13/deployments") && r.userError },
  { name: "deploy as deploy.mjs calls it", args: ["deploy", "--yes", ...scope], check: (r) => r.code === 0 && r.reqs.includes("POST /v13/deployments") },
  { name: "curl --deployment (before the fix)", args: ["curl", "/", "--deployment", `https://${HOST}`, ...scope, ...curlTail], check: (r) => r.code !== 0 && r.userError && !r.reqs.includes(`GET /v9/projects/${PRJ}`) },
  { name: "curl full URL as deploy.mjs/workflow call it", args: ["curl", `https://${HOST}/`, ...scope, ...curlTail], check: (r) => !r.userError && r.reqs.includes(`GET /v13/deployments/${HOST}`) && r.reqs.includes(`GET /v9/projects/${PRJ}`) },
];
let failed = 0;
for (const c of cases) {
  requests.length = 0;
  const { code, out } = await runCli(c.args);
  const r = { code, reqs: [...requests], userError: /User not found\./.test(out) };
  const pass = c.check(r);
  if (!pass) failed++;
  console.log(JSON.stringify({ case: c.name, exit: code, userNotFound: r.userError, requests: r.reqs, pass }));
}
server.close();
process.exit(failed ? 1 : 0);
