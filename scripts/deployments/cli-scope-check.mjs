#!/usr/bin/env node
// Offline check: does the pinned Vercel CLI deploy with a PROJECT-SCOPED token
// the way deploy.mjs calls it? No token, no network beyond 127.0.0.1.
//
//   node scripts/deployments/cli-scope-check.mjs <path to vercel bin>
//   (CLI: cp .github/tools/vercel-cli/package*.json <tmp>/ && npm ci --ignore-scripts
//    in <tmp>; bin = <tmp>/node_modules/.bin/vercel)
//
// A local mock API answers like a project-scoped token (Vercel docs: denied
// user- and team-level resources): GET /v2/user -> 404 "User not found.",
// /teams/<id> -> 403 team_unauthorized (vercel/vercel#16999 test mock), its own
// project -> 200, deployment create -> READY. The CLI runs with --api pointed
// at the mock and a dummy VERCEL_TOKEN, in an empty temp project.
//
// Expected (vercel 59.11.7, 2026-12-10):
//   with --scope   exit 1, "Not able to load user ... User not found. (404)",
//                  no deployment created (the first CI Preview failure)
//   without        exit 0, POST /v13/deployments reached
// and vercelScopeArgs() gives deploy.mjs the second form under VERCEL_TOKEN.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { vercelScopeArgs } from "./vercelScope.mjs";

const bin = process.argv[2];
if (!bin) { console.error("usage: cli-scope-check.mjs <path to vercel bin>"); process.exit(2); }
const TEAM = "team_TEST", PRJ = "prj_TEST";

const requests = [];
const send = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const deployment = { id: "dpl_1", url: "mju-lost-found-vercel-abcdefghi-oyueo.vercel.app", readyState: "READY", status: "READY", aliasAssigned: true, alias: [], ownerId: TEAM, projectId: PRJ, createdAt: 1, type: "LAMBDAS", version: 2, name: "mju-lost-found-vercel", meta: {} };
const server = http.createServer((req, res) => {
  req.resume().on("end", () => {
    const u = new URL(req.url, "http://x");
    requests.push(`${req.method} ${u.pathname}`);
    const p = u.pathname;
    if (p === "/v2/user") return send(res, 404, { error: { code: "not_found", message: "User not found." } });
    if (/^\/(v\d+\/)?teams(\/|$)/.test(p)) return send(res, 403, { error: { code: "team_unauthorized", message: "You are not authorized" } });
    if (p === `/v9/projects/${PRJ}`) return send(res, 200, { id: PRJ, name: "mju-lost-found-vercel", accountId: TEAM, rootDirectory: null, createdAt: 1, updatedAt: 1 });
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
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CI: "1", VERCEL_TELEMETRY_DISABLED: "1", VERCEL_TOKEN: "dummytoken123", VERCEL_ORG_ID: TEAM, VERCEL_PROJECT_ID: PRJ };
  const child = spawn(process.execPath, [bin, "--api", api, ...args], { cwd: app, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
  const timer = setTimeout(() => child.kill(), 120_000);
  child.on("close", (code) => { clearTimeout(timer); rmSync(app, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); resolve({ code, out }); });
});

const cases = [
  { name: "with --scope (before the fix)", args: ["deploy", "--yes", "--scope", TEAM], expectOk: false },
  { name: "deploy.mjs args under VERCEL_TOKEN", args: ["deploy", "--yes", ...vercelScopeArgs({ VERCEL_TOKEN: "x" }, TEAM)], expectOk: true },
];
let failed = 0;
for (const c of cases) {
  requests.length = 0;
  const { code, out } = await runCli(c.args);
  const created = requests.includes("POST /v13/deployments");
  const userError = /User not found\. \(404\)/.test(out);
  const ok = c.expectOk ? code === 0 && created : code !== 0 && !created && userError;
  if (!ok) failed++;
  console.log(JSON.stringify({ case: c.name, exit: code, deploymentCreated: created, userNotFound: userError, requests: [...requests], pass: ok }));
}
server.close();
process.exit(failed ? 1 : 0);
