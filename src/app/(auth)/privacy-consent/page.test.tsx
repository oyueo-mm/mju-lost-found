import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// 동의 화면 (2026-12-23 재동의): the backup notice is visible, a member asked
// again sees what changed, and a member who does not agree can still read
// everything, sign out, or leave the service from this screen.

const requireUser = vi.fn();
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));
vi.mock("@/lib/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/session")>("@/lib/auth/session");
  return { ...actual, requireUser };
});
vi.mock("@/lib/auth/auth", () => ({ signOut: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/i18n/client", () => ({ useI18n: () => ({ t: (s: string) => s }) }));
vi.mock("./PrivacyConsentButton", () => ({ PrivacyConsentButton: () => null }));
vi.mock("@/app/(main)/me/withdraw/WithdrawButton", () => ({ WithdrawButton: ({ mode }: { mode: string }) => `[withdraw:${mode}]` }));

const { default: PrivacyConsentPage } = await import("./page");
const { BACKUP_CHANGE_NOTICE, BACKUP_NOTICE } = await import("./consentText");

const member = (privacyConsentVersion: string | null) => ({
  id: 1,
  privacyConsentAt: privacyConsentVersion ? new Date("2026-10-14T03:00:00Z") : null,
  privacyConsentVersion,
  termsAcceptedAt: new Date("2026-10-14T03:00:00Z"),
  termsVersion: "2026-10-04",
  identityConsentAt: new Date("2026-10-14T03:00:00Z"),
  identityConsentVersion: "2026-10-14",
});

const render = async () => renderToStaticMarkup(await PrivacyConsentPage({ searchParams: Promise.resolve({}) }));

beforeEach(() => requireUser.mockReset());

describe("동의 화면", () => {
  it("shows the backup purpose, retention and destruction up front, for a member asked again", async () => {
    requireUser.mockResolvedValue(member("2026-10-16"));
    const html = await render();
    for (const text of [BACKUP_NOTICE.title, BACKUP_NOTICE.purpose, BACKUP_NOTICE.retention, BACKUP_NOTICE.destruction]) {
      expect(html).toContain(text);
    }
    expect(html).toContain("이번에 달라진 점");
    expect(html).toContain(BACKUP_CHANGE_NOTICE.before);
    expect(html).toContain("이 화면에서 선택 동의를 새로 받지 않습니다");
  });

  it("does not show the 'what changed' box to a first-time member, but still the backup notice", async () => {
    requireUser.mockResolvedValue({ ...member(null), termsAcceptedAt: null, termsVersion: null, identityConsentAt: null, identityConsentVersion: null });
    const html = await render();
    expect(html).not.toContain("이번에 달라진 점");
    expect(html).toContain(BACKUP_NOTICE.retention);
  });

  it("lets a member who does not agree sign out, deactivate or leave, and says backups keep older copies", async () => {
    requireUser.mockResolvedValue(member("2026-10-16"));
    const html = await render();
    expect(html).toContain("동의하지 않고 로그아웃");
    expect(html).toContain("동의하지 않고 계정 비활성화 · 회원탈퇴");
    expect(html).toContain("[withdraw:deactivate]");
    expect(html).toContain("[withdraw:delete]");
    expect(html).toContain("복구용 암호화 백업 사본에는 탈퇴 전에 저장된 정보가 남아 있을 수 있으며");
    expect(html).toContain("서비스에서 즉시 삭제되며(백업 사본에는");
  });

  it("sends a member who agreed to the current version straight on", async () => {
    requireUser.mockResolvedValue(member("2026-12-23"));
    await expect(render()).rejects.toThrow("REDIRECT:/");
  });
});
