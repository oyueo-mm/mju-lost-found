import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createTranslator } from "@/lib/i18n/translate";
import { ko } from "@/lib/i18n/messages/ko";
import { CATEGORY_CODES } from "@/lib/posts/categoryTaxonomy";

// 운영 비용(Vercel Active CPU): 홈 카테고리 칩은 칩마다 다른 동적 /search
// URL이라 뷰포트 prefetch가 홈 방문 한 번에 서버 함수를 10회 가까이 부른다.
// next/link의 prefetch는 정적 마크업에 드러나지 않으므로 props를 직접 본다.
const links: { href: string; prefetch: unknown }[] = [];
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: unknown; children: ReactNode }) => {
    links.push({ href, prefetch });
    return <a href={href}>{children}</a>;
  },
}));
vi.mock("@/lib/i18n/server", () => ({ getTranslator: vi.fn(async () => createTranslator("ko", ko)) }));

const { CategoryShortcuts } = await import("./CategoryShortcuts");
renderToStaticMarkup(await CategoryShortcuts());

describe("홈 카테고리 바로가기 prefetch", () => {
  it("renders every category chip plus the 전체 보기 chip", () => {
    expect(links).toHaveLength(CATEGORY_CODES.length + 1);
    for (const { href } of links) expect(href.startsWith("/search?")).toBe(true);
  });

  it("never prefetches the dynamic /search pages", () => {
    for (const { prefetch } of links) expect(prefetch).toBe(false);
  });
});
