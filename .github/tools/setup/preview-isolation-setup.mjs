#!/usr/bin/env node
// One-time Preview/Production separation (docs/operations/PREVIEW-ISOLATION.md 8장).
//
// OWNER-RUN ONLY, from the owner's PC: `gh auth login` as oyueo-mm, the Vercel CLI logged in as the owner, a checkout
// of the vercel tip linked to the Production project (.vercel/project.json) with .env.preview.local, Node 22+.
// Agents may run the default dry run (read-only) where those logins exist; never --confirm: it creates a Vercel
// project, writes environment variables, stores a secret and changes branch protection, which AGENTS.md reserves
// for the owner.
//
//   npm ci --ignore-scripts --prefix .github/tools/secrets
//   node .github/tools/setup/preview-isolation-setup.mjs                          dry run (GET only)
//   node .github/tools/setup/preview-isolation-setup.mjs --confirm=ISOLATE-PREVIEW [--yes] [--token-from=clipboard]
//   node .github/tools/setup/preview-isolation-setup.mjs finish                    prove the stored token, revoke old ones
//   node .github/tools/setup/preview-isolation-setup.mjs rotate-token --confirm=ISOLATE-PREVIEW [--yes] [--token-from=clipboard]
//   node .github/tools/setup/preview-isolation-setup.mjs restore <backup-dir>     undo the GitHub part
//
// No value is typed by hand when a proven one exists: Sensitive Preview values the old project cannot give back are
// taken from .env.preview.local, .env.development.local, .vercel/regression-preview.env, the old project's readable
// development values and (Realtime key) the DPAPI file of realtime-manual-key.ps1, each only after its proof
// (Supabase ownership, Google client id+secret pair). --yes never prompts: an unproven value stops the run instead.
// The token itself must come from the dashboard (Vercel: an OAuth `vercel login` session cannot create tokens);
// --token-from=clipboard waits for it to be copied there, reads it once and clears the clipboard.
// After the setup (and after rotate-token) `finish` dispatches Deploy Preview, waits until that run has deployed with
// the stored token AND moved the fixed address, and only then revokes the old gha-preview-<date> tokens (and, on a
// rotation, the other gha-preview-isolated-* tokens) through the owner's login.
//
// Order (each step is skipped when already in place; the first failure stops the run):
//   V1  Vercel project mju-find-preview (build settings and Deployment Protection copied from Production)
//   V2  its Preview environment variables (previewIsolation.mjs ENV_RULES: copy / regenerate / never)
//   V4  the owner creates a token for mju-find-preview only (dashboard) -> hidden prompt -> boundary proof:
//       own project, deployments and alias allowed; account, Production project, its deployments, a PATCH on it,
//       a new alias on a Production deployment and MOVING an alias away from a Production deployment all denied;
//       the pinned CLI accepts it. Probe objects (a tiny static deployment, canary aliases) are removed afterwards.
//   V3  the fixed address mju-lost-found-preview.vercel.app is released from the old project
//   G1  GitHub environment preview: VERCEL_TOKEN (sealed) and VERCEL_PROJECT_ID
//   G2  branch `production` at the live Production commit + its ruleset (owner merge only)
//   G3  environment production: deployment branch vercel -> production (its secrets stay EMPTY)
//   G4  variables MJU_AUTO_PREVIEW_DAILY_MAX=6, MJU_PREVIEW_KEEP=3, and last MJU_PREVIEW_ISOLATION=on
// It reads only the old project's variables that target Preview (one by one, decrypted), never one that targets only
// Production;
// it never deploys Production and never authenticates against the Production Supabase project (it reads that
// project's PUBLIC signing keys, to refuse a Production realtime key). Preview secrets are proven to be Preview's
// (previewIsolation.mjs valueProblems/ownershipProblems) before anything is written; the dry run shows the verdict.
// "Dry run (GET only)" means nothing is changed anywhere. To prove values it does decrypt the local DPAPI key file,
// send each candidate Supabase key to the Preview project's own public endpoint (and a fake one for comparison; a
// Production key found in a local file would be sent there too, and refused), and POST each candidate Google client
// id+secret with a dummy code to Google's token endpoint. Nothing goes to the Production Supabase project but a GET
// of its public signing keys.
// An existing `production` branch is adopted only if it holds nothing unreviewed (existingBranchProblem).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { randomBytes } from "node:crypto";
import { checkPreviewEnv, readHidden, tokenFormatProblem } from "../secrets/core.mjs";
import { PREVIEW_ALIAS, PRODUCTION_HOST, PROJECT_ID as PRODUCTION_PROJECT_ID } from "../../../src/lib/devstats/vercelDeployment.mjs";
import { PREVIEW_DB_PROJECT, PRODUCTION_DB_PROJECT } from "../../../src/lib/db/accessPolicy.mjs";
import {
  aliasDeletePath, boundaryProblems, checkProductionRuleset, cliBodyProblem, DEPLOY_STEP, leftoverProbeAliases, envPlan, existingBranchProblem, googlePairProblem, isolatedTokenName,
  newTokenProvenProblem, OPTIONAL_KEYS, PLAIN_KEYS, tokensToRevoke, OWNERSHIP_KEYS, ownershipProblems, PREVIEW_PROJECT_NAME, PRODUCTION_BRANCH,
  PRODUCTION_RULESET_NAME, productionRuleset, productionStartProblem, shapeProblems, valueProblems, VARIABLES,
} from "./previewIsolation.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REPO = "oyueo-mm/mju-lost-found";
const OWNER = "oyueo-mm";
const CONFIRM = "ISOLATE-PREVIEW";
/** --yes: no y/N question and no hidden prompt (Remote Control); --token-from=clipboard: wait for the copied token. */
const OPTS = { yes: false, tokenFrom: "prompt" };

// ---------------------------------------------------------------- GitHub (owner's gh)
function gh(args, input) {
  const res = spawnSync("gh", ["api", ...args], { encoding: "utf8", input, maxBuffer: 32 << 20 });
  if (res.status !== 0) {
    const e = new Error(`gh api ${args.filter((a) => !a.startsWith("{")).join(" ")}: ${(res.stderr || res.stdout || "").trim().split("\n").pop()}`);
    e.notFound = /HTTP 404/.test(res.stderr ?? "");
    throw e;
  }
  return res.stdout.trim() ? JSON.parse(res.stdout) : null;
}
const get = (path) => gh(["-X", "GET", path]);
const getOr = (path, fallback = null) => { try { return get(path); } catch (e) { if (e.notFound) return fallback; throw e; } };
const send = (method, path, body) => gh(["-X", method, path, "--input", "-"], JSON.stringify(body ?? {}));

// ---------------------------------------------------------------- Vercel (owner's login, pinned CLI)
const CLI_DIR = join(ROOT, ".github/tools/vercel-cli");
function cliBin() {
  const pkgPath = join(CLI_DIR, "node_modules/vercel/package.json");
  if (!existsSync(pkgPath)) {
    const npmArgs = ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", "--prefix", CLI_DIR];
    const r = process.platform === "win32" ? spawnSync(["npm", ...npmArgs].join(" "), { cwd: ROOT, stdio: "inherit", shell: true }) : spawnSync("npm", npmArgs, { cwd: ROOT, stdio: "inherit" });
    if (r.status !== 0) throw new Error("npm ci for the pinned Vercel CLI failed");
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  return join(CLI_DIR, "node_modules/vercel", typeof pkg.bin === "string" ? pkg.bin : pkg.bin.vercel);
}
/** The owner's own login: any VERCEL_* variable (a token above all) is removed from the child's environment. */
const ownerEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("VERCEL_"))), VERCEL_TELEMETRY_DISABLED: "1" });
function vapi(method, path, body) {
  const bodyProblem = cliBodyProblem(body);
  if (bodyProblem) throw new Error(`vercel api ${method} ${path.replace(/[?].*/, "")}: ${bodyProblem}`);
  const args =[cliBin(), "api", path, "-X", method, "--raw", "--non-interactive", ...(method === "DELETE" ? ["--dangerously-skip-permissions"] : []), ...(body !== undefined ? ["--input", "-"] : [])];
  const r = spawnSync(process.execPath, args, { cwd: ROOT, env: ownerEnv(), encoding: "utf8", input: body !== undefined ? JSON.stringify(body) : undefined, maxBuffer: 32 << 20, timeout: 120_000 });
  if (r.status !== 0) {
    // the CLI's own stderr only (never the request body); a "<claude-code-hint …>" line it prints under Claude Code is dropped
    const lines = (r.stderr || r.stdout || "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("<claude-code-hint"));
    const e = new Error(`vercel api ${method} ${path.replace(/[?].*/, "")}: ${lines.slice(-2).join(" | ").slice(0, 300)}`);
    e.notFound = /404|not[_ ]found/i.test(r.stderr ?? "");
    throw e;
  }
  try { return r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch { return null; }
}
const vapiOr = (method, path, fallback = null) => { try { return vapi(method, path); } catch (e) { if (e.notFound) return fallback; throw e; } };
/** Removes an alias by its id (Vercel refuses a name in DELETE). @returns {boolean} false when there was no such alias. */
function removeAlias(name, query) {
  const alias = vapiOr("GET", `/v4/aliases/${name}?${query}`);
  if (!alias) return false;
  const path = aliasDeletePath(alias, query);
  if (!path) throw new Error(`alias ${name}: the API answer has no alias id`);
  vapi("DELETE", path);
  return true;
}
/** Probe aliases a failed cleanup left on either project (an earlier run deleted them by name, which Vercel refuses). */
function removeLeftoverProbeAliases(teamId, projectIds) {
  for (const projectId of projectIds) {
    const list = vapiOr("GET", `/v4/aliases?teamId=${teamId}&projectId=${projectId}&limit=100`)?.aliases;
    for (const a of leftoverProbeAliases(list)) {
      const path = aliasDeletePath(a, `teamId=${teamId}`);
      if (!path) { console.error(`    note: remove alias ${a.alias} by hand (no alias id)`); continue; }
      try { vapi("DELETE", path); console.log(`    removed leftover probe alias ${a.alias}`); } catch (e) { console.error(`    note: remove alias ${a.alias} by hand (${e.message})`); }
    }
  }
}

// ---------------------------------------------------------------- probes with the NEW token (fetch, never logged)
async function tokenCall(token, method, path, body) {
  try {
    const res = await fetch(`https://api.vercel.com${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, body: json };
  } catch { return { status: null, body: null }; }
}
function cliAccepts(token, teamId, previewId) {
  const dir = mkdtempSync(join(tmpdir(), "mju-preview-cli-"));
  try {
    const env = { ...ownerEnv(), VERCEL_TOKEN: token, CI: "1" };
    const r = spawnSync(process.execPath, [cliBin(), "api", `/v9/projects/${previewId}?teamId=${teamId}`, "--raw", "--global-config", join(dir, "config")], { cwd: dir, env, encoding: "utf8", timeout: 120_000 });
    try { return r.status === 0 && JSON.parse(r.stdout).id === previewId; } catch { return false; }
  } finally { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* no token on disk */ } }
}

async function boundaryProof(token, { teamId, previewId }) {
  const t = `teamId=${teamId}`;
  const base = `mju-boundary-${randomBytes(4).toString("hex")}`;
  const canary = `${base}.vercel.app`;
  const created = { aliases: [], deployment: null };
  try {
    // a tiny static deployment in the Preview project (owner login), and a canary alias on the live Production deployment
    const dir = mkdtempSync(join(tmpdir(), "mju-preview-probe-"));
    mkdirSync(join(dir, ".vercel"));
    writeFileSync(join(dir, ".vercel/project.json"), JSON.stringify({ orgId: teamId, projectId: previewId }));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>boundary probe</title>");
    // static files only: no install, no build (the project itself is configured for Next.js)
    writeFileSync(join(dir, "vercel.json"), JSON.stringify({ framework: null, installCommand: "", buildCommand: "", outputDirectory: "." }));
    const d = spawnSync(process.execPath, [cliBin(), "deploy", "--yes", "--scope", teamId], { cwd: dir, env: ownerEnv(), encoding: "utf8", timeout: 300_000 });
    rmSync(dir, { recursive: true, force: true });
    const host = /https:\/\/([a-z0-9-]+\.vercel\.app)/.exec(d.stdout ?? "")?.[1];
    if (d.status !== 0 || !host) throw new Error(`probe deployment failed: ${(d.stderr || "").trim().split("\n").pop()}`);
    const probeDpl = vapi("GET", `/v13/deployments/${host}?${t}`);
    created.deployment = probeDpl.id;
    if (probeDpl.projectId !== previewId) throw new Error("probe deployment landed in another project");
    const prodDpl = vapi("GET", `/v13/deployments/${PRODUCTION_HOST}?${t}`);
    if (prodDpl.projectId !== PRODUCTION_PROJECT_ID) throw new Error(`${PRODUCTION_HOST} does not resolve to the Production project`);
    vapi("POST", `/v2/deployments/${prodDpl.id}/aliases?${t}`, { alias: canary });
    created.aliases.push(canary, `${base}-n.vercel.app`, `${base}-own.vercel.app`);

    const p = {
      ownProject: await tokenCall(token, "GET", `/v9/projects/${previewId}?${t}`),
      ownDeployments: await tokenCall(token, "GET", `/v6/deployments?projectId=${previewId}&${t}&limit=1`),
      account: await tokenCall(token, "GET", "/v2/user"),
      projectList: await tokenCall(token, "GET", `/v9/projects?${t}&limit=20`),
      prodProject: await tokenCall(token, "GET", `/v9/projects/${PRODUCTION_PROJECT_ID}?${t}`),
      prodDeployments: await tokenCall(token, "GET", `/v6/deployments?projectId=${PRODUCTION_PROJECT_ID}&${t}&limit=1`),
      prodEnv: await tokenCall(token, "GET", `/v10/projects/${PRODUCTION_PROJECT_ID}/env?${t}`),
      prodPatch: await tokenCall(token, "PATCH", `/v9/projects/${PRODUCTION_PROJECT_ID}?${t}`, {}),
      prodAliasNew: await tokenCall(token, "POST", `/v2/deployments/${prodDpl.id}/aliases?${t}`, { alias: `${base}-n.vercel.app` }),
      prodAliasMove: await tokenCall(token, "POST", `/v2/deployments/${probeDpl.id}/aliases?${t}`, { alias: canary }),
      ownAlias: await tokenCall(token, "POST", `/v2/deployments/${probeDpl.id}/aliases?${t}`, { alias: `${base}-own.vercel.app` }),
    };
    p.cli = cliAccepts(token, teamId, previewId);
    for (const [k, v] of Object.entries(p)) console.log(`    ${k}: ${typeof v === "boolean" ? v : v.status}`);
    // the canary must still point at Production (a "denied" answer that nevertheless moved it would be caught here)
    const after = vapiOr("GET", `/v4/aliases/${canary}?${t}`);
    if (after && (after.deploymentId ?? after.deployment?.id) !== prodDpl.id) p.prodAliasMove = { status: 200 };
    return boundaryProblems(p, { previewId });
  } finally {
    for (const a of created.aliases) { try { removeAlias(a, t); } catch (e) { console.error(`    note: remove alias ${a} by hand (${e.message})`); } }
    if (created.deployment) { try { vapiOr("DELETE", `/v13/deployments/${created.deployment}?${t}`); } catch (e) { console.error(`    note: delete probe deployment ${created.deployment} by hand (${e.message})`); } }
  }
}

// ---------------------------------------------------------------- state
function readLocal() {
  const project = JSON.parse(readFileSync(join(ROOT, ".vercel/project.json"), "utf8"));
  const previewFile = join(ROOT, ".env.preview.local");
  if (!existsSync(previewFile)) throw new Error(".env.preview.local not found");
  return { teamId: project.orgId, linkedProject: project.projectId, local: parseEnv(readFileSync(previewFile, "utf8")) };
}

async function readState() {
  const { teamId, linkedProject, local } = readLocal();
  const problems = [];
  if (linkedProject !== PRODUCTION_PROJECT_ID) problems.push(".vercel/project.json is not linked to the Production project");
  problems.push(...checkPreviewEnv(local, null).map((p) => `.env.preview.local: ${p}`));
  const user = get("user");
  if (user.login !== OWNER) problems.push(`gh is logged in as ${user.login}, not ${OWNER}`);
  const repo = get(`repos/${REPO}`);
  if (repo.permissions?.admin !== true) problems.push("gh account is not a repository admin");
  const tip = get(`repos/${REPO}/git/ref/heads/vercel`).object.sha;
  for (const f of ["scripts/deployments/preview-alias.mjs", ".github/tools/setup/previewIsolation.mjs"]) if (!getOr(`repos/${REPO}/contents/${f}?ref=${tip}`)) problems.push(`vercel ${tip.slice(0, 7)} has no ${f}: merge the Preview isolation PR first`);
  const t = `teamId=${teamId}`;
  const prodProject = vapi("GET", `/v9/projects/${PRODUCTION_PROJECT_ID}?${t}`);
  const previewProject = vapiOr("GET", `/v9/projects/${PREVIEW_PROJECT_NAME}?${t}`);
  const live = await fetch(`https://${PRODUCTION_HOST}/api/version`, { cache: "no-store", signal: AbortSignal.timeout(20_000) }).then((r) => r.json()).catch(() => null);
  const liveSha = live?.gitSha ?? null;
  const cmp = liveSha ? getOr(`repos/${REPO}/compare/${liveSha}...vercel`) : null;
  const startProblem = productionStartProblem(liveSha, cmp?.status);
  const branch = getOr(`repos/${REPO}/git/ref/heads/${PRODUCTION_BRANCH}`);
  if (!branch && startProblem) problems.push(startProblem);
  const rulesets = (get(`repos/${REPO}/rulesets?includes_parents=false&per_page=100`) ?? []);
  const prodRuleset = rulesets.find((r) => r.name === PRODUCTION_RULESET_NAME);
  const prodRulesetFull = prodRuleset ? get(`repos/${REPO}/rulesets/${prodRuleset.id}`) : null;
  // a branch made before the setup (by anyone holding the owner's token) must hold nothing unreviewed
  let branchNote = null;
  if (branch && checkProductionRuleset(prodRulesetFull).length) {
    const tip = branch.object?.sha;
    const liveToTip = liveSha && tip && liveSha !== tip ? getOr(`repos/${REPO}/compare/${liveSha}...${tip}`)?.status : undefined;
    const tipToVercel = tip ? getOr(`repos/${REPO}/compare/${tip}...vercel`)?.status : undefined;
    branchNote = existingBranchProblem({ tip, liveSha, liveToTip, tipToVercel });
    if (branchNote) problems.push(branchNote);
    else branchNote = `existing ${tip.slice(0, 7)} checked (${tip === liveSha ? "= live Production" : "descends from live Production, contained in vercel"})`;
  }
  const policies = getOr(`repos/${REPO}/environments/production/deployment-branch-policies?per_page=100`)?.branch_policies ?? [];
  const prodSecrets = getOr(`repos/${REPO}/environments/production/secrets?per_page=100`)?.secrets ?? [];
  if (prodSecrets.length) problems.push(`environment production holds secrets (${prodSecrets.map((s) => s.name).join(", ")}): the design keeps it empty (PREVIEW-ISOLATION.md 3장); remove them first or decide otherwise`);
  const previewVars = Object.fromEntries((getOr(`repos/${REPO}/environments/preview/variables?per_page=30`)?.variables ?? []).map((v) => [v.name, v.value]));
  const variables = Object.fromEntries(VARIABLES.map(([n]) => [n, getOr(`repos/${REPO}/actions/variables/${n}`)?.value ?? null]));
  const alias = vapiOr("GET", `/v4/aliases/${PREVIEW_ALIAS}?${t}`);
  const env = await planEnv(teamId, local);
  problems.push(...env.plan.problems.map((p) => `Preview value refused: ${p}`));
  return { teamId, local, problems, tip, prodProject, previewProject, liveSha, branch, branchNote, prodRulesetFull, policies, previewVars, variables, alias, env };
}

const done = {
  project: (s) => s.previewProject?.name === PREVIEW_PROJECT_NAME,
  token: (s) => s.previewProject && s.previewVars.VERCEL_PROJECT_ID === s.previewProject.id,
  alias: (s) => !s.alias || s.alias.projectId !== PRODUCTION_PROJECT_ID,
  branch: (s) => Boolean(s.branch),
  ruleset: (s) => checkProductionRuleset(s.prodRulesetFull).length === 0,
  policy: (s) => s.policies.length === 1 && s.policies[0].name === PRODUCTION_BRANCH,
  variables: (s) => VARIABLES.every(([n, v]) => s.variables[n] === v),
};

// ---------------------------------------------------------------- apply
async function ask(q) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await rl.question(q)).trim()); } finally { rl.close(); }
}

function ensureProject(s) {
  if (done.project(s)) return s.previewProject;
  const t = `teamId=${s.teamId}`;
  const p = s.prodProject;
  const body = { name: PREVIEW_PROJECT_NAME, framework: p.framework ?? "nextjs" };
  for (const k of ["buildCommand", "installCommand", "outputDirectory", "rootDirectory", "devCommand"]) if (p[k] !== null && p[k] !== undefined) body[k] = p[k];
  const created = vapi("POST", `/v11/projects?${t}`, body);
  vapi("PATCH", `/v9/projects/${created.id}?${t}`, { ...(p.nodeVersion ? { nodeVersion: p.nodeVersion } : {}), ssoProtection: p.ssoProtection ?? { deploymentType: "preview" } });
  const check = vapi("GET", `/v9/projects/${created.id}?${t}`);
  if (check.name !== PREVIEW_PROJECT_NAME) throw new Error("the created project does not read back");
  return check;
}

// ---------------------------------------------------------------- Preview values: proof of ownership (public endpoints)
async function publicJson(url) {
  try { const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) }); return r.ok ? await r.json() : null; } catch { return null; }
}
/** HTTP status of the Preview Supabase project for this API key (200 = the Preview project accepts it), null on error. */
async function previewApikeyStatus(value) {
  try { return (await fetch(`https://${PREVIEW_DB_PROJECT}.supabase.co/auth/v1/settings`, { headers: { apikey: value }, cache: "no-store", signal: AbortSignal.timeout(20_000) })).status; } catch { return null; }
}
let signingKeys = null;
async function ownership(key, value) {
  if (!OWNERSHIP_KEYS.has(key)) return [];
  signingKeys ??= {
    previewJwks: await publicJson(`https://${PREVIEW_DB_PROJECT}.supabase.co/auth/v1/.well-known/jwks.json`),
    productionJwks: await publicJson(`https://${PRODUCTION_DB_PROJECT}.supabase.co/auth/v1/.well-known/jwks.json`),
  };
  const live = key === "MJU_REALTIME_PRIVATE_JWK" ? { ...signingKeys }
    : { ...signingKeys, apikeyStatus: await previewApikeyStatus(value), fakeApikeyStatus: await previewApikeyStatus(`sb_publishable_${randomBytes(16).toString("hex")}`) };
  return ownershipProblems(key, value, live);
}

/**
 * The old project's variables that target Preview. Values are decrypted one variable at a time, so a variable that
 * targets only Production is never read; Sensitive ones are unreadable and come from .env.preview.local or the prompt.
 */
function oldPreviewEntries(teamId) {
  const t = `teamId=${teamId}`;
  const list = vapi("GET", `/v10/projects/${PRODUCTION_PROJECT_ID}/env?${t}`)?.envs ?? [];
  return list.filter((e) => (e.target ?? []).includes("preview") && !e.gitBranch).map((e) => {
    if (e.type === "sensitive") return { key: e.key };
    const full = vapi("GET", `/v1/projects/${PRODUCTION_PROJECT_ID}/env/${e.id}?${t}`);
    return { key: e.key, value: typeof full?.value === "string" && full.value ? full.value : undefined };
  });
}

// ---------------------------------------------------------------- values the old project cannot give back (Sensitive)
// Looked for, in this order, on the owner's PC; a candidate is used only if it passes the same proofs as a copied value
// (plus the Google pair check). Values are never printed: the dry run shows only which SOURCE proved each name.
function envFile(rel) {
  const p = join(ROOT, rel);
  try { return existsSync(p) ? parseEnv(readFileSync(p, "utf8")) : {}; } catch { return {}; }
}
/** The Preview Realtime private key kept by scripts/operations/realtime-manual-key.ps1 (Windows DPAPI, CurrentUser). */
function dpapiRealtimeKey() {
  const file = join(ROOT, ".vercel/realtime-preview-manual.dpapi");
  if (process.platform !== "win32" || !existsSync(file)) return null;
  const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"
    + "$c=[Convert]::FromBase64String([IO.File]::ReadAllText($env:MJU_DPAPI_FILE));"
    + "$e=[Text.Encoding]::UTF8.GetBytes('MJU Find Preview Realtime manual v1');"
    + "$p=[Security.Cryptography.ProtectedData]::Unprotect($c,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);"
    + "[Console]::Out.Write([Convert]::ToBase64String($p))";
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, MJU_DPAPI_FILE: file }, encoding: "utf8", maxBuffer: 1 << 20, timeout: 60_000 });
  if (r.status !== 0) return null;
  try {
    const v = JSON.parse(Buffer.from(r.stdout.trim(), "base64").toString("utf8"));
    return v?.version === 1 && v.project === PREVIEW_DB_PROJECT && v.key ? JSON.stringify(v.key) : null;
  } catch { return null; }
}
/** The old project's development-target values that are readable (Vercel never stores development as Sensitive). */
function oldDevelopmentValues(teamId, keys) {
  const t = `teamId=${teamId}`;
  const list = vapi("GET", `/v10/projects/${PRODUCTION_PROJECT_ID}/env?${t}`)?.envs ?? [];
  const out = {};
  for (const e of list) {
    if (!keys.includes(e.key) || out[e.key] || e.gitBranch || e.type === "sensitive") continue;
    const targets = e.target ?? [];
    if (!targets.includes("development") || targets.includes("production")) continue;
    const full = vapi("GET", `/v1/projects/${PRODUCTION_PROJECT_ID}/env/${e.id}?${t}`);
    if (typeof full?.value === "string" && full.value) out[e.key] = full.value;
  }
  return out;
}
function candidates(key, sources) {
  const out = [];
  for (const [name, values] of sources) if (typeof values[key] === "string" && values[key]) out.push({ source: name, value: values[key] });
  if (key === "MJU_REALTIME_PRIVATE_JWK") { const v = dpapiRealtimeKey(); if (v) out.push({ source: ".vercel/realtime-preview-manual.dpapi", value: v }); }
  return out;
}
async function googlePair(clientId, secret) {
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: secret, grant_type: "authorization_code", code: `mju-pair-check-${randomBytes(6).toString("hex")}`, redirect_uri: `https://${PREVIEW_ALIAS}/api/auth/callback/google` }),
      signal: AbortSignal.timeout(20_000),
    });
    return googlePairProblem(res.status, await res.json().catch(() => null));
  } catch { return googlePairProblem(null, null); }
}
/** Every proof a value must pass before it is written to the Preview project. */
async function prove(key, value, chosen) {
  const p = [...valueProblems(key, value), ...shapeProblems(key, value), ...(await ownership(key, value))];
  if (!p.length && key === "GOOGLE_CLIENT_SECRET") {
    if (!chosen.GOOGLE_CLIENT_ID) p.push("GOOGLE_CLIENT_SECRET: no proven GOOGLE_CLIENT_ID to pair it with");
    else { const g = await googlePair(chosen.GOOGLE_CLIENT_ID, value); if (g) p.push(g); }
  }
  return p;
}

/** envPlan plus the proofs of every value it would copy, and a proven local source for each value it lacks. */
async function planEnv(teamId, local) {
  const plan = envPlan({ previewEntries: oldPreviewEntries(teamId), local });
  for (const e of plan.set) plan.problems.push(...shapeProblems(e.key, e.value), ...(await ownership(e.key, e.value)));
  const chosen =Object.fromEntries(plan.set.map((e) => [e.key, e.value]));
  // a copied GOOGLE_CLIENT_SECRET still has to pair with the copied id
  const copiedSecret = plan.set.find((e) => e.key === "GOOGLE_CLIENT_SECRET");
  if (copiedSecret) { const g = chosen.GOOGLE_CLIENT_ID ? await googlePair(chosen.GOOGLE_CLIENT_ID, copiedSecret.value) : "GOOGLE_CLIENT_SECRET: no GOOGLE_CLIENT_ID to pair it with"; if (g) plan.problems.push(g); }
  const sources = [[".env.preview.local", local], [".env.development.local", envFile(".env.development.local")], [".vercel/regression-preview.env", envFile(".vercel/regression-preview.env")]];
  if (plan.ask.length) sources.push(["old project development env", oldDevelopmentValues(teamId, plan.ask)]);
  const resolved = [], unresolved = [], optionalSkipped = [];
  for (const key of [...plan.ask].sort()) {
    const tried = [];
    let found = null;
    for (const c of candidates(key, sources)) {
      const p = await prove(key, c.value, chosen);
      if (!p.length) { found = c; break; }
      tried.push(`${c.source}: ${p.join("; ")}`);
    }
    if (found) { chosen[key] = found.value; resolved.push({ key, value: found.value, source: found.source }); }
    else if (OPTIONAL_KEYS.has(key)) optionalSkipped.push({ key, why: tried.length ? tried.join(" | ") : "no local source (unused by the current code)" });
    else unresolved.push({ key, why: tried.length ? tried.join(" | ") : "no local source" });
  }
  return { plan, resolved, unresolved, optionalSkipped, chosen };
}

async function ensureEnv(s, previewId) {
  const t = `teamId=${s.teamId}`;
  const existing = new Set((vapi("GET", `/v10/projects/${previewId}/env?${t}`)?.envs ?? []).map((e) => e.key));
  const { plan } = s.env;
  for (const k of plan.skipped) console.log(`    skip ${k.key}: ${k.why}`);
  if (plan.problems.length) throw new Error(`Preview values refused:\n- ${plan.problems.join("\n- ")}`);
  const toSet = plan.set.filter((e) => !existing.has(e.key));
  const sensitive = (key) => !PLAIN_KEYS.has(key);
  for (const r of s.env.resolved.filter((x) => !existing.has(x.key))) toSet.push({ key: r.key, value: r.value, source: r.source, sensitive: sensitive(r.key) });
  for (const o of s.env.optionalSkipped) console.log(`    skip ${o.key} (optional): ${o.why}`);
  const required = [...plan.set.map((e) => e.key), ...s.env.resolved.map((r) => r.key)];
  for (const u of s.env.unresolved.filter((x) => !existing.has(x.key))) {
    // last resort, and only for a person at a terminal: a Remote Control or --yes run stops instead
    if (OPTS.yes || !process.stdin.isTTY) throw new Error(`no proven Preview value for ${u.key} (${u.why}); nothing more written`);
    const value = (await readHidden(`    ${u.key} (Preview 값, 화면에 표시되지 않음): `)).trim();
    const p = await prove(u.key, value, s.env.chosen);
    if (p.length) throw new Error(`Preview value refused, nothing more written: ${p.join("; ")}`);
    s.env.chosen[u.key] = value;
    toSet.push({ key: u.key, value, source: "typed", sensitive: sensitive(u.key) });
    required.push(u.key);
  }
  for (const e of toSet) console.log(`    set ${e.key} (${e.source}${e.sensitive ? ", sensitive" : ""})`);
  // one variable per request: the pinned CLI cannot send an array body (cliBodyProblem); upsert makes a rerun safe
  for (const e of toSet) vapi("POST", `/v10/projects/${previewId}/env?${t}&upsert=true`, { key: e.key, value: e.value, type: e.sensitive ? "sensitive" : "encrypted", target: ["preview"] });
  const after = new Set((vapi("GET", `/v10/projects/${previewId}/env?${t}`)?.envs ?? []).map((e) => e.key));
  const missing = required.filter((k) => !after.has(k));
  if (missing.length) throw new Error(`variables missing after write: ${missing.join(", ")}`);
}

async function sealer() {
  const req = createRequire(join(ROOT, ".github/tools/secrets/package.json"));
  let path;
  try { path = req.resolve("libsodium-wrappers"); } catch { throw new Error("run first: npm ci --ignore-scripts --prefix .github/tools/secrets"); }
  const { default: sodium } = await import(pathToFileURL(path).href);
  await sodium.ready;
  const key = get(`repos/${REPO}/environments/preview/secrets/public-key`);
  return (value) => ({ encrypted_value: sodium.to_base64(sodium.crypto_box_seal(sodium.from_string(value), sodium.from_base64(key.key, sodium.base64_variants.ORIGINAL)), sodium.base64_variants.ORIGINAL), key_id: key.key_id });
}

function setVariable(path, name, value, undo) {
  const before = getOr(`${path}/${name}`)?.value ?? null;
  if (before === value) return;
  if (before === null) send("POST", path, { name, value }); else send("PATCH", `${path}/${name}`, { name, value });
  undo.push({ kind: "variable", path, name, before });
}

function undoAll(undo) {
  const problems = [];
  for (const u of [...undo].reverse()) {
    try {
      if (u.kind === "variable") {
        if (u.before === null) send("DELETE", `${u.path}/${u.name}`);
        else send("PATCH", `${u.path}/${u.name}`, { name: u.name, value: u.before });
      } else if (u.kind === "delete-ruleset") send("DELETE", `repos/${REPO}/rulesets/${u.id}`);
      else if (u.kind === "remove-branch-policy") send("DELETE", `repos/${REPO}/environments/production/deployment-branch-policies/${u.id}`);
      else if (u.kind === "restore-branch-policy") send("POST", `repos/${REPO}/environments/production/deployment-branch-policies`, { name: u.name, type: "branch" });
      else if (u.kind === "delete-branch") {
        // only the branch exactly as this run made it: after a release merge it carries history and stays
        const tip = getOr(`repos/${REPO}/git/ref/heads/${PRODUCTION_BRANCH}`)?.object?.sha;
        if (tip && tip !== u.sha) throw new Error(`branch ${PRODUCTION_BRANCH} moved to ${tip.slice(0, 7)} since the setup: kept`);
        if (tip) send("DELETE", `repos/${REPO}/git/refs/heads/${PRODUCTION_BRANCH}`);
      }
      console.log(`  undone: ${u.kind} ${u.name ?? u.id ?? ""}`);
    } catch (e) { problems.push(`${u.kind}: ${e.message}`); }
  }
  return problems;
}

// ---------------------------------------------------------------- the new token (never printed, never on disk)
function clipboardRead() {
  const r = process.platform === "win32"
    ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", "[Console]::Out.Write((Get-Clipboard -Raw))"], { encoding: "utf8", timeout: 20_000 })
    : process.platform === "darwin" ? spawnSync("pbpaste", [], { encoding: "utf8", timeout: 20_000 }) : null;
  return r && r.status === 0 ? String(r.stdout ?? "").trim() : null;
}
function clipboardClear() {
  if (process.platform === "win32") spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", "Add-Type -AssemblyName System.Windows.Forms;[Windows.Forms.Clipboard]::Clear()"], { timeout: 20_000 });
  else if (process.platform === "darwin") spawnSync("pbcopy", [], { input: "", timeout: 20_000 });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Dashboard instructions, then the value: from the clipboard (waits up to 15 min for a NEW token-shaped value, then
 * clears the clipboard) or from a hidden prompt. */
async function acquireToken(name) {
  console.log(`  Vercel 대시보드 https://vercel.com/account/settings/tokens → Create Token
    이름 ${name}, Scope: 팀 선택 뒤 프로젝트 ${PREVIEW_PROJECT_NAME} 하나만, Expiration 90 days → Create → Copy`);
  if (OPTS.tokenFrom !== "clipboard") {
    if (OPTS.yes || !process.stdin.isTTY) throw new Error("--yes needs --token-from=clipboard (no prompt in an unattended run)");
    return (await readHidden("  토큰 붙여넣기 후 Enter (화면에 표시되지 않음): ")).trim();
  }
  const before = clipboardRead();
  if (before === null) throw new Error("this system's clipboard cannot be read: use --token-from=prompt");
  console.log("  클립보드에 새 토큰이 복사되기를 기다립니다(최대 15분, 값은 표시하지 않음). 그동안 다른 것을 복사하지 마세요: 토큰 모양의 값은 경계 증명에 쓰였다가 거부됩니다.");
  for (let i = 0; i < 300; i++) {
    const now = clipboardRead();
    if (now && now !== before && !tokenFormatProblem(now)) {
      clipboardClear();
      const after = clipboardRead();
      const cleared = after !== null && after !== now;
      console.log(cleared ? "  ✓ 토큰을 읽고 클립보드를 비웠습니다(Windows 클립보드 기록 Win+V를 쓰면 그 기록에서도 지우세요)" : "  주의: 클립보드를 비우지 못했습니다. 다른 텍스트를 복사해 덮어쓰세요");
      return now;
    }
    await sleep(3000);
  }
  throw new Error("no new token appeared in the clipboard within 15 minutes");
}
/** Boundary proof, then store the token and its name in the preview environment. */
async function storeProvenToken(s, previewId, name) {
  const token = await acquireToken(name);
  const fmt = tokenFormatProblem(token);
  if (fmt) throw new Error(fmt);
  console.log("  경계 증명 (Production 쪽은 모두 거부돼야 함):");
  const problems = await boundaryProof(token, { teamId: s.teamId, previewId });
  if (problems.length) throw new Error(`토큰 거부, 아무것도 저장하지 않음:\n- ${problems.join("\n- ")}\n대시보드에서 토큰 ${name}을 Revoke 하세요.`);
  console.log("  ✓ 경계 증명 통과");
  const seal = await sealer();
  send("PUT", `repos/${REPO}/environments/preview/secrets/VERCEL_TOKEN`, seal(token));
  setVariable(`repos/${REPO}/environments/preview/variables`, "VERCEL_TOKEN_NAME", name, []);
  return token;
}

// ---------------------------------------------------------------- proof that the stored token works, then revoke the old ones
function dispatchPreview() {
  send("POST", `repos/${REPO}/actions/workflows/deploy-preview.yml/dispatches`, { ref: "vercel", inputs: { alias: "false", csp_mode: "report-only" } });
  console.log("  Deploy Preview 실행 요청(vercel, 새 토큰으로 배포 → 고정 주소 이동 → 정리)");
}
function runsWithSteps(sinceIso) {
  const runs = get(`repos/${REPO}/actions/workflows/deploy-preview.yml/runs?branch=vercel&per_page=20`)?.workflow_runs ?? [];
  return runs.filter((r) => Date.parse(r.created_at) > Date.parse(sinceIso)).map((r) => ({
    id: r.id, created_at: r.created_at, head_branch: r.head_branch, status: r.status, conclusion: r.conclusion, html_url: r.html_url,
    steps: (get(`repos/${REPO}/actions/runs/${r.id}/jobs?per_page=20`)?.jobs ?? []).flatMap((j) => j.steps ?? []),
  }));
}
// a run "used the token" only if its deploy step actually ran (gate skipped/cancelled or deploy-less runs don't count)
const deployRan = (r) => r.steps.some((st) => st.name === DEPLOY_STEP && ["success", "failure"].includes(st.conclusion));
/** Waits (up to 30 min, one GitHub read every 30 s) for a Deploy Preview run that used the stored token, then revokes
 * the old tokens through the owner's login. Never revokes before that proof, never anything it cannot identify. */
async function finish() {
  if (getOr(`repos/${REPO}/actions/variables/MJU_PREVIEW_ISOLATION`)?.value !== "on") throw new Error("MJU_PREVIEW_ISOLATION is not on: finish the setup first");
  const stored = get(`repos/${REPO}/environments/preview/secrets/VERCEL_TOKEN`);
  const keepName = getOr(`repos/${REPO}/environments/preview/variables/VERCEL_TOKEN_NAME`)?.value ?? null;
  console.log(`\n새 토큰 작동 확인 (저장 ${stored.updated_at}, 이름 ${keepName ?? "미기록"})`);
  let proof = "not checked", dispatchedAt = null;
  for (let i = 0; i < 60; i++) {
    const runs = runsWithSteps(stored.updated_at);
    proof = newTokenProvenProblem({ storedAt: stored.updated_at, runs });
    if (!proof) { console.log("  ✓ 새 토큰으로 Preview 배포·고정 주소 이동 성공"); break; }
    // only a run started by this finish (or later) can fail it; an older failure is reported, then a fresh run is asked for
    const failed = runs.find((r) => r.status === "completed" && r.conclusion !== "success" && deployRan(r) && dispatchedAt && Date.parse(r.created_at) >= dispatchedAt);
    if (failed) throw new Error(`Deploy Preview failed with the new token (${failed.html_url}): old tokens kept`);
    const active = runs.find((r) => r.status !== "completed");
    if (!active && !dispatchedAt) { dispatchedAt = Date.now() - 60_000; dispatchPreview(); }
    if (active && i % 4 === 0) console.log(`  실행 중: ${active.html_url}${active.status === "waiting" ? " (preview 환경 승인 대기: GitHub에서 승인 필요)" : ""}`);
    await sleep(30_000);
  }
  if (proof) throw new Error(`${proof}: old tokens kept (run finish again later)`);
  let list;
  try { list = vapi("GET", "/v6/user/tokens?limit=100")?.tokens ?? []; } catch (e) { throw new Error(`token list unavailable with this login (${e.message}): revoke the old gha-preview-<date> token in the dashboard instead`); }
  const { revoke, problem } = tokensToRevoke(list, keepName, stored.updated_at);
  if (problem) { console.log(`  폐기하지 않음: ${problem}. 옛 gha-preview-<날짜> 토큰은 대시보드에서 Revoke 하세요.`); return; }
  if (!revoke.length) { console.log("  폐기할 옛 Preview 토큰 없음"); return; }
  for (const t of revoke) {
    try { vapi("DELETE", `/v3/user/tokens/${encodeURIComponent(t.id)}`); console.log(`  ✓ 폐기 ${t.name}`); } catch (e) { console.error(`  폐기 실패 ${t.name}: ${e.message} (대시보드에서 Revoke)`); process.exitCode = 1; }
  }
}

async function main() {
  const argv = [];
  for (const a of process.argv.slice(2)) {
    if (a === "--yes") OPTS.yes = true;
    else if (a === "--token-from=clipboard" || a === "--token-from=prompt") OPTS.tokenFrom = a.slice("--token-from=".length);
    else argv.push(a);
  }
  if (argv[0] === "finish" && argv.length === 1) { await finish(); return; }
  if (argv[0] === "rotate-token" && argv.length <= 2) {
    // 90-day renewal: same proof, same storage, then the proof-gated revoke of every other isolated token
    if (argv[1] !== `--confirm=${CONFIRM}`) throw new Error(`usage: rotate-token --confirm=${CONFIRM} [--token-from=clipboard] [--yes]`);
    const { teamId } = readLocal();
    const project = vapiOr("GET", `/v9/projects/${PREVIEW_PROJECT_NAME}?teamId=${teamId}`);
    if (project?.name !== PREVIEW_PROJECT_NAME || getOr(`repos/${REPO}/environments/preview/variables/VERCEL_PROJECT_ID`)?.value !== project.id) throw new Error("the Preview project is not set up yet: run the setup first");
    console.log("토큰 갱신 (경계 증명 → 저장 → 실제 Preview 배포로 확인 → 다른 토큰 폐기)");
    await storeProvenToken({ teamId }, project.id, isolatedTokenName());
    console.log("  ✓ 새 토큰 저장");
    await finish();
    return;
  }
  if (argv[0] === "restore") {
    const dir = argv[1];
    if (!dir || !existsSync(join(dir, "undo.json"))) throw new Error("usage: restore <backup-dir containing undo.json>");
    const undo = JSON.parse(readFileSync(join(dir, "undo.json"), "utf8"));
    console.log(`되돌릴 GitHub 단계 ${undo.length}개 (${dir}). Vercel 프로젝트·변수와 VERCEL_TOKEN 시크릿은 되돌리지 않습니다(옛 토큰은 register-preview-secrets.mjs로 다시 등록).`);
    if (!(await ask("되돌릴까요? [y/N] "))) return;
    const left = undoAll(undo);
    if (left.length) throw new Error(`restore incomplete: ${left.join("; ")}`);
    console.log("복구 완료 (MJU_PREVIEW_ISOLATION 이전 규칙으로 돌아감)\n이미 success를 받고 auto-merge가 켜진 high PR이 있으면 다음 이벤트 전까지 남습니다: node scripts/ci/merge-watch.mjs plan 으로 확인하고 필요하면 GitHub에서 auto-merge를 끄세요.");
    return;
  }
  for (const a of argv) if (a !== `--confirm=${CONFIRM}`) throw new Error(`unknown argument ${a} (dry run: no argument; apply: --confirm=${CONFIRM} [--yes] [--token-from=clipboard]; later: finish | rotate-token | restore <dir>)`);
  const apply = argv.includes(`--confirm=${CONFIRM}`);
  console.log(`MJU Find Preview·Production 분리 (${apply ? "적용" : "dry run, GET만"})\n`);
  const s = await readState();
  console.log(`Production: ${s.prodProject.name} (${PRODUCTION_PROJECT_ID}), live commit ${s.liveSha?.slice(0, 7) ?? "?"}; vercel ${s.tip.slice(0, 7)}`);
  const line = (ok, text) => console.log(`  ${ok ? "✓ 이미 적용" : "○ 적용 예정"}  ${text}`);
  line(done.project(s), `V1 Vercel 프로젝트 ${PREVIEW_PROJECT_NAME}`);
  line(false, "V2 Preview 환경 변수(이미 있는 이름은 건너뜀)");
  const { plan } = s.env;
  console.log(`      복사·생성 ${plan.set.length}개(${plan.set.map((e) => e.key).join(", ")}), 제외 ${plan.skipped.length}개(${plan.skipped.map((e) => e.key).join(", ") || "없음"})`);
  for (const r of s.env.resolved) console.log(`      ${r.key}: ${r.source}에서 확보, 증명 통과`);
  for (const o of s.env.optionalSkipped) console.log(`      ${o.key}: 건너뜀(선택 항목) ${o.why}`);
  for (const u of s.env.unresolved) console.log(`      ${u.key}: 증명된 값 없음 → ${OPTS.yes ? "중단됨" : "숨김 입력"} (${u.why})`);
  console.log(`      Preview 소유 확인(${[...OWNERSHIP_KEYS].join(", ")}, Google 쌍): ${plan.problems.length ? "거부 있음, 아래 참고" : "복사할 값 모두 통과"}`);
  line(done.token(s), "V4 새 Preview 토큰 경계 증명 → G1 preview 환경 VERCEL_TOKEN·VERCEL_PROJECT_ID");
  line(done.alias(s), `V3 고정 주소 ${PREVIEW_ALIAS}를 옛 프로젝트에서 해제`);
  line(done.branch(s), `G2 브랜치 ${PRODUCTION_BRANCH} (${s.branch ? (s.branchNote ?? "있음, Ruleset 적용됨") : `live ${s.liveSha?.slice(0, 7)}에서 생성`})`);
  line(done.ruleset(s), `G2 Ruleset "${PRODUCTION_RULESET_NAME}"`);
  line(done.policy(s), "G3 production 환경 배포 브랜치 → production (시크릿 비움 유지)");
  line(done.variables(s), `G4 변수 ${VARIABLES.map(([n, v]) => `${n}=${v}`).join(", ")}`);
  if (OPTS.yes) for (const u of s.env.unresolved) s.problems.push(`no proven Preview value for ${u.key}: ${u.why}`);
  if (s.problems.length) { console.error(`\n중단: 사전 확인 실패\n- ${s.problems.join("\n- ")}`); process.exitCode = 1; return; }
  if (!apply) { console.log(`\ndry run 끝. 적용: node .github/tools/setup/preview-isolation-setup.mjs --confirm=${CONFIRM} [--yes --token-from=clipboard]`); return; }
  if (!OPTS.yes && !(await ask("\n위 계획대로 적용할까요? [y/N] "))) { console.log("적용하지 않음"); return; }

  const dir = join(homedir(), ".mju-find", "preview-isolation", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const undo = [];
  const save = () => writeFileSync(join(dir, "undo.json"), JSON.stringify(undo, null, 2));
  save();
  console.log(`백업·되돌리기 기록: ${dir}`);
  try {
    console.log("\nV1 Vercel 프로젝트");
    const project = ensureProject(s);
    console.log(`  ✓ ${project.name} (${project.id})`);
    console.log("V2 환경 변수");
    await ensureEnv(s, project.id);
    console.log("  ✓ 환경 변수");

    if (!done.token(s)) {
      console.log("V4 토큰 → G1 preview 환경");
      // stored only after the boundary proof; not undone on a later failure: the token is already the new project's,
      // so the project id must match it (with MJU_PREVIEW_ISOLATION still off, Deploy Preview deploys there the old way)
      await storeProvenToken(s, project.id, isolatedTokenName());
      setVariable(`repos/${REPO}/environments/preview/variables`, "VERCEL_PROJECT_ID", project.id, []);
      console.log("  ✓ VERCEL_TOKEN(새 프로젝트 한정)·VERCEL_TOKEN_NAME·VERCEL_PROJECT_ID");
    } else console.log("V4·G1 이미 적용(preview 환경이 새 프로젝트를 가리킴)");
    // its own step (after the token is proven, in this run or an earlier one), so a failed release is retried on re-run
    if (!done.alias(s)) {
      console.log("V3 고정 주소");
      const q = `teamId=${s.teamId}`;
      const alias = vapiOr("GET", `/v4/aliases/${PREVIEW_ALIAS}?${q}`);
      if (alias && alias.projectId === PRODUCTION_PROJECT_ID) {
        const path = aliasDeletePath(alias, q);
        if (!path) throw new Error(`${PREVIEW_ALIAS}: the API answer has no alias id; nothing more written`);
        vapi("DELETE", path);
        const after = vapiOr("GET", `/v4/aliases/${PREVIEW_ALIAS}?${q}`);
        if (after && after.projectId === PRODUCTION_PROJECT_ID) throw new Error(`${PREVIEW_ALIAS} still points at the Production project after the release`);
      }
      console.log(`  ✓ ${PREVIEW_ALIAS} 해제(다음 Preview 배포가 새 프로젝트로 지정)`);
    }
    removeLeftoverProbeAliases(s.teamId, [PRODUCTION_PROJECT_ID, project.id]);

    console.log(`G2 브랜치 ${PRODUCTION_BRANCH}`);
    if (!s.branch) { send("POST", `repos/${REPO}/git/refs`, { ref: `refs/heads/${PRODUCTION_BRANCH}`, sha: s.liveSha }); undo.push({ kind: "delete-branch", sha: s.liveSha }); save(); }
    if (!done.ruleset(s)) {
      if (s.prodRulesetFull) throw new Error(`ruleset "${PRODUCTION_RULESET_NAME}" exists with a different shape: ${checkProductionRuleset(s.prodRulesetFull).join(", ")}`);
      const r = send("POST", `repos/${REPO}/rulesets`, productionRuleset()); undo.push({ kind: "delete-ruleset", id: r.id }); save();
      const problems = checkProductionRuleset(get(`repos/${REPO}/rulesets/${r.id}`));
      if (problems.length) throw new Error(`ruleset verification: ${problems.join(", ")}`);
    }
    console.log("  ✓ 브랜치·Ruleset");
    console.log("G3 production 환경 배포 브랜치");
    if (!done.policy(s)) {
      // undo runs in reverse: the old policies come back first, then the new one goes
      if (!s.policies.some((x) => x.name === PRODUCTION_BRANCH)) {
        const created = send("POST", `repos/${REPO}/environments/production/deployment-branch-policies`, { name: PRODUCTION_BRANCH, type: "branch" });
        undo.push({ kind: "remove-branch-policy", id: created.id, name: PRODUCTION_BRANCH }); save();
      }
      for (const p of s.policies.filter((x) => x.name !== PRODUCTION_BRANCH)) { send("DELETE", `repos/${REPO}/environments/production/deployment-branch-policies/${p.id}`); undo.push({ kind: "restore-branch-policy", name: p.name }); save(); }
    }
    console.log("  ✓ production 환경 = production 브랜치만, 시크릿 없음");
    console.log("G4 변수 (MJU_PREVIEW_ISOLATION은 마지막)");
    for (const [n, v] of VARIABLES) { setVariable(`repos/${REPO}/actions/variables`, n, v, undo); save(); }
    console.log("  ✓ 변수");
  } catch (e) {
    console.error(`\n실패: ${e.message}`);
    if (undo.length) {
      console.error("이 실행에서 바꾼 GitHub 설정을 되돌립니다.");
      const left = undoAll(undo); save();
      if (left.length) console.error(`되돌리기 일부 실패: ${left.join("; ")}\n수동: node .github/tools/setup/preview-isolation-setup.mjs restore "${dir}"`);
    }
    console.error("Vercel 프로젝트·변수는 남겨 둡니다(다시 실행하면 이어서 진행). 저장된 토큰이 없으면 대시보드에서 새 토큰을 Revoke 하세요.");
    process.exitCode = 1;
    return;
  }
  console.log(`\n설정 완료. 되돌리기: node .github/tools/setup/preview-isolation-setup.mjs restore "${dir}"`);
  // the old token goes only after the new one has really deployed a Preview and moved the fixed address
  await finish();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`\nERROR: ${e.message}`); process.exitCode = 1; });
}
