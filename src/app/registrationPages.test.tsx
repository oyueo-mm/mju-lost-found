import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ user: vi.fn(), require: vi.fn(), organizations: vi.fn(async () => []), defaults: vi.fn(async () => null), headers: vi.fn(async () => new Headers()) }));
vi.mock("next/headers", () => ({ headers: m.headers }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: m.user, requireIdentityReadyUser: m.require }));
vi.mock("@/lib/organization/service", () => ({ getMyOrganizationMemberships: m.organizations }));
vi.mock("@/lib/posts/nextPostDefaults", () => ({ loadNextPostDefaults: m.defaults }));
vi.mock("@/lib/posts/custodyInstitutions", () => ({ listCustodyInstitutions: async () => [] }));
vi.mock("@/components/post/PostForm", () => ({ PostForm: () => null }));
vi.mock("@/lib/i18n/server", () => ({ getTranslator: async () => (key: string) => key }));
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
  // 단계 4 X-1: the found form starts from the photos on a phone or tablet only.
  it.each([
    ["Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", true],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", false],
  ])("passes photoFirstDevice from the request's device (%s)", async (ua, expected) => {
    m.user.mockResolvedValue(null);
    m.headers.mockResolvedValueOnce(new Headers({ "user-agent": ua }));
    const tree = await Found({ searchParams: Promise.resolve({}) });
    const form = [tree.props.children].flat().find((child: { props?: { photoFirstDevice?: boolean } }) => child?.props && "photoFirstDevice" in child.props);
    expect(form?.props.photoFirstDevice).toBe(expected);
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
