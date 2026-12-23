// Role-based model selection (scripts/context/model-policy.mjs) and the real registry in the repository.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FLOORS } from "../ci/guarded-models.mjs";
import { reservedPath } from "../ci/delegation.mjs";
import { canaryVerdicts, loadRegistry, modelId, outcomeReport, select, validateRegistry } from "./model-policy.mjs";
import { readDir, TASK_DIR } from "./task-state.mjs";

const OLD = "claude-sonnet-5-5";
const NEW = "claude-sonnet-5-6";
const BIG = "claude-opus-5-5";
const BIG_NEW = "claude-opus-5-6";
const EFFORTS = ["low", "medium", "high"];
type Model = Record<string, unknown> & { id: string };
const model = (id: string, cls: string, over: object = {}): Model => ({
  id, class: cls, status: "active", efforts: EFFORTS, context_tokens: 500000, availability: { state: "confirmed", evidence: "x" }, ...over,
});
/** Own fixture: the tests below hold whatever models the repository registry lists later. */
const reg = () => ({
  schema: "mju-find-models-v1",
  classes: ["light", "standard", "frontier"],
  models: [
    model(OLD, "standard"),
    model(NEW, "standard", { status: "canary", availability: { state: "declared", evidence: "x" }, canary: { target: 3, baseline: OLD, roles: ["implementation"] } }),
    model(BIG, "frontier"),
    model(BIG_NEW, "frontier", { status: "canary", canary: { target: 3, baseline: BIG, roles: ["implementation"] } }),
    model("claude-haiku-5-5", "light", { efforts: null, context_tokens: null }),
  ],
  roles: Object.fromEntries(
    ([["operations", "frontier", "medium", true], ["implementation", "standard", "medium", false], ["light", "light", "low", false], ["verify", "standard", "medium", true], ["verify-deep", "frontier", "high", true], ["security", "frontier", "high", true]] as const)
      .map(([k, min_class, effort, guarded]) => [k, { label: "x", needs: "x", min_class, effort, guarded, handoff_tokens: 150000 }]),
  ) as Record<string, Record<string, unknown>>,
});

describe("repository registry", () => {
  const real = loadRegistry();
  it("is valid and every role has a model", () => expect(validateRegistry(real)).toEqual([]));
  it("the operations role only offers models the merge gate accepts as deciders", () => {
    const gate = /const decision = deciders\.find\(\(r\) => \/(\w+)\/i\.test\(r\.model\)\)/.exec(readFileSync("scripts/ci/delegation.mjs", "utf8"))?.[1];
    expect(gate).toBe(real.roles.operations.gate_family);
  });
  it("task records name roles that exist", () => {
    for (const { file, record } of readDir(TASK_DIR)) if (record?.model_assignment?.role) expect(Object.keys(real.roles), file).toContain(record.model_assignment.role);
  });
  it("standing instructions and policy documents name roles, not model versions", () => {
    const files = ["AGENTS.md", "CLAUDE.md", ...readdirSync("docs/operations").filter((f) => /^(AI-RESOURCE-POLICY|TOKEN-EFFICIENCY|RISK-TIERS|DELIVERY-POLICY|DECISION-AUTHORITY)\.md$/.test(f)).map((f) => `docs/operations/${f}`)];
    for (const f of files) expect(readFileSync(f, "utf8").match(/\b(opus|sonnet|haiku|fable)[ -]?\d+([.-]\d+)?|\b(Sonnet|Haiku|Opus) (Low|Medium|High|XHigh)\b/gi), f).toBeNull();
  });
});

describe("floors", () => {
  it("the registry cannot lower a guarded role, drop it, or hand it to an unproven model", () => {
    for (const role of Object.keys(FLOORS)) {
      const lower = reg();
      lower.roles[role] = { ...lower.roles[role], min_class: "light", effort: "low", guarded: false };
      expect(validateRegistry(lower).join()).toMatch(new RegExp(`roles.${role} must stay guarded.*below the floor.*below the floor`));
      const gone = reg();
      delete gone.roles[role];
      expect(validateRegistry(gone).join()).toContain(`roles.${role} is required`);
    }
    const sneaky = reg();
    (sneaky.models[1].canary as { roles: string[] }).roles = ["verify"];
    expect(validateRegistry(sneaky).join()).toMatch(/verify is unknown or guarded/);
  });
  // 2026-12-21 independent verification of PR #151, blocker B1: the registry merges without the owner and describes itself
  it("editing the registry alone cannot put another model into a guarded role", () => {
    expect(reservedPath("scripts/ci/guarded-models.mjs")).not.toBeNull();
    const promote = (id: string) => {
      const r = loadRegistry();
      const m = r.models.find((x: Model) => x.id === id);
      Object.assign(m, { class: "frontier", status: "active", efforts: null, guarded_ok: true, availability: { state: "confirmed", evidence: "x" } });
      r.models = [m, ...r.models.filter((x: Model) => x !== m)];
      return r;
    };
    // models that are in the registry but not in the owner-merged list
    for (const id of ["claude-haiku-5-5", "claude-fable-5-2"]) {
      for (const role of Object.keys(FLOORS)) {
        const s = select(promote(id), { role });
        expect([s.model, ...s.fallbacks.map((f) => f.model)], `${id} ${role}`).not.toContain(id);
      }
    }
    expect(validateRegistry(promote(OLD)).join()).toMatch(/class differs from scripts\/ci\/guarded-models/);
    expect(select(promote(OLD), { role: "security" }).model).toBe(BIG_NEW);
  });
  it("a guarded role never gets a canary, never drops effort, and holds when nothing qualifies", () => {
    expect(select(reg(), { role: "verify-deep", difficulty: "simple" })).toMatchObject({ model: BIG, effort: "high", fallbacks: [] });
    expect(select(reg(), { role: "verify" }).model).toBe(OLD);
    expect(select(reg(), { role: "security", exclude: [BIG] })).toMatchObject({ action: "hold", model: null });
    const weak = reg();
    weak.models[2].efforts = ["low", "medium"];
    expect(select(weak, { role: "security" }).action).toBe("hold");
  });
});

describe("selection", () => {
  it("the cheapest class that fits; a canary goes first only while collecting and only below high risk", () => {
    expect(select(reg(), { role: "implementation" })).toMatchObject({ model: NEW, canary: true, effort: "medium" });
    expect(select(reg(), { role: "implementation", trials: { [NEW]: 3 } }).model).toBe(OLD);
    expect(select(reg(), { role: "implementation", risk: "high" }).model).toBe(OLD);
    expect(select(reg(), { role: "light" })).toMatchObject({ model: "claude-haiku-5-5", effort: "low" });
  });
  it("failure: exclude falls back, one retry raises effort, two raise the class", () => {
    expect(select(reg(), { role: "implementation", exclude: [NEW] }).model).toBe(OLD);
    expect(select(reg(), { role: "implementation", exclude: [NEW], retry: 1 })).toMatchObject({ model: OLD, effort: "high" });
    expect(select(reg(), { role: "implementation", risk: "high", retry: 2 })).toMatchObject({ model: BIG, effort: "medium" });
  });
  it("context size and usage limits", () => {
    const s = select(reg(), { role: "light", context: 190000 });
    expect(s.model).toBe(OLD);
    expect(s.reasons.join()).toMatch(/인계/);
    expect(select(reg(), { role: "implementation", usage: "warning" }).action).toBe("defer");
    expect(select(reg(), { role: "verify", usage: "warning" }).action).toBe("use");
    expect(select(reg(), { role: "verify", usage: "limit" })).toMatchObject({ action: "defer", model: OLD, effort: "medium" });
  });
  it("a model that is suspended, retired, a candidate or unavailable is never picked", () => {
    for (const status of ["suspended", "retired", "candidate"]) {
      const r = reg();
      Object.assign(r.models[1], { status });
      expect(select(r, { role: "implementation" }).model).toBe(OLD);
    }
    const r = reg();
    r.models[1].availability = { state: "unavailable", evidence: "x" };
    expect(select(r, { role: "implementation" }).model).toBe(OLD);
  });
});

describe("evaluation", () => {
  const rec = (id: string, result?: string, extra = {}) => ({ model_assignment: { role: "implementation", model: id, ...(result ? { outcome: { result, source: "실측", ...extra } } : {}) } });
  it("reads model names in every form the records use", () => {
    expect(modelId("claude-opus-5-5 (get_session, 2026-12-16)")).toBe(BIG);
    expect(modelId("claude-opus-5-6[1m]")).toBe(BIG_NEW);
    expect(modelId("Claude Sonnet 5.6")).toBe(NEW);
    expect(modelId("claude-sonnet-5-20261101")).toBe("claude-sonnet-5");
    expect(modelId("opus")).toBeNull();
  });
  it("unmeasured counts stay null, never zero", () => {
    expect(outcomeReport([rec(NEW), rec(NEW, "success", { minutes: 30 })])).toEqual([
      { model: NEW, role: "implementation", assigned: 2, finished: 1, success: 1, partial: 0, failed: 0, rework_rounds: null, defects_found: null, minutes: 30, output_tokens: null },
    ]);
  });
  it("canary verdicts", () => {
    const verdict = (...results: string[]) => canaryVerdicts(reg(), outcomeReport(results.map((r) => rec(NEW, r)))).find((v: { model: string }) => v.model === NEW)?.verdict;
    expect(verdict("success")).toBe("collect");
    expect(verdict("success", "success", "partial")).toBe("review-for-active");
    expect(verdict("success", "success", "failed")).toBe("keep-baseline");
    expect(verdict("failed", "failed")).toBe("suspend");
  });
});
