#!/usr/bin/env node
// Proves the one-off cleanup of PR #143's leftovers on the throw-away local test database: counters dated in
// 2024-2025 (what the first version of Preview 가상 통계 wrote) are found and removed, and every other counter -- including
// the ones just outside that range -- is left alone. 가상 통계 itself writes nothing (its tests mock the database
// so any use fails).
//
//   node scripts/db/local-test-db.mjs run --reset -- node scripts/preview/synthetic-check.mjs
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const jiti = createJiti(join(ROOT, "scripts/preview/"), { alias: { "@": join(ROOT, "src") }, interopDefault: true });
const { clearLegacySynthetic, countLegacySynthetic } = await jiti.import(join(ROOT, "src/lib/metrics/synthetic/legacy.ts"));
const { prisma } = await jiti.import(join(ROOT, "src/lib/db/prisma.ts"));

let failed = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failed++;
};
const put = (day, metric, value) =>
  prisma.$executeRaw`INSERT INTO "MetricDaily" ("day", "metric", "value") VALUES (${day}::date, ${metric}, ${value}) ON CONFLICT ("day", "metric") DO UPDATE SET "value" = ${value}`;
const read = async (day) => (await prisma.$queryRaw`SELECT count(*)::int AS n FROM "MetricDaily" WHERE "day" = ${day}::date`)[0].n;

try {
  // leftovers of the first version (edges of the range and the middle) and real-era counters around them
  const legacy = ["2024-01-01", "2024-03-01", "2025-06-16", "2025-12-31"];
  const real = ["2023-12-31", "2026-01-01", "2026-10-14", "2026-10-15", "2026-12-01"];
  for (const d of [...legacy, ...real]) await put(d, "audience_v3.visit.session.anon", 7);
  const found = await countLegacySynthetic();
  check("leftovers are found", found === legacy.length, `${found}`);
  const deleted = await clearLegacySynthetic();
  check("cleanup removes exactly the leftovers", deleted === legacy.length, `${deleted}`);
  for (const d of legacy) check(`${d} removed`, (await read(d)) === 0);
  for (const d of real) check(`${d} kept`, (await read(d)) === 1);
  check("nothing left to clean", (await countLegacySynthetic()) === 0);
} finally {
  await prisma.$disconnect?.();
}
process.exit(failed ? 1 : 0);
