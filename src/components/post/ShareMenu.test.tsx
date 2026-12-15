import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "@/lib/i18n/client";
import { ko } from "@/lib/i18n/messages/ko";
import { ShareMenu } from "./ShareMenu";

describe("ShareMenu", () => {
  it("닫힌 상태에서는 공유 아이콘 버튼 하나만 보인다", () => {
    const html = renderToStaticMarkup(
      <I18nProvider locale="ko" messages={ko}>
        <ShareMenu type="found" id={7} title="검은색 카드지갑" />
      </I18nProvider>,
    );
    expect(html.match(/<button/g)?.length).toBe(1);
    expect(html).toContain('aria-label="공유"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("링크 복사");
    expect(html).not.toContain("에브리타임용");
  });
});
