// R-4 SQL 확인: /items 장기 보관 목록의 보관 시작 시각(접수 확인 → 없으면 등록일)과
// KST 자정 기준 경계가 실제 Postgres에서 맞는지, 로컬 임시 DB(scripts/db/local-test-db.mjs)
// 에서만 확인한다. 원격 DB에는 쓰지 않는다(run token 확인).
// Run with:
//   node scripts/db/local-test-db.mjs run --reset -- npx tsx scripts/items/longterm-localdb-check.mts
import assert from "node:assert/strict";

import pg from "pg";

import { assertDatabaseEnvironment } from "@/lib/db/accessPolicy.mjs";
import { CURRENT_IDENTITY_CONSENT_VERSION, CURRENT_PRIVACY_VERSION, CURRENT_TERMS_VERSION } from "@/lib/auth/terms";
import { prisma } from "@/lib/db/prisma";
import { CUSTODY_STARTED_SQL, longTermCustodySql } from "@/lib/posts/longTermCustodySql";
import { assertLocalTestDatabase } from "../db/local-test-db.mjs";
import { pgConfig } from "../db/pgConfig.mjs";

// 2026-12-16 14:00 KST. 14일 기준 경계 = 2026-12-03 00:00 KST(= 2026-12-02T15:00Z).
const NOW = new Date("2026-12-16T05:00:00Z");

async function main() {
  if (assertDatabaseEnvironment(process.env) !== "local") throw new Error("local test database only");
  const db = new pg.Client(pgConfig(process.env.DATABASE_URL));
  await db.connect();
  await assertLocalTestDatabase(db);
  let closed = false;
  try {
    const one = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0];
    const user = await one(
      `INSERT INTO "User" (email, name, nickname, privacy_consent_at, privacy_consent_version, terms_accepted_at, terms_version, identity_consent_version, updated_at)
       VALUES ('r4-check@e2e.example.invalid', 'R4 check', 'r4-check', now(), $1, now(), $2, $3, now()) RETURNING id`,
      [CURRENT_PRIVACY_VERSION, CURRENT_TERMS_VERSION, CURRENT_IDENTITY_CONSENT_VERSION],
    );
    const org = await one(
      `INSERT INTO "Organization" (name, organization_type, management_campus, updated_at) VALUES ('R4 점검 기관', '행정팀', '인문캠퍼스', now()) RETURNING id`,
      [],
    );
    const post = async (title: string, createdAt: string, custody: unknown) =>
      (await one(
        `INSERT INTO "FoundPost" (user_id, title, description, category, campus, custody, custody_organization_id, created_at, updated_at)
         VALUES ($1, $2, 'r4', '지갑', '인문캠퍼스', $3::jsonb, $4, $5::timestamp, now()) RETURNING id`,
        [user.id, title, JSON.stringify(custody), org.id, createdAt],
      )).id as number;
    // 접수 확인 2026-12-02 23:59 KST -> 14일째(경계 안쪽).
    const confirmedOld = await post("old-confirmed", "2026-11-20 00:00:00", { state: "REPORTED", place: "학생지원팀", confirmedAt: "2026-12-02T14:59:00.000Z" });
    // 접수 확인 2026-12-03 00:00 KST -> 13일째(목록 밖). 등록일은 오래됐지만 접수일이 기준이다.
    const confirmedNew = await post("new-confirmed", "2026-11-01 00:00:00", { state: "REPORTED", place: "학생지원팀", confirmedAt: "2026-12-02T15:00:00.000Z" });
    // 접수 기록 없음 -> 등록일(UTC timestamp) 2026-12-02 14:00Z = 2026-12-02 23:00 KST -> 14일째.
    const legacy = await post("legacy-created", "2026-12-02 14:00:00", { state: "REPORTED", place: "" });
    // 형식이 다른 confirmedAt -> 등록일 사용(최근이라 목록 밖), 캐스트 오류 없음.
    const malformed = await post("malformed", "2026-12-15 00:00:00", { state: "REPORTED", place: "", confirmedAt: "어제" });

    await db.end();
    closed = true;

    // 세션 시간대가 달라도 결과가 같아야 한다.
    for (const tz of ["UTC", "Asia/Seoul", "America/Los_Angeles"]) {
      const rows = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${tz}'`);
        return tx.$queryRaw<{ id: number }[]>`SELECT p.id FROM "FoundPost" p WHERE p.custody_organization_id = ${org.id} AND ${longTermCustodySql(14, NOW)} ORDER BY ${CUSTODY_STARTED_SQL} ASC, p.id`;
      });
      // 보관 시작이 이른 순: legacy(12-02 14:00Z) -> confirmedOld(12-02 14:59Z).
      assert.deepEqual(rows.map((r) => r.id), [legacy, confirmedOld], `14-day list under TimeZone=${tz}`);
    }
    const seven = await prisma.$queryRaw<{ id: number }[]>`SELECT p.id FROM "FoundPost" p WHERE p.custody_organization_id = ${org.id} AND ${longTermCustodySql(7, NOW)} ORDER BY ${CUSTODY_STARTED_SQL} ASC, p.id`;
    assert.deepEqual(seven.map((r) => r.id), [legacy, confirmedOld, confirmedNew], "7-day list");
    const all = await prisma.$queryRaw<{ id: number }[]>`SELECT p.id FROM "FoundPost" p WHERE p.custody_organization_id = ${org.id} ORDER BY ${CUSTODY_STARTED_SQL} ASC, p.id`;
    assert.equal(all.length, 4);
    assert.equal(all.at(-1)?.id, malformed);
    console.log("R-4 local DB check: ok", JSON.stringify({ fourteen: [legacy, confirmedOld], seven: seven.map((r) => r.id) }));
  } finally {
    if (!closed) await db.end();
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
