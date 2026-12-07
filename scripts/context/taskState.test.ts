// docs/tasks records (scripts/context/task-state.mjs). Also validates the real records in the repository.
import { describe, expect, it } from "vitest";
import { validate, checkAll, readDir, resumeChecklist, waitingView, modelStats, mergeView, TASK_DIR } from "./task-state.mjs";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const good = () => ({
  schema: "mju-find-task-v1",
  id: "EXAMPLE-TASK",
  goal: "목표",
  status: "in_progress",
  priority: "P1",
  risk: "medium",
  thread: "스레드",
  branch: "claude/example",
  prs: [],
  head: null,
  scope: { files: ["src/components/"] },
  depends_on: [],
  model_assignment: { tier: "sonnet-medium", model: "claude-sonnet-5-5", effort: "medium", rationale: "일반 UI", verified: "unverifiable" },
  tests: [],
  verification: { scope: "UI", status: "pending" },
  approvals: [],
  merge: { state: "not_applicable" },
  deploy: { target: "none", state: "not_applicable" },
  wait: null,
  checkpoint: "시작",
  remaining: ["구현"],
  next_steps: ["구현"],
  decisions: [],
  metrics: { owner_questions: 0, manual_interventions: 0, usage: "미측정" },
  updated_at: "2026-12-08T11:00:00Z",
});

describe("task-state validate", () => {
  it("accepts a complete record", () => {
    expect(validate(good(), "docs/tasks/EXAMPLE-TASK.json", NOW)).toEqual([]);
  });
  it("requires model assignment, scope and real time", () => {
    const r = { ...good(), model_assignment: undefined, scope: {}, updated_at: "2026-12-09T00:00:00Z" };
    const p = validate(r, null, NOW).join("\n");
    expect(p).toMatch(/model_assignment is required/);
    expect(p).toMatch(/scope.files/);
    expect(p).toMatch(/future/);
  });
  it("approved needs a basis; passed verification needs a full SHA", () => {
    const r = { ...good(), approvals: [{ item: "Production 배포", state: "approved" }], verification: { scope: "x", status: "passed", sha: "abc1234" } };
    const p = validate(r, null, NOW).join("\n");
    expect(p).toMatch(/basis/);
    expect(p).toMatch(/40-hex/);
  });
  it("user_action waits name the owner's step; finished tasks cannot wait", () => {
    expect(validate({ ...good(), wait: { kind: "user_action", detail: "x" } }, null, NOW).join()).toMatch(/wait.action/);
    expect(validate({ ...good(), status: "done", remaining: [], wait: { kind: "ci", detail: "x" } }, null, NOW).join()).toMatch(/cannot carry a wait/);
  });
  it("rejects secrets and e-mail addresses (public repository)", () => {
    expect(validate({ ...good(), goal: "DATABASE_PASSWORD=abcdefghijklmnop" }, null, NOW).join()).toMatch(/private material/);
    expect(validate({ ...good(), goal: "someone@example.com" }, null, NOW).join()).toMatch(/private material/);
    expect(validate({ ...good(), goal: "연락처 010-1234-5678" }, null, NOW).join()).toMatch(/private material/);
    expect(validate({ ...good(), goal: "학번 60201234" }, null, NOW).join()).toMatch(/private material/);
    expect(validate({ ...good(), goal: "key sb_secret_abcdefghijklmnop" }, null, NOW).join()).toMatch(/private material/);
    expect(validate({ ...good(), goal: "2026-12-08 기준 3277 tests" }, null, NOW)).toEqual([]);
  });
  it("flags two active tasks on one branch", () => {
    const a = good(), b = { ...good(), id: "OTHER-TASK" };
    expect(checkAll([{ file: "EXAMPLE-TASK.json", record: a }, { file: "OTHER-TASK.json", record: b }], NOW).join()).toMatch(/already claimed/);
  });
});

describe("task-state views", () => {
  it("resume lists every item and the missing ones", () => {
    const out = resumeChecklist(good(), []);
    expect(out.items.map((i) => i.key)).toContain("모델·Effort");
    expect(out.missing).toEqual([]);
  });
  it("waiting groups by kind", () => {
    const v = waitingView([{ ...good(), wait: { kind: "user_action", detail: "환경 생성", action: "claude.ai에서 환경 만들기" } }]);
    expect(v.groups.user_action).toHaveLength(1);
  });
  it("models and remote view", () => {
    expect(modelStats([good()]).by_tier).toEqual({ "sonnet-medium": 1 });
    const v = mergeView([{ ref: "a", record: good(), commitsAfter: 0 }, { ref: "b", record: good(), commitsAfter: 2 }]);
    expect(v.warnings.join()).toMatch(/several branches/);
  });
});

describe("repository records", () => {
  it("every record in docs/tasks is valid", () => {
    expect(checkAll(readDir(TASK_DIR))).toEqual([]);
  });
});
