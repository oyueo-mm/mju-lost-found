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
//  - 응답이 MIN_ROW건 미만인 칸은 숫자를 보이지 않는다(작은 표본으로 한
//    사람의 답이 짐작되지 않게, R-2 반환 경로와 같은 기준).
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

export type SatisfactionRow = { bucket: string; n: number; counts: Record<ReturnRating, number> | null };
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

function rows(points: SatisfactionPoint[], key: (p: SatisfactionPoint) => string, order?: readonly string[]): SatisfactionRow[] {
  const groups = new Map<string, SatisfactionPoint[]>();
  for (const p of points) groups.set(key(p), [...(groups.get(key(p)) ?? []), p]);
  const buckets = order ? order.filter((b) => groups.has(b)) : [...groups.keys()].sort((a, b) => groups.get(b)!.length - groups.get(a)!.length || a.localeCompare(b));
  return buckets.map((bucket) => {
    const g = groups.get(bucket)!;
    if (g.length < SATISFACTION_MIN_ROW) return { bucket, n: g.length, counts: null };
    const counts = Object.fromEntries(RETURN_RATINGS.map((r) => [r, g.filter((p) => p.rating === r).length])) as Record<ReturnRating, number>;
    return { bucket, n: g.length, counts };
  });
}

export function satisfactionReportOf(points: SatisfactionPoint[]): SatisfactionReport {
  return {
    total: points.length,
    bySide: rows(points, (p) => p.side, ["owner", "finder"]),
    byDuration: rows(points, (p) => p.duration, ["same_day", "d1_3", "d4_7", "d8_plus"]),
    byCategory: rows(points, (p) => p.category),
    byRoute: rows(points, (p) => p.route, ["institution", "person"]),
    byRecommendation: rows(points, (p) => (p.viaRecommendation ? "yes" : "no"), ["yes", "no"]),
    byRevisit: rows(points, (p) => p.revisit, ["yes", "no", "pending"]),
  };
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
