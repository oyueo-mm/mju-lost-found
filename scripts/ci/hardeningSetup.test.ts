// Owner's one-time hardening setup (.github/tools/setup/hardening-setup.mjs): pure parts only, no GitHub.
import { describe, expect, it } from "vitest";
import { approvalEnvironmentProblems, botFromMerges, hardenedRuleset, missingPermissions, rulesetBody, rulesetBranch } from "../../.github/tools/setup/hardening-setup.mjs";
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
  it("finds the App's bot from the PRs it merged", () => {
    expect(botFromMerges([{ merged_by: { login: "oyueo-mm", type: "User" } }, { merged_by: { login: "dependabot[bot]", type: "Bot" } }, { merged_by: { login: "mju-find-automerge-ab12[bot]", type: "Bot" } }])).toBe("mju-find-automerge-ab12[bot]");
    expect(botFromMerges([{ merged_by: { login: "oyueo-mm", type: "User" } }])).toBeNull();
  });
});
