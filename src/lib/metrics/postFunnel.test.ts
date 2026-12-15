import { describe, expect, it } from "vitest";
import { FUNNEL_STEPS, funnelPrerequisite, parsePostFunnel } from "./postFunnel";

const now = Date.parse("2026-11-24T15:30:00Z"); // Nov 25 KST
const flow = { id: "12345678-1234-1234-1234-123456789abc", board: "lost", cohort: "guest", day: "2026-11-24", expires: now + 1000 };
describe("post registration funnel", () => {
  it("keeps an OAuth return on the original entry cohort day across KST midnight", () => {
    expect(parsePostFunnel(flow, now)).toEqual(flow);
  });
  it.each([
    { id: "an account or content" }, { board: "other" }, { cohort: "internal" },
    { day: "2026-11-26" }, { day: "2026-11-20" }, { expires: now - 1 },
    { expires: now + 86400001 }, { expires: "tomorrow" },
  ])("rejects malformed, expired or unbounded metadata %j", change => {
    expect(parsePostFunnel({ ...flow, ...change }, now)).toBeNull();
  });
  it("requires all preceding guest stages, and skips OAuth for member completion", () => {
    expect(FUNNEL_STEPS.map(step => funnelPrerequisite(step, "guest"))).toEqual([0, 1, 3, 7, 15, 31]);
    expect(funnelPrerequisite("complete", "member")).toBe(7);
  });
});
