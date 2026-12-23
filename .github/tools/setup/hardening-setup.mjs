#!/usr/bin/env node
// One-time owner setup for the merge hardening (docs/operations/HARDENING.md, owner decision D of 2026-12-17).
//
// OWNER-RUN ONLY, from the owner's terminal (`gh auth login` as oyueo-mm, Node 22+, a checkout of the vercel tip that
// contains .github/workflows/owner-approval.yml). Agents may run the default dry run (read-only) but never apply / restore:
// those change rulesets, an environment and repository variables, which AGENTS.md reserves for the owner.
//
//   node .github/tools/setup/hardening-setup.mjs            dry run: what exists, what `apply` would change
//   node .github/tools/setup/hardening-setup.mjs apply      the switch, in this order (stops at the first failure):
//        1. the auto-merge App gets two more permissions: Commit statuses write, Issues write (browser: App settings →
//           Save, then the installation's "Review request" → Accept; the tool opens both pages and waits)
//        2. environment `owner-approval`: required reviewer = you, admins cannot bypass, deployment branch vercel only
//        3. probe: auto-merge.yml probe=true runs a job whose App token has statuses write only (it cannot merge) and
//           must post `merge-guard-probe` (required by no ruleset) on the vercel commit; on failure nothing else changes
//           (the executor cannot be this pre-check: it refuses to act until step 5's rules are in force)
//        4. repository variables MJU_AUTOMERGE_APP_ID, MJU_AUTOMERGE_BOT_LOGIN, MJU_GUARD_SOURCE=app,
//           MJU_GUARD_SOURCE_SINCE=<now, kept on a re-run>
//        5. rulesets `vercel` and `production`: NO bypass actors (your admin bypass ends), `merge-guard` required from
//           the App, `verify` from GitHub Actions; production: 0 approvals (your approval is the environment step);
//           then the executor runs once and must post an App `merge-guard` on an open PR (end-to-end check)
//           Between 4 and 5 nothing can merge (fail closed). After a failure anywhere, re-run apply: every step is
//           idempotent and the undo file keeps the state from before the first apply.
//        5. y/N: MJU_SESSION_SANDBOX=on (only after the cloud Setup script was updated to the same vercel commit)
//        6. y/N: MJU_PREVIEW_SMOKE=on (Preview smoke after each Preview deploy)
//        7. integrity watch runs once (no finding expected)
//      Everything it replaces is saved first to hardening-undo.json (next to this checkout's root, not committed).
//   node .github/tools/setup/hardening-setup.mjs restore    put the saved rulesets and variables back (the admin bypass
//                                                           returns); the environment and App permissions stay
//   --app-id <ID>   the auto-merge App's id (App settings → "App ID"). Needed for a private App: GET apps/<slug> answers
//                   404 to gh's OAuth login and gh cannot list App installations. Every other source that answers (the
//                   installation list, comments the App posted here, the MJU_AUTOMERGE_APP_ID variable) must agree, and
//                   a readable installation must be this account's, this repository only (resolveAppId, appIdentity).
//   --slug <name>   the App's slug when no merged PR shows its bot yet
//
// After the switch: a PR that only you may merge gets an "Owner approval" run that waits for you (GitHub web or mobile →
// Actions → the run → Review deployments → Approve). Merging in the GitHub UI no longer works for anyone, you included.
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { HARDENING_PERMISSIONS, OWNER, REPO, installationProblems } from "./automerge-setup.mjs";
import { ACTIONS_APP_ID, rulesProblems } from "../../../scripts/ci/hardening.mjs";
import { PROBE_CONTEXT } from "../../../scripts/ci/github-write.mjs"; // required by no ruleset
export { PROBE_CONTEXT };

export const APPROVAL_ENV = "owner-approval";
export const AUTOMERGE_ENV = "automerge";
export const UNDO_FILE = "hardening-undo.json";
export const VARIABLES = ["MJU_AUTOMERGE_APP_ID", "MJU_AUTOMERGE_BOT_LOGIN", "MJU_GUARD_SOURCE", "MJU_GUARD_SOURCE_SINCE", "MJU_SESSION_SANDBOX", "MJU_PREVIEW_SMOKE"];
const NEEDED_ON_VERCEL = [".github/workflows/owner-approval.yml", ".github/workflows/integrity-watch.yml", "scripts/ci/hardening.mjs", "scripts/ci/owner-approval.mjs", "scripts/ci/app-probe.mjs"];

// ---------------------------------------------------------------- pure (tested: scripts/ci/hardeningSetup.test.ts)

/** Which branch a ruleset protects: "vercel" | "production" | null (only exact single-branch rulesets are touched). */
export function rulesetBranch(rs) {
  const inc = rs?.conditions?.ref_name?.include ?? [];
  if (rs?.target !== "branch" || inc.length !== 1) return null;
  return { "refs/heads/vercel": "vercel", "refs/heads/production": "production" }[inc[0]] ?? null;
}

/** The hardened PUT body of a vercel / production ruleset: no bypass, verify (Actions) + merge-guard (App), no force push or deletion. */
export function hardenedRuleset(rs, appId) {
  const branch = rulesetBranch(rs);
  if (!branch) throw new Error(`ruleset ${rs?.id}: not a single vercel/production branch ruleset`);
  if (!Number.isInteger(Number(appId)) || Number(appId) <= 0) throw new Error("bad App id");
  const rules = (rs.rules ?? []).map((r) => JSON.parse(JSON.stringify(r)));
  const find = (t) => rules.find((r) => r.type === t);
  for (const t of ["deletion", "non_fast_forward"]) if (!find(t)) rules.push({ type: t });
  let pr = find("pull_request");
  if (!pr) { pr = { type: "pull_request", parameters: { required_approving_review_count: 0, dismiss_stale_reviews_on_push: true, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false } }; rules.push(pr); }
  if (branch === "production") Object.assign(pr.parameters, { required_approving_review_count: 0, require_code_owner_review: false });
  let sc = find("required_status_checks");
  if (!sc) { sc = { type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, do_not_enforce_on_create: false, required_status_checks: [] } }; rules.push(sc); }
  const others = (sc.parameters.required_status_checks ?? []).filter((c) => !["verify", "merge-guard"].includes(c.context));
  sc.parameters.required_status_checks = [...others, { context: "verify", integration_id: ACTIONS_APP_ID }, { context: "merge-guard", integration_id: Number(appId) }];
  return { name: rs.name, target: rs.target, enforcement: "active", conditions: rs.conditions, bypass_actors: [], rules };
}

/** The PUT body of a saved ruleset (restore). */
export const rulesetBody = (rs) => ({ name: rs.name, target: rs.target, enforcement: rs.enforcement, conditions: rs.conditions, bypass_actors: rs.bypass_actors ?? [], rules: rs.rules });

/** Environment owner-approval: the owner as the only required reviewer, no admin bypass, deployment branch vercel only. */
export function approvalEnvironmentProblems(env, policies, ownerId) {
  if (!env) return [`environment ${APPROVAL_ENV} missing`];
  const out = [];
  const rev = (env.protection_rules ?? []).filter((r) => r.type === "required_reviewers").flatMap((r) => r.reviewers ?? []);
  if (rev.length !== 1 || rev[0]?.type !== "User" || Number(rev[0]?.reviewer?.id) !== Number(ownerId)) out.push("required reviewer is not exactly the owner");
  if (env.can_admins_bypass !== false) out.push("admins can bypass");
  const p = env.deployment_branch_policy;
  if (!p || p.custom_branch_policies !== true || p.protected_branches !== false) out.push("deployment branches are not 'Selected branches'");
  const names = (policies?.branch_policies ?? []).map((b) => `${b.type ?? "branch"}:${b.name}`);
  if (names.length !== 1 || names[0] !== "branch:vercel") out.push(`deployment branch policies ${JSON.stringify(names)} (expected only branch:vercel)`);
  return out;
}

/** App permissions the hardening needs on the installation (on top of automerge-setup's). */
export function missingPermissions(perms) {
  return Object.entries(HARDENING_PERMISSIONS).filter(([k, v]) => perms?.[k] !== v).map(([k, v]) => `${k}:${v}`);
}

/** GitHub's own Apps (Actions, Dependabot): never the auto-merge App. Requiring merge-guard from Actions would let any pushed workflow post it. */
export const GITHUB_OWNED_APP_IDS = new Set([ACTIONS_APP_ID, 29110]);

/**
 * The auto-merge App's id, from every source that answered, as [name, value] pairs: the owner's --app-id (App settings
 * → "App ID"), GET apps/<slug>, the owner's installation list, comments the App posted here, the repository variable.
 * A private App is invisible to GET apps/<slug> under gh's OAuth login (HTTP 404) and gh cannot list App installations,
 * so then --app-id is the only source. Every source that answered must agree; none, or a GitHub-owned id, stops.
 * @returns {{ id: number|null, sources: string[], problems: string[] }}
 */
export function resolveAppId(slug, sources) {
  const problems = [], seen = [];
  for (const [name, raw] of sources ?? []) {
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n <= 0 || String(raw).trim() !== String(n)) { problems.push(`${name}: App ID ${JSON.stringify(raw)} is not a positive integer`); continue; }
    if (GITHUB_OWNED_APP_IDS.has(n)) { problems.push(`${name}: ${n} is a GitHub-owned App (Actions/Dependabot), not ${slug}`); continue; }
    seen.push([name, n]);
  }
  const ids = [...new Set(seen.map(([, n]) => n))];
  if (ids.length > 1) problems.push(`App ID sources disagree: ${seen.map(([k, n]) => `${k}=${n}`).join(", ")}`);
  if (!seen.length && !problems.length) problems.push(`App ID not readable for ${slug}: pass --app-id <ID> (https://github.com/settings/apps/${slug} → "App ID")`);
  return { id: problems.length ? null : ids[0], sources: seen.map(([k]) => k), problems };
}

/** App ids from comments the App's bot posted (performed_via_github_app of that slug); one per distinct id. */
export function appIdsFromComments(comments, slug) {
  const ids = new Set();
  for (const c of comments ?? []) {
    const a = c?.performed_via_github_app;
    if (c?.user?.login === `${slug}[bot]` && a?.slug === slug && a.id != null) ids.add(a.id);
  }
  return [...ids];
}

/** Problems with the App's installation as the owner sees it: another App id, account or scope (installationProblems). */
export function installationIdentityProblems(inst, repos, appId) {
  const out = [];
  if (Number(inst?.app_id) !== Number(appId)) out.push(`installation app_id ${inst?.app_id ?? "?"} is not App ID ${appId}`);
  if (repos == null) out.push("installation repositories unreadable");
  else out.push(...installationProblems(inst, repos));
  return out;
}

/** The probe's status from the App's bot, created at or after `since` (ms; 2 minutes of clock skew allowed). */
export function probeSeen(statuses, bot, since) {
  return (statuses ?? []).some((s) => s?.context === PROBE_CONTEXT && s.state === "success" && s.creator?.login === bot && s.creator?.type === "Bot"
    && Date.parse(s.created_at ?? "") >= since - 120_000);
}

/**
 * Variables the switch sets. MJU_GUARD_SOURCE_SINCE (integrity-watch: App-sourced merges from then on) is kept when a
 * previous run already switched to the App, so re-running apply never moves the watch window forward.
 */
export function switchVariables(vars, appId, bot, now) {
  const keepSince = vars?.MJU_GUARD_SOURCE === "app" && vars?.MJU_GUARD_SOURCE_SINCE;
  return { MJU_AUTOMERGE_APP_ID: String(appId), MJU_AUTOMERGE_BOT_LOGIN: bot, MJU_GUARD_SOURCE_SINCE: keepSince || now, MJU_GUARD_SOURCE: "app" };
}

/** A previous apply already changed something the undo file must describe as it was before (then do not write a new one). */
export function alreadySwitched(state) {
  return state?.vars?.MJU_GUARD_SOURCE === "app" || (state?.rulesets ?? []).some((rs) => !(rs.bypass_actors ?? []).length);
}

/** The auto-merge App's bot login from PRs it merged (merged_by), or null. */
export function botFromMerges(prs) {
  const skip = new Set(["dependabot[bot]", "github-actions[bot]"]);
  const hit = (prs ?? []).find((p) => p?.merged_by?.type === "Bot" && /\[bot\]$/.test(p.merged_by.login ?? "") && !skip.has(p.merged_by.login));
  return hit?.merged_by?.login ?? null;
}

// ---------------------------------------------------------------- GitHub access (owner's gh)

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
/** A read that may be refused (private App, OAuth token): { ok, value } or { ok: false, error: "HTTP 404" }. */
const tryRead = (path) => { try { return { ok: true, value: get(path) }; } catch (e) { return { ok: false, error: /HTTP \d+/.exec(e.message)?.[0] ?? e.message }; } };
const send = (method, path, body) => gh(["-X", method, path, "--input", "-"], JSON.stringify(body ?? {}));
const variable = (name) => getOr(`repos/${REPO}/actions/variables/${name}`)?.value ?? null;
const setVariable = (name, value) => execFileSync("gh", ["variable", "set", name, "--repo", REPO, "--body", value], { stdio: ["ignore", "ignore", "inherit"] });
const deleteVariable = (name) => { try { gh(["-X", "DELETE", `repos/${REPO}/actions/variables/${name}`]); } catch (e) { if (!e.notFound) throw e; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const openUrl = (url) => {
  try {
    if (process.platform === "win32") spawnSync("cmd", ["/c", "start", "", url], { stdio: "ignore" });
    else spawnSync(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore" });
  } catch { /* the URL is printed too */ }
};

function findBot(argSlug) {
  if (argSlug) return `${argSlug.replace(/\[bot\]$/, "")}[bot]`;
  const closed = get(`repos/${REPO}/pulls?state=closed&base=vercel&sort=updated&direction=desc&per_page=30`) ?? [];
  const full = [];
  for (const p of closed.filter((x) => x.merged_at).slice(0, 15)) { full.push(get(`repos/${REPO}/pulls/${p.number}`)); const b = botFromMerges(full); if (b) return b; }
  return null;
}

/** The App's id from every readable source (resolveAppId) and its installation when the owner's login can list it. */
function appIdentity(slug, explicit, variableValue) {
  const notes = [], src = [];
  if (explicit != null) src.push(["--app-id", explicit]);
  const pub = tryRead(`apps/${slug}`);
  if (pub.ok && pub.value?.slug === slug) src.push([`apps/${slug}`, pub.value.id]);
  else if (!pub.ok) notes.push(`apps/${slug}: ${pub.error} (비공개 App은 gh 로그인으로 조회되지 않음)`);
  const list = tryRead("user/installations?per_page=100");
  const install = list.ok ? (list.value?.installations ?? []).find((i) => i.app_slug === slug) ?? null : null;
  if (install) src.push(["installation", install.app_id]);
  else notes.push(list.ok ? `설치 목록에 ${slug} 없음` : `설치 목록: ${list.error} (gh 로그인은 App 설치 목록을 읽지 못함)`);
  const comments = tryRead(`repos/${REPO}/issues/comments?per_page=100&sort=created&direction=desc`);
  for (const id of comments.ok ? appIdsFromComments(comments.value, slug) : []) src.push(["App comment", id]);
  if (variableValue != null) src.push(["MJU_AUTOMERGE_APP_ID", variableValue]);
  const r = resolveAppId(slug, src);
  if (list.ok && !install) r.problems.push(`${slug} is not installed for ${OWNER}`);
  if (install && r.id != null) {
    const repos = tryRead(`user/installations/${install.id}/repositories?per_page=100`);
    r.problems.push(...installationIdentityProblems(install, repos.ok ? repos.value?.repositories ?? [] : null, r.id));
  }
  return { ...r, id: r.problems.length ? null : r.id, notes, install };
}

function readState() {
  const user = get("user");
  const env = getOr(`repos/${REPO}/environments/${APPROVAL_ENV}`);
  const policies = env ? getOr(`repos/${REPO}/environments/${APPROVAL_ENV}/deployment-branch-policies`) : null;
  const list = get(`repos/${REPO}/rulesets?includes_parents=false&per_page=100`) ?? [];
  const rulesets = list.map((r) => get(`repos/${REPO}/rulesets/${r.id}`)).filter((r) => rulesetBranch(r));
  const vars = Object.fromEntries(VARIABLES.map((v) => [v, variable(v)]));
  return { user, env, policies, rulesets, vars };
}

function preChecks(user) {
  const out = [];
  if (user.login !== OWNER) out.push(`gh is logged in as ${user.login}, not ${OWNER}`);
  const repo = get(`repos/${REPO}`);
  if (repo.permissions?.admin !== true) out.push("gh account is not a repository admin");
  const tip = get(`repos/${REPO}/git/ref/heads/vercel`).object.sha;
  for (const f of NEEDED_ON_VERCEL) if (!getOr(`repos/${REPO}/contents/${f}?ref=${tip}`)) out.push(`vercel ${tip.slice(0, 7)} has no ${f}: merge the hardening PR first`);
  if (variable("MJU_AUTOMERGE") !== "on") out.push("MJU_AUTOMERGE is not on (automerge-setup.mjs): with the hardening only the executor can merge");
  if (!getOr(`repos/${REPO}/environments/${AUTOMERGE_ENV}/variables/MJU_AUTOMERGE_CLIENT_ID`)) out.push("environment automerge has no App (automerge-setup.mjs --apply first)");
  return { problems: out, tip };
}

async function ensurePermissions(slug, appId, ask) {
  const appSlug = slug.replace(/\[bot\]$/, "");
  for (let k = 0; k < 4; k += 1) {
    let inst = null;
    try { inst = (get("user/installations?per_page=100")?.installations ?? []).find((i) => i.app_slug === appSlug) ?? null; } catch { inst = null; }
    if (inst && Number(inst.app_id) !== Number(appId)) throw new Error(`installation of ${appSlug} has app_id ${inst.app_id}, not ${appId}`);
    if (inst && !missingPermissions(inst.permissions).length) { console.log("App 권한 확인: statuses write, issues write"); return inst; }
    const miss = inst ? missingPermissions(inst.permissions) : Object.entries(HARDENING_PERMISSIONS).map(([a, b]) => `${a}:${b}`);
    console.log(`\nApp 권한 추가 필요(${miss.join(", ")}).\n1) ${`https://github.com/settings/apps/${appSlug}/permissions`} → Repository permissions: Commit statuses = Read and write, Issues = Read and write → Save changes`);
    console.log(`2) ${inst ? `https://github.com/settings/installations/${inst.id}` : "https://github.com/settings/installations"} → "Review request" → Accept new permissions`);
    openUrl(`https://github.com/settings/apps/${appSlug}/permissions`);
    if (!inst) {
      const a = (await ask("설치 권한을 gh로 읽지 못했습니다. 두 단계를 마쳤으면 y [y/N] ")).toLowerCase();
      if (a === "y") return { id: null, permissions: { ...HARDENING_PERMISSIONS } }; // 아래 실행기 시험(App 상태 게시)이 실제로 확인한다
    } else await ask("두 단계를 마친 뒤 Enter ");
  }
  throw new Error("App permissions were not added");
}

async function ensureApprovalEnvironment(ownerId) {
  send("PUT", `repos/${REPO}/environments/${APPROVAL_ENV}`, {
    wait_timer: 0, prevent_self_review: false, can_admins_bypass: false,
    reviewers: [{ type: "User", id: ownerId }],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  });
  const existing = getOr(`repos/${REPO}/environments/${APPROVAL_ENV}/deployment-branch-policies`)?.branch_policies ?? [];
  for (const p of existing) if (!(p.name === "vercel" && (p.type ?? "branch") === "branch")) gh(["-X", "DELETE", `repos/${REPO}/environments/${APPROVAL_ENV}/deployment-branch-policies/${p.id}`]);
  if (!existing.some((p) => p.name === "vercel" && (p.type ?? "branch") === "branch")) send("POST", `repos/${REPO}/environments/${APPROVAL_ENV}/deployment-branch-policies`, { name: "vercel", type: "branch" });
  const env = get(`repos/${REPO}/environments/${APPROVAL_ENV}`);
  const left = approvalEnvironmentProblems(env, getOr(`repos/${REPO}/environments/${APPROVAL_ENV}/deployment-branch-policies`), ownerId);
  if (left.length) throw new Error(`environment ${APPROVAL_ENV}: ${left.join("; ")}`);
  console.log(`환경 ${APPROVAL_ENV} 확인: 검토자=소유자, 관리자 우회 불가, vercel 브랜치만`);
}

/**
 * Pre-check before any variable or ruleset change: auto-merge.yml's `probe` job (statuses-only App token, cannot merge)
 * posts `merge-guard-probe` on the vercel commit it ran on. Waits up to ~6 minutes for that status from the App's bot.
 * (The executor itself refuses to act until the hardened rules are in force, so it cannot be the pre-check.)
 */
async function appProbeWorks(bot) {
  const since = Date.now();
  const shas = new Set([get(`repos/${REPO}/git/ref/heads/vercel`).object.sha]);
  execFileSync("gh", ["workflow", "run", "auto-merge.yml", "--repo", REPO, "--ref", "vercel", "-f", "probe=true"], { stdio: ["ignore", "ignore", "inherit"] });
  console.log("App 상태 게시 시험을 시작했습니다(병합 권한 없는 토큰, 규칙·변수 변경 전). 최대 6분 기다립니다…");
  for (let k = 0; k < 12; k += 1) {
    await sleep(30_000);
    shas.add(get(`repos/${REPO}/git/ref/heads/vercel`).object.sha); // the run may start on a newer vercel commit
    for (const sha of shas) {
      if (probeSeen(getOr(`repos/${REPO}/commits/${sha}/statuses?per_page=100`) ?? [], bot, since)) { console.log(`App 상태 게시 확인: ${PROBE_CONTEXT} on ${sha.slice(0, 7)}`); return true; }
    }
  }
  return false;
}

/** After the switch: the executor posts the App merge-guard on some open PR within ~12 minutes (the real path end to end). */
async function appStatusWorks(bot) {
  const open = (get(`repos/${REPO}/pulls?state=open&base=vercel&per_page=50`) ?? []).filter((p) => p.head?.repo?.full_name === REPO);
  if (!open.length) { console.log("열린 PR이 없어 실행기의 App merge-guard 게시는 다음 PR에서 확인됩니다."); return true; }
  execFileSync("gh", ["workflow", "run", "auto-merge.yml", "--repo", REPO, "--ref", "vercel"], { stdio: ["ignore", "ignore", "inherit"] });
  console.log(`자동 병합 실행기를 시작했습니다. App의 merge-guard 상태를 기다립니다(최대 12분, 열린 PR ${open.length}개)…`);
  for (let k = 0; k < 24; k += 1) {
    await sleep(30_000);
    for (const p of open) {
      const st = getOr(`repos/${REPO}/commits/${p.head.sha}/statuses?per_page=100`) ?? [];
      if (st.some((s) => s.context === "merge-guard" && s.creator?.login === bot)) { console.log(`#${p.number}에 App merge-guard 확인`); return true; }
    }
  }
  return false;
}

function saveUndo(state) {
  if (existsSync(UNDO_FILE)) { console.log(`${UNDO_FILE}이 이미 있어 덮어쓰지 않습니다(첫 적용 전 상태 보존).`); return; }
  if (alreadySwitched(state)) { console.log(`이전 apply가 이미 일부 적용한 상태라 ${UNDO_FILE}을 새로 만들지 않습니다(처음 적용한 폴더의 파일이 원래 상태다).`); return; }
  writeFileSync(UNDO_FILE, JSON.stringify({ at: new Date().toISOString(), rulesets: state.rulesets, vars: state.vars }, null, 2), { mode: 0o600 });
  console.log(`되돌리기 정보 저장: ${UNDO_FILE}(커밋하지 마세요)`);
}

async function restore() {
  if (!existsSync(UNDO_FILE)) throw new Error(`${UNDO_FILE} not found (run from the folder where apply ran)`);
  const undo = JSON.parse(readFileSync(UNDO_FILE, "utf8"));
  for (const rs of undo.rulesets ?? []) { send("PUT", `repos/${REPO}/rulesets/${rs.id}`, rulesetBody(rs)); console.log(`규칙 복원: ${rs.name}`); }
  for (const [k, v] of Object.entries(undo.vars ?? {})) { if (v == null) deleteVariable(k); else setVariable(k, v); }
  console.log("변수 복원 완료. 관리자 우회가 돌아왔고 merge-guard는 다시 merge-guard.yml(GitHub Actions)이 게시합니다.");
}

async function main() {
  const argv = process.argv.slice(2);
  const val = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
  const ask = async (q) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); try { return (await rl.question(q)).trim(); } finally { rl.close(); } };
  if (argv[0] === "restore") return restore();

  const state = readState();
  const pre = preChecks(state.user);
  const bot = findBot(val("--slug"));
  const ident = bot ? appIdentity(bot.replace(/\[bot\]$/, ""), val("--app-id"), state.vars.MJU_AUTOMERGE_APP_ID) : { id: null, sources: [], problems: ["App을 찾지 못함: --slug <App 이름>"], notes: [] };
  const appId = ident.id;
  const envProblems = approvalEnvironmentProblems(state.env, state.policies, state.user.id);
  console.log(`자동 병합 App: ${bot ?? "찾지 못함(--slug <App 이름>)"}${appId ? ` id ${appId}(확인: ${ident.sources.join(", ")})` : ""}`);
  for (const n of ident.notes) console.log(`  - ${n}`);
  if (appId && ident.sources.length === 1 && ident.sources[0] === "--app-id") console.log("  - App ID는 소유자 지정값이다. 다른 출처가 없어 대조하지 못했다. 잘못된 값이면 규칙 적용 뒤 병합이 막힌다(열리지 않음). 이 App이 상태를 게시하는지는 apply의 실행기 시험이 확인한다.");
  console.log(`환경 ${APPROVAL_ENV}: ${envProblems.length ? envProblems.join("; ") : "정상"}`);
  for (const rs of state.rulesets) {
    const p = rulesProblems(rs.rules, appId);
    console.log(`규칙 ${rs.name}: 우회 ${(rs.bypass_actors ?? []).length}개${p.length ? `, ${p.join(", ")}` : ""}`);
  }
  console.log(`변수: ${VARIABLES.map((v) => `${v}=${state.vars[v] ?? "없음"}`).join(", ")}`);
  if (pre.problems.length || !bot || !appId) { console.log(`\n먼저 해결할 것:\n- ${[...pre.problems, ...ident.problems].join("\n- ")}`); process.exitCode = 1; return; }
  if (argv[0] !== "apply") { console.log("\n(dry run) apply가 할 일: App 권한 2개 추가(브라우저) → 환경 owner-approval → App 상태 게시 시험(병합 권한 없는 토큰) → 변수 → 규칙 우회 제거·App merge-guard 필수 → 실행기 확인 → (y/N) 세션 격리·Preview 스모크 → 무결성 감시 1회"); return; }
  if (state.rulesets.length !== 2) throw new Error(`expected one vercel and one production ruleset, found ${state.rulesets.map((r) => r.name).join(", ") || "none"}`);

  saveUndo(state);
  await ensurePermissions(bot, appId, ask);
  await ensureApprovalEnvironment(state.user.id);

  // pre-check with no merge power and nothing switched yet (the executor waits for the hardened rules, so it cannot be it)
  if (!(await appProbeWorks(bot))) throw new Error(`the App did not post ${PROBE_CONTEXT} (Actions → Auto merge → the probe run's log): no variable or ruleset was changed; fix it and re-run apply`);

  // the switch: variables, then the rulesets right after. In between both paths fail closed: the executor stops
  // (rulesInForce) and merge-guard.yml posts only merge-guard/decision, so nothing merges. A failure here: re-run apply.
  for (const [k, v] of Object.entries(switchVariables(state.vars, appId, bot, new Date().toISOString()))) setVariable(k, v);
  const resume = "re-run apply (each step is idempotent) or restore: node .github/tools/setup/hardening-setup.mjs restore";
  for (const rs of state.rulesets) {
    try { send("PUT", `repos/${REPO}/rulesets/${rs.id}`, hardenedRuleset(rs, appId)); } catch (e) { throw new Error(`ruleset ${rs.name}: ${e.message} (${resume})`); }
  }
  for (const b of ["vercel", "production"]) {
    const p = rulesProblems(get(`repos/${REPO}/rules/branches/${b}`), appId);
    if (p.length) throw new Error(`${b} rules after the change: ${p.join(", ")} (${resume})`);
  }
  const after = state.rulesets.map((rs) => get(`repos/${REPO}/rulesets/${rs.id}`));
  if (after.some((rs) => (rs.bypass_actors ?? []).length)) throw new Error(`a ruleset still has bypass actors (${resume})`);
  console.log("규칙 확인: vercel·production 우회 없음, merge-guard(App)·verify(Actions) 필수");
  if (!(await appStatusWorks(bot))) throw new Error(`the executor did not post an App merge-guard on an open PR within 12 minutes (Actions → Auto merge log). Nothing merges meanwhile (fail closed); ${resume}`);

  if ((await ask("\n클라우드 Setup script를 이 vercel 커밋으로 갱신했습니까? 그렇다면 세션 격리 기준을 켭니다(MJU_SESSION_SANDBOX=on) [y/N] ")).toLowerCase() === "y") setVariable("MJU_SESSION_SANDBOX", "on");
  if ((await ask("Preview 배포 뒤 스모크 시험을 켤까요(MJU_PREVIEW_SMOKE=on) [y/N] ")).toLowerCase() === "y") setVariable("MJU_PREVIEW_SMOKE", "on");
  execFileSync("gh", ["workflow", "run", "integrity-watch.yml", "--repo", REPO, "--ref", "vercel"], { stdio: ["ignore", "ignore", "inherit"] });
  console.log(`\n완료. 무결성 감시를 1회 시작했습니다(Actions → Integrity watch). 소유자 병합 대상은 이제 'Owner approval' 실행의 Approve로 처리합니다.\n되돌리기: node .github/tools/setup/hardening-setup.mjs restore`);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((e) => { console.error(`\n중지: ${e.message}`); process.exit(1); });
}
