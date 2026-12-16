// C-5 SQL 확인: 관리자 저장 용량 추이(loadCapacity)가 실제 Postgres에서 최신 기록과
// 30일 안의 가장 오래된 기록을 고르는지, 로컬 임시 DB(scripts/db/local-test-db.mjs)에서만
// 확인한다. 원격 DB에는 쓰지 않는다(run token 확인).
// Run with:
//   node scripts/db/local-test-db.mjs run --reset -- npx tsx scripts/metrics/capacity-localdb-check.mts
import assert from "node:assert/strict";

import pg from "pg";

import { assertDatabaseEnvironment } from "@/lib/db/accessPolicy.mjs";
import { prisma } from "@/lib/db/prisma";
import { loadCapacity } from "@/lib/metrics/dashboard";
import { assertLocalTestDatabase } from "../db/local-test-db.mjs";
import { pgConfig } from "../db/pgConfig.mjs";

async function main() {
  if (assertDatabaseEnvironment(process.env) !== "local") throw new Error("local test database only");
  const db = new pg.Client(pgConfig(process.env.DATABASE_URL));
  await db.connect();
  await assertLocalTestDatabase(db);
  try {
    assert.equal(await loadCapacity(), null, "no snapshot yet → null");
    // 40 days of snapshots: the base must be the oldest one within 30 days of the newest.
    for (let i = 0; i < 40; i++) {
      const day = new Date(Date.UTC(2026, 10, 6 + i)).toISOString().slice(0, 10); // 2026-11-06 … 2026-12-15
      await db.query(
        `INSERT INTO "MetricDaily" ("day", "metric", "value") VALUES ($1::date, 'capacity.db_mb', $2), ($1::date, 'capacity.storage_mb', $3)`,
        [day, 50 + i, 200],
      );
    }
    await db.end();
    const cap = await loadCapacity();
    assert.ok(cap);
    assert.deepEqual({ day: cap.day, dbMb: cap.dbMb, storageMb: cap.storageMb }, { day: "2026-12-15", dbMb: 89, storageMb: 200 });
    assert.deepEqual(cap.trendBase, { day: "2026-11-15", dbMb: 59, storageMb: 200 });
    console.log(`PASS latest ${cap.day} db=${cap.dbMb} storage=${cap.storageMb}; base ${cap.trendBase?.day} db=${cap.trendBase?.dbMb}`);
  } finally {
    await db.end().catch(() => {});
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
