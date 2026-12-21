import { assertDatabaseEnvironment } from "@/lib/db/accessPolicy.mjs";
import { prisma } from "@/lib/db/prisma";

import { assertSyntheticAllowed } from "./guard";
import { LEGACY_RANGE } from "./windows";

// One-off cleanup of what the first version of Preview 가상 통계 (PR #143) wrote
// into MetricDaily. Only counters dated inside LEGACY_RANGE (2024-2025: before
// the service existed) are touched, only on a Preview / local test database,
// and only these two functions write anything. Current 가상 통계 never writes.

export async function countLegacySynthetic(): Promise<number> {
  if (!isAllowed()) return 0;
  const [row] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM "MetricDaily" WHERE "day" >= ${LEGACY_RANGE.from}::date AND "day" <= ${LEGACY_RANGE.to}::date`;
  return Number(row?.n ?? 0);
}

export async function clearLegacySynthetic(): Promise<number> {
  assertSyntheticAllowed();
  assertDatabaseEnvironment(process.env);
  return prisma.$executeRaw`DELETE FROM "MetricDaily" WHERE "day" >= ${LEGACY_RANGE.from}::date AND "day" <= ${LEGACY_RANGE.to}::date`;
}

function isAllowed() {
  try {
    assertSyntheticAllowed();
    return true;
  } catch {
    return false;
  }
}
