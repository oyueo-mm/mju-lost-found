// Owner's one-time hardening setup (.github/tools/setup/hardening-setup.mjs): pure parts only, no GitHub.
import { describe, expect, it } from "vitest";
import { PROBE_CONTEXT, alreadySwitched, appIdsFromComments, approvalEnvironmentProblems, botFromMerges, hardenedRuleset, installationIdentityProblems, missingPermissions, probeSeen, resolveAppId, rulesetBody, rulesetBranch, switchVariables } from "../../.github/tools/setup/hardening-setup.mjs";
import { installationProblems } from "../../.github/tools/setup/automerge-setup.mjs";
import { rulesProblems } from "./hardening.mjs";

// the live vercel ruleset as read on 2026-12-17 (ids and names only; no secrets)
const vercel = {
  id: 28936456, name: "vercel: PR + CI 필수", target: "branch", enforcement: "active",
  conditions: { ref_name: { exclude: [], include: ["refs/heads/vercel"] } },
  bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "pull_request" }],
  rules: [
    { type: "deletion" }, { type: "non_fast_forward" },
    { type: "pull_request", parameters: { allowed_merge_methods: ["merge", "squash"], dismiss_stale_reviews_on_push: true, require_code_owner_review: false, require_last_push_approval: false, required_approving_review_count: 0, required_review_thread_resolution: false } },
    { type: "required_status_checks", parameters: { do_not_enforce_on_create: false, strict_required_status_checks_policy: false, required_status_checks: [{ context: "verify", integration_id: 15368 }, { context: "merge-guard", integration_id: 15368 }] } },
  ],
};
const production = {
  ...vercel, id: 29382438, name: "production: 소유자 병합만", conditions: { ref_name: { exclude: [], include: ["refs/heads/production"] } },
  rules: [
    { type: "deletion" }, { type: "non_fast_forward" },
    { type: "pull_request", parameters: { required_approving_review_count: 1, require_code_owner_review: true, dismiss_stale_reviews_on_push: true, require_last_push_approval: false, required_review_thread_resolution: false } },
    { type: "required_status_checks", parameters: { do_not_enforce_on_create: false, strict_required_status_checks_policy: false, required_status_checks: [{ context: "verify", integration_id: 15368 }] } },
  ],
};

type Rule = { type: string; parameters?: Record<string, unknown> };
const prParams = (rules: Rule[]) => rules.find((r) => r.type === "pull_request")?.parameters;

describe("hardened rulesets", () => {
  it("removes every bypass and requires merge-guard from the App (vercel)", () => {
    expect(rulesetBranch(vercel)).toBe("vercel");
    const h = hardenedRuleset(vercel, 777);
    expect(h.bypass_actors).toEqual([]);
    expect(h.enforcement).toBe("active");
    expect(rulesProblems(h.rules, 777)).toEqual([]);
    expect(rulesProblems(vercel.rules, 777)).toEqual(["merge-guard-source-not-app"]);
    expect(prParams(h.rules)?.allowed_merge_methods).toEqual(["merge", "squash"]); // other settings kept
    expect(vercel.bypass_actors).toHaveLength(1); // input untouched (saved for restore)
  });
  it("production: the owner's approval is the environment step, so 0 reviews; merge-guard from the App added", () => {
    const h = hardenedRuleset(production, 777);
    expect(h.bypass_actors).toEqual([]);
    expect(rulesProblems(h.rules, 777)).toEqual([]);
    expect(prParams(h.rules)).toMatchObject({ required_approving_review_count: 0, require_code_owner_review: false });
  });
  it("touches only exact single-branch vercel / production rulesets", () => {
    expect(rulesetBranch({ ...vercel, conditions: { ref_name: { include: ["refs/heads/claude/*"] } } })).toBeNull();
    expect(rulesetBranch({ ...vercel, conditions: { ref_name: { include: ["refs/heads/vercel", "refs/heads/main"] } } })).toBeNull();
    expect(rulesetBranch({ ...vercel, target: "tag" })).toBeNull();
    expect(() => hardenedRuleset({ ...vercel, target: "tag" }, 777)).toThrow();
    expect(() => hardenedRuleset(vercel, "x")).toThrow();
  });
  it("adds missing protections instead of trusting them", () => {
    const bare = { ...vercel, rules: [] };
    expect(rulesProblems(hardenedRuleset(bare, 777).rules, 777)).toEqual([]);
  });
  it("restores the saved ruleset as it was", () => {
    expect(rulesetBody(vercel)).toEqual({ name: vercel.name, target: "branch", enforcement: "active", conditions: vercel.conditions, bypass_actors: vercel.bypass_actors, rules: vercel.rules });
  });
});

describe("owner-approval environment and App", () => {
  const env = {
    can_admins_bypass: false,
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "User", reviewer: { id: 42, login: "oyueo-mm" } }] }],
  };
  const pol = { branch_policies: [{ name: "vercel", type: "branch" }] };
  it("only the owner approves, admins cannot bypass, vercel only", () => {
    expect(approvalEnvironmentProblems(env, pol, 42)).toEqual([]);
    expect(approvalEnvironmentProblems(null, pol, 42)).toHaveLength(1);
    expect(approvalEnvironmentProblems({ ...env, can_admins_bypass: true }, pol, 42)).toEqual(["admins can bypass"]);
    expect(approvalEnvironmentProblems(env, pol, 43)).toEqual(["required reviewer is not exactly the owner"]);
    expect(approvalEnvironmentProblems({ ...env, protection_rules: [] }, pol, 42)).toEqual(["required reviewer is not exactly the owner"]);
    expect(approvalEnvironmentProblems(env, { branch_policies: [{ name: "*", type: "branch" }] }, 42)).toHaveLength(1);
  });
  it("App: statuses and issues write on top of the executor's permissions; nothing else extra", () => {
    expect(missingPermissions({ statuses: "write", issues: "write" })).toEqual([]);
    expect(missingPermissions({ statuses: "read" })).toEqual(["statuses:write", "issues:write"]);
    const inst = { account: { login: "oyueo-mm" }, repository_selection: "selected", permissions: { contents: "write", pull_requests: "write", workflows: "write", metadata: "read", statuses: "write", issues: "write" } };
    expect(installationProblems(inst, [{ full_name: "oyueo-mm/mju-lost-found" }])).toEqual([]);
    expect(installationProblems({ ...inst, permissions: { ...inst.permissions, administration: "write" } }, [{ full_name: "oyueo-mm/mju-lost-found" }])).toEqual(["extra permission administration=write"]);
    expect(installationProblems({ ...inst, permissions: { ...inst.permissions, issues: "admin" } }, [{ full_name: "oyueo-mm/mju-lost-found" }])).toEqual(["extra permission issues=admin"]);
  });
  it("App ID: owner's --app-id alone is enough for a private App; every source that answers must agree", () => {
    const slug = "mju-find-automerge-4187";
    expect(resolveAppId(slug, [["--app-id", "6246596"]])).toEqual({ id: 6246596, sources: ["--app-id"], problems: [] });
    expect(resolveAppId(slug, [["--app-id", "6246596"], ["installation", 6246596], ["App comment", 6246596]]).id).toBe(6246596);
    const bad = resolveAppId(slug, [["--app-id", "6246596"], ["installation", 6246597]]);
    expect(bad.id).toBeNull();
    expect(bad.problems).toEqual(["App ID sources disagree: --app-id=6246596, installation=6246597"]);
    expect(resolveAppId(slug, [["MJU_AUTOMERGE_APP_ID", "123"], ["--app-id", "6246596"]]).id).toBeNull();
    expect(resolveAppId(slug, []).problems[0]).toMatch(/pass --app-id/);
    expect(resolveAppId(slug, [["--app-id", null], ["MJU_AUTOMERGE_APP_ID", null]]).id).toBeNull();
  });
  it("App ID: malformed or GitHub-owned ids stop (an Actions-sourced merge-guard could be posted by any workflow)", () => {
    const slug = "mju-find-automerge-4187";
    for (const v of ["0", "-1", "6246596x", "06246596", "1e6", "6.5", " ", "abc"]) expect(resolveAppId(slug, [["--app-id", v]]).id).toBeNull();
    expect(resolveAppId(slug, [["--app-id", "15368"]]).problems[0]).toMatch(/GitHub-owned/);
    expect(resolveAppId(slug, [["--app-id", "29110"]]).id).toBeNull();
    expect(resolveAppId(slug, [["--app-id", "6246596"], ["App comment", 15368]]).id).toBeNull();
  });
  it("App ID from the App's own comments only (bot login and performed_via_github_app slug both match)", () => {
    const slug = "mju-find-automerge-4187";
    const c = (login: string, app: { id: number; slug: string } | null) => ({ user: { login }, performed_via_github_app: app });
    expect(appIdsFromComments([c(`${slug}[bot]`, { id: 6246596, slug }), c(`${slug}[bot]`, { id: 6246596, slug })], slug)).toEqual([6246596]);
    expect(appIdsFromComments([c("github-actions[bot]", { id: 15368, slug: "github-actions" }), c("oyueo-mm", null)], slug)).toEqual([]);
    expect(appIdsFromComments([c(`${slug}[bot]`, { id: 1, slug: "other" })], slug)).toEqual([]);
    expect(appIdsFromComments([c(`${slug}[bot]`, { id: 6246596, slug }), c(`${slug}[bot]`, { id: 7, slug })], slug)).toEqual([6246596, 7]);
    expect(appIdsFromComments(null, slug)).toEqual([]);
  });
  it("a readable installation must be this App id, this account, this repository only", () => {
    const inst = { app_id: 6246596, account: { login: "oyueo-mm" }, repository_selection: "selected", permissions: { contents: "write", pull_requests: "write", workflows: "write", metadata: "read" } };
    const only = [{ full_name: "oyueo-mm/mju-lost-found" }];
    expect(installationIdentityProblems(inst, only, 6246596)).toEqual([]);
    expect(installationIdentityProblems(inst, only, 6246597)).toEqual(["installation app_id 6246596 is not App ID 6246597"]);
    expect(installationIdentityProblems(inst, null, 6246596)).toEqual(["installation repositories unreadable"]);
    expect(installationIdentityProblems({ ...inst, repository_selection: "all" }, only, 6246596)).toHaveLength(1);
    expect(installationIdentityProblems({ ...inst, account: { login: "someone" } }, only, 6246596)).toHaveLength(1);
    expect(installationIdentityProblems(inst, [...only, { full_name: "oyueo-mm/other" }], 6246596)).toHaveLength(1);
  });
  it("probe: only the App bot's success under merge-guard-probe, from this run on", () => {
    const bot = "mju-find-automerge-4187[bot]";
    const t0 = Date.parse("2026-12-18T14:00:00Z");
    const s = (o: Record<string, unknown>) => ({ context: "merge-guard-probe", state: "success", creator: { login: bot, type: "Bot" }, created_at: "2026-12-18T14:01:00Z", ...o });
    expect(probeSeen([s({})], bot, t0)).toBe(true);
    expect(probeSeen([s({ created_at: "2026-12-18T13:59:00Z" })], bot, t0)).toBe(true); // clock skew
    expect(probeSeen([s({ created_at: "2026-12-18T13:50:00Z" })], bot, t0)).toBe(false); // an older run's probe
    expect(probeSeen([s({ context: "merge-guard" })], bot, t0)).toBe(false);
    expect(probeSeen([s({ state: "pending" })], bot, t0)).toBe(false);
    expect(probeSeen([s({ creator: { login: "github-actions[bot]", type: "Bot" } })], bot, t0)).toBe(false);
    expect(probeSeen([s({ creator: { login: bot, type: "User" } })], bot, t0)).toBe(false);
    expect(probeSeen(null, bot, t0)).toBe(false);
  });
  it("no ruleset ever requires the probe context (it decides nothing)", () => {
    const rs = { name: "vercel", target: "branch", conditions: { ref_name: { include: ["refs/heads/vercel"], exclude: [] } }, bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }], rules: [{ type: "pull_request", parameters: {} }] };
    expect(JSON.stringify(hardenedRuleset(rs, 6246596))).not.toContain(PROBE_CONTEXT);
    expect(PROBE_CONTEXT).toBe("merge-guard-probe");
  });
  it("re-running apply: same variables, the watch window start is kept once switched", () => {
    const now = "2026-12-18T15:00:00.000Z";
    expect(switchVariables({}, 6246596, "b[bot]", now)).toEqual({ MJU_AUTOMERGE_APP_ID: "6246596", MJU_AUTOMERGE_BOT_LOGIN: "b[bot]", MJU_GUARD_SOURCE_SINCE: now, MJU_GUARD_SOURCE: "app" });
    expect(switchVariables({ MJU_GUARD_SOURCE: "app", MJU_GUARD_SOURCE_SINCE: "2026-12-18T14:00:00Z" }, 6246596, "b[bot]", now).MJU_GUARD_SOURCE_SINCE).toBe("2026-12-18T14:00:00Z");
    // a failed earlier run put the variables back: the window starts now
    expect(switchVariables({ MJU_GUARD_SOURCE: null, MJU_GUARD_SOURCE_SINCE: null }, 6246596, "b[bot]", now).MJU_GUARD_SOURCE_SINCE).toBe(now);
    expect(switchVariables({ MJU_GUARD_SOURCE: "actions", MJU_GUARD_SOURCE_SINCE: "2026-12-01T00:00:00Z" }, 6246596, "b[bot]", now).MJU_GUARD_SOURCE_SINCE).toBe(now);
  });
  it("the undo file is written only from the state before any switch", () => {
    const rs = (n: number) => ({ bypass_actors: Array.from({ length: n }, () => ({ actor_type: "RepositoryRole" })) });
    expect(alreadySwitched({ vars: {}, rulesets: [rs(1), rs(1)] })).toBe(false);
    expect(alreadySwitched({ vars: { MJU_GUARD_SOURCE: "app" }, rulesets: [rs(1), rs(1)] })).toBe(true);
    expect(alreadySwitched({ vars: {}, rulesets: [rs(0), rs(1)] })).toBe(true);
  });
  it("finds the App's bot from the PRs it merged", () => {
    expect(botFromMerges([{ merged_by: { login: "oyueo-mm", type: "User" } }, { merged_by: { login: "dependabot[bot]", type: "Bot" } }, { merged_by: { login: "mju-find-automerge-ab12[bot]", type: "Bot" } }])).toBe("mju-find-automerge-ab12[bot]");
    expect(botFromMerges([{ merged_by: { login: "oyueo-mm", type: "User" } }])).toBeNull();
  });
});
