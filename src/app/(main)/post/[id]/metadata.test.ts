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
const post = (over: Record<string, unknown> = {}) => ({ id: 7, title: "검정 지갑", campus: "인문캠퍼스", tempHiddenAt: null, removedAt: null, ...over });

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
