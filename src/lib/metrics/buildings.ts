import { prisma } from "@/lib/db/prisma";
import { Prisma } from "@/generated/prisma/client";
import { matchBuilding } from "@/lib/posts/buildings";
import { CAMPUS_LOCATIONS } from "@/lib/posts/campusLocations";
import { CAMPUSES } from "@/lib/posts/schema";
import { CATEGORY_BASES, CATEGORY_SCOPES, type CategoryBasis, type CategoryScope } from "./categories";
import { tableAudienceSql } from "./legacyAudience";

// 운영 통계 > 카테고리별 현황 아래 "건물별 현황"(N-3): 분실·습득 글을 캠퍼스별
// 건물로 나눈다. 장소는 자유 글자라 lib/posts/buildings.ts 가 공식 장소 목록의
// 건물로 읽고, 못 읽은 글은 "직접 입력한 장소", 장소가 없는 글은 "장소 모름"에
// 센다. 장소 원문은 화면에 내보내지 않는다(건물 이름과 건수만). 집계 범위(cs)·
// 기준(cb)은 카테고리별 현황의 스위치를 그대로 따른다(같은 작성 당시 역할 분류).

export const OTHER_PLACE = "직접 입력한 장소";
export const UNKNOWN_PLACE = "장소 모름";

export type BuildingRow = { building: string; lost: number; found: number; total: number };
export type BuildingCampus = { campus: string; lost: number; found: number; rows: BuildingRow[] };
export type BuildingReport = Record<CategoryBasis, Record<CategoryScope, BuildingCampus[]>>;

// 같은 (게시판, 캠퍼스, 장소 글자, 작성 당시 역할, 기간 안 여부) 묶음의 건수.
export type BuildingCount = {
  type: "lost" | "found";
  campus: string;
  location: string | null;
  audience: "member" | "internal" | "unclassified";
  inPeriod: boolean;
  n: number;
};

function campusRows(campus: string, counts: BuildingCount[]): BuildingCampus {
  const byBuilding = new Map<string, BuildingRow>();
  for (const c of counts) {
    const name = c.location && c.location.trim() ? matchBuilding(campus, c.location) ?? OTHER_PLACE : UNKNOWN_PLACE;
    let r = byBuilding.get(name);
    if (!r) byBuilding.set(name, (r = { building: name, lost: 0, found: 0, total: 0 }));
    r[c.type] += c.n;
    r.total += c.n;
  }
  const order: string[] = [...(CAMPUS_LOCATIONS[campus as (typeof CAMPUSES)[number]] ?? [])];
  const tail = (r: BuildingRow) => (r.building === OTHER_PLACE ? 1 : r.building === UNKNOWN_PLACE ? 2 : 0);
  // 많은 순, 같으면 캠퍼스 목록 순서. 직접 입력·모름은 항상 맨 뒤.
  const rows = [...byBuilding.values()].filter((r) => r.total > 0).sort((a, b) => tail(a) - tail(b) || b.total - a.total || order.indexOf(a.building) - order.indexOf(b.building));
  const sum = (type: "lost" | "found") => counts.filter((c) => c.type === type).reduce((a, c) => a + c.n, 0);
  return { campus, lost: sum("lost"), found: sum("found"), rows };
}

export function buildingReport(counts: BuildingCount[]): BuildingReport {
  const view = (basis: CategoryBasis, scope: CategoryScope) => {
    const picked = counts.filter((c) => (basis === "cumulative" || c.inPeriod) && (scope === "all" || c.audience === scope));
    const extra = [...new Set(picked.map((c) => c.campus))].filter((c) => !(CAMPUSES as readonly string[]).includes(c));
    return [...CAMPUSES, ...extra].map((campus) => campusRows(campus, picked.filter((c) => c.campus === campus)));
  };
  return Object.fromEntries(
    CATEGORY_BASES.map((basis) => [basis, Object.fromEntries(CATEGORY_SCOPES.map((scope) => [scope, view(basis, scope)]))]),
  ) as BuildingReport;
}

const kst = Prisma.raw(`(("created_at" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Seoul')`);

// 모든 글을 (캠퍼스, 장소 글자, 역할, 기간)으로 묶어 센다. 묶음 수는 서로 다른
// 장소 글자 수 정도라 작다. 실패는 0 으로 보이지 않고 던진다.
export async function loadBuildingCounts(from: string, until: string): Promise<BuildingReport> {
  const rows = await prisma.$queryRaw<{ type: "lost" | "found"; campus: string; location: string | null; audience: string | null; in_period: boolean; n: bigint | number }[]>`
    SELECT 'lost' AS type, "campus", "location", ${tableAudienceSql("LostPost")} AS audience,
        (${kst} >= ${from}::date AND ${kst} < ${until}::date) AS in_period, count(*) AS n
      FROM "LostPost" GROUP BY 2, 3, 4, 5
    UNION ALL
    SELECT 'found', "campus", "location", ${tableAudienceSql("FoundPost")},
        (${kst} >= ${from}::date AND ${kst} < ${until}::date), count(*)
      FROM "FoundPost" GROUP BY 2, 3, 4, 5`;
  return buildingReport(
    rows.map((r) => ({
      type: r.type,
      campus: r.campus,
      location: r.location,
      audience: r.audience === "member" || r.audience === "internal" ? r.audience : "unclassified",
      inPeriod: r.in_period === true,
      n: Number(r.n),
    })),
  );
}
