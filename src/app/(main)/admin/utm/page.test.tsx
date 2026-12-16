import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const requirePermission = vi.fn();
vi.mock("@/lib/auth/session", () => ({ requirePermission }));
vi.mock("@/components/admin/UtmLinkBuilder", () => ({ UtmLinkBuilder: () => <div data-builder="shared" /> }));
const loadWeeklyFoundDigest = vi.fn();
vi.mock("@/lib/posts/weeklyFoundDigest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/posts/weeklyFoundDigest")>()),
  loadWeeklyFoundDigest,
}));
const emptyDigest = { from: "2026-12-10", to: "2026-12-16", total: 0, campuses: [] };
const { default: Page } = await import("./page");
// braces: a function returned from beforeEach would run as its teardown
beforeEach(() => { loadWeeklyFoundDigest.mockResolvedValue(emptyDigest); });
afterEach(() => vi.clearAllMocks());

it("uses the promotion permission and shared builder without granting statistics access", async () => {
  requirePermission.mockResolvedValue({ id: 1, isAdmin: false, adminPermissions: ["promotion.manage"] });
  const html = renderToStaticMarkup(await Page());
  expect(requirePermission).toHaveBeenCalledWith("promotion.manage");
  expect(html).toContain('data-builder="shared"');
  expect(html).not.toContain('href="/admin/stats"');
});

it("does not render the generator when the permission guard rejects access", async () => {
  requirePermission.mockRejectedValue(new Error("forbidden"));
  await expect(Page()).rejects.toThrow("forbidden");
  expect(loadWeeklyFoundDigest).not.toHaveBeenCalled();
});

it("shows the weekly found digest with counts and the fixed campaign link only", async () => {
  requirePermission.mockResolvedValue({ id: 1, isAdmin: false, adminPermissions: ["promotion.manage"] });
  loadWeeklyFoundDigest.mockResolvedValue({
    from: "2026-12-10", to: "2026-12-16", total: 3,
    campuses: [{ campus: "인문캠퍼스", total: 3, categories: [{ label: "지갑", n: 2 }, { label: "전자기기", n: 1 }] }],
  });
  const html = renderToStaticMarkup(await Page());
  expect(html).toContain("주간 습득물 요약 글");
  expect(html).toContain("이번 주 새로 올라와 보관 중인 습득물 3건 (12/10~12/16)");
  expect(html).toContain("인문캠퍼스 3건: 지갑 2, 전자기기 1");
  expect(html).toContain("utm_source=everytime&amp;utm_medium=weekly&amp;utm_campaign=weekly_found");
});

it("still offers the digest text when no found items were posted this week", async () => {
  requirePermission.mockResolvedValue({ id: 1, isAdmin: false, adminPermissions: ["promotion.manage"] });
  loadWeeklyFoundDigest.mockResolvedValue(emptyDigest);
  expect(renderToStaticMarkup(await Page())).toContain("이번 주에는 새로 올라와 보관 중인 습득물이 없어요.");
});

it("keeps the link builder when the digest cannot be loaded", async () => {
  requirePermission.mockResolvedValue({ id: 1, isAdmin: false, adminPermissions: ["promotion.manage"] });
  loadWeeklyFoundDigest.mockRejectedValue(new Error("db offline"));
  const html = renderToStaticMarkup(await Page());
  expect(html).toContain('data-builder="shared"');
  expect(html).toContain("data-weekly-digest-error");
  expect(html).not.toContain("data-weekly-digest=");
});

it("links back to statistics only with its separate permission", async () => {
  requirePermission.mockResolvedValue({ id: 1, isAdmin: false, adminPermissions: ["promotion.manage", "stats.operations"] });
  expect(renderToStaticMarkup(await Page())).toContain('href="/admin/stats"');
});
