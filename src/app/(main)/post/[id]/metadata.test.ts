import { afterEach, describe, expect, it, vi } from "vitest";

// Link previews (OG) for the post page: the metadata must sit behind the same
// A-5 flood brake as the page body, and must read the post through the same
// request-scoped loader the body uses (one query, not two).
const { getLostPost, getFoundPost, publicPageAdmitted } = vi.hoisted(() => ({
  getLostPost: vi.fn(),
  getFoundPost: vi.fn(),
  publicPageAdmitted: vi.fn(),
}));
vi.mock("@/lib/posts/service", () => ({ getLostPost, getFoundPost, getLatestStatusChange: vi.fn() }));
vi.mock("@/lib/security/readGuardPage", () => ({ guardPublicPage: vi.fn(), publicPageAdmitted }));
vi.mock("@/lib/i18n/server", () => ({ getTranslator: async () => (key: string) => key, getLocale: async () => "ko" }));
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/metrics/record", () => ({ recordDaily: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: vi.fn() }));

import { generateMetadata } from "./page";

const call = (id: string, type?: string) => generateMetadata({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ type }) });
const post = (over: Record<string, unknown> = {}) => ({ id: 7, title: "검정 지갑", campus: "인문캠퍼스", status: "보관 중", createdAt: new Date(), imageUrl: null, tempHiddenAt: null, removedAt: null, ...over });

afterEach(() => vi.clearAllMocks());

describe("post page generateMetadata", () => {
  it("does no database work when the request is over the read limit", async () => {
    publicPageAdmitted.mockResolvedValue(false);
    const meta = await call("7", "lost");
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(getLostPost).not.toHaveBeenCalled();
  });

  it("builds a minimal preview for a public post", async () => {
    publicPageAdmitted.mockResolvedValue(true);
    getFoundPost.mockResolvedValue(post());
    const meta = await call("7", "found");
    expect(getFoundPost).toHaveBeenCalledWith(7);
    expect(meta.title).toContain("검정 지갑");
    expect(meta.openGraph).toMatchObject({ type: "article" });
    expect(JSON.stringify(meta)).not.toMatch(/author|nickname|imageUrl|description":"[^"]*지갑/);
    expect(meta.robots).toBeUndefined(); // 테스트 환경은 Production이 아니라 layout 기본을 따른다
  });

  it("allows indexing without image indexing only on Production", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    publicPageAdmitted.mockResolvedValue(true);
    getFoundPost.mockResolvedValue(post());
    const meta = await call("7", "found");
    expect(meta.robots).toEqual({ index: true, follow: true, noimageindex: true });
    vi.unstubAllEnvs();
  });

  it.each([{ categoryCode: "card_id" }, { category: "카드" }])("keeps an ID/card post out of the index even without a photo (%o)", async (over) => {
    publicPageAdmitted.mockResolvedValue(true);
    getFoundPost.mockResolvedValue(post(over));
    const meta = await call("7", "found");
    expect(meta.robots).toEqual({ index: false, follow: false });
  });

  // 단계 4 G-3: 완료·오래된·사진 글은 미리보기는 만들되 색인은 막는다.
  it.each([
    { status: "완료" },
    { createdAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) },
    { imageUrl: "/uploads/a.jpg" },
  ])("keeps a closed, old or photo post out of the index (%o)", async (over) => {
    publicPageAdmitted.mockResolvedValue(true);
    getFoundPost.mockResolvedValue(post(over));
    const meta = await call("7", "found");
    expect(meta.title).toContain("검정 지갑");
    expect(meta.robots).toEqual({ index: false, follow: false });
  });

  it.each([{ tempHiddenAt: new Date() }, { removedAt: new Date() }])("hides the existence of a hidden or removed post (%o)", async (over) => {
    publicPageAdmitted.mockResolvedValue(true);
    getLostPost.mockResolvedValue(post(over));
    const meta = await call("7", "lost");
    expect(meta).toEqual({ robots: { index: false, follow: false } });
  });

  it("rejects malformed ids and types without a query", async () => {
    publicPageAdmitted.mockResolvedValue(true);
    expect((await call("x", "lost")).robots).toBeDefined();
    expect((await call("7", "other")).robots).toBeDefined();
    expect(getLostPost).not.toHaveBeenCalled();
    expect(getFoundPost).not.toHaveBeenCalled();
  });
});
