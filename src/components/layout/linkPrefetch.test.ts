import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 운영 비용(Vercel Active CPU): 모든 페이지에 공통으로 나오는 내비게이션·목록 링크는
// 동적 라우트로 가므로 뷰포트 prefetch마다 서버 함수가 호출된다. 이 파일들의
// <Link>는 모두 prefetch={false}여야 한다(LinkButton은 Button.tsx 한 곳에서 처리).
const FILES = [
  "layout/BottomNav", "layout/Header", "layout/DesktopNav", "layout/DesktopNavDropdown",
  "layout/NotificationBell", "layout/MobileSearchLink", "layout/PrivacyPolicyNotice",
  "home/QuickActions", "home/CampusPartners", "home/landing/KeywordSearchLink",
  "ui/SectionHeader", "ui/Button", "search/Pagination", "search/AISearchPanel", "search/BoardFab",
];

describe("공통 내비게이션 링크 prefetch", () => {
  for (const file of FILES) {
    it(`${file}: 모든 <Link>가 prefetch={false}`, () => {
      const source = readFileSync(new URL(`../${file}.tsx`, import.meta.url), "utf8");
      const links = source.split(/<Link(?=\s)/).slice(1);
      expect(links.length).toBeGreaterThan(0);
      for (const chunk of links) expect(chunk.slice(0, 700)).toContain("prefetch={false}");
    });
  }
});
