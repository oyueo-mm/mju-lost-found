#!/usr/bin/env node
// Loads every Preview 가상 통계 scenario into the throw-away local test database and renders the 운영 통계 data
// through the same loaders the page uses, to prove that no scenario breaks a report and that apply / clear are
// repeatable and stay inside the scenario windows.
//
//   node scripts/db/local-test-db.mjs run --reset -- node scripts/preview/synthetic-check.mjs
//
// Local database only: the launcher's DATABASE_URL is local, and src/lib/metrics/synthetic/apply.ts refuses anything else.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
createRequire(join(ROOT, "package.json"));
const jiti = createJiti(join(ROOT, "scripts/preview/"), { alias: { "@": join(ROOT, "src") }, interopDefault: true });
const { applyScenario, clearScenario, loadAppliedScenarios } = await jiti.import(join(ROOT, "src/lib/metrics/synthetic/apply.ts"));
const { SYNTHETIC_SCENARIOS, windowOf } = await jiti.import(join(ROOT, "src/lib/metrics/synthetic/windows.ts"));
const { loadOpsDashboard } = await jiti.import(join(ROOT, "src/lib/metrics/opsDashboard.ts"));
const { findSpike } = await jiti.import(join(ROOT, "src/lib/metrics/dashboardMeasure.ts"));
const { prisma } = await jiti.import(join(ROOT, "src/lib/db/prisma.ts"));

let failed = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failed++;
};
const addDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

try {
  // a real-looking counter outside every window must survive apply and clear untouched
  await prisma.$executeRaw`INSERT INTO "MetricDaily" ("day", "metric", "value") VALUES ('2026-12-01', 'audience_v3.visit.session.anon', 7) ON CONFLICT ("day", "metric") DO UPDATE SET "value" = 7`;
  for (const s of SYNTHETIC_SCENARIOS) {
    const w = windowOf(s);
    const r = await applyScenario(s);
    const again = await applyScenario(s);
    check(`${s}: apply is repeatable`, r.rows === again.rows);
    const counted = (await loadAppliedScenarios())[s];
    check(`${s}: rows stored`, counted === r.rows, `${counted}`);
    const range = { from: w.from, until: addDay(w.to, 1), unit: w.days.length > 120 ? "month" : w.days.length > 45 ? "week" : "day" };
    let dash;
    try {
      dash = await loadOpsDashboard(range, w.to);
      check(`${s}: 운영 대시보드 loads`, !!dash);
      // the 급증 insight: found in the spike scenario, never in the calm ones (day-by-day view)
      const v = dash.report.visit;
      const sessions = v.sessionAnon.map((a, i) => (a === null || v.sessionMember[i] === null ? null : a + v.sessionMember[i]));
      const spike = findSpike(sessions);
      if (s === "spike") check("spike: 급증 found", spike !== null, spike ? `${spike.ratio.toFixed(1)}x` : `none; series ${JSON.stringify(sessions)}`);
      if (s === "normal" || s === "low_sample") check(`${s}: no 급증`, spike === null);
    } catch (e) {
      check(`${s}: 운영 대시보드 loads`, false, String(e?.message ?? e).slice(0, 160));
    }
  }
  const { coverageOf } = await jiti.import(join(ROOT, "src/lib/metrics/report.ts"));
  const nw = windowOf("normal");
  check("window counts as measured, a real-era gap before collection does not", coverageOf("visit", nw.from, addDay(nw.to, 1)) === "full" && coverageOf("visit", "2026-09-01", "2026-09-10") === "none");
  const [{ n }] = await prisma.$queryRaw`SELECT value::int AS n FROM "MetricDaily" WHERE "day" = '2026-12-01' AND "metric" = 'audience_v3.visit.session.anon'`;
  check("real counter untouched by apply", n === 7);
  const cleared = await clearScenario("all");
  check("clear removes only the scenario windows", cleared.deleted > 0 && (await loadAppliedScenarios()).normal === 0);
  const [{ m }] = await prisma.$queryRaw`SELECT value::int AS m FROM "MetricDaily" WHERE "day" = '2026-12-01' AND "metric" = 'audience_v3.visit.session.anon'`;
  check("real counter untouched by clear", m === 7);
} finally {
  await prisma.$disconnect?.();
}
process.exit(failed ? 1 : 0);
