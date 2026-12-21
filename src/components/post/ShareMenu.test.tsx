import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "@/lib/i18n/client";
import { ko } from "@/lib/i18n/messages/ko";
import { ShareMenu } from "./ShareMenu";

describe("ShareMenu", () => {
  it("닫힌 상태에서는 눈에 띄는 공유 버튼 하나만 보인다", () => {
    const html = renderToStaticMarkup(
      <I18nProvider locale="ko" messages={ko}>
        <ShareMenu type="found" id={7} title="검은색 카드지갑" />
      </I18nProvider>,
    );
    expect(html.match(/<button/g)?.length).toBe(1);
    expect(html).toContain('aria-label="공유"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("data-share-trigger");
    expect(html).toContain("bg-primary");
    expect(html).toMatch(/<\/svg>공유<\/button>/);
    expect(html).not.toContain("링크 복사");
    expect(html).not.toContain("에브리타임용");
  });

  it("모바일 시트·토스트는 하단 탭바(z-40)보다 위에 놓이고 키보드 이동을 지원한다", () => {
    const source = readFileSync(new URL("./ShareMenu.tsx", import.meta.url), "utf8");
    expect(source).toContain("z-[60]");
    expect(source).toContain("z-50 bg-black/40");
    expect(source).toContain("bottom-[calc(4.5rem+env(safe-area-inset-bottom))]");
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "Escape", "Tab"]) expect(source).toContain(`"${key}"`);
  });
});
