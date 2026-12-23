// E-2 주간 습득물 요약 글: 관리자(홍보 권한)가 에브리타임 등에 주 1회 붙여 넣을
// 짧은 글. 최근 7일(오늘 포함, KST)에 새로 올라온 공개 습득물 중 아직 보관 중인
// 것을 캠퍼스·분류별 건수로만 요약하고 습득물 게시판 링크를 붙인다.
//
// 제목·설명·장소 같은 자유 입력은 넣지 않는다(이름이 들어간 제목이 흔하다).
// 분류는 정해진 목록의 라벨만, 목록 밖 값은 "기타"로 센다.
import { prisma } from "@/lib/db/prisma";
import { ko } from "@/lib/i18n/messages/ko";
import { categoryLabelKey, postCategoryLabelKeys } from "@/lib/i18n/labels";
import { addDays } from "@/lib/metrics/daySelection";
import { kstDay } from "@/lib/metrics/record";
import { buildUtmLink } from "@/lib/metrics/utmLink";
import { CAMPUSES } from "./schema";
import { PUBLIC_POST_WHERE } from "./service";

export const WEEKLY_DIGEST_DAYS = 7;
// 고정 UTM: 유입 집계(utm.everytime)에 그대로 잡히고 campaign으로 주간 요약을 구분한다.
export const WEEKLY_DIGEST_UTM = { path: "/found", source: "everytime", medium: "weekly", campaign: "weekly_found" } as const;

export type WeeklyFoundRow = { campus: string; category: string; categoryCode: string | null; subcategory: string | null };
export type WeeklyFoundDigest = {
  from: string; // KST day, inclusive
  to: string; // KST day, inclusive (today)
  total: number;
  campuses: { campus: string; total: number; categories: { label: string; n: number }[] }[];
};

function categoryOf(row: WeeklyFoundRow): string {
  const { categoryKey } = postCategoryLabelKeys(row);
  if (categoryKey) return ko[categoryKey];
  const legacy = categoryLabelKey(row.category);
  return legacy ? ko[legacy] : ko["taxonomy.category.etc"];
}

export function weeklyFoundDigestOf(rows: WeeklyFoundRow[], from: string, to: string): WeeklyFoundDigest {
  const byCampus = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const campus = (CAMPUSES as readonly string[]).includes(row.campus) ? row.campus : "기타";
    const counts = byCampus.get(campus) ?? new Map<string, number>();
    byCampus.set(campus, counts);
    const label = categoryOf(row);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const order = [...CAMPUSES, "기타"];
  const campuses = [...byCampus]
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([campus, counts]) => {
      const categories = [...counts]
        .map(([label, n]) => ({ label, n }))
        .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
      return { campus, total: categories.reduce((s, c) => s + c.n, 0), categories };
    });
  return { from, to, total: rows.length, campuses };
}

const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

export function weeklyFoundDigestLink(): string {
  const built = buildUtmLink(WEEKLY_DIGEST_UTM);
  if (!built.ok) throw new Error(`invalid weekly digest link: ${built.invalid.join(",")}`);
  return built.link;
}

export function weeklyFoundDigestText(digest: WeeklyFoundDigest, link: string = weeklyFoundDigestLink()): string {
  // "보관 중인": only KEEPING posts are counted (already returned ones are left out).
  const head = `[명지대학교 분실물 센터] 이번 주 새로 올라와 보관 중인 습득물 ${digest.total}건 (${md(digest.from)}~${md(digest.to)})`;
  if (!digest.total) return [head, "이번 주에는 새로 올라와 보관 중인 습득물이 없어요. 지난 습득물도 게시판에서 찾아볼 수 있어요.", link].join("\n");
  const lines = digest.campuses.map((c) => `${c.campus} ${c.total}건: ${c.categories.map((x) => `${x.label} ${x.n}`).join(", ")}`);
  return [head, ...lines, "잃어버린 물건이 있다면 습득물 게시판에서 확인해 보세요.", link].join("\n");
}

export async function loadWeeklyFoundDigest(now: Date = new Date()): Promise<WeeklyFoundDigest> {
  const to = kstDay(now);
  const from = addDays(to, 1 - WEEKLY_DIGEST_DAYS);
  const rows = await prisma.foundPost.findMany({
    where: { ...PUBLIC_POST_WHERE, status: "KEEPING", createdAt: { gte: new Date(`${from}T00:00:00+09:00`) } },
    select: { campus: true, category: true, categoryCode: true, subcategory: true },
  });
  return weeklyFoundDigestOf(rows, from, to);
}
