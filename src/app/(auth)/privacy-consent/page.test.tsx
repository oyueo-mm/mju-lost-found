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
vi.mock("@/lib/i18n/client", async () => {
  const { createTranslator } = await import("@/lib/i18n/translate");
  const { getDictionary } = await import("@/lib/i18n/messages");
  return { useI18n: () => ({ locale: "ko", t: createTranslator("ko", getDictionary("ko")) }) };
});
vi.mock("./PrivacyConsentButton", () => ({ PrivacyConsentButton: () => null }));
vi.mock("@/app/(main)/me/withdraw/WithdrawButton", () => ({ WithdrawButton: ({ mode }: { mode: string }) => `[withdraw:${mode}]` }));

const { default: PrivacyConsentPage } = await import("./page");
const { BACKUP_NOTICE, BACKUP_SUMMARY, COLLECTED_ITEMS, RECONSENT_NOTICE } = await import("./consentText");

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
  it("shows a member asked again what changed, with the full consent text one tap away", async () => {
    requireUser.mockResolvedValue(member("2026-10-16"));
    const html = await render();
    expect(html).toContain("개인정보 동의를 다시 받아요");
    expect(html).toContain("달라진 점");
    for (const row of RECONSENT_NOTICE.rows) {
      expect(html).toContain(row.label);
      expect(html).toContain(row.text);
    }
    expect(html).toContain("이 화면에서 선택 동의를 새로 받지 않습니다");
    // nothing they agree to is left out: the whole notice is in the details
    const details = html.slice(html.indexOf("전체 동의 내용 보기")).replaceAll("&#x27;", "'");
    for (const text of [BACKUP_NOTICE.title, BACKUP_NOTICE.purpose, BACKUP_NOTICE.retention, BACKUP_NOTICE.destruction, ...COLLECTED_ITEMS.map((i) => i.detail)]) {
      expect(details).toContain(text);
    }
    expect(details).toContain("/policy/privacy");
    // the first-time welcome is not repeated
    expect(html).not.toContain("시작하기 전에 잠깐 확인해주세요");
  });

  it("has no separate terms card for a member asked again (the checkboxes: PrivacyConsentButton.test.tsx)", async () => {
    requireUser.mockResolvedValue(member("2026-10-16"));
    const html = await render();
    expect(html).not.toContain("/policy/terms");
    expect(html).not.toContain("운영정책");
  });

  it("shows a first-time member the short notice, not the 'what changed' box", async () => {
    requireUser.mockResolvedValue({ ...member(null), termsAcceptedAt: null, termsVersion: null, identityConsentAt: null, identityConsentVersion: null });
    const html = await render();
    expect(html).toContain("시작하기 전에 잠깐 확인해주세요");
    expect(html).not.toContain("달라진 점");
    expect(html).not.toContain(RECONSENT_NOTICE.lead);
    expect(html).toContain(BACKUP_SUMMARY);
    for (const text of [BACKUP_NOTICE.purpose, BACKUP_NOTICE.retention, BACKUP_NOTICE.destruction]) {
      expect(html.slice(html.indexOf("자세한 내용 보기"))).toContain(text);
    }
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
