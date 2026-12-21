import { assertDatabaseEnvironment } from "@/lib/db/accessPolicy.mjs";
import { prisma } from "@/lib/db/prisma";

import { generateScenario } from "./generate";
import { assertSyntheticAllowed } from "./guard";
import { SYNTHETIC_SCENARIOS, windowOf, type SyntheticScenario } from "./windows";

export { assertSyntheticAllowed, isSyntheticAllowed } from "./guard";

// Preview 가상 통계: writes a scenario's counters into MetricDaily, inside
// its own fixed past window (see windows.ts), and removes them again.
//
// Separation, enforced here and not only by convention:
//  - runs only where BOTH the runtime says Preview (VERCEL_ENV=preview) and
//    the database is the Preview project's -- Production's runtime or
//    database, and anything unrecognised, is refused before any query
//    (guard.ts); a plain local development database is allowed for local checks;
//  - writes and deletes touch only the days of the scenario's window, which
//    end before the first real counter (2026-10-15), so a real counter is
//    never overwritten or removed;
//  - rows are replaced, never added to, so applying twice is the same as once.

export async function applyScenario(scenario: SyntheticScenario): Promise<{ rows: number; from: string; to: string }> {
  assertSyntheticAllowed();
  assertDatabaseEnvironment(process.env);
  const { from, to } = windowOf(scenario);
  const rows = generateScenario(scenario);
  const CHUNK = 2000;
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`DELETE FROM "MetricDaily" WHERE "day" >= ${from}::date AND "day" <= ${to}::date`;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const part = rows.slice(i, i + CHUNK);
        await tx.$executeRaw`
        INSERT INTO "MetricDaily" ("day", "metric", "value")
        SELECT d::date, m, v FROM unnest(${part.map((r) => r[0])}::text[], ${part.map((r) => r[1])}::text[], ${part.map((r) => r[2])}::int[]) AS t(d, m, v)
        ON CONFLICT ("day", "metric") DO UPDATE SET "value" = EXCLUDED."value"`;
      }
    },
    { timeout: 60_000 },
  );
  return { rows: rows.length, from, to };
}

export async function clearScenario(scenario: SyntheticScenario | "all"): Promise<{ deleted: number }> {
  assertSyntheticAllowed();
  assertDatabaseEnvironment(process.env);
  let deleted = 0;
  for (const s of scenario === "all" ? SYNTHETIC_SCENARIOS : [scenario]) {
    const { from, to } = windowOf(s);
    deleted += await prisma.$executeRaw`DELETE FROM "MetricDaily" WHERE "day" >= ${from}::date AND "day" <= ${to}::date`;
  }
  return { deleted };
}

export async function loadAppliedScenarios(): Promise<Record<SyntheticScenario, number>> {
  const out = {} as Record<SyntheticScenario, number>;
  for (const s of SYNTHETIC_SCENARIOS) {
    const { from, to } = windowOf(s);
    const [row] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM "MetricDaily" WHERE "day" >= ${from}::date AND "day" <= ${to}::date`;
    out[s] = Number(row?.n ?? 0);
  }
  return out;
}
