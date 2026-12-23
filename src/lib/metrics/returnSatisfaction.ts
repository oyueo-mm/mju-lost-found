import { prisma } from "@/lib/db/prisma";
import { isReturnRating, RETURN_RATINGS, type ReturnRating } from "@/lib/posts/returnFeedbackCodes";
import { activityActor } from "./record";

// 단계 5 N-7 반환 만족도 분석 (소유자 결정 2026-12-17).
//
// 만족도는 반환 기록과 연결해 둔다(별도 동의를 받은 것만 저장됨, lib/posts/
// returnFeedback.ts). 여기서는 그 연결로 반환 소요 시간·물품 분류·반환 방식·추천
// 이용·이후 재방문과 만족도의 관계를 *합계로만* 낸다.
//  - 출력에는 사용자·게시글·반환·채팅방 식별자가 없다. 재방문은 기존 가명 표식
//    (ActivityDay.actor = 계정 번호의 HMAC, metrics/record.ts)으로만 확인한다.
//    가명처리일 뿐 익명은 아니다: 키(AUTH_SECRET)를 가진 운영자는 되돌릴 수 있다.
//  - 응답이 MIN_ROW건 미만인 칸은 숫자를 보이지 않고, 같은 표의 합계 차이로 풀리지
//    않게 2차로도 가린다(suppressedBuckets, R-2 반환 경로와 같은 기준 5건).
//    두 표 사이 차감(예: "등록 당일" − "휴대폰", 여러 칸의 합끼리도)은 crossTableLeak
//    감사가 막는다(두 표 겹침 칸이 0 또는 5건 이상이 아니면 뒤쪽 표를 통째로 가림). 세 표 이상의 조합까지는 보장하지 않으므로
//    열람을 stats.operations로 제한하고 처리방침도 그 범위만 약속한다.
//  - 화면은 관리자 운영 통계 권한(stats.operations)으로만 연다.

export const SATISFACTION_MIN_ROW = 5;
export const REVISIT_DAYS = 30;

export type Side = "owner" | "finder";
export type DurationBucket = "same_day" | "d1_3" | "d4_7" | "d8_plus";
export type RouteBucket = "institution" | "person";
export type RevisitBucket = "yes" | "no" | "pending";

// One consented rating with the facts it is linked to (no identifiers).
export type SatisfactionPoint = {
  side: Side;
  rating: ReturnRating;
  duration: DurationBucket;
  category: string;
  route: RouteBucket;
  viaRecommendation: boolean;
  revisit: RevisitBucket;
};

// n and counts are both null for a hidden cell (see suppressedBuckets).
// bucket is null only for the folded row of hidden categories: category is free
// text, so no string is safe as that marker.
export type SatisfactionRow = { bucket: string | null; n: number | null; counts: Record<ReturnRating, number> | null };
export type SatisfactionReport = {
  total: number;
  bySide: SatisfactionRow[];
  byDuration: SatisfactionRow[];
  byCategory: SatisfactionRow[];
  byRoute: SatisfactionRow[];
  byRecommendation: SatisfactionRow[];
  byRevisit: SatisfactionRow[];
};

const DAY_MS = 86_400_000;
export function durationBucket(postCreatedAt: Date, returnedAt: Date): DurationBucket {
  const days = (returnedAt.getTime() - postCreatedAt.getTime()) / DAY_MS;
  if (days < 1) return "same_day";
  if (days < 4) return "d1_3";
  if (days < 8) return "d4_7";
  return "d8_plus";
}

// Which buckets of one dimension to hide. Every dimension covers the same
// answers, so a fully shown dimension gives the overall distribution, and
// "overall - shown cells of this dimension" gives the distribution of its
// hidden cells taken together. Hiding only the small cells would let that
// difference rebuild a small group exactly (e.g. the 3 finders). So:
//  1) primary: hide every cell under MIN_ROW;
//  2) secondary: while the hidden cells hold 1..MIN_ROW-1 answers in total,
//     also hide the smallest shown cell -- the difference then covers at
//     least MIN_ROW answers, never fewer.
// Hidden cells show no n either (n + the difference would pin them down).
export function suppressedBuckets(sizes: ReadonlyMap<string, number>): Set<string> {
  const hidden = new Set([...sizes].filter(([, n]) => n < SATISFACTION_MIN_ROW).map(([b]) => b));
  const hiddenTotal = () => [...hidden].reduce((s, b) => s + sizes.get(b)!, 0);
  while (hiddenTotal() > 0 && hiddenTotal() < SATISFACTION_MIN_ROW) {
    const shown = [...sizes].filter(([b]) => !hidden.has(b)).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
    if (!shown.length) break;
    hidden.add(shown[0][0]);
  }
  return hidden;
}

// The report's tables, in display order. When the cross-table audit has to
// hide a whole table, it hides the later one of the pair.
const TABLES = [
  { name: "bySide", key: (p: SatisfactionPoint) => p.side, order: ["owner", "finder"] },
  { name: "byDuration", key: (p: SatisfactionPoint) => p.duration, order: ["same_day", "d1_3", "d4_7", "d8_plus"] },
  { name: "byCategory", key: (p: SatisfactionPoint) => p.category, order: undefined },
  { name: "byRoute", key: (p: SatisfactionPoint) => p.route, order: ["institution", "person"] },
  { name: "byRecommendation", key: (p: SatisfactionPoint) => (p.viaRecommendation ? "yes" : "no"), order: ["yes", "no"] },
  { name: "byRevisit", key: (p: SatisfactionPoint) => p.revisit, order: ["yes", "no", "pending"] },
] as const;
type TableName = (typeof TABLES)[number]["name"];

// One table's cells as sets of answer indexes, with its suppression.
export type AuditTable = { groups: Map<string, Set<number>>; hidden: Set<string>; whole: boolean };

// The groups whose rating distribution a reader can work out from one table:
// each shown cell, and the hidden cells taken together (= overall - shown).
// A wholly hidden table gives only "everything", which tells nothing new.
export function knownGroups(t: AuditTable, total: number): Set<number>[] {
  if (t.whole) return [new Set(Array.from({ length: total }, (_, i) => i))];
  const shown = [...t.groups].filter(([b]) => !t.hidden.has(b)).map(([, g]) => g);
  const rest = new Set([...t.groups].filter(([b]) => t.hidden.has(b)).flatMap(([, g]) => [...g]));
  return rest.size ? [...shown, rest] : shown;
}

// Cross-table differencing (reviews of 5c6e306 and 601dd20): from two tables a
// reader can subtract unions of one table's known groups from unions of the
// other's -- "등록 당일" 12 - "휴대폰" 10, or ("등록 당일" + "1~3일") - "휴대폰".
// Every group a reader can work out from tables A and B alone is a union of
// the overlaps g∩h (g a known group of A, h one of B). So if each overlap is
// empty or holds at least MIN_ROW answers, no such group can hold 1..MIN_ROW-1
// -- a guarantee for any pair, whatever cells are combined. Three or more
// tables together are not covered (documented; access is stats.operations).
// Returns the first pair with a small overlap, or null.
export function crossTableLeak(tables: AuditTable[], total: number): [number, number] | null {
  // Under MIN_ROW answers every cell of every table is already hidden.
  if (total < SATISFACTION_MIN_ROW) return null;
  for (let a = 0; a < tables.length; a++) {
    for (let b = a + 1; b < tables.length; b++) {
      const inner = knownGroups(tables[b], total);
      for (const g of knownGroups(tables[a], total)) {
        for (const h of inner) {
          let overlap = 0;
          for (const x of h) if (g.has(x)) overlap++;
          if (overlap > 0 && overlap < SATISFACTION_MIN_ROW) return [a, b];
        }
      }
    }
  }
  return null;
}

// The free-form table (물품 분류) folds its hidden cells into this one row:
// listing a hidden category by name would still say that such a return
// exists. Fixed-bucket tables keep their rows (their names are not data).
function rowsOf(points: SatisfactionPoint[], t: AuditTable, order: readonly string[] | undefined): SatisfactionRow[] {
  const isHidden = (b: string) => t.whole || t.hidden.has(b);
  const size = (b: string) => t.groups.get(b)!.size;
  const buckets = order
    ? order.filter((b) => t.groups.has(b))
    : [
        ...[...t.groups.keys()].filter((b) => !isHidden(b)).sort((a, b) => size(b) - size(a) || a.localeCompare(b)),
        ...([...t.groups.keys()].some(isHidden) ? [null] : []),
      ];
  return buckets.map((bucket) => {
    if (bucket === null || isHidden(bucket)) return { bucket, n: null, counts: null };
    const g = [...t.groups.get(bucket)!].map((i) => points[i]);
    const counts = Object.fromEntries(RETURN_RATINGS.map((r) => [r, g.filter((p) => p.rating === r).length])) as Record<ReturnRating, number>;
    return { bucket, n: g.length, counts };
  });
}

export function satisfactionReportOf(points: SatisfactionPoint[]): SatisfactionReport {
  const tables: AuditTable[] = TABLES.map(({ key }) => {
    const groups = new Map<string, Set<number>>();
    points.forEach((p, i) => groups.set(key(p), (groups.get(key(p)) ?? new Set()).add(i)));
    const hidden = suppressedBuckets(new Map([...groups].map(([b, g]) => [b, g.size])));
    return { groups, hidden, whole: false };
  });
  // Until no pair of tables leaks, hide the later table of a leaking pair
  // whole ("표본 부족"). Ends: a wholly hidden table overlaps every group by the
  // whole group (at least MIN_ROW), so each round hides one more table.
  for (let leak = crossTableLeak(tables, points.length); leak; leak = crossTableLeak(tables, points.length)) {
    tables[Math.max(...leak)].whole = true;
  }
  const out = Object.fromEntries(TABLES.map(({ name, order }, i) => [name, rowsOf(points, tables[i], order)])) as Record<TableName, SatisfactionRow[]>;
  return { total: points.length, ...out };
}

const kstDay = (at: Date) => new Date(at.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
const dayAfter = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);

// Loads the consented ratings of active returns and links them. Identifiers
// stay inside this function; only buckets leave it.
export async function loadSatisfactionPoints(now: Date = new Date()): Promise<SatisfactionPoint[]> {
  const returns = await prisma.postReturn.findMany({
    where: {
      revokedAt: null,
      OR: [
        { ownerRating: { not: null }, ownerRatingConsentAt: { not: null } },
        { finderRating: { not: null }, finderRatingConsentAt: { not: null } },
      ],
    },
    select: {
      postType: true,
      postId: true,
      createdAt: true,
      ownerUserId: true,
      finderUserId: true,
      ownerRating: true,
      finderRating: true,
      ownerRatingConsentAt: true,
      finderRatingConsentAt: true,
      chatRoom: { select: { viaRecommendation: true, organizationId: true } },
    },
    take: 5000,
  });
  if (!returns.length) return [];
  const ids = (t: string) => returns.filter((r) => r.postType === t).map((r) => r.postId);
  const [lost, found] = await Promise.all([
    prisma.lostPost.findMany({ where: { id: { in: ids("lost") } }, select: { id: true, category: true, createdAt: true, organizationId: true } }),
    prisma.foundPost.findMany({ where: { id: { in: ids("found") } }, select: { id: true, category: true, createdAt: true, organizationId: true, custodyOrganizationId: true } }),
  ]);
  const posts = new Map<string, { category: string; createdAt: Date; institution: boolean }>([
    ...lost.map((p) => [`lost:${p.id}`, { category: p.category, createdAt: p.createdAt, institution: p.organizationId !== null }] as const),
    ...found.map((p) => [`found:${p.id}`, { category: p.category, createdAt: p.createdAt, institution: p.organizationId !== null || p.custodyOrganizationId !== null }] as const),
  ]);

  // 재방문: the rater has an active-day mark in the REVISIT_DAYS after the
  // return day (pending until that window has passed).
  const raters = returns.flatMap((r) => [
    ...(r.ownerRating && r.ownerRatingConsentAt ? [{ userId: r.ownerUserId, returnDay: kstDay(r.createdAt) }] : []),
    ...(r.finderRating && r.finderRatingConsentAt ? [{ userId: r.finderUserId, returnDay: kstDay(r.createdAt) }] : []),
  ]);
  const actors = [...new Set(raters.map((r) => activityActor(r.userId)))];
  const marks = await prisma.activityDay.findMany({ where: { actor: { in: actors } }, select: { actor: true, day: true } });
  const daysOf = new Map<string, Date[]>();
  for (const m of marks) daysOf.set(m.actor, [...(daysOf.get(m.actor) ?? []), m.day]);
  const revisitOf = (userId: number, returnDay: string): RevisitBucket => {
    const from = dayAfter(returnDay, 1);
    const until = dayAfter(returnDay, REVISIT_DAYS + 1);
    if ((daysOf.get(activityActor(userId)) ?? []).some((d) => d >= from && d < until)) return "yes";
    return now >= until ? "no" : "pending";
  };

  const points: SatisfactionPoint[] = [];
  for (const r of returns) {
    const post = posts.get(`${r.postType}:${r.postId}`);
    if (!post) continue; // the post is gone: no category or duration to link
    const base = {
      duration: durationBucket(post.createdAt, r.createdAt),
      category: post.category,
      route: (post.institution || r.chatRoom?.organizationId ? "institution" : "person") as RouteBucket,
      viaRecommendation: r.chatRoom?.viaRecommendation === true,
    };
    const day = kstDay(r.createdAt);
    if (isReturnRating(r.ownerRating) && r.ownerRatingConsentAt) points.push({ ...base, side: "owner", rating: r.ownerRating, revisit: revisitOf(r.ownerUserId, day) });
    if (isReturnRating(r.finderRating) && r.finderRatingConsentAt) points.push({ ...base, side: "finder", rating: r.finderRating, revisit: revisitOf(r.finderUserId, day) });
  }
  return points;
}

export async function loadSatisfactionReport(now: Date = new Date()): Promise<SatisfactionReport> {
  return satisfactionReportOf(await loadSatisfactionPoints(now));
}
