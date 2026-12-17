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
//        3. repository variables MJU_AUTOMERGE_APP_ID, MJU_AUTOMERGE_BOT_LOGIN, MJU_GUARD_SOURCE=app,
//           MJU_GUARD_SOURCE_SINCE=<now>; the executor runs once and must post an App `merge-guard` status
//           (on failure the variables are put back and nothing else changes)
//        4. rulesets `vercel` and `production`: NO bypass actors (your admin bypass ends), `merge-guard` required from
//           the App, `verify` from GitHub Actions; production: 0 approvals (your approval is the environment step)
//        5. y/N: MJU_SESSION_SANDBOX=on (only after the cloud Setup script was updated to the same vercel commit)
//        6. y/N: MJU_PREVIEW_SMOKE=on (Preview smoke after each Preview deploy)
//        7. integrity watch runs once (no finding expected)
//      Everything it replaces is saved first to hardening-undo.json (next to this checkout's root, not committed).
//   node .github/tools/setup/hardening-setup.mjs restore    put the saved rulesets and variables back (the admin bypass
//                                                           returns); the environment and App permissions stay
//
// After the switch: a PR that only you may merge gets an "Owner approval" run that waits for you (GitHub web or mobile →
// Actions → the run → Review deployments → Approve). Merging in the GitHub UI no longer works for anyone, you included.
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { HARDENING_PERMISSIONS, OWNER, REPO } from "./automerge-setup.mjs";
import { ACTIONS_APP_ID, rulesProblems } from "../../../scripts/ci/hardening.mjs";

export const APPROVAL_ENV = "owner-approval";
export const AUTOMERGE_ENV = "automerge";
export const UNDO_FILE = "hardening-undo.json";
export const VARIABLES = ["MJU_AUTOMERGE_APP_ID", "MJU_AUTOMERGE_BOT_LOGIN", "MJU_GUARD_SOURCE", "MJU_GUARD_SOURCE_SINCE", "MJU_SESSION_SANDBOX", "MJU_PREVIEW_SMOKE"];
const NEEDED_ON_VERCEL = [".github/workflows/owner-approval.yml", ".github/workflows/integrity-watch.yml", "scripts/ci/hardening.mjs", "scripts/ci/owner-approval.mjs"];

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

async function ensurePermissions(slug, ask) {
  const appSlug = slug.replace(/\[bot\]$/, "");
  for (let k = 0; k < 4; k += 1) {
    let inst = null;
    try { inst = (get("user/installations?per_page=100")?.installations ?? []).find((i) => i.app_slug === appSlug) ?? null; } catch { inst = null; }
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

/** The executor posts an App merge-guard on some open PR within ~12 minutes (proves statuses:write and the variables). */
async function appStatusWorks(bot) {
  const open = (get(`repos/${REPO}/pulls?state=open&base=vercel&per_page=50`) ?? []).filter((p) => p.head?.repo?.full_name === REPO);
  if (!open.length) { console.log("열린 PR이 없어 App 상태 게시를 확인할 대상이 없습니다(다음 PR에서 자동 확인)."); return true; }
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
  const appId = bot ? getOr(`apps/${bot.replace(/\[bot\]$/, "")}`)?.id ?? null : null;
  const envProblems = approvalEnvironmentProblems(state.env, state.policies, state.user.id);
  console.log(`자동 병합 App: ${bot ?? "찾지 못함(--slug <App 이름>)"}${appId ? ` id ${appId}` : ""}`);
  console.log(`환경 ${APPROVAL_ENV}: ${envProblems.length ? envProblems.join("; ") : "정상"}`);
  for (const rs of state.rulesets) {
    const p = rulesProblems(rs.rules, appId);
    console.log(`규칙 ${rs.name}: 우회 ${(rs.bypass_actors ?? []).length}개${p.length ? `, ${p.join(", ")}` : ""}`);
  }
  console.log(`변수: ${VARIABLES.map((v) => `${v}=${state.vars[v] ?? "없음"}`).join(", ")}`);
  if (pre.problems.length || !bot || !appId) { console.log(`\n먼저 해결할 것:\n- ${[...pre.problems, ...(bot && appId ? [] : ["App을 찾지 못함: --slug <App 이름>"])].join("\n- ")}`); process.exitCode = 1; return; }
  if (argv[0] !== "apply") { console.log("\n(dry run) apply가 할 일: App 권한 2개 추가(브라우저) → 환경 owner-approval → 변수·실행기 시험 → 규칙 우회 제거·App merge-guard 필수 → (y/N) 세션 격리·Preview 스모크 → 무결성 감시 1회"); return; }
  if (state.rulesets.length !== 2) throw new Error(`expected one vercel and one production ruleset, found ${state.rulesets.map((r) => r.name).join(", ") || "none"}`);

  saveUndo(state);
  await ensurePermissions(bot, ask);
  await ensureApprovalEnvironment(state.user.id);

  setVariable("MJU_AUTOMERGE_APP_ID", String(appId));
  setVariable("MJU_AUTOMERGE_BOT_LOGIN", bot);
  setVariable("MJU_GUARD_SOURCE_SINCE", new Date().toISOString());
  setVariable("MJU_GUARD_SOURCE", "app");
  if (!(await appStatusWorks(bot))) {
    for (const v of ["MJU_GUARD_SOURCE", "MJU_AUTOMERGE_APP_ID", "MJU_AUTOMERGE_BOT_LOGIN", "MJU_GUARD_SOURCE_SINCE"]) { const old = state.vars[v]; if (old == null) deleteVariable(v); else setVariable(v, old); }
    throw new Error("the executor did not post an App merge-guard status: variables restored, rulesets unchanged (check the Auto merge run log)");
  }

  for (const rs of state.rulesets) { send("PUT", `repos/${REPO}/rulesets/${rs.id}`, hardenedRuleset(rs, appId)); }
  for (const b of ["vercel", "production"]) {
    const p = rulesProblems(get(`repos/${REPO}/rules/branches/${b}`), appId);
    if (p.length) throw new Error(`${b} rules after the change: ${p.join(", ")} (restore: node .github/tools/setup/hardening-setup.mjs restore)`);
  }
  const after = state.rulesets.map((rs) => get(`repos/${REPO}/rulesets/${rs.id}`));
  if (after.some((rs) => (rs.bypass_actors ?? []).length)) throw new Error("a ruleset still has bypass actors");
  console.log("규칙 확인: vercel·production 우회 없음, merge-guard(App)·verify(Actions) 필수");

  if ((await ask("\n클라우드 Setup script를 이 vercel 커밋으로 갱신했습니까? 그렇다면 세션 격리 기준을 켭니다(MJU_SESSION_SANDBOX=on) [y/N] ")).toLowerCase() === "y") setVariable("MJU_SESSION_SANDBOX", "on");
  if ((await ask("Preview 배포 뒤 스모크 시험을 켤까요(MJU_PREVIEW_SMOKE=on) [y/N] ")).toLowerCase() === "y") setVariable("MJU_PREVIEW_SMOKE", "on");
  execFileSync("gh", ["workflow", "run", "integrity-watch.yml", "--repo", REPO, "--ref", "vercel"], { stdio: ["ignore", "ignore", "inherit"] });
  console.log(`\n완료. 무결성 감시를 1회 시작했습니다(Actions → Integrity watch). 소유자 병합 대상은 이제 'Owner approval' 실행의 Approve로 처리합니다.\n되돌리기: node .github/tools/setup/hardening-setup.mjs restore`);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((e) => { console.error(`\n중지: ${e.message}`); process.exit(1); });
}
