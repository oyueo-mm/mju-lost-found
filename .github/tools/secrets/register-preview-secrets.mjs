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
//   node .github/tools/secrets/register-preview-secrets.mjs --confirm=REGISTER-PREVIEW [--days=90]
//
// What the real mode does (docs/CI_CD.md, "시크릿 등록 도구"):
//   1. checks .env.preview.local points at the Preview Supabase project (never
//      the Production one) and that the GitHub preview vars match .vercel/project.json;
//   2. creates a Vercel token limited to this team AND this project
//      (POST /v3/user/tokens with teamId + projectId) that expires in --days,
//      using the Vercel CLI login on this PC, and checks it can read the project;
//   3. encrypts VERCEL_TOKEN, PREVIEW_DATABASE_URL, PREVIEW_DIRECT_URL with the
//      Environment public key (libsodium sealed box) and stores them;
//   4. if anything fails after step 2, deletes the token it created.
// No secret value is printed, logged or written to disk.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { checkEnvVars, checkPreviewEnv, checkTokenScope, refOf, storeSecrets } from "./core.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REPO = "oyueo-mm/mju-lost-found";
const ENVIRONMENT = "preview";
const CONFIRM = "REGISTER-PREVIEW";

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
  if (!m) fail(`unknown argument ${a}`);
  return [m[1], m[2] ?? true];
}));
const dryRun = args["dry-run"] === true;
const days = Number(args.days ?? 90);
if (!dryRun && args.confirm !== CONFIRM) fail(`real mode needs --confirm=${CONFIRM} (or use --dry-run)`);
if (!Number.isInteger(days) || days < 1 || days > 365) fail("--days must be 1..365");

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
step(`.vercel/project.json: team ${project.orgId}, project ${project.projectId}`);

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

// 3. Vercel (the CLI login on this PC) ----------------------------------------
spawnSync("npx --no-install vercel whoami", { cwd: ROOT, shell: true, stdio: "ignore" }); // refreshes an expired CLI token
const authDirs = [
  process.env.APPDATA && join(process.env.APPDATA, "xdg.data", "com.vercel.cli"),
  join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "com.vercel.cli"),
  join(homedir(), "Library", "Application Support", "com.vercel.cli"),
].filter(Boolean);
const authFile = authDirs.map((d) => join(d, "auth.json")).find(existsSync) ?? fail("Vercel CLI is not logged in (run: npx vercel login)");
const cliToken = JSON.parse(readFileSync(authFile, "utf8")).token ?? fail("Vercel CLI auth.json has no token");
async function vercel(token, method, path, body) {
  const res = await fetch(`https://api.vercel.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Vercel ${method} ${path.replace(/[?].*/, "")}: HTTP ${res.status} ${text.replaceAll(token, "***").slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const user = (await vercel(cliToken, "GET", "/v2/user")).user;
const proj = await vercel(cliToken, "GET", `/v9/projects/${project.projectId}?teamId=${project.orgId}`);
step(`Vercel: logged in as ${user.username}; project ${proj.name}`);

// Read-only GitHub checks, shared by the dry run and the real mode (GET only).
const envPath = `/repos/${REPO}/environments/${ENVIRONMENT}`;
const vars = Object.fromEntries((await gh("GET", `${envPath}/variables?per_page=30`)).variables.map((v) => [v.name, v.value]));
const varErrors = checkEnvVars(vars, project, previewRef);
if (varErrors.length) fail(varErrors.join("; "));
step(`GitHub ${ENVIRONMENT} vars match`);
const key = await gh("GET", `${envPath}/secrets/public-key`);
const existing = (await gh("GET", `${envPath}/secrets?per_page=30`)).secrets.map((s) => s.name);
step(`GitHub ${ENVIRONMENT} secrets today: ${existing.join(", ") || "(none)"}`);

if (dryRun) {
  console.log(`\nDRY RUN OK (only GET requests were sent; nothing was created or stored). The real mode would:
  - create Vercel token "gha-preview-<date>" scoped to team ${project.orgId} + project ${proj.name}, expiring in ${days} days,
    then check that it cannot see other projects;
  - store PREVIEW_DATABASE_URL, PREVIEW_DIRECT_URL, then VERCEL_TOKEN (last) in the "${ENVIRONMENT}" Environment;
  - on any failure delete the new token; the old VERCEL_TOKEN is only replaced by the very last request.
Run: node .github/tools/secrets/register-preview-secrets.mjs --confirm=${CONFIRM} --days=${days}`);
  process.exit(0);
}

// 4. Real mode ----------------------------------------------------------------
const { default: sodium } = await import("libsodium-wrappers");
await sodium.ready;
const seal = (value) => sodium.to_base64(
  sodium.crypto_box_seal(sodium.from_string(value), sodium.from_base64(key.key, sodium.base64_variants.ORIGINAL)),
  sodium.base64_variants.ORIGINAL,
);

const date = new Date().toISOString().slice(0, 10);
const expiresAt = Date.now() + days * 86_400_000;
const created = await vercel(cliToken, "POST", `/v3/user/tokens?teamId=${project.orgId}`, {
  name: `gha-preview-${date}`, expiresAt, projectId: project.projectId,
});
const newToken = created.bearerToken;
const tokenId = created.token?.id;
if (newToken && !tokenId) {
  fail(`Vercel returned a token without an id, so it cannot be deleted automatically. Delete "gha-preview-${date}" at https://vercel.com/account/settings/tokens, then re-run. Nothing was stored.`);
}
if (!newToken || !tokenId) fail("Vercel did not return a token");
step(`Vercel token ${tokenId} created (project-scoped, expires ${new Date(expiresAt).toISOString().slice(0, 10)})`);

// Ctrl+C / SIGTERM between creation and the end: delete the token before exiting.
let finished = false;
const onSignal = async (sig) => {
  if (finished) return;
  finished = true;
  console.error(`\n${sig}: deleting the new Vercel token ${tokenId}...`);
  await vercel(cliToken, "DELETE", `/v3/user/tokens/${tokenId}`).then(
    () => console.error("deleted. GitHub may already hold PREVIEW_* (harmless); VERCEL_TOKEN is only replaced by the last request, so run this tool again to make the state certain."),
    (e) => console.error(`could not delete token ${tokenId}: ${e.message} - delete it at https://vercel.com/account/settings/tokens`),
  );
  process.exit(130);
};
process.on("SIGINT", () => onSignal("SIGINT"));
process.on("SIGTERM", () => onSignal("SIGTERM"));

const result = await storeSecrets({
  dbSecrets: { PREVIEW_DATABASE_URL: preview.DATABASE_URL, PREVIEW_DIRECT_URL: preview.DIRECT_URL },
  tokenName: "VERCEL_TOKEN",
  tokenValue: newToken,
  preflight: async () => {
    // The workflow lists this project's deployments and deploys to it.
    await vercel(newToken, "GET", `/v6/deployments?projectId=${project.projectId}&teamId=${project.orgId}&limit=1`);
    step("new token can read this project's deployments");
    const projects = await vercel(newToken, "GET", `/v9/projects?teamId=${project.orgId}&limit=20`).then((r) => r.projects ?? [], () => null); // null = lookup failed -> rejected (fail-closed)
    const scopeErrors = checkTokenScope(projects, project.projectId);
    if (scopeErrors.length) throw new Error(scopeErrors.join("; "));
    step("new token cannot see other projects");
  },
  storeSecret: async (name, value) => {
    await gh("PUT", `${envPath}/secrets/${name}`, { encrypted_value: seal(value), key_id: key.key_id });
    step(`stored secret ${name}`);
  },
  deleteToken: () => vercel(cliToken, "DELETE", `/v3/user/tokens/${tokenId}`),
});

finished = true;
if (!result.ok) {
  console.error(`ERROR: ${result.error.message}`);
  console.error(result.tokenDeleted
    ? `deleted the new Vercel token ${tokenId}.`
    : `could not delete token ${tokenId}: ${result.deleteError.message} - delete it at https://vercel.com/account/settings/tokens`);
  console.error(`stored before the failure: ${result.stored.join(", ") || "(nothing)"}. PREVIEW_* values are the same as .env.preview.local, so keeping them is harmless.`);
  console.error(result.tokenSecretUncertain
    ? "The VERCEL_TOKEN request failed, so GitHub may or may not hold the NEW (now deleted) token. Run this tool again to make the state certain."
    : "VERCEL_TOKEN in GitHub was not touched (still the previous value, if any).");
  process.exit(1);
}

const names = (await gh("GET", `${envPath}/secrets?per_page=30`)).secrets.map((s) => `${s.name} (${s.updated_at})`);
console.log(`\nDONE. ${ENVIRONMENT} secrets now: ${names.join(", ")}`);
console.log(`Vercel token id ${tokenId}; renew before it expires by running this script again (then delete the old token).`);
