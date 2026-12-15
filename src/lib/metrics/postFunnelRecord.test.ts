import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn(async () => 1), audience: vi.fn(async () => "anon"), limit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { $executeRaw: mocks.query } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("./record", () => ({ currentAudience: mocks.audience }));
vi.mock("@/lib/rateLimit", () => ({ checkRateLimit: mocks.limit, clientIpFrom: () => null }));
import { recordPostFunnel } from "./postFunnelRecord";
const flow = () => ({ id: "12345678-1234-1234-1234-123456789abc", board: "lost", cohort: "guest", day: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), expires: Date.now() + 60000 });
beforeEach(() => { vi.clearAllMocks(); mocks.audience.mockResolvedValue("anon"); mocks.limit.mockResolvedValue({ ok: true }); });
describe("funnel server boundary", () => {
  it("rejects client-reported completion and anonymous login success", async () => {
    await recordPostFunnel(flow(), "complete");
    await recordPostFunnel(flow(), "login_success");
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("excludes internal activity and honors admission failure", async () => {
    mocks.audience.mockResolvedValue("internal");
    await recordPostFunnel(flow(), "enter");
    expect(mocks.query).not.toHaveBeenCalled();
    mocks.audience.mockResolvedValue("anon");
    mocks.limit.mockResolvedValue({ ok: false });
    await recordPostFunnel(flow(), "enter");
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("counts a guest's sign-in into an excluded account apart, and nothing after it", async () => {
    for (const audience of ["internal", "unclassified"]) {
      mocks.query.mockClear();
      mocks.audience.mockResolvedValue(audience);
      await recordPostFunnel(flow(), "login_success");
      expect(mocks.query).toHaveBeenCalledOnce();
      expect(JSON.stringify(mocks.query.mock.calls)).toContain("post_funnel.v1.lost.guest.login_excluded");
      expect(JSON.stringify(mocks.query.mock.calls)).not.toContain(flow().id);
      mocks.query.mockClear();
      await recordPostFunnel(flow(), "complete", true);
      await recordPostFunnel(flow(), "submit");
      await recordPostFunnel({ ...flow(), cohort: "member" }, "login_success");
      expect(mocks.query).not.toHaveBeenCalled();
    }
  });
  it("counts a member's sign-in as 로그인 성공", async () => {
    mocks.audience.mockResolvedValue("member");
    await recordPostFunnel(flow(), "login_success");
    expect(JSON.stringify(mocks.query.mock.calls)).toContain("post_funnel.v1.lost.guest.login_success");
  });
  it("counts a server-confirmed member creation without storing its user identifier or content", async () => {
    mocks.audience.mockResolvedValue("member");
    await recordPostFunnel(flow(), "complete", true);
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.query.mock.calls)).not.toContain(flow().id);
  });
  it("does not propagate telemetry storage errors", async () => {
    mocks.query.mockRejectedValueOnce(new Error("offline"));
    await expect(recordPostFunnel(flow(), "enter")).resolves.toBeUndefined();
  });
});
