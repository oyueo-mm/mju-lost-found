import { beforeEach, describe, expect, it, vi } from "vitest";

// 개인정보처리방침 2026-12-23 (백업 보관 안내): a member on the earlier
// consent versions (Production: 2026-10-14 / Preview: 2026-10-16) is sent to
// the consent screen once; a member on 2026-12-23 keeps using the
// service -- the page gate (requireReadyUser, also the (main) layout's
// hasRequiredConsents), the write API gate (requireUserForApi: posts,
// comments, chat) and the 이름·소속 gate for posting / chatting
// (hasIdentityInfo) -- and nothing writes to their consent record.

const auth = vi.fn();
const findUnique = vi.fn();
const update = vi.fn();
const identityCount = vi.fn();
vi.mock("@/lib/auth/auth", () => ({ auth }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { user: { findUnique, update }, userIdentityInfo: { count: identityCount }, adminPermissionGrant: { findMany: async () => [] } } }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));
vi.mock("@/lib/auth/access", () => ({ hasOngoingExternalAccess: vi.fn() }));

const { hasRequiredConsents, requireReadyUser } = await import("./session");
const { requireUserForApi } = await import("@/lib/posts/http");
const { hasIdentityInfo } = await import("@/lib/identity/service");

// Exactly what a fully onboarded Production member has on file.
const productionMember = {
  id: 1,
  nickname: "기존회원",
  userType: "STUDENT",
  deletedAt: null,
  isSuspended: false,
  suspendedUntil: null,
  privacyConsentAt: new Date("2026-10-14T03:00:00Z"),
  privacyConsentVersion: "2026-10-14",
  termsAcceptedAt: new Date("2026-10-14T03:00:00Z"),
  termsVersion: "2026-10-04",
  identityConsentVersion: "2026-10-14",
};

beforeEach(() => {
  auth.mockReset().mockResolvedValue({ user: { id: "1" } });
  findUnique.mockReset();
  update.mockReset();
  identityCount.mockReset();
});

describe("기존 회원: 동의 버전별 이용", () => {
  const agreedAgain = { ...productionMember, privacyConsentVersion: "2026-12-23" };
  for (const [name, member] of [["a member who agreed to the 2026-12-23 consent", agreedAgain]] as const) {
    it(`lets ${name} browse, search, post and chat`, async () => {
      findUnique.mockResolvedValue(member);
      expect(hasRequiredConsents(member)).toBe(true); // (main) layout: browsing, search
      await expect(requireReadyUser()).resolves.toMatchObject({ id: 1 }); // write pages (post form, chat)
      expect(await requireUserForApi()).toEqual({ user: { ...member, adminPermissions: [] } }); // POST posts / comments / chat messages
      identityCount.mockResolvedValueOnce(1);
      expect(await hasIdentityInfo(1)).toBe(true); // 이름·소속 on file -> posting / chatting allowed
      expect(identityCount.mock.calls[0][0].where.user.identityConsentVersion.in).toContain(member.identityConsentVersion);
      expect(update).not.toHaveBeenCalled(); // their consent record is untouched
    });
  }

  it("sends a Production / Preview member (2026-10-14 / 2026-10-16 consent) to the consent screen once, writing nothing", async () => {
    for (const version of ["2026-10-14", "2026-10-16"]) {
      const member = { ...productionMember, privacyConsentVersion: version };
      findUnique.mockResolvedValue(member);
      expect(hasRequiredConsents(member)).toBe(false);
      await expect(requireReadyUser()).rejects.toThrow("REDIRECT:/privacy-consent");
    }
    expect(update).not.toHaveBeenCalled();
  });

  it("still sends an account without the current consents to the consent screen", async () => {
    findUnique.mockResolvedValue({ ...productionMember, privacyConsentVersion: "2026-10-05" });
    await expect(requireReadyUser()).rejects.toThrow("REDIRECT:/privacy-consent");
    findUnique.mockResolvedValue({ ...productionMember, termsVersion: "2026-09-27" });
    await expect(requireReadyUser()).rejects.toThrow("REDIRECT:/privacy-consent");
  });
});
