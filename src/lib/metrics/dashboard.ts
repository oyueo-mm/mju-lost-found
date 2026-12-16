import { prisma } from "@/lib/db/prisma";
import { LATENCY_BUCKETS_MS, kstDay } from "./record";
import { CAPACITY_TREND_DAYS, type CapacitySnapshot } from "./capacityOutlook";

// 운영 통계 대시보드 (admin only, read-only). Counts come from the tables
// that already hold them; MetricDaily / ActivityDay / ApiMetricHourly hold
// only what nothing else records (see lib/metrics/record.ts). Every period
// is a KST calendar day / week (Mon) / month.

export type Granularity = "day" | "week" | "month";
export const PERIODS: Record<Granularity, number> = { day: 30, week: 12, month: 12 };

export const METRICS = [
  { key: "signups", label: "신규 가입" },
  { key: "active", label: "활성 회원(로그인)" },
  { key: "lost", label: "분실물 등록" },
  { key: "found", label: "습득물 등록" },
  { key: "searchKeyword", label: "키워드 검색" },
  { key: "searchSemantic", label: "자연어(AI) 검색" },
  { key: "searchImage", label: "이미지 검색" },
  { key: "recommend", label: "AI 추천 노출" },
  { key: "chatRooms", label: "신규 채팅방" },
  { key: "messages", label: "채팅 메시지" },
  { key: "completed", label: "완료 처리(작성자 표시)" },
] as const;
export type MetricKey = (typeof METRICS)[number]["key"];

const asDay = (b: Date | string) => (typeof b === "string" ? b.slice(0, 10) : b.toISOString().slice(0, 10));

export function addPeriods(day: string, unit: Granularity, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  if (unit === "day") d.setUTCDate(d.getUTCDate() + n);
  else if (unit === "week") d.setUTCDate(d.getUTCDate() + 7 * n);
  else d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

export function periodStart(day: string, unit: Granularity): string {
  const d = new Date(`${day}T00:00:00Z`);
  if (unit === "week") d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  if (unit === "month") d.setUTCDate(1);
  return d.toISOString().slice(0, 10);
}

export function bucketList(unit: Granularity, today = kstDay()): string[] {
  const last = periodStart(today, unit);
  return Array.from({ length: PERIODS[unit] }, (_, i) => addPeriods(last, unit, i - (PERIODS[unit] - 1)));
}

// ---------- API / AI / DB timings ----------

export type TimingRow = { route: string; count: number; errors: number; avgMs: number; p50: string; p95: string; totalMs?: number; buckets?: number[] };

// Upper bound of the bucket holding the q-quantile ("≤ 400ms"), or "> 6400ms".
export function percentileLabel(buckets: number[], q: number): string {
  const total = buckets.reduce((a, b) => a + b, 0);
  if (total === 0) return "-";
  const target = Math.ceil(total * q);
  let seen = 0;
  for (let i = 0; i < buckets.length; i++) {
    seen += buckets[i];
    if (seen >= target) {
      return i < LATENCY_BUCKETS_MS.length ? `≤ ${LATENCY_BUCKETS_MS[i]}ms` : `> ${LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1]}ms`;
    }
  }
  return "-";
}

// Upper bound (ms) of the bucket holding the q-quantile, for sorting
// (open-ended last bucket: Infinity); null without requests.
export function percentileMs(buckets: number[], q: number): number | null {
  const total = buckets.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  const target = Math.ceil(total * q);
  let seen = 0;
  for (let i = 0; i < buckets.length; i++) {
    seen += buckets[i];
    if (seen >= target) return i < LATENCY_BUCKETS_MS.length ? LATENCY_BUCKETS_MS[i] : Number.POSITIVE_INFINITY;
  }
  return null;
}

// Free-plan limits this service runs on (Supabase Free).
export const FREE_LIMITS_MB = { db: 500, storage: 1024 } as const;

// The newest snapshot, and (단계 4 C-5) the oldest one kept within
// CAPACITY_TREND_DAYS before it, for the growth rate -- one query, at most
// two rows a day.
export async function loadCapacity(): Promise<(CapacitySnapshot & { trendBase?: CapacitySnapshot | null }) | null> {
  const rows = await prisma.$queryRaw<{ day: Date; metric: string; value: number }[]>`
    SELECT "day", "metric", "value" FROM "MetricDaily"
    WHERE "metric" IN ('capacity.db_mb', 'capacity.storage_mb')
      AND "day" >= (SELECT max("day") FROM "MetricDaily" WHERE "metric" = 'capacity.db_mb') - ${CAPACITY_TREND_DAYS}::int
    ORDER BY "day"`.catch(() => []);
  if (rows.length === 0) return null;
  const snapshotOn = (day: string): CapacitySnapshot => {
    const pick = (m: string) => rows.find((r) => asDay(r.day) === day && r.metric === m)?.value ?? 0;
    return { day, dbMb: pick("capacity.db_mb"), storageMb: pick("capacity.storage_mb") };
  };
  const days = [...new Set(rows.filter((r) => r.metric === "capacity.db_mb").map((r) => asDay(r.day)))];
  if (days.length === 0) return null;
  const latest = snapshotOn(days[days.length - 1]);
  return { ...latest, trendBase: days.length > 1 ? snapshotOn(days[0]) : null };
}

// ---------- 방문 통계 (visit.* and search.*.<audience> in MetricDaily) ----------
// Page views and visit sessions from the browser beacon (see
// lib/metrics/visits.ts and app/visitActions.ts), and the searches split by
// who made them. A visit session is not a person: the same person on two
// devices, or after clearing site data, is two sessions.
export const VISIT_SERIES = [
  { key: "pvAnon", label: "페이지뷰(비로그인)", metrics: ["visit.pv.anon"] },
  { key: "pvMember", label: "페이지뷰(로그인)", metrics: ["visit.pv.member"] },
  { key: "sessionAnon", label: "방문 세션(비로그인으로 시작)", metrics: ["visit.session.anon"] },
  { key: "sessionMember", label: "방문 세션(로그인 상태로 시작)", metrics: ["visit.session.member"] },
  { key: "searchAnon", label: "검색(비로그인)", metrics: ["search.keyword.anon", "search.semantic.anon", "search.image.anon"] },
  { key: "searchMember", label: "검색(로그인)", metrics: ["search.keyword.member", "search.semantic.member", "search.image.member"] },
  { key: "internalPv", label: "관리자 페이지뷰(제외분)", metrics: ["visit.internal.pv"] },
] as const;
export type VisitSeriesKey = (typeof VISIT_SERIES)[number]["key"];

export type VisitBreakdown = {
  pages: { kind: string; anon: number; member: number }[];
  refs: { source: string; sessions: number }[];
  utmSources: { value: string; sessions: number }[];
  utmCampaigns: { value: string; sessions: number }[];
};
export function breakdownOf(totals: Map<string, number>): VisitBreakdown {
  const pages = new Map<string, { anon: number; member: number }>();
  const refs: VisitBreakdown["refs"] = [];
  const utmSources: VisitBreakdown["utmSources"] = [];
  const utmCampaigns: VisitBreakdown["utmCampaigns"] = [];
  for (const [metric, n] of totals) {
    const page = /^visit\.page\.([a-z_]+)\.(anon|member)$/.exec(metric);
    if (page) {
      const row = pages.get(page[1]) ?? { anon: 0, member: 0 };
      row[page[2] as "anon" | "member"] += n;
      pages.set(page[1], row);
    } else if (metric.startsWith("visit.ref.")) refs.push({ source: metric.slice(10), sessions: n });
    else if (metric.startsWith("visit.utm_source.")) utmSources.push({ value: metric.slice(17), sessions: n });
    else if (metric.startsWith("visit.utm_campaign.")) utmCampaigns.push({ value: metric.slice(19), sessions: n });
  }
  const bySize = <T extends { sessions: number }>(a: T, b: T) => b.sessions - a.sessions;
  return {
    pages: [...pages.entries()].map(([kind, v]) => ({ kind, ...v })).sort((a, b) => b.anon + b.member - (a.anon + a.member)),
    refs: refs.sort(bySize),
    utmSources: utmSources.sort(bySize).slice(0, 20),
    utmCampaigns: utmCampaigns.sort(bySize).slice(0, 20),
  };
}
