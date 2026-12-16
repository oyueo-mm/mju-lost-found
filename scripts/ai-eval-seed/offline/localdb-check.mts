// M-6 SQL 확인: 추천 순위가 실제 Postgres(pgvector) 쿼리에서 캠퍼스·분실/습득
// 날짜를 읽어 근접도 순서를 적용하는지, 로컬 임시 DB(scripts/db/local-test-db.mjs)
// 에서만 확인한다. 원격 DB 에는 쓰지 않는다(run token 확인).
// .mts(ESM): scripts/db/pgConfig.mjs 가 최상위 await 를 써서 CommonJS 로는 못 불러온다.
// Run with:
//   node scripts/db/local-test-db.mjs run --reset -- npx tsx scripts/ai-eval-seed/offline/localdb-check.mts
import assert from "node:assert/strict";

import pg from "pg";

import { assertDatabaseEnvironment } from "@/lib/db/accessPolicy.mjs";
import { CURRENT_IDENTITY_CONSENT_VERSION, CURRENT_PRIVACY_VERSION, CURRENT_TERMS_VERSION } from "@/lib/auth/terms";
import { findCandidateCosines } from "@/lib/ai/vectorSearch";
import { computeRecommendationRanking } from "@/lib/recommendation/service";
import { prisma } from "@/lib/db/prisma";
import { assertLocalTestDatabase } from "../../db/local-test-db.mjs";
import { pgConfig } from "../../db/pgConfig.mjs";

// 768차원 단위 벡터: 첫 성분이 기준 벡터(e0)와의 cosine.
function vector(cos: number, axis: number): string {
  const v = new Array(768).fill(0);
  v[0] = cos;
  v[axis] = Math.sqrt(1 - cos * cos);
  return `[${v.join(",")}]`;
}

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
       VALUES ('m6-check@e2e.example.invalid', 'M6 check', 'm6-check', now(), $1, now(), $2, $3, now()) RETURNING id`,
      [CURRENT_PRIVACY_VERSION, CURRENT_TERMS_VERSION, CURRENT_IDENTITY_CONSENT_VERSION],
    );
    const lost = await one(
      `INSERT INTO "LostPost" (user_id, title, description, category, campus, lost_date, embedding, updated_at)
       VALUES ($1, '검은 지갑', 'm6', '지갑', '인문캠퍼스', '2026-12-10', $2::vector, now()) RETURNING id`,
      [user.id, vector(1, 767)],
    );
    // 텍스트는 조금 더 가깝지만 다른 캠퍼스. 날짜는 found_at(UTC 12-09 16:00 = KST 12-10 01:00)으로만 안다.
    const far = await one(
      `INSERT INTO "FoundPost" (user_id, title, description, category, campus, found_at, embedding, updated_at)
       VALUES ($1, '지갑 습득 A', 'm6', '지갑', '자연캠퍼스', '2026-12-09T16:00:00Z', $2::vector, now()) RETURNING id`,
      [user.id, vector(0.72, 1)],
    );
    const near = await one(
      `INSERT INTO "FoundPost" (user_id, title, description, category, campus, found_date, embedding, updated_at)
       VALUES ($1, '지갑 습득 B', 'm6', '지갑', '인문캠퍼스', '2026-12-11', $2::vector, now()) RETURNING id`,
      [user.id, vector(0.7, 2)],
    );
    // PGlite 는 연결 수가 적다: 앱(prisma)이 쓰기 전에 픽스처 연결을 닫는다.
    await db.end();
    closed = true;

    const rows = await findCandidateCosines("lost", lost.id, [far.id, near.id]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    assert.equal(byId.get(far.id)?.campus, "자연캠퍼스");
    assert.equal(byId.get(far.id)?.eventDate, "2026-12-10", "found_at must be read as its KST date");
    assert.equal(byId.get(near.id)?.eventDate, "2026-12-11");
    assert.equal(rows[0].sourceCampus, "인문캠퍼스");
    assert.equal(rows[0].sourceEventDate, "2026-12-10");
    assert.ok(Math.abs(Number(byId.get(far.id)?.text) - 0.72) < 1e-4, `text cosine ${String(byId.get(far.id)?.text)}`);

    const ranking = await computeRecommendationRanking("lost", lost.id);
    assert.deepEqual(
      ranking.map((r) => r.id),
      [near.id, far.id],
      "same-campus candidate should be ordered first",
    );
    const reverse = await computeRecommendationRanking("found", near.id);
    assert.deepEqual(reverse.map((r) => r.id), [lost.id]);
    const reverseRows = await findCandidateCosines("found", near.id, [lost.id]);
    assert.equal(reverseRows[0].sourceEventDate, "2026-12-11");
    assert.equal(reverseRows[0].eventDate, "2026-12-10");
    console.log("M-6 local DB check: ok", JSON.stringify(ranking));
  } finally {
    if (!closed) await db.end();
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
