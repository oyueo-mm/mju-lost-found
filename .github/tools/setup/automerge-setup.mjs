#!/usr/bin/env node
// One-time owner setup for the auto-merge executor (docs/operations/AUTO-MERGE.md 9장, .github/workflows/auto-merge.yml).
//
// OWNER-RUN ONLY, from the owner's terminal (`gh auth login` as oyueo-mm, Node 22+, a checkout of the vercel tip that
// already contains auto-merge.yml). Agents may run the default dry run (read-only) but never --apply / on / off: those
// create a GitHub App, an environment and its secret, which AGENTS.md reserves for the owner.
//
//   node .github/tools/setup/automerge-setup.mjs              dry run: what exists, what --apply would do
//   node .github/tools/setup/automerge-setup.mjs --apply      create App (browser: 2 clicks) + environment + secret, verify,
//                                                             then ask y/N to switch MJU_AUTOMERGE=on
//   node .github/tools/setup/automerge-setup.mjs --apply --key-file <pem> --app-id <id> --client-id <Iv..> --slug <slug>
//                                                             resume with an existing App (e.g. after a failed run, or a
//                                                             new private key from the App's settings page)
//   node .github/tools/setup/automerge-setup.mjs off          kill switch: MJU_AUTOMERGE=off (merges stop at once)
//   node .github/tools/setup/automerge-setup.mjs on           MJU_AUTOMERGE=on again (after the checks pass)
//
// What --apply creates (nothing else is changed: no ruleset, no bypass, no other secret or variable):
//   1. a private GitHub App owned by oyueo-mm, installed on THIS repository only, permissions exactly
//      contents:write, pull_requests:write, workflows:write (to merge an audited workflow change), metadata:read; no
//      webhook, no events. It is NOT added to any ruleset bypass list: GitHub keeps enforcing PR + verify + merge-guard.
//   2. environment `automerge`: deployment branches = vercel only (so only vercel's workflow code can read the key),
//      no reviewers; environment secret MJU_AUTOMERGE_APP_KEY (the App private key; never written to disk here) and
//      environment variable MJU_AUTOMERGE_CLIENT_ID.
//   3. after the checks and your y: repository variable MJU_AUTOMERGE=on.
// Undo: `off`, then delete the environment (Settings → Environments) and the App (Settings → Developer settings).
import { spawnSync, execFileSync } from "node:child_process";
import { createSign, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline/promises";

export const REPO = "oyueo-mm/mju-lost-found";
export const OWNER = "oyueo-mm";
export const ENVIRONMENT = "automerge";
export const KEY_NAME = "MJU_AUTOMERGE_APP_KEY"; // the environment secret's name (the value never touches disk)
export const CLIENT_VAR = "MJU_AUTOMERGE_CLIENT_ID";
export const SWITCH = "MJU_AUTOMERGE";
export const PERMISSIONS = { contents: "write", pull_requests: "write", workflows: "write", metadata: "read" };
/** Added by .github/tools/setup/hardening-setup.mjs (docs/operations/HARDENING.md): App-sourced merge-guard and records. */
export const HARDENING_PERMISSIONS = { statuses: "write", issues: "write" };

// ---------------------------------------------------------------- pure (tested)

/** The App manifest (GitHub "Registering a GitHub App from a manifest"). */
export function appManifest(name, redirectUrl) {
  return {
    name, url: `https://github.com/${REPO}`, public: false, redirect_url: redirectUrl,
    hook_attributes: { url: `https://github.com/${REPO}`, active: false },
    default_permissions: { ...PERMISSIONS }, default_events: [],
  };
}

/** Problems with an installation: wrong account, more than this repository, or permissions other than PERMISSIONS. */
export function installationProblems(inst, repos) {
  const out = [];
  if (inst?.account?.login !== OWNER) out.push(`installed on ${inst?.account?.login ?? "?"}, not ${OWNER}`);
  if (inst?.repository_selection !== "selected") out.push("installed on ALL repositories: choose 'Only select repositories' → mju-lost-found");
  const names = (repos ?? []).map((r) => r.full_name);
  if (names.length !== 1 || names[0] !== REPO) out.push(`repositories ${JSON.stringify(names)} (expected only ${REPO})`);
  const perms = inst?.permissions ?? {};
  for (const [k, v] of Object.entries(PERMISSIONS)) if (perms[k] !== v) out.push(`permission ${k}=${perms[k] ?? "none"} (expected ${v})`);
  // the hardening setup (hardening-setup.mjs) adds exactly these two: the App posts merge-guard and its approval records
  for (const [k, v] of Object.entries(perms)) if (!(k in PERMISSIONS) && HARDENING_PERMISSIONS[k] !== v) out.push(`extra permission ${k}=${v}`);
  return out;
}

/** Problems with the environment: it must exist and allow only the vercel branch, with no extra protection rules. */
export function environmentProblems(env, policies) {
  const out = [];
  if (!env) return ["environment automerge missing"];
  const p = env.deployment_branch_policy;
  if (!p || p.custom_branch_policies !== true || p.protected_branches !== false) out.push("deployment branches are not 'Selected branches'");
  const names = (policies?.branch_policies ?? []).map((b) => `${b.type ?? "branch"}:${b.name}`);
  if (names.length !== 1 || names[0] !== "branch:vercel") out.push(`deployment branch policies ${JSON.stringify(names)} (expected only branch:vercel)`);
  return out;
}

/** RS256 JWT for the App (iss = App id), valid 9 minutes. */
export function appJwt(appId, pem, now = Math.floor(Date.now() / 1000)) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: String(appId) })}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(pem).toString("base64url");
  return `${unsigned}.${sig}`;
}

// ---------------------------------------------------------------- GitHub access (owner's gh, App JWT via fetch)

function gh(args, input) {
  const res = spawnSync("gh", ["api", ...args], { encoding: "utf8", input, maxBuffer: 32 << 20 });
  if (res.status !== 0) {
    const e = new Error(`gh api ${args[1] ?? ""} ${args[2] ?? ""}: ${(res.stderr || res.stdout || "").trim().split("\n").pop()}`);
    e.notFound = /HTTP 404/.test(res.stderr ?? "");
    throw e;
  }
  return res.stdout.trim() ? JSON.parse(res.stdout) : null;
}
const get = (path) => gh(["-X", "GET", path]);
const getOr = (path, fallback = null) => { try { return get(path); } catch (e) { if (e.notFound) return fallback; throw e; } };
const send = (method, path, body) => gh(["-X", method, path, "--input", "-"], JSON.stringify(body ?? {}));
const ghCli = (args, input) => execFileSync("gh", args, { encoding: "utf8", input, stdio: [input ? "pipe" : "ignore", "pipe", "inherit"] });

async function asApp(appId, pem, method, path) {
  const res = await fetch(`https://api.github.com/${path}`, { method, headers: { authorization: `Bearer ${appJwt(appId, pem)}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" } });
  if (!res.ok) throw new Error(`${method} ${path} as the App: HTTP ${res.status}`);
  return res.json();
}

function readState() {
  const env = getOr(`repos/${REPO}/environments/${ENVIRONMENT}`);
  const policies = env ? getOr(`repos/${REPO}/environments/${ENVIRONMENT}/deployment-branch-policies`) : null;
  const secret = env ? getOr(`repos/${REPO}/environments/${ENVIRONMENT}/secrets/${KEY_NAME}`) : null;
  const clientId = env ? getOr(`repos/${REPO}/environments/${ENVIRONMENT}/variables/${CLIENT_VAR}`)?.value ?? null : null;
  const switchValue = getOr(`repos/${REPO}/actions/variables/${SWITCH}`)?.value ?? null;
  return { env, policies, secret: Boolean(secret), clientId, switchValue };
}

function preChecks() {
  const out = [];
  const user = get("user");
  if (user.login !== OWNER) out.push(`gh is logged in as ${user.login}, not ${OWNER}`);
  const repo = get(`repos/${REPO}`);
  if (repo.permissions?.admin !== true) out.push("gh account is not a repository admin");
  const tip = get(`repos/${REPO}/git/ref/heads/vercel`).object.sha;
  for (const f of [".github/workflows/auto-merge.yml", "scripts/ci/merge-executor.mjs"]) if (!getOr(`repos/${REPO}/contents/${f}?ref=${tip}`)) out.push(`vercel ${tip.slice(0, 7)} has no ${f}: merge the auto-merge expansion PR first`);
  const rules = get(`repos/${REPO}/rules/branches/vercel`) ?? [];
  const checks = rules.filter((r) => r.type === "required_status_checks").flatMap((r) => r.parameters?.required_status_checks ?? []).map((c) => c.context);
  if (!checks.includes("verify") || !checks.includes("merge-guard")) out.push("vercel rules do not require verify + merge-guard (run delivery-setup.mjs first)");
  if (!rules.some((r) => r.type === "pull_request")) out.push("vercel rules do not require a pull request");
  return { problems: out, tip };
}

const openUrl = (url) => {
  try {
    if (process.platform === "win32") spawnSync("cmd", ["/c", "start", "", url], { stdio: "ignore" });
    else spawnSync(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore" });
  } catch { /* the URL is printed too */ }
};

/** Manifest flow: local page posts the manifest to GitHub, GitHub redirects back with a code, the code is converted. */
async function createApp() {
  const state = randomBytes(16).toString("hex");
  const name = `mju-find-automerge-${randomBytes(2).toString("hex")}`;
  const server = createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const manifest = appManifest(name, `http://127.0.0.1:${port}/callback`);
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no answer from GitHub within 10 minutes")), 600_000);
    server.on("request", (req, res) => {
      const u = new URL(req.url, `http://127.0.0.1:${port}`);
      if (u.pathname === "/") {
        const esc = JSON.stringify(manifest).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><meta charset="utf-8"><title>MJU Find auto-merge App</title><p>GitHub로 이동합니다. 다음 화면에서 "Create GitHub App for ${OWNER}"를 누르세요.</p><form id="f" method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${esc}"><button>GitHub에서 App 만들기</button></form><script>document.getElementById("f").submit()</script>`);
        return;
      }
      if (u.pathname === "/callback") {
        const ok = u.searchParams.get("state") === state && /^[0-9a-f]+$/i.test(u.searchParams.get("code") ?? "");
        res.writeHead(ok ? 200 : 400, { "content-type": "text/plain; charset=utf-8" });
        res.end(ok ? "App created. Return to the terminal." : "state mismatch: ignored");
        if (ok) { clearTimeout(timer); resolve(u.searchParams.get("code")); }
        return;
      }
      res.writeHead(404); res.end();
    });
    console.log(`\n브라우저에서 엽니다(안 열리면 직접 여세요): http://127.0.0.1:${port}/`);
    openUrl(`http://127.0.0.1:${port}/`);
  });
  server.close();
  const app = send("POST", `app-manifests/${code}/conversions`, {});
  return { appId: app.id, clientId: app.client_id, slug: app.slug, pem: app.pem };
}

async function main() {
  const argv = process.argv.slice(2);
  const val = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
  const ask = async (q) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); try { return (await rl.question(q)).trim(); } finally { rl.close(); } };
  if (argv[0] === "off") { ghCli(["variable", "set", SWITCH, "--repo", REPO, "--body", "off"]); console.log("MJU_AUTOMERGE=off: 자동 병합 실행기가 멈췄습니다(다음 실행부터 계획만)."); return; }

  const pre = preChecks();
  const state = readState();
  const envProblems = environmentProblems(state.env, state.policies);
  console.log(`환경 ${ENVIRONMENT}: ${state.env ? (envProblems.length ? `문제 ${envProblems.join("; ")}` : "정상") : "없음"}`);
  console.log(`App 비밀 키: ${state.secret ? "등록됨" : "없음"}, client id: ${state.clientId ?? "없음"}, ${SWITCH}=${state.switchValue ?? "없음"}`);
  if (pre.problems.length) { console.log(`\n먼저 해결할 것:\n- ${pre.problems.join("\n- ")}`); process.exitCode = 1; return; }

  if (argv[0] === "on") {
    if (envProblems.length || !state.secret || !state.clientId) throw new Error("setup incomplete: run --apply first");
    ghCli(["variable", "set", SWITCH, "--repo", REPO, "--body", "on"]);
    console.log("MJU_AUTOMERGE=on");
    return;
  }
  if (!argv.includes("--apply")) {
    console.log("\n(dry run) --apply이 할 일: App 생성(브라우저 2번 클릭: Create, Install) → 설치 범위·권한 확인 → 환경 automerge(vercel만) → 비밀 키·client id 등록 → 확인 뒤 MJU_AUTOMERGE=on");
    return;
  }

  let app;
  if (val("--key-file")) app = { appId: Number(val("--app-id")), clientId: val("--client-id"), slug: val("--slug"), pem: readFileSync(val("--key-file"), "utf8") };
  else {
    if (state.secret && state.clientId && (await ask("이미 App 키가 등록돼 있습니다. 새 App을 만들까요? [y/N] ")).toLowerCase() !== "y") return;
    app = await createApp();
    console.log(`App 생성: ${app.slug} (id ${app.appId}). 키는 디스크에 쓰지 않습니다. 중간에 실패하면 App 설정에서 새 키를 만들고 --key-file로 재개하세요.`);
  }
  if (!Number.isInteger(app.appId) || !/^Iv/.test(app.clientId ?? "") || !app.slug || !/BEGIN (RSA )?PRIVATE KEY/.test(app.pem ?? "")) throw new Error("app id / client id / slug / key missing");

  let inst = null;
  for (let tries = 0; tries < 5 && !inst; tries += 1) {
    const url = `https://github.com/apps/${app.slug}/installations/new`;
    console.log(`\n설치: ${url}\n"Only select repositories" → mju-lost-found → Install. 끝나면 Enter.`);
    openUrl(url);
    await ask("");
    try { inst = await asApp(app.appId, app.pem, "GET", `repos/${REPO}/installation`); } catch { console.log("아직 설치가 보이지 않습니다."); }
  }
  if (!inst) throw new Error("the App is not installed on the repository");
  const token = await fetch(`https://api.github.com/app/installations/${inst.id}/access_tokens`, { method: "POST", headers: { authorization: `Bearer ${appJwt(app.appId, app.pem)}`, accept: "application/vnd.github+json" } }).then((r) => r.json());
  const repos = await fetch("https://api.github.com/installation/repositories", { headers: { authorization: `Bearer ${token.token}`, accept: "application/vnd.github+json" } }).then((r) => r.json());
  const ip = installationProblems(inst, repos.repositories);
  if (ip.length) throw new Error(`installation: ${ip.join("; ")} (fix it on ${`https://github.com/settings/installations/${inst.id}`} and re-run with --key-file)`);
  console.log("설치 확인: 이 저장소만, 권한 contents/pull_requests/workflows write + metadata read");

  if (!state.env || envProblems.length) {
    send("PUT", `repos/${REPO}/environments/${ENVIRONMENT}`, { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } });
    const existing = getOr(`repos/${REPO}/environments/${ENVIRONMENT}/deployment-branch-policies`)?.branch_policies ?? [];
    for (const p of existing) if (!(p.name === "vercel" && (p.type ?? "branch") === "branch")) gh(["-X", "DELETE", `repos/${REPO}/environments/${ENVIRONMENT}/deployment-branch-policies/${p.id}`]);
    if (!existing.some((p) => p.name === "vercel" && (p.type ?? "branch") === "branch")) send("POST", `repos/${REPO}/environments/${ENVIRONMENT}/deployment-branch-policies`, { name: "vercel", type: "branch" });
  }
  ghCli(["secret", "set", KEY_NAME, "--repo", REPO, "--env", ENVIRONMENT], app.pem);
  ghCli(["variable", "set", CLIENT_VAR, "--repo", REPO, "--env", ENVIRONMENT, "--body", app.clientId]);
  const after = readState();
  const left = environmentProblems(after.env, after.policies);
  if (left.length || !after.secret || after.clientId !== app.clientId) throw new Error(`verification failed: ${[...left, after.secret ? "" : "secret missing", after.clientId === app.clientId ? "" : "client id"].filter(Boolean).join("; ")}`);
  console.log(`환경 ${ENVIRONMENT} 확인: vercel 브랜치만, 비밀 키·client id 등록됨`);

  if ((await ask(`\n자동 병합 실행기를 켤까요(${SWITCH}=on)? [y/N] `)).toLowerCase() === "y") {
    ghCli(["variable", "set", SWITCH, "--repo", REPO, "--body", "on"]);
    console.log(`${SWITCH}=on. 30분 안에 첫 실행이 돌고, 바로 보려면: gh workflow run auto-merge.yml --repo ${REPO} --ref vercel`);
  } else console.log(`꺼 둔 채 끝냈습니다. 나중에: node .github/tools/setup/automerge-setup.mjs on`);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((e) => { console.error(`\n중지: ${e.message}`); process.exit(1); });
}
