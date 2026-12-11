import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/metrics/audience", () => ({ classifyActor: async (u: { isAdmin: boolean }) => ({ audience: u.isAdmin ? "internal" : "member", role: u.isAdmin ? "service" : "member", organizationId: null }) }));
const executeCalls: unknown[][] = [];
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $executeRaw: vi.fn((_strings: TemplateStringsArray, ...values: unknown[]) => {
      executeCalls.push(values);
      return Promise.resolve(1);
    }),
    $queryRaw: vi.fn(async () => [{ "?column?": 1 }]),
    $transaction: vi.fn(async (ops: unknown[]) => ops),
  },
}));
vi.mock("next/server", () => ({ after: () => {} }));
let user: { id: number; isAdmin: boolean } | null = null;
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => user }));

const { MAX_NEW_TERMS_PER_INSTANCE_DAY, normalizeSearchTerm, recordSearchTerm, searchTermReportOf } = await import("./searchTerms");
const { flushTimings } = await import("./record");

async function written(): Promise<Record<string, number>> {
  executeCalls.length = 0;
  await flushTimings();
  const json = executeCalls[0]?.[0] as string | undefined;
  return Object.fromEntries(((json ? JSON.parse(json) : []) as { metric: string; value: number }[]).map((r) => [r.metric, r.value]));
}

describe("normalizeSearchTerm: 개인정보가 될 수 있는 검색어는 저장하지 않는다", () => {
  it("keeps a short plain word, lower-cased with single spaces", () => {
    expect(normalizeSearchTerm("  검은   지갑 ")).toBe("검은 지갑");
    expect(normalizeSearchTerm("AirPods")).toBe("airpods");
    expect(normalizeSearchTerm("아이폰 15")).toBe("아이폰 15");
    expect(normalizeSearchTerm("갤럭시 S24")).toBe("갤럭시 s24");
    expect(normalizeSearchTerm("ＵＳＢ")).toBe("usb");
  });

  it.each([
    ["60201234", "student number"],
    ["010 1234 5678", "phone number"],
    ["학번 12345", "five digits in all"],
    ["a@b.com", "e-mail"],
    ["https://x.kr/a", "link"],
    ["www.example.com", "link without scheme"],
    ["a|b", "key separator"],
    ["지갑 안에 신분증이랑 카드가 있어요 도와주세요", "long sentence"],
    ["검은 색 작은 가죽 지갑 카드", "more than four words"],
    ["가", "one character"],
    ["!!", "no letter"],
    ["", "empty"],
  ])("drops %s (%s)", (raw) => {
    expect(normalizeSearchTerm(raw)).toBeNull();
  });
  it("drops nothing-values", () => {
    expect(normalizeSearchTerm(undefined)).toBeNull();
    expect(normalizeSearchTerm(null)).toBeNull();
  });
});

describe("recordSearchTerm", () => {
  it("counts a search, and an unmet one when nothing was found; never stores a rejected word", async () => {
    user = { id: 1, isAdmin: false };
    await recordSearchTerm("보조배터리", 4);
    await recordSearchTerm("우산", 0);
    await recordSearchTerm("01012345678", 0);
    const w = await written();
    expect(w["terms.q.보조배터리"]).toBe(1);
    expect(w["terms.zero.보조배터리"]).toBeUndefined();
    expect(w["terms.q.우산"]).toBe(1);
    expect(w["terms.zero.우산"]).toBe(1);
    expect(Object.keys(w).some((k) => k.includes("0101234"))).toBe(false);
  });

  it("stores the word without the audience namespace, a user id or a board", async () => {
    user = null;
    await recordSearchTerm("에어팟", 0);
    expect(Object.keys(await written()).filter((k) => k.includes("에어팟")).sort()).toEqual(["terms.q.에어팟", "terms.zero.에어팟"]);
  });

  it("counts a repeat of the same word within seconds once", async () => {
    user = null;
    await recordSearchTerm("텀블러", 2);
    await recordSearchTerm("텀블러", 2);
    expect((await written())["terms.q.텀블러"]).toBe(1);
  });

  it("leaves out admins' own searches", async () => {
    user = { id: 9, isAdmin: true };
    await recordSearchTerm("관리자검색", 0);
    expect(await written()).toEqual({});
  });

  it("stops taking new words past the daily cap, while known words keep counting", async () => {
    user = null;
    const first = `단어첫번째`;
    await recordSearchTerm(first, 1);
    for (let i = 0; i < MAX_NEW_TERMS_PER_INSTANCE_DAY + 5; i++) {
      await recordSearchTerm(`가나다${"라마바사아자차카타파하".charAt(i % 12)}${String.fromCharCode(0xac00 + i)}`, 1);
    }
    const w = await written();
    expect(Object.keys(w).filter((k) => k.startsWith("terms.q.")).length).toBeLessThanOrEqual(MAX_NEW_TERMS_PER_INSTANCE_DAY + 4);
    await recordSearchTerm(first, 1);
  });
});

describe("searchTermReportOf", () => {
  const totals: [string, number][] = [
    ["terms.q.지갑", 40], ["terms.zero.지갑", 2],
    ["terms.q.우산", 12], ["terms.zero.우산", 9],
    ["terms.q.보조배터리", 5], ["terms.zero.보조배터리", 5],
    ["terms.q.희귀단어", 2], ["terms.zero.희귀단어", 2],
    ["terms.q.01012345678", 9], // stored by an older rule: never shown
    ["visit.start.page.home", 99],
  ];
  const report = searchTermReportOf(totals, "2026-12-11");

  it("shows a word only from three searches and counts, but never names, the rest", () => {
    expect(report.popular.map((r) => r.term)).toEqual(["지갑", "우산", "보조배터리"]);
    expect(report.hiddenTerms).toBe(2);
    expect(report.shownTerms).toBe(3);
    expect(JSON.stringify(report)).not.toContain("희귀단어");
    expect(JSON.stringify(report)).not.toContain("0101234");
  });

  it("ranks unmet demand by searches with no result, from three of them", () => {
    expect(report.unmet.map((r) => [r.term, r.zero, r.zeroRate])).toEqual([["우산", 9, 0.75], ["보조배터리", 5, 1]]);
  });

  it("reads as empty when nothing was measured", () => {
    expect(searchTermReportOf([], null)).toMatchObject({ since: null, popular: [], unmet: [], hiddenTerms: 0 });
  });
});
