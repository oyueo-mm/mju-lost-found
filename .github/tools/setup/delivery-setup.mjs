#!/usr/bin/env node
// One-time GitHub setup for MJU Find auto-merge and continuous Preview (docs/operations/AUTO-MERGE.md §5).
//
// OWNER-RUN ONLY, from the owner's terminal (`gh auth login` as oyueo-mm, Node 22+, a checkout of the vercel tip).
// Agents may run the default dry run (read-only) but never --apply / first-preview: those change repository
// protection, register secrets and approve a deployment, which AGENTS.md reserves for the owner.
//
//   node .github/tools/setup/delivery-setup.mjs                      dry run: pre-checks + the exact plan
//   node .github/tools/setup/delivery-setup.mjs --apply              back up, apply step by step, verify; asks y/N first
//   node .github/tools/setup/delivery-setup.mjs --apply --first-preview
//                                                                    ... then Preview secrets (if missing) + first Preview
//   node .github/tools/setup/delivery-setup.mjs resume-preview       GitHub part already applied (checked, read only):
//                                                                    only the Preview part (after a failed first Preview)
//   node .github/tools/setup/delivery-setup.mjs first-preview        only the Preview part, no GitHub check
// Re-running --apply when every GitHub step is already applied changes nothing (no backup, no prompt).
// The Preview secrets tool asks for a Vercel token the owner created in the dashboard, limited to this
// project (a `vercel login` session cannot mint tokens: HTTP 403 "Cannot create tokens for this app").
//   node .github/tools/setup/delivery-setup.mjs restore <backup-dir> undo an --apply run from its backup
//
// What --apply changes (in this order: tighten first, relax last):
//   1. ruleset "delivery: branches admin-only"  every branch except vercel: only admins (and Dependabot) may create,
//      push to or delete. Personal-repository collaborators always have write access (GitHub docs: "Collaborators
//      can't have read-only access to repositories owned by a personal account"), so this is what stops them from
//      running their own workflows (status forgery) without removing them.
//   2. ruleset "delivery: tags admin-only"      same for tags (a pushed tag also runs workflows).
//   3. variables MJU_MERGE_GUARD=on, MJU_DEPENDABOT_CLEANUP=on   wake the dormant workflows.
//   4. repository: allow_auto_merge=true.
//   5. ruleset 28936456 "vercel: PR + CI 필수"   approvals 1→0, code-owner and last-push approval off, required
//      status checks verify + merge-guard (GitHub Actions). Everything else unchanged.
// It never touches collaborators, environments (the preview/production approvals stay), secrets (except the optional
// Preview registration through the existing tool), CODEOWNERS or the claude/* ruleset.
// Every step is verified right after it runs; the first failure stops the run and undoes the steps already applied.
// A backup of everything it may change is written first to ~/.mju-find/delivery-setup/<time>/.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

export const REPO = "oyueo-mm/mju-lost-found";
export const OWNER = "oyueo-mm";
export const VERCEL_RULESET_ID = 28936456;
export const ACTIONS_APP_ID = 15368; // GitHub Actions (the source of `verify` and of merge-guard's GITHUB_TOKEN status)
export const BRANCH_LOCK = "delivery: branches admin-only";
export const TAG_LOCK = "delivery: tags admin-only";
export const VARIABLES = { MJU_MERGE_GUARD: "on", MJU_DEPENDABOT_CLEANUP: "on" };
const ADMIN = { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" };
const LOCK_RULES = ["creation", "update", "deletion"];

// ---------------------------------------------------------------- pure: desired state and checks (tested)

export function branchLockRuleset(dependabotAppId) {
  const bypass = [ADMIN];
  if (Number.isInteger(dependabotAppId)) bypass.push({ actor_id: dependabotAppId, actor_type: "Integration", bypass_mode: "always" });
  return { name: BRANCH_LOCK, target: "branch", enforcement: "active", conditions: { ref_name: { include: ["~ALL"], exclude: ["refs/heads/vercel"] } }, rules: LOCK_RULES.map((type) => ({ type })), bypass_actors: bypass };
}

export function tagLockRuleset() {
  return { name: TAG_LOCK, target: "tag", enforcement: "active", conditions: { ref_name: { include: ["~ALL"], exclude: [] } }, rules: LOCK_RULES.map((type) => ({ type })), bypass_actors: [ADMIN] };
}

/** Problems with a lock ruleset (empty = as intended). */
export function checkLock(r, target) {
  const p = [];
  if (!r) return ["missing"];
  if (r.target !== target) p.push(`target ${r.target}`);
  if (r.enforcement !== "active") p.push(`enforcement ${r.enforcement}`);
  const inc = r.conditions?.ref_name?.include ?? [];
  if (!inc.includes("~ALL")) p.push(`include ${inc.join(",")}`);
  const exc = r.conditions?.ref_name?.exclude ?? [];
  const allowedExclude = target === "branch" ? ["refs/heads/vercel"] : [];
  if (exc.some((x) => !allowedExclude.includes(x))) p.push(`exclude ${exc.join(",")}`);
  for (const t of LOCK_RULES) if (!(r.rules ?? []).some((x) => x.type === t)) p.push(`rule ${t} missing`);
  const others = (r.bypass_actors ?? []).filter((a) => !(a.actor_type === "RepositoryRole" && a.actor_id === 5) && a.actor_type !== "Integration");
  if (others.length) p.push(`unexpected bypass ${others.map((a) => `${a.actor_type}:${a.actor_id}`).join(",")}`);
  return p;
}

/** The vercel ruleset after the change: only the review requirement and the required checks differ. */
export function nextVercelRuleset(current) {
  const r = structuredClone(current);
  const pr = r.rules.find((x) => x.type === "pull_request");
  const sc = r.rules.find((x) => x.type === "required_status_checks");
  if (!pr || !sc) throw new Error("vercel ruleset has no pull_request or required_status_checks rule");
  Object.assign(pr.parameters, { required_approving_review_count: 0, require_code_owner_review: false, require_last_push_approval: false });
  const checks = sc.parameters.required_status_checks;
  if (!checks.some((c) => c.context === "verify")) checks.push({ context: "verify", integration_id: ACTIONS_APP_ID });
  if (!checks.some((c) => c.context === "merge-guard")) checks.push({ context: "merge-guard", integration_id: ACTIONS_APP_ID });
  return { name: r.name, target: r.target, enforcement: r.enforcement, conditions: r.conditions, rules: r.rules, bypass_actors: r.bypass_actors };
}

/** Problems with the vercel ruleset (empty = the intended post-change state). */
export function checkVercelRuleset(r) {
  const p = [];
  if (!r) return ["missing"];
  if (r.enforcement !== "active") p.push(`enforcement ${r.enforcement}`);
  if (!(r.conditions?.ref_name?.include ?? []).includes("refs/heads/vercel")) p.push("does not target vercel");
  const types = new Set((r.rules ?? []).map((x) => x.type));
  for (const t of ["deletion", "non_fast_forward", "pull_request", "required_status_checks"]) if (!types.has(t)) p.push(`rule ${t} missing`);
  const pr = r.rules?.find((x) => x.type === "pull_request")?.parameters ?? {};
  if (pr.required_approving_review_count !== 0) p.push(`approvals ${pr.required_approving_review_count}`);
  if (pr.require_code_owner_review !== false) p.push("code-owner review still required");
  if (pr.require_last_push_approval !== false) p.push("last-push approval still required");
  const checks = r.rules?.find((x) => x.type === "required_status_checks")?.parameters?.required_status_checks ?? [];
  for (const c of ["verify", "merge-guard"]) {
    const found = checks.find((x) => x.context === c);
    if (!found) p.push(`required check ${c} missing`);
    else if (found.integration_id !== ACTIONS_APP_ID) p.push(`required check ${c} not pinned to GitHub Actions`);
  }
  const bypass = r.bypass_actors ?? [];
  if (bypass.length !== 1 || bypass[0].actor_type !== "RepositoryRole" || bypass[0].actor_id !== 5 || bypass[0].bypass_mode !== "pull_request") p.push("bypass list changed (expected: admin role, pull requests only)");
  return p;
}

/** Problems with the vercel ruleset BEFORE the change: it must still be the reviewed 2026-12-07 shape (or done). */
export function checkVercelBefore(r) {
  if (!r) return ["missing"];
  if (checkVercelRuleset(r).length === 0) return []; // already applied: the step is skipped
  const after = checkVercelRuleset({ ...nextVercelRuleset(r), enforcement: r.enforcement });
  return after.length ? [`unexpected shape: ${after.join("; ")}`] : [];
}

// ---------------------------------------------------------------- GitHub access (owner's gh)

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

function readState() {
  const repo = get(`repos/${REPO}`);
  const rulesets = (get(`repos/${REPO}/rulesets?includes_parents=false&per_page=100`) ?? []).map((r) => get(`repos/${REPO}/rulesets/${r.id}`));
  const variables = Object.fromEntries(Object.keys(VARIABLES).map((n) => [n, getOr(`repos/${REPO}/actions/variables/${n}`)?.value ?? null]));
  return { repo, rulesets, variables };
}

// ---------------------------------------------------------------- steps

function steps(state, dependabotAppId) {
  const byName = (n) => state.rulesets.find((r) => r.name === n) ?? null;
  const vercel = state.rulesets.find((r) => r.id === VERCEL_RULESET_ID) ?? null;
  return [
    {
      id: "branch-lock", text: `ruleset "${BRANCH_LOCK}": vercel 외 모든 브랜치 생성·Push·삭제는 관리자(${Number.isInteger(dependabotAppId) ? "+Dependabot" : "Dependabot 없음"})만`,
      done: () => checkLock(byName(BRANCH_LOCK), "branch").length === 0,
      apply: (undo) => { const r = send("POST", `repos/${REPO}/rulesets`, branchLockRuleset(dependabotAppId)); undo.push({ kind: "delete-ruleset", id: r.id }); },
      verify: () => checkLock(getOr(`repos/${REPO}/rulesets/${(get(`repos/${REPO}/rulesets?per_page=100`) ?? []).find((r) => r.name === BRANCH_LOCK)?.id}`), "branch"),
    },
    {
      id: "tag-lock", text: `ruleset "${TAG_LOCK}": 태그 생성·갱신·삭제는 관리자만`,
      done: () => checkLock(byName(TAG_LOCK), "tag").length === 0,
      apply: (undo) => { const r = send("POST", `repos/${REPO}/rulesets`, tagLockRuleset()); undo.push({ kind: "delete-ruleset", id: r.id }); },
      verify: () => checkLock(getOr(`repos/${REPO}/rulesets/${(get(`repos/${REPO}/rulesets?per_page=100`) ?? []).find((r) => r.name === TAG_LOCK)?.id}`), "tag"),
    },
    ...Object.entries(VARIABLES).map(([name, value]) => ({
      id: `var-${name}`, text: `저장소 변수 ${name}=${value}`,
      done: () => state.variables[name] === value,
      apply: (undo) => {
        const before = getOr(`repos/${REPO}/actions/variables/${name}`)?.value ?? null;
        if (before === null) send("POST", `repos/${REPO}/actions/variables`, { name, value }); else send("PATCH", `repos/${REPO}/actions/variables/${name}`, { name, value });
        undo.push({ kind: "variable", name, before });
      },
      verify: () => (getOr(`repos/${REPO}/actions/variables/${name}`)?.value === value ? [] : [`${name} not ${value}`]),
    })),
    {
      id: "auto-merge", text: "저장소 설정 allow_auto_merge=true",
      done: () => state.repo.allow_auto_merge === true,
      apply: (undo) => { undo.push({ kind: "repo", field: "allow_auto_merge", before: state.repo.allow_auto_merge }); send("PATCH", `repos/${REPO}`, { allow_auto_merge: true }); },
      verify: () => (get(`repos/${REPO}`).allow_auto_merge === true ? [] : ["allow_auto_merge is not true"]),
    },
    {
      id: "vercel-ruleset", text: `ruleset ${VERCEL_RULESET_ID}: 승인 1→0, 코드 소유자·최종 Push 승인 해제, 필수 검사 verify + merge-guard(GitHub Actions)`,
      done: () => checkVercelRuleset(vercel).length === 0,
      apply: (undo) => { undo.push({ kind: "put-ruleset", id: VERCEL_RULESET_ID, body: nextVercelRulesetBackup(vercel) }); send("PUT", `repos/${REPO}/rulesets/${VERCEL_RULESET_ID}`, nextVercelRuleset(vercel)); },
      verify: () => checkVercelRuleset(get(`repos/${REPO}/rulesets/${VERCEL_RULESET_ID}`)),
    },
  ];
}
/** Ids of the GitHub setup steps not yet in their intended state (pure: reads only `state`). */
export function pendingSetupSteps(state) {
  return steps(state, null).filter((s) => !s.done()).map((s) => s.id);
}
const nextVercelRulesetBackup = (r) => ({ name: r.name, target: r.target, enforcement: r.enforcement, conditions: r.conditions, rules: r.rules, bypass_actors: r.bypass_actors });

function undoAll(undo) {
  const problems = [];
  for (const u of [...undo].reverse()) {
    try {
      if (u.kind === "delete-ruleset") send("DELETE", `repos/${REPO}/rulesets/${u.id}`);
      else if (u.kind === "put-ruleset") send("PUT", `repos/${REPO}/rulesets/${u.id}`, u.body);
      else if (u.kind === "variable") u.before === null ? send("DELETE", `repos/${REPO}/actions/variables/${u.name}`) : send("PATCH", `repos/${REPO}/actions/variables/${u.name}`, { name: u.name, value: u.before });
      else if (u.kind === "repo") send("PATCH", `repos/${REPO}`, { [u.field]: u.before });
      console.log(`  undone: ${u.kind} ${u.id ?? u.name ?? u.field}`);
    } catch (e) { problems.push(`${u.kind}: ${e.message}`); }
  }
  return problems;
}

// ---------------------------------------------------------------- pre-checks and post-verification

function preChecks() {
  const out = [];
  const fail = (m) => out.push(m);
  const user = get("user");
  if (user.login !== OWNER) fail(`gh is logged in as ${user.login}, not ${OWNER}`);
  const repo = get(`repos/${REPO}`);
  if (repo.permissions?.admin !== true) fail("gh account is not a repository admin");
  if (repo.default_branch !== "vercel") fail(`default branch is ${repo.default_branch}`);
  if (repo.allow_merge_commit !== true) fail("merge commits are not allowed (auto-merge uses merge commits)");
  const tip = get(`repos/${REPO}/git/ref/heads/vercel`).object.sha;
  for (const f of [".github/workflows/merge-guard.yml", "scripts/ci/merge-guard.mjs", "scripts/ci/github-write.mjs"]) if (!getOr(`repos/${REPO}/contents/${f}?ref=${tip}`)) fail(`vercel ${tip.slice(0, 7)} has no ${f}: merge the integrated PR first`);
  const ci = get(`repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${tip}&per_page=5`).workflow_runs ?? [];
  if (!ci.some((r) => r.conclusion === "success")) fail(`CI has not succeeded on the vercel tip ${tip.slice(0, 7)} yet`);
  let dependabotAppId = null;
  try { dependabotAppId = get("apps/dependabot").id; } catch { fail("could not read the Dependabot app id (apps/dependabot)"); }
  return { problems: out, tip, dependabotAppId };
}

function postVerify() {
  const lines = [];
  const rules = (branch) => new Set((get(`repos/${REPO}/rules/branches/${encodeURIComponent(branch)}?per_page=100`) ?? []).map((r) => r.type));
  for (const b of ["main", "feature-x", "claude/x", "dependabot/github_actions/x"]) {
    const t = rules(b);
    lines.push([`branch ${b}: creation+update+deletion ${["creation", "update", "deletion"].every((x) => t.has(x)) ? "restricted" : "NOT restricted"}`, ["creation", "update", "deletion"].every((x) => t.has(x))]);
  }
  const v = rules("vercel");
  lines.push([`branch vercel: pull_request + required_status_checks ${v.has("pull_request") && v.has("required_status_checks") ? "active" : "MISSING"}`, v.has("pull_request") && v.has("required_status_checks")]);
  const collaborators = get(`repos/${REPO}/collaborators?affiliation=direct&per_page=100`) ?? [];
  for (const c of collaborators.filter((c) => c.login !== OWNER)) {
    const perm = get(`repos/${REPO}/collaborators/${c.login}/permission`);
    lines.push([`collaborator ${c.login}: ${perm.permission} (personal repo: cannot be lowered; branches/tags locked by ruleset, not removed)`, true]);
  }
  const wf = get(`repos/${REPO}/actions/workflows?per_page=100`).workflows ?? [];
  for (const f of ["merge-guard.yml", "dependabot-cleanup.yml"]) {
    const w = wf.find((x) => x.path === `.github/workflows/${f}`);
    lines.push([`workflow ${f}: ${w?.state ?? "missing"}`, w?.state === "active"]);
  }
  return lines;
}

// ---------------------------------------------------------------- first Preview

async function firstPreview(ask, root) {
  const env = getOr(`repos/${REPO}/environments/preview`);
  if (!env) throw new Error("environment preview not found");
  const names = new Set((get(`repos/${REPO}/environments/preview/secrets?per_page=100`)?.secrets ?? []).map((s) => s.name));
  const missing = ["VERCEL_TOKEN", "PREVIEW_DATABASE_URL", "PREVIEW_DIRECT_URL"].filter((n) => !names.has(n));
  if (missing.length) {
    console.log(`\nPreview 시크릿 없음: ${missing.join(", ")} → 등록 도구(docs/CI_CD.md 4-1)를 실행합니다.`);
    // The Vercel token is issued by the owner in the dashboard (project scope) and typed into the tool's
    // hidden prompt; the tool proves the scope before storing anything (vercel login cannot mint tokens).
    const run = (args) => { const r = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" }); if (r.status !== 0) throw new Error(`${args.join(" ")} failed`); };
    // Windows needs a shell for npm.cmd; Node 24 deprecates args + shell (DEP0190), so the fixed
    // command goes there as one string (no user input in it).
    const npmArgs = ["ci", "--ignore-scripts", "--prefix", ".github/tools/secrets"];
    const npm = process.platform === "win32" ? spawnSync(["npm", ...npmArgs].join(" "), { cwd: root, stdio: "inherit", shell: true }) : spawnSync("npm", npmArgs, { cwd: root, stdio: "inherit" });
    if (npm.status !== 0) throw new Error("npm ci for the secrets tool failed");
    run([".github/tools/secrets/register-preview-secrets.mjs", "--dry-run"]);
    if (!(await ask("위 확인이 맞고 대시보드에서 프로젝트 한정 토큰을 만들었으면, 토큰을 입력받아 Preview 시크릿 3개를 등록할까요? [y/N] "))) throw new Error("stopped before registering secrets");
    run([".github/tools/secrets/register-preview-secrets.mjs", "--confirm=REGISTER-PREVIEW"]);
  } else console.log("\nPreview 시크릿 3개 등록되어 있음 (이미 있던 VERCEL_TOKEN의 범위는 다시 확인하지 않음: 바꾸려면 등록 도구를 직접 실행)");

  const tip = get(`repos/${REPO}/git/ref/heads/vercel`).object.sha;
  const since = new Date(Date.now() - 5000).toISOString();
  const recent = (get(`repos/${REPO}/actions/workflows/deploy-preview.yml/runs?branch=vercel&per_page=10`).workflow_runs ?? []);
  // Only an automatic (workflow_run) run is reused: it never moves the alias. A manual run may carry other inputs.
  let run = recent.find((r) => r.status !== "completed" && r.head_sha === tip && r.event === "workflow_run") ?? null;
  for (const other of recent.filter((r) => r.status !== "completed" && r !== run)) console.log(`참고: 다른 Deploy Preview 실행이 진행 중입니다(이 도구는 승인하지 않음): ${other.html_url}`);
  if (run) console.log(`진행 중인 자동 Deploy Preview 실행을 이어서 봅니다: ${run.html_url}`);
  else {
    send("POST", `repos/${REPO}/actions/workflows/deploy-preview.yml/dispatches`, { ref: "vercel", inputs: { alias: "false", csp_mode: "report-only" } });
    console.log(`Deploy Preview 실행 요청 (vercel ${tip.slice(0, 7)}, 고정 별칭 이동 없음)`);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 240; i += 1) { // up to 40 minutes, owner's terminal
    await sleep(10000);
    run = run ? get(`repos/${REPO}/actions/runs/${run.id}`) : (get(`repos/${REPO}/actions/workflows/deploy-preview.yml/runs?event=workflow_dispatch&branch=vercel&per_page=5`).workflow_runs ?? []).find((r) => r.created_at >= since) ?? null;
    if (!run) continue;
    if (run.status === "completed") break;
    if (run.status === "waiting") {
      const pending = get(`repos/${REPO}/actions/runs/${run.id}/pending_deployments`) ?? [];
      const p = pending.find((x) => x.environment?.name === "preview");
      if (!p) continue;
      console.log(`\n품질 게이트 통과. 대기 중인 배포: ${run.html_url}\n  커밋 ${run.head_sha}`);
      if (run.head_sha !== get(`repos/${REPO}/git/ref/heads/vercel`).object.sha) throw new Error("vercel moved while waiting; run the first-preview step again");
      if (!(await ask("이 커밋을 Preview에 배포하도록 승인할까요? [y/N] "))) { console.log("승인하지 않음. 실행은 대기 상태로 남습니다(Actions 화면에서 승인·거부 가능)."); return; }
      send("POST", `repos/${REPO}/actions/runs/${run.id}/pending_deployments`, { environment_ids: [p.environment.id], state: "approved", comment: "first Preview via delivery-setup.mjs (owner)" });
      console.log("승인함. 배포 완료를 기다립니다.");
    }
  }
  if (!run || run.status !== "completed") throw new Error(`Deploy Preview did not finish in time: ${run?.html_url ?? "run not found"}`);
  console.log(`\nDeploy Preview ${run.conclusion}: ${run.html_url}`);
  if (run.conclusion !== "success") throw new Error("Preview deployment failed (see the run; nothing else was changed)");
}

// ---------------------------------------------------------------- main

async function main() {
  const argv = process.argv.slice(2);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  // A fresh readline per question: the secrets tool runs in between with the same terminal and
  // puts it in raw mode for its hidden token prompt, so no interface may stay open across it.
  const ask = async (q) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { return /^y(es)?$/i.test((await rl.question(q)).trim()); } finally { rl.close(); }
  };
  try {
    if (argv[0] === "restore") {
      const dir = argv[1];
      if (!dir || !existsSync(join(dir, "undo.json"))) throw new Error("usage: restore <backup-dir containing undo.json>");
      const undo = JSON.parse(readFileSync(join(dir, "undo.json"), "utf8"));
      console.log(`되돌릴 단계 ${undo.length}개 (${dir})`);
      if (!(await ask("되돌릴까요? [y/N] "))) return;
      const problems = undoAll(undo);
      if (problems.length) throw new Error(`restore incomplete: ${problems.join("; ")} (backup JSON in ${dir})`);
      console.log("복구 완료");
      return;
    }
    if (argv[0] === "first-preview") { await firstPreview(ask, root); return; }
    if (argv[0] === "resume-preview" || argv[0] === "--resume-preview") {
      // Resume after a failed Preview part: re-check (read only) that the GitHub part is fully applied,
      // never re-apply it, then run only the Preview part.
      const user = get("user");
      if (user.login !== OWNER) throw new Error(`gh is logged in as ${user.login}, not ${OWNER}`);
      const pending = pendingSetupSteps(readState());
      if (pending.length) throw new Error(`GitHub 설정이 아직 다 적용되지 않았습니다(${pending.join(", ")}). 먼저: node .github/tools/setup/delivery-setup.mjs --apply`);
      console.log("GitHub 설정: 모두 적용되어 있음(다시 적용하지 않음). Preview 단계만 진행합니다.");
      await firstPreview(ask, root);
      return;
    }

    const apply = argv.includes("--apply");
    console.log(`MJU Find 자동 병합 초기 설정 (${apply ? "적용" : "dry run, 읽기만"})\n`);
    const pre = preChecks();
    console.log(`사전 확인: vercel ${pre.tip.slice(0, 7)}, Dependabot app ${pre.dependabotAppId ?? "?"}`);
    const state = readState();
    const vercel = state.rulesets.find((r) => r.id === VERCEL_RULESET_ID);
    pre.problems.push(...checkVercelBefore(vercel).map((p) => `ruleset ${VERCEL_RULESET_ID}: ${p}`));
    for (const r of state.rulesets) if ([BRANCH_LOCK, TAG_LOCK].includes(r.name) && checkLock(r, r.name === BRANCH_LOCK ? "branch" : "tag").length) pre.problems.push(`ruleset "${r.name}" exists with a different shape: fix or delete it first`);
    const plan = steps(state, pre.dependabotAppId);
    for (const s of plan) console.log(`  ${s.done() ? "✓ 이미 적용" : "○ 적용 예정"}  ${s.text}`);
    console.log("  — 변경 없음: 협업자, production·preview 환경 승인, 시크릿, CODEOWNERS, claude/* Ruleset");
    if (pre.problems.length) { console.error(`\n중단: 사전 확인 실패\n- ${pre.problems.join("\n- ")}`); process.exitCode = 1; return; }
    if (!apply) { console.log("\ndry run 끝. 적용: --apply (첫 Preview까지: --apply --first-preview, 이미 적용했으면: resume-preview)"); return; }
    if (plan.every((s) => s.done())) {
      console.log("\nGitHub 설정은 모두 적용되어 있어 건너뜁니다(백업·변경 없음).");
      if (argv.includes("--first-preview")) await firstPreview(ask, root);
      return;
    }

    const dir = join(homedir(), ".mju-find", "delivery-setup", new Date().toISOString().replace(/[:.]/g, "-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "before.json"), JSON.stringify(state, null, 2));
    console.log(`\n백업: ${dir}/before.json`);
    if (!(await ask("위 계획대로 적용할까요? [y/N] "))) { console.log("적용하지 않음"); return; }
    const undo = [];
    const save = () => writeFileSync(join(dir, "undo.json"), JSON.stringify(undo, null, 2));
    for (const s of plan) {
      if (s.done()) continue;
      try {
        s.apply(undo); save();
        const problems = s.verify();
        if (problems.length) throw new Error(`verification failed: ${problems.join("; ")}`);
        console.log(`  ✓ ${s.text}`);
      } catch (e) {
        console.error(`\n실패: ${s.text}\n  ${e.message}\n이미 적용한 단계를 되돌립니다.`);
        const left = undoAll(undo); save();
        if (left.length) console.error(`되돌리기 일부 실패: ${left.join("; ")}\n수동 복구: node .github/tools/setup/delivery-setup.mjs restore "${dir}" (백업 ${dir}/before.json)`);
        else console.error("되돌리기 완료. 설정은 실행 전과 같습니다.");
        process.exitCode = 1; return;
      }
    }
    console.log("\n사후 확인 (실제 적용된 규칙):");
    let ok = true;
    for (const [line, good] of postVerify()) { console.log(`  ${good ? "✓" : "✗"} ${line}`); ok &&= good; }
    writeFileSync(join(dir, "after.json"), JSON.stringify(readState(), null, 2));
    if (!ok) { console.error(`\n사후 확인 실패. 되돌리려면: node .github/tools/setup/delivery-setup.mjs restore "${dir}"`); process.exitCode = 1; return; }
    console.log(`\n완료. 되돌리기: node .github/tools/setup/delivery-setup.mjs restore "${dir}"`);
    if (argv.includes("--first-preview")) await firstPreview(ask, root);
  } catch (e) {
    console.error(`\nERROR: ${e.message}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("delivery-setup.mjs")) await main();
