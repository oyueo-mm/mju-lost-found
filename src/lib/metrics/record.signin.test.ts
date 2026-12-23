import { describe, expect, it, vi } from "vitest";

// $executeRaw is a tagged template: keep its interpolated values so the
// batched JSON can be read back.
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

const { recordClassifiedSignIn, flushTimings } = await import("./record");

async function dailyWritten(): Promise<Record<string, number>> {
  executeCalls.length = 0;
  await flushTimings();
  const json = executeCalls[0]?.[0] as string | undefined;
  return Object.fromEntries(((json ? JSON.parse(json) : []) as { metric: string; value: number }[]).map((r) => [r.metric.replace(/^audience_v[23]\./, ""), r.value]));
}

describe("로그인 완료: members by hour, the rest counted apart", () => {
  it("keeps admins and Google-test-mode accounts out of 로그인 완료, as totals without an id", async () => {
    recordClassifiedSignIn({ audience: "member", role: "member", organizationId: null });
    recordClassifiedSignIn({ audience: "internal", role: "service", organizationId: null });
    recordClassifiedSignIn({ audience: "unclassified", role: "unclassified", organizationId: null });
    recordClassifiedSignIn({ audience: "unclassified", role: "unclassified", organizationId: null });
    const written = await dailyWritten();
    const hours = Object.entries(written).filter(([m]) => m.startsWith("auth.login.hour."));
    expect(hours.reduce((a, [, n]) => a + n, 0)).toBe(1);
    expect(written["auth.login.internal"]).toBe(1);
    expect(written["auth.login.unclassified"]).toBe(2);
    expect(Object.keys(written).every((m) => /^(auth\.login\.|role\.|meta\.)/.test(m))).toBe(true);
  });
});
