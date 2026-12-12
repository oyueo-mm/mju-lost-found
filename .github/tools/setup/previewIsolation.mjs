// Pure parts of preview-isolation-setup.mjs (docs/operations/PREVIEW-ISOLATION.md 8장): no network, no
// process.exit, so the env-var plan, the boundary verdict and the GitHub shapes are unit-tested.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { databaseTarget, PREVIEW_DB_PROJECT, PRODUCTION_DB_PROJECT } from "../../../src/lib/db/accessPolicy.mjs";

export const PREVIEW_PROJECT_NAME = "mju-find-preview";
export const PRODUCTION_BRANCH = "production";
export const PRODUCTION_RULESET_NAME = "production: 소유자 병합만 (Preview 분리)";
export const ACTIONS_APP_ID = 15368;
/** Applied last, in this order; MJU_PREVIEW_ISOLATION=on is the very last write of the whole run. */
export const VARIABLES = [["MJU_AUTO_PREVIEW_DAILY_MAX", "6"], ["MJU_PREVIEW_KEEP", "3"], ["MJU_PREVIEW_ISOLATION", "on"]];

/**
 * How each Vercel environment variable of the Preview project is obtained.
 *   copy        the Preview value (old project's Preview env, else .env.preview.local, else hidden input);
 *               refused unless it is shown to be Preview's (valueProblems, ownershipProblems). Configuration that
 *               may legitimately equal Production's (GOOGLE_CLIENT_ID/SECRET if one OAuth client serves both;
 *               ADMIN_ACTIVITY_VIEWER_IDS; VAPID_SUBJECT) is allowed: none of it reaches Production data
 *   regenerate  a fresh random value: a signing/encryption key shared with Production would let Preview
 *               code forge Production cookies or hashes
 *   never       not given to Preview code at all (account/API tokens: Preview runs agent-merged code)
 */
export const ENV_RULES = {
  DATABASE_URL: "copy", DIRECT_URL: "copy",
  NEXT_PUBLIC_SUPABASE_URL: "copy", NEXT_PUBLIC_SUPABASE_ANON_KEY: "copy", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "copy",
  SUPABASE_SERVICE_ROLE_KEY: "copy", GOOGLE_CLIENT_ID: "copy", GOOGLE_CLIENT_SECRET: "copy", GOOGLE_ORG_SCOPE_ENABLED: "copy",
  MJU_REALTIME_PRIVATE_JWK: "copy", ADMIN_ACTIVITY_VIEWER_IDS: "copy", VAPID_SUBJECT: "copy",
  AUTH_SECRET: "regenerate", CRON_SECRET: "regenerate", WITHDRAWN_IDENTITY_SECRET: "regenerate",
  // a new Web Push key pair: Preview test devices subscribe again; Production subscriptions are untouched
  VAPID_PUBLIC_KEY: "regenerate", VAPID_PRIVATE_KEY: "regenerate",
  VERCEL_API_TOKEN: "never", GITHUB_TOKEN: "never", VERCEL_TOKEN: "never",
};
/** Values that are configuration, not secrets: stored as "encrypted" (readable in the dashboard), not "sensitive". */
export const PLAIN_KEYS = new Set(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_ORG_SCOPE_ENABLED", "ADMIN_ACTIVITY_VIEWER_IDS", "VAPID_PUBLIC_KEY", "VAPID_SUBJECT"]);

/**
 * Copied when a proven value is found, otherwise skipped without stopping the setup: the current code no longer reads
 * it (src/lib/admin/activityLog.ts canViewAllAdminActivity uses the stats.admins permission and ignores the variable).
 */
export const OPTIONAL_KEYS = new Set(["ADMIN_ACTIVITY_VIEWER_IDS"]);

/**
 * `vercel api --input` (pinned CLI 59.11.7) JSON-serialises only a plain object: an array body reaches the API as the
 * text "[object Object],…" and is refused with "Invalid JSON" (measured on the owner's PC and against a local server).
 * So each request carries one plain object. @param {unknown} body
 */
export function cliBodyProblem(body) {
  if (body === undefined) return null;
  if (body === null || typeof body !== "object" || Array.isArray(body)) return "the Vercel CLI api command sends only a plain JSON object as a request body (an array arrives as \"[object Object]\"); send one object per request";
  return null;
}

/**
 * Vercel deletes an alias by its id, not by its name: `DELETE /v2/aliases/<name>` answered "Alias not found (404)"
 * on the owner's PC while `GET /v4/aliases/<name>` found it (the pinned CLI's own `alias rm` also deletes by `uid`).
 * @param {any} alias a /v4/aliases answer @param {string} query e.g. "teamId=team_x" @returns {string | null}
 */
export function aliasDeletePath(alias, query) {
  const id = alias?.uid ?? alias?.id;
  return typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id) ? `/v2/aliases/${id}?${query}` : null;
}

/** Aliases the boundary proof creates (`mju-boundary-<8 hex>[-n|-own].vercel.app`); left behind when a cleanup failed. */
export const PROBE_ALIAS = /^mju-boundary-[0-9a-f]{8}(-n|-own)?\.vercel\.app$/;
/** @param {any[] | null | undefined} list /v4/aliases entries @returns {any[]} */
export const leftoverProbeAliases = (list) => (list ?? []).filter((a) => PROBE_ALIAS.test(a?.alias ?? ""));

/** Google's answer to a token request with a deliberately invalid code tells whether client id + secret pair:
 * invalid_grant = the client authenticated (pair ok), invalid_client/unauthorized_client = wrong pair. Anything else
 * is inconclusive and refused. @param {number | null} status @param {any} body */
export function googlePairProblem(status, body) {
  if (body?.error === "invalid_grant") return null;
  if (body?.error === "invalid_client" || body?.error === "unauthorized_client") return "GOOGLE_CLIENT_SECRET: does not belong to the chosen GOOGLE_CLIENT_ID";
  return `GOOGLE_CLIENT_SECRET: Google's answer was inconclusive (HTTP ${status ?? "error"}${body?.error ? `, ${body.error}` : ""})`;
}

/** Offline shape checks for values that no public endpoint can prove. @param {string} key @param {string} value */
export function shapeProblems(key, value) {
  if (key === "GOOGLE_CLIENT_ID" && !/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(value)) return [`${key}: not a Google OAuth client id`];
  if (key === "ADMIN_ACTIVITY_VIEWER_IDS" && !/^\s*\d+(\s*,\s*\d+)*\s*$/.test(value)) return [`${key}: not a comma-separated list of user ids`];
  // the right KIND of Supabase key: a secret key in a NEXT_PUBLIC_ variable would ship to every browser
  if (key.startsWith("NEXT_PUBLIC_SUPABASE_") && (value.startsWith("sb_secret_") || jwtRole(value) === "service_role")) return [`${key}: is a secret (service role) key`];
  if (key === "SUPABASE_SERVICE_ROLE_KEY" && (value.startsWith("sb_publishable_") || jwtRole(value) === "anon")) return [`${key}: is a public (anon/publishable) key`];
  return [];
}

/** The deploy-preview.yml step that only the isolated token can complete (kept equal by a test). */
export const ALIAS_STEP = "Move the fixed Preview address (isolated project)";
/** The deploy-preview.yml step that deploys with the token (a run counts only if it actually ran; kept equal by a test). */
export const DEPLOY_STEP = "Deploy (scripts/deployments/deploy.mjs preview)";

/** Old GitHub Preview tokens (docs/CI_CD.md: gha-preview-<date>); the isolated ones are gha-preview-isolated-<date>. */
export const OLD_TOKEN_NAME = /^gha-preview-\d{4}-\d{2}-\d{2}$/;
export const ISOLATED_TOKEN_NAME = /^gha-preview-isolated-[0-9]{8}-[0-9]{4}$/;
/** The token name the setup asks for (UTC minute, so a rotation never collides with the stored one). @param {Date} now */
export const isolatedTokenName = (now = new Date()) => `gha-preview-isolated-${now.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}`;
/**
 * Tokens to revoke once the stored one is proven: every old gha-preview-<date> token and every OTHER isolated token.
 * Nothing at all unless the stored token is identified beyond doubt: its name (preview variable VERCEL_TOKEN_NAME)
 * names EXACTLY ONE listed token. A token created from an hour before the token was stored onwards is never revoked
 * (a mistyped name for the new token must not get it deleted). Anything else is left alone.
 * @param {Array<{id?: string, name?: string, createdAt?: number}>} tokens @param {string | null} keepName
 * @param {string} storedAt ISO time the secret was stored
 * @returns {{ revoke: Array<{id: string, name: string}>, problem: string | null }}
 */
export function tokensToRevoke(tokens, keepName, storedAt) {
  const list = tokens ?? [];
  if (!keepName) return { revoke: [], problem: "the stored token's name is not recorded (VERCEL_TOKEN_NAME)" };
  const same = list.filter((t) => t?.name === keepName).length;
  if (same !== 1) return { revoke: [], problem: `${same} tokens are named ${keepName}: the stored token cannot be identified` };
  const guard = Date.parse(storedAt ?? "") - 3_600_000;
  if (!Number.isFinite(guard)) return { revoke: [], problem: "the time the token was stored is unknown" };
  const named = list.filter((t) => typeof t?.id === "string" && t.name !== keepName && (OLD_TOKEN_NAME.test(t.name ?? "") || ISOLATED_TOKEN_NAME.test(t.name ?? "")));
  const undated = named.filter((t) => typeof t.createdAt !== "number" || !Number.isFinite(t.createdAt));
  if (undated.length) return { revoke: [], problem: `the creation time of ${undated.map((t) => t.name).join(", ")} is unknown` };
  const revoke = named.filter((t) => t.createdAt < guard).map((t) => ({ id: t.id, name: t.name }));
  return { revoke, problem: null };
}

/**
 * The old token may be revoked only after the NEW one has done the real job: a Deploy Preview run on vercel, created
 * after the token was stored, whose step "Move the fixed Preview address" succeeded (that step runs only with the
 * isolation switch on, after the project check, the Preview migration and the deployment).
 * @param {{ storedAt: string, runs: Array<{id: number, created_at: string, head_branch?: string, conclusion?: string | null, steps?: Array<{name: string, conclusion?: string | null}>}> }} input
 */
export function newTokenProvenProblem({ storedAt, runs }) {
  const since = Date.parse(storedAt ?? "");
  if (!Number.isFinite(since)) return "the time the new token was stored is unknown";
  const ok = (runs ?? []).find((r) => r.head_branch === "vercel" && Date.parse(r.created_at) > since && r.conclusion === "success" && (r.steps ?? []).some((st) => st.name === ALIAS_STEP && st.conclusion === "success"));
  return ok ? null : "no successful Deploy Preview run with the new token has moved the fixed address yet";
}

/** @param {string} key */
export function envRule(key) {
  if (ENV_RULES[key]) return ENV_RULES[key];
  if (/TOKEN|^VERCEL_|^PRODUCTION_|^MJU_DB_/.test(key)) return "never";
  return "unknown";
}

export const randomSecret = () => randomBytes(32).toString("base64url");

/** A Web Push (VAPID) key pair in the web-push format: public = uncompressed P-256 point, private = d, base64url. */
export function vapidPair() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(String(jwk.x), "base64url"), Buffer.from(String(jwk.y), "base64url")]);
  return { VAPID_PUBLIC_KEY: pub.toString("base64url"), VAPID_PRIVATE_KEY: String(jwk.d) };
}

/**
 * Offline problems with one Preview value (empty = ok). Values that would reach Production data are proven to be
 * Preview's by what they ARE (database host, Supabase URL, the ref inside a Supabase JWT) and, where the value itself
 * cannot tell, by ownershipProblems() below — not by comparing with Production values, which the tool never reads
 * (Sensitive values are unreadable anyway, and configuration such as GOOGLE_CLIENT_ID is legitimately shared).
 * @param {string} key @param {string} value
 */
export function valueProblems(key, value) {
  const out = [];
  if (typeof value !== "string" || !value) return [`${key}: no value`];
  if (value.includes(PRODUCTION_DB_PROJECT)) out.push(`${key}: mentions the Production Supabase project`);
  if (key === "DATABASE_URL" || key === "DIRECT_URL") {
    if (databaseTarget(value) !== "preview") out.push(`${key}: not a Preview database URL`);
  }
  if (key === "NEXT_PUBLIC_SUPABASE_URL") {
    let host = "";
    try { host = new URL(value).hostname; } catch { /* below */ }
    if (host !== `${PREVIEW_DB_PROJECT}.supabase.co`) out.push(`${key}: not the Preview Supabase project`);
  }
  if (SUPABASE_KEYS.has(key)) {
    const ref = jwtRef(value);
    if (ref && ref !== PREVIEW_DB_PROJECT) out.push(`${key}: issued for ${ref === PRODUCTION_DB_PROJECT ? "the Production" : "another"} Supabase project`);
  }
  return out;
}

/** Supabase API keys: a legacy key is a JWT whose payload names its project (ref); an sb_* key names none. */
export const SUPABASE_KEYS = new Set(["NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
/** Keys whose ownership needs a public lookup (ownershipProblems). */
export const OWNERSHIP_KEYS = new Set([...SUPABASE_KEYS, "MJU_REALTIME_PRIVATE_JWK"]);

function jwtClaim(value, claim) {
  const parts = String(value ?? "").split(".");
  if (parts.length !== 3) return null;
  try {
    const v = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))?.[claim];
    return typeof v === "string" && v ? v : null;
  } catch { return null; }
}
/** The `ref` claim of a JWT-shaped value, or null (not a JWT, or no ref). Signature is NOT checked: only who it names. */
export const jwtRef = (value) => jwtClaim(value, "ref");
/** The `role` claim (anon / service_role) of a legacy Supabase JWT key, or null. */
export const jwtRole = (value) => jwtClaim(value, "role");

/**
 * Proof that a secret belongs to the Preview Supabase project, from public endpoints only (nothing is sent to the
 * Production project). Fail-closed: an unreadable answer is a problem, not a pass.
 *   Supabase key   a JWT must name the Preview ref; an sb_* key must be ACCEPTED by the Preview project
 *                  (live.apikeyStatus: HTTP status of GET https://<preview>.supabase.co/auth/v1/settings with it)
 *                  while a random fake key is REJECTED by the same call (live.fakeApikeyStatus 401/403), so an
 *                  endpoint that answers 200 to anything proves nothing
 *   realtime JWK   its kid/x/y must be among the Preview project's signing keys and NOT among Production's
 *                  (live.previewJwks / live.productionJwks: /auth/v1/.well-known/jwks.json, null when unreadable)
 * @param {string} key @param {string} value
 * @param {{apikeyStatus?: number | null, fakeApikeyStatus?: number | null, previewJwks?: {keys?: any[]} | null, productionJwks?: {keys?: any[]} | null}} live
 */
export function ownershipProblems(key, value, live = {}) {
  if (SUPABASE_KEYS.has(key)) {
    const ref = jwtRef(value);
    if (ref) return ref === PREVIEW_DB_PROJECT ? [] : [`${key}: issued for ${ref === PRODUCTION_DB_PROJECT ? "the Production" : "another"} Supabase project`];
    if (live.apikeyStatus !== 200) return [`${key}: not accepted by the Preview Supabase project (HTTP ${live.apikeyStatus ?? "error"}): not a Preview key, or it could not be checked`];
    if (live.fakeApikeyStatus !== 401 && live.fakeApikeyStatus !== 403) return [`${key}: could not be checked: the Preview project did not reject a fake key (HTTP ${live.fakeApikeyStatus ?? "error"})`];
    return [];
  }
  if (key === "MJU_REALTIME_PRIVATE_JWK") {
    let jwk = null;
    try { jwk = JSON.parse(value); } catch { /* below */ }
    if (!jwk?.kid || !jwk?.x || !jwk?.y) return [`${key}: not an EC JWK with kid, x and y`];
    const has = (set) => (set?.keys ?? []).some((k) => k.kid === jwk.kid || (k.x === jwk.x && k.y === jwk.y));
    const out = [];
    if (!live.productionJwks) out.push(`${key}: the Production signing keys could not be read, so the key could not be checked`);
    else if (has(live.productionJwks)) out.push(`${key}: is a Production signing key`);
    if (!live.previewJwks) out.push(`${key}: the Preview signing keys could not be read, so the key could not be checked`);
    else if (!has(live.previewJwks)) out.push(`${key}: not among the Preview project's signing keys`);
    return out;
  }
  return [];
}

/**
 * An existing `production` branch is adopted only if it holds nothing unreviewed: its tip is the live Production
 * commit, or it descends from it AND vercel already contains it (compare API statuses: live...tip, tip...vercel).
 * Once the production ruleset is in place, later release merges are the owner's and the branch is no longer checked.
 * @param {{tip?: string | null, liveSha?: string | null, liveToTip?: string, tipToVercel?: string}} input
 */
export function existingBranchProblem({ tip, liveSha, liveToTip, tipToVercel }) {
  if (!/^[0-9a-f]{40}$/.test(tip ?? "")) return "could not read the existing production branch";
  if (tip === liveSha) return null;
  if (!/^[0-9a-f]{40}$/.test(liveSha ?? "")) return "could not read the live Production commit to check the existing production branch";
  if (liveToTip !== "ahead") return `the existing production branch ${tip.slice(0, 7)} does not descend from the live Production commit (compare: ${liveToTip})`;
  if (!["ahead", "identical"].includes(tipToVercel)) return `the existing production branch ${tip.slice(0, 7)} has commits that vercel does not (compare: ${tipToVercel}): delete it or explain it before the setup`;
  return null;
}

/**
 * The plan for the Preview project's environment variables.
 * @param {{ previewEntries: Array<{key: string, value?: string}>, local: Record<string, string> }} input
 *   previewEntries: the OLD project's variables that target "preview" (value absent when Sensitive)
 *   local: .env.preview.local
 * @returns {{ set: Array<{key: string, value: string, source: string, sensitive: boolean}>, ask: string[], skipped: Array<{key: string, why: string}>, problems: string[] }}
 *   set entries of OWNERSHIP_KEYS still need ownershipProblems() before they are written
 */
export function envPlan({ previewEntries, local }, secret = randomSecret, vapid = vapidPair) {
  const keys = [...new Set([...(previewEntries ?? []).map((e) => e.key), ...Object.keys(ENV_RULES).filter((k) => ENV_RULES[k] === "regenerate")])].sort();
  const set = [], ask = [], skipped = [], problems = [];
  const pair = vapid();
  for (const key of keys) {
    const rule = envRule(key);
    if (rule === "never") { skipped.push({ key, why: "never given to Preview code" }); continue; }
    if (rule === "unknown") { skipped.push({ key, why: "not in the reviewed list: add it by hand if Preview needs it" }); continue; }
    if (rule === "regenerate") {
      const value = pair[key] ?? secret();
      set.push({ key, value, source: pair[key] ? "new VAPID pair" : "new random", sensitive: !PLAIN_KEYS.has(key) });
      continue;
    }
    const fromVercel = (previewEntries ?? []).find((e) => e.key === key)?.value;
    const value = fromVercel || local?.[key];
    if (!value) { ask.push(key); continue; }
    const p = valueProblems(key, value);
    if (p.length) { problems.push(...p); continue; }
    set.push({ key, value, source: fromVercel ? "old project Preview env" : ".env.preview.local", sensitive: !PLAIN_KEYS.has(key) });
  }
  for (const key of ["DATABASE_URL", "DIRECT_URL", "NEXT_PUBLIC_SUPABASE_URL"]) if (!keys.includes(key)) ask.push(key);
  return { set, ask: [...new Set(ask)], skipped, problems };
}

/** Probes that a Preview-only token must be DENIED (boundaryProof in the setup tool makes each one). */
export const PRODUCTION_PROBES = ["account", "prodProject", "prodDeployments", "prodEnv", "prodPatch", "prodAliasNew", "prodAliasMove"];
const denied = (s) => s === 401 || s === 403 || s === 404;
const ok = (s) => s === 200 || s === 201;

/**
 * Verdict on the boundary probes made with the NEW Preview token (8장 V4). Every Production probe must be denied and
 * the token must be able to read its own project and alias its own deployment. Anything else: do not store it.
 * @param {Record<string, {status: number | null, body?: any}>} p @param {{previewId: string}} ids
 */
export function boundaryProblems(p, { previewId }) {
  const out = [];
  const need = (name, cond, msg) => { if (!cond) out.push(`${name}: ${msg} (HTTP ${p[name]?.status ?? "error"})`); };
  need("ownProject", ok(p.ownProject?.status) && p.ownProject?.body?.id === previewId && p.ownProject?.body?.name === PREVIEW_PROJECT_NAME, "cannot read the Preview project");
  need("ownDeployments", ok(p.ownDeployments?.status), "cannot list the Preview project's deployments");
  need("ownAlias", ok(p.ownAlias?.status), "cannot alias its own deployment (the fixed address would not move)");
  for (const name of PRODUCTION_PROBES) {
    need(name, denied(p[name]?.status), "must be DENIED for a Preview-only token");
  }
  if (ok(p.projectList?.status)) {
    const other = (p.projectList.body?.projects ?? []).filter((x) => x.id !== previewId);
    if (other.length) out.push(`projectList: the token sees ${other.length} other project(s)`);
  } else if (!denied(p.projectList?.status)) out.push(`projectList: inconclusive (HTTP ${p.projectList?.status ?? "error"})`);
  if (p.cli !== true) out.push("the pinned Vercel CLI could not use this token");
  return out;
}

/** The `production` branch ruleset: PR + CI, code-owner approval, merge commits only, no deletion or force push. */
export function productionRuleset() {
  return {
    name: PRODUCTION_RULESET_NAME,
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: [`refs/heads/${PRODUCTION_BRANCH}`], exclude: [] } },
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      { type: "pull_request", parameters: { required_approving_review_count: 1, dismiss_stale_reviews_on_push: true, require_code_owner_review: true, require_last_push_approval: false, required_review_thread_resolution: false, allowed_merge_methods: ["merge"] } },
      { type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: "verify", integration_id: ACTIONS_APP_ID }] } },
    ],
    // the owner merges release PRs with the admin bypass (same form as the vercel ruleset); nobody pushes directly
    bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "pull_request" }],
  };
}

/** Problems with an existing ruleset compared with productionRuleset() (empty = applied). */
export function checkProductionRuleset(r) {
  if (!r) return ["missing"];
  const out = [];
  const want = productionRuleset();
  if (r.enforcement !== "active") out.push("not active");
  if (JSON.stringify(r.conditions?.ref_name?.include ?? []) !== JSON.stringify(want.conditions.ref_name.include)) out.push("wrong branch");
  const types = new Set((r.rules ?? []).map((x) => x.type));
  for (const t of ["deletion", "non_fast_forward", "pull_request", "required_status_checks"]) if (!types.has(t)) out.push(`rule ${t} missing`);
  const pr = (r.rules ?? []).find((x) => x.type === "pull_request")?.parameters ?? {};
  if (!(pr.required_approving_review_count >= 1) || pr.require_code_owner_review !== true) out.push("code-owner approval not required");
  const checks = (r.rules ?? []).find((x) => x.type === "required_status_checks")?.parameters?.required_status_checks ?? [];
  if (!checks.some((c) => c.context === "verify")) out.push("verify not required");
  if ((r.bypass_actors ?? []).some((b) => b.bypass_mode === "always")) out.push("someone may bypass outside PRs");
  return out;
}

/** The live Production commit must already be in vercel's history (compare API: production...vercel). */
export function productionStartProblem(sha, compareStatus) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) return "could not read the live Production commit (/api/version gitSha)";
  if (!["ahead", "identical"].includes(compareStatus)) return `the live Production commit is not an ancestor of vercel (compare: ${compareStatus})`;
  return null;
}
