import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// 동의 체크박스: only consents still needed are shown, each starts unchecked,
// and the button stays disabled until every shown box is ticked.

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/i18n/client", () => ({ useI18n: () => ({ t: (s: string) => s }) }));

const { PrivacyConsentButton } = await import("./PrivacyConsentButton");

const render = (needsPrivacy: boolean, needsTerms: boolean) =>
  renderToStaticMarkup(<PrivacyConsentButton callbackUrl={null} needsPrivacy={needsPrivacy} needsTerms={needsTerms} />);

const checkboxes = (html: string) => html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];

describe("PrivacyConsentButton", () => {
  it("asks a first-time member for both consents, unchecked, with the terms linked", () => {
    const html = render(true, true);
    expect(html).toContain("[필수] 개인정보 수집·이용 동의");
    expect(html).toContain("[필수] 이용약관 동의");
    expect(html).toContain('href="/policy/terms"');
    expect(html).toContain('href="/policy/community"');
    expect(checkboxes(html)).toHaveLength(2);
    for (const box of checkboxes(html)) expect(box).not.toMatch(/\bchecked\b/);
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  it("does not show terms already agreed to (no card, no checkbox, no done row)", () => {
    const html = render(true, false);
    expect(html).toContain("[필수] 개인정보 수집·이용 동의");
    expect(html).not.toContain("이용약관");
    expect(html).not.toContain("이미 동의하셨어요");
    expect(checkboxes(html)).toHaveLength(1);
    expect(checkboxes(html)[0]).not.toMatch(/\bchecked\b/);
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  it("asks only for the terms when the privacy consent is current", () => {
    const html = render(false, true);
    expect(html).not.toContain("개인정보 수집·이용 동의");
    expect(checkboxes(html)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*disabled/);
  });
});
