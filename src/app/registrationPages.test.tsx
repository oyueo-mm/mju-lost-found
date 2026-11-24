import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ user: vi.fn(), require: vi.fn(), organizations: vi.fn(async () => []), defaults: vi.fn(async () => null) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: m.user, requireIdentityReadyUser: m.require }));
vi.mock("@/lib/organization/service", () => ({ getMyOrganizationMemberships: m.organizations }));
vi.mock("@/lib/posts/nextPostDefaults", () => ({ loadNextPostDefaults: m.defaults }));
vi.mock("@/lib/posts/custodyInstitutions", () => ({ listCustodyInstitutions: async () => [] }));
vi.mock("@/components/post/PostForm", () => ({ PostForm: () => null }));
import Lost from "./(main)/lost/new/page";
import Found from "./(main)/found/new/page";
import { preparePostSubmission } from "./postSubmissionActions";
beforeEach(() => { vi.clearAllMocks(); });
describe("deferred authentication page boundary", () => {
  it.each([Lost, Found])("renders a guest form without reading account defaults or memberships", async page => {
    m.user.mockResolvedValue(null);
    await expect(page({ searchParams: Promise.resolve({}) })).resolves.toBeTruthy();
    expect(m.require).not.toHaveBeenCalled();
    expect(m.organizations).not.toHaveBeenCalled();
    expect(m.defaults).not.toHaveBeenCalled();
  });
  it.each([Lost, Found])("preserves the existing identity gate for a signed-in account", async page => {
    m.user.mockResolvedValue({ id: 7 });
    m.require.mockRejectedValue(new Error("identity gate"));
    await expect(page({ searchParams: Promise.resolve({}) })).rejects.toThrow("identity gate");
  });
  it("checks the live server session on submission, without accepting a return URL", async () => {
    m.user.mockResolvedValue(null);
    expect(await preparePostSubmission("lost")).toBeNull();
    m.user.mockResolvedValue({ id: 7 });
    m.require.mockResolvedValue({ id: 7 });
    expect(await preparePostSubmission("found")).toBe(7);
    expect(m.require).toHaveBeenCalledWith("write", "/found/new");
    await expect(preparePostSubmission("//evil.example" as "lost")).rejects.toThrow("Invalid board");
  });
});
