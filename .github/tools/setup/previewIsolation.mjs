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
 *               refused when it equals the Production value or points at the Production Supabase project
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

/** Problems with one Preview value (empty = ok). @param {string} key @param {string} value @param {string | null} productionValue */
export function valueProblems(key, value, productionValue) {
  const out = [];
  if (typeof value !== "string" || !value) return [`${key}: no value`];
  if (productionValue && value === productionValue) out.push(`${key}: same value as Production`);
  if (value.includes(PRODUCTION_DB_PROJECT)) out.push(`${key}: mentions the Production Supabase project`);
  if (key === "DATABASE_URL" || key === "DIRECT_URL") {
    if (databaseTarget(value) !== "preview") out.push(`${key}: not a Preview database URL`);
  }
  if (key === "NEXT_PUBLIC_SUPABASE_URL") {
    let host = "";
    try { host = new URL(value).hostname; } catch { /* below */ }
    if (host !== `${PREVIEW_DB_PROJECT}.supabase.co`) out.push(`${key}: not the Preview Supabase project`);
  }
  return out;
}

/**
 * The plan for the Preview project's environment variables.
 * @param {{ previewEntries: Array<{key: string, value?: string}>, productionEntries: Array<{key: string, value?: string}>, local: Record<string, string> }} input
 *   previewEntries: the OLD project's variables that target "preview" (value absent when Sensitive)
 *   productionEntries: the OLD project's variables that target "production" (value absent when Sensitive)
 *   local: .env.preview.local
 * @returns {{ set: Array<{key: string, value: string, source: string, sensitive: boolean}>, ask: string[], skipped: Array<{key: string, why: string}>, problems: string[] }}
 */
export function envPlan({ previewEntries, productionEntries, local }, secret = randomSecret, vapid = vapidPair) {
  const prod = Object.fromEntries((productionEntries ?? []).filter((e) => typeof e.value === "string" && e.value).map((e) => [e.key, e.value]));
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
    const p = valueProblems(key, value, prod[key] ?? null);
    if (p.length) { problems.push(...p); continue; }
    set.push({ key, value, source: fromVercel ? "old project Preview env" : ".env.preview.local", sensitive: !PLAIN_KEYS.has(key) });
  }
  for (const key of ["DATABASE_URL", "DIRECT_URL", "NEXT_PUBLIC_SUPABASE_URL"]) if (!keys.includes(key)) ask.push(key);
  return { set, ask: [...new Set(ask)], skipped, problems };
}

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
  for (const name of ["account", "prodProject", "prodDeployments", "prodPatch", "prodAliasNew", "prodAliasMove"]) {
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
