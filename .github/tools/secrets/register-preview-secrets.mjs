#!/usr/bin/env node
// Registers the Preview deploy secrets in the GitHub "preview" Environment.
//
// OWNER-RUN ONLY. Agents must not run the real mode: .claude/settings.json
// denies agent calls to Environment/secret APIs, and running this script on
// an agent's behalf would defeat that rule (AGENTS.md). The owner runs it from
// a local checkout on the PC that holds .env.preview.local:
//
//   npm ci --ignore-scripts --prefix .github/tools/secrets
//   node .github/tools/secrets/register-preview-secrets.mjs --dry-run
//   node .github/tools/secrets/register-preview-secrets.mjs --confirm=REGISTER-PREVIEW
//
// The Vercel token is created BY THE OWNER IN THE DASHBOARD, not by this tool.
// The Vercel API only lets a classic full-account token mint tokens; a `vercel login`
// session is OAuth and gets "HTTP 403 Cannot create tokens for this app" (Vercel CLI
// 59.x `tokens add` guidance). Minting would also need a broad token on this PC, so the
// tool no longer reads the Vercel CLI login at all (docs/CI_CD.md, "시크릿 등록 도구").
//
// What the real mode does:
//   1. checks .env.preview.local points at the Preview Supabase project (never
//      the Production one) and that the GitHub preview vars match .vercel/project.json;
//   2. asks for the dashboard token with a hidden prompt (no echo; not an argument,
//      not an environment variable, never written to disk or printed);
//   3. proves the token is limited to THIS project: it reads the project and its
//      deployments, is DENIED the account (/v2/user) and other projects, and the pinned
//      Vercel CLI (the one the workflow runs) accepts it. Anything else: nothing is stored;
//   4. encrypts PREVIEW_DATABASE_URL, PREVIEW_DIRECT_URL, then VERCEL_TOKEN (last) with
//      the Environment public key (libsodium sealed box) and stores them.
// It never touches the production Environment or any Production secret.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { checkEnvVars, checkPreviewEnv, checkTokenScope, readHidden, refOf, storeSecrets, tokenFormatProblem } from "./core.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REPO = "oyueo-mm/mju-lost-found";
const ENVIRONMENT = "preview";
const CONFIRM = "REGISTER-PREVIEW";
const TOKENS_URL = "https://vercel.com/account/settings/tokens";

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
  if (!m) fail(`unknown argument ${a}`);
  return [m[1], m[2] ?? true];
}));
for (const k of Object.keys(args)) if (!["dry-run", "confirm"].includes(k)) fail(`unknown option --${k}${k === "days" ? " (the expiration is chosen in the dashboard now)" : ""}`);
const dryRun = args["dry-run"] === true;
if (!dryRun && args.confirm !== CONFIRM) fail(`real mode needs --confirm=${CONFIRM} (or use --dry-run)`);

function fail(msg) { console.error(`ERROR: ${msg}`); process.exit(1); }
function step(msg) { console.log(`- ${msg}`); }
function readEnv(file) {
  const path = join(ROOT, file);
  if (!existsSync(path)) fail(`${file} not found in ${ROOT}`);
  return parseEnv(readFileSync(path, "utf8"));
}

// 1. Local files -------------------------------------------------------------
const preview = readEnv(".env.preview.local");
const prodRef = existsSync(join(ROOT, ".env.operations-production"))
  ? refOf(readEnv(".env.operations-production").NEXT_PUBLIC_SUPABASE_URL) : null;
const envErrors = checkPreviewEnv(preview, prodRef);
if (envErrors.length) fail(envErrors.join("; "));
const previewRef = refOf(preview.NEXT_PUBLIC_SUPABASE_URL);
step(`.env.preview.local: Preview project ${previewRef.slice(0, 4)}…, pooler 6543/5432${prodRef ? ", differs from Production" : ""}`);
const project = JSON.parse(readFileSync(join(ROOT, ".vercel/project.json"), "utf8"));
step(`.vercel/project.json: team ${project.orgId}, project ${project.projectId}${project.projectName ? ` (${project.projectName})` : ""}`);

// 2. GitHub (token from Git Credential Manager) -------------------------------
const cred = execFileSync("git", ["credential", "fill"], { input: "protocol=https\nhost=github.com\n\n" }).toString();
const ghToken = /^password=(.*)$/m.exec(cred)?.[1] ?? fail("no GitHub credential in git credential manager");
async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${ghToken}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "repo-maintenance" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GitHub ${method} ${path.replace(/[?].*/, "")}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const repo = await gh("GET", `/repos/${REPO}`);
if (!repo.permissions?.admin) fail("the GitHub credential on this PC is not a repository admin");
step(`GitHub: ${repo.full_name} (admin), default branch ${repo.default_branch}`);

// Read-only GitHub checks, shared by the dry run and the real mode (GET only).
const envPath = `/repos/${REPO}/environments/${ENVIRONMENT}`;
const vars = Object.fromEntries((await gh("GET", `${envPath}/variables?per_page=30`)).variables.map((v) => [v.name, v.value]));
const varErrors = checkEnvVars(vars, project, previewRef);
if (varErrors.length) fail(varErrors.join("; "));
step(`GitHub ${ENVIRONMENT} vars match`);
const key = await gh("GET", `${envPath}/secrets/public-key`);
const existing = (await gh("GET", `${envPath}/secrets?per_page=30`)).secrets.map((s) => s.name);
step(`GitHub ${ENVIRONMENT} secrets today: ${existing.join(", ") || "(none)"}`);

const dashboardSteps = `  Vercel 대시보드에서 토큰 만들기 (${TOKENS_URL}):
    1. Create Token → 이름 gha-preview-${new Date().toISOString().slice(0, 10)}
    2. Scope: 팀 ${project.orgId}을 고른 뒤 프로젝트 ${project.projectName ?? project.projectId} 하나만 선택
       ("All Projects"나 "Full Account"는 고르지 않는다: 이 도구가 거부한다)
    3. Expiration: 90 days → Create → 표시된 토큰을 복사(다시 볼 수 없음, 메모장·파일에 붙이지 않는다)`;

if (dryRun) {
  console.log(`\nDRY RUN OK (only GET requests were sent; nothing was created or stored). The real mode will:
  - ask for the token with a hidden prompt (nothing is echoed);
  - check it reads project ${project.projectId}, is denied the account and other projects,
    and works with the pinned Vercel CLI (installed into a temporary folder, removed afterwards);
  - store PREVIEW_DATABASE_URL, PREVIEW_DIRECT_URL, then VERCEL_TOKEN (last) in the "${ENVIRONMENT}" Environment.
${dashboardSteps}
Run: node .github/tools/secrets/register-preview-secrets.mjs --confirm=${CONFIRM}`);
  process.exit(0);
}

// 3. Real mode: the dashboard token -------------------------------------------
console.log(`\n${dashboardSteps}\n`);
let token;
try {
  token = (await readHidden("토큰 붙여넣기 후 Enter (화면에 표시되지 않음): ")).trim();
} catch (e) {
  fail(e.code === "ABORT" ? "cancelled; nothing was stored" : e.message);
}
const formatProblem = tokenFormatProblem(token);
if (formatProblem) fail(`${formatProblem}; nothing was stored`);
const redact = (s) => String(s ?? "").replaceAll(token, "***");

async function probe(path) {
  try {
    const res = await fetch(`https://api.vercel.com${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { status: res.status, body };
  } catch {
    return { status: null, body: null };
  }
}

// The workflow runs the pinned CLI (.github/tools/vercel-cli), so the token must work there too.
// Installed like CI does (npm ci --ignore-scripts, pinned lockfile) into a temporary folder; the token
// reaches the child only through its environment, never its arguments; the CLI's own config goes to
// that folder (--global-config), so the owner's local Vercel login is neither read nor changed.
function cliCheck() {
  const dir = mkdtempSync(join(tmpdir(), "mju-vercel-cli-"));
  try {
    for (const f of ["package.json", "package-lock.json"]) copyFileSync(join(ROOT, ".github/tools/vercel-cli", f), join(dir, f));
    // Windows needs a shell for npm.cmd; Node 24 deprecates args + shell (DEP0190), so the fixed
    // command goes there as one string (no user input in it).
    const npmArgs = ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"];
    const npmOpts = { cwd: dir, stdio: ["ignore", "ignore", "inherit"] };
    const npm = process.platform === "win32" ? spawnSync(["npm", ...npmArgs].join(" "), { ...npmOpts, shell: true }) : spawnSync("npm", npmArgs, npmOpts);
    if (npm.status !== 0) { console.error("  npm ci for the pinned Vercel CLI failed"); return null; }
    const pkg = JSON.parse(readFileSync(join(dir, "node_modules/vercel/package.json"), "utf8"));
    const bin = join(dir, "node_modules/vercel", typeof pkg.bin === "string" ? pkg.bin : pkg.bin.vercel);
    const work = join(dir, "work");
    mkdirSync(join(work, ".vercel"), { recursive: true });
    writeFileSync(join(work, ".vercel/project.json"), JSON.stringify({ orgId: project.orgId, projectId: project.projectId }));
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("VERCEL_")));
    Object.assign(env, { VERCEL_TOKEN: token, VERCEL_ORG_ID: project.orgId, VERCEL_PROJECT_ID: project.projectId, VERCEL_TELEMETRY_DISABLED: "1", CI: "1" });
    // Team pinned in the path (with a token the CLI does not apply VERCEL_ORG_ID by itself) and the answer
    // must be this very project, so an empty or wrong-scope response cannot pass.
    const r = spawnSync(process.execPath, [bin, "api", `/v9/projects/${project.projectId}?teamId=${project.orgId}`, "--global-config", join(dir, "config")], { cwd: work, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
    if (r.status === 0) { try { return JSON.parse(r.stdout).id === project.projectId; } catch { return false; } }
    console.error(`  Vercel CLI ${pkg.version}: exit ${r.status}: ${redact((r.stderr || "").trim().split("\n").slice(-3).join(" | ")).slice(0, 300)}`);
    return false;
  } finally {
    // Windows antivirus/indexer locks: retry, and never let a cleanup failure abort the run (no token is on disk).
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.error(`  note: could not remove the temporary folder ${dir} (${e.code ?? e.message}); delete it later`); }
  }
}

const probes = {
  project: await probe(`/v9/projects/${project.projectId}?teamId=${project.orgId}`),
  deployments: await probe(`/v6/deployments?projectId=${project.projectId}&teamId=${project.orgId}&limit=1`),
  user: await probe("/v2/user"),
  list: await probe(`/v9/projects?teamId=${project.orgId}&limit=20`),
};
step(`token probes: project ${probes.project.status}, deployments ${probes.deployments.status}, account ${probes.user.status} (must be denied), project list ${probes.list.status}`);
probes.cli = cliCheck();
step(`pinned Vercel CLI with this token: ${probes.cli === true ? "ok" : probes.cli === false ? "FAILED" : "not run"}`);

const revokeHint = `Revoke this token in the dashboard (${TOKENS_URL}); it is not stored anywhere.`;
const scopeErrors = checkTokenScope(probes, project.projectId);
if (scopeErrors.length) {
  console.error(`ERROR: the token was rejected, nothing was stored:\n- ${scopeErrors.join("\n- ")}\n${revokeHint}`);
  console.error("If the dashboard offers no single-project scope for this team, do NOT use a team or full-account token: see docs/CI_CD.md 4-1 (대안).");
  process.exit(1);
}
step(`token is limited to project ${probes.project.body.name ?? project.projectId}`);

// 4. Store -------------------------------------------------------------------
const { default: sodium } = await import("libsodium-wrappers");
await sodium.ready;
const seal = (value) => sodium.to_base64(
  sodium.crypto_box_seal(sodium.from_string(value), sodium.from_base64(key.key, sodium.base64_variants.ORIGINAL)),
  sodium.base64_variants.ORIGINAL,
);

const result = await storeSecrets({
  dbSecrets: { PREVIEW_DATABASE_URL: preview.DATABASE_URL, PREVIEW_DIRECT_URL: preview.DIRECT_URL },
  tokenName: "VERCEL_TOKEN",
  tokenValue: token,
  preflight: async () => {},
  storeSecret: async (name, value) => {
    await gh("PUT", `${envPath}/secrets/${name}`, { encrypted_value: seal(value), key_id: key.key_id });
    step(`stored secret ${name}`);
  },
});

if (!result.ok) {
  console.error(`ERROR: ${redact(result.error.message)}`);
  console.error(`stored before the failure: ${result.stored.join(", ") || "(nothing)"}. PREVIEW_* values are the same as .env.preview.local, so keeping them is harmless.`);
  console.error(result.tokenSecretUncertain
    ? `The VERCEL_TOKEN request failed, so GitHub may or may not hold the new token. Run this tool again with the same token to make the state certain, or ${revokeHint.charAt(0).toLowerCase()}${revokeHint.slice(1)}`
    : `VERCEL_TOKEN in GitHub was not touched (still the previous value, if any). ${revokeHint}`);
  process.exit(1);
}

const names = (await gh("GET", `${envPath}/secrets?per_page=30`)).secrets.map((s) => `${s.name} (${s.updated_at})`);
console.log(`\nDONE. ${ENVIRONMENT} secrets now: ${names.join(", ")}`);
console.log("Renew before the token expires: create a new project token in the dashboard, run this tool again, then revoke the old one.");
