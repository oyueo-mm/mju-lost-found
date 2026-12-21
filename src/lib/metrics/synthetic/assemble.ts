import { breakdownOf, METRICS, periodStart, VISIT_SERIES, type MetricKey, type VisitSeriesKey } from "@/lib/metrics/dashboard";
import { botTrafficReportOf } from "@/lib/metrics/botTrafficReport";
import { buildingReport, type BuildingCount } from "@/lib/metrics/buildings";
import { categoryReport, type CategoryCount } from "@/lib/metrics/categories";
import { buildCells, type HourlyCells } from "@/lib/metrics/hourly";
import type { OpsDashboard } from "@/lib/metrics/opsDashboard";
import { funnelReportOf } from "@/lib/metrics/postFunnelReport";
import { bucketSpan, bucketsOf, coverageSinceDay, flowReportOf, kstNow, type Coverage, type Report, type ReportRange } from "@/lib/metrics/report";
import { returnCohortsOf, type CohortPost } from "@/lib/metrics/returnCohort";
import { returnRouteReportOf, routeWeeks } from "@/lib/metrics/returnRoutes";
import { satisfactionReportOf, type SatisfactionPoint, type SatisfactionReport } from "@/lib/metrics/returnSatisfaction";
import { searchDemandReportOf } from "@/lib/metrics/searchDemandReport";
import { searchSuccessOf } from "@/lib/metrics/searchSuccess";
import { transitionReportOf } from "@/lib/metrics/transitions";
import { zeroResultReportOf } from "@/lib/metrics/zeroResultReport";
import { CAMPUS_LOCATIONS } from "@/lib/posts/campusLocations";
import { CATEGORY_CODES } from "@/lib/posts/categoryTaxonomy";
import { DEVICE_KINDS, PAGE_KINDS, type DeviceKind, type PageKind } from "@/lib/metrics/visits";

import { dayCounters, firstDayOf, rangeRows } from "./generate";
import { addDaysIso, type SyntheticScenario } from "./windows";

// 가상 통계: builds, in memory, every figure the 운영 통계 dashboard shows for
// one scenario and one period -- the same report objects the real loaders
// return, made with the same pure builders (funnelReportOf, searchDemandReportOf,
// flowReportOf, returnCohortsOf, satisfactionReportOf ...) from deterministic
// counters (generate.ts). It reads no database and writes none; the real
// loaders are not called. The period and filters therefore work as usual.

type Post = { type: "lost" | "found"; day: string; createdAt: number; campus: string; category: string; location: string | null; custody: boolean; internal: boolean; done: boolean; doneAt: number | null };

const DAY_MS = 86_400_000;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`) - 9 * 3_600_000; // KST midnight

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
function rng(seed: string) {
  let a = hash(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const postsCache = new Map<string, Post[]>();
// Posts registered on one day: about as many as that day's sessions suggest.
function postsOfDay(scenario: SyntheticScenario, day: string, today: string, nowMs: number): Post[] {
  const key = `${scenario}|${day}|${today}`;
  const hit = postsCache.get(key);
  if (hit) return hit;
  const c = dayCounters(scenario, day, today);
  const sessions = (c.get("visit.session.anon") ?? 0) + (c.get("visit.session.member") ?? 0);
  const rand = rng(`${scenario}|${day}|posts`);
  const nLost = Math.round(sessions * 0.05 + rand());
  const nFound = Math.round(sessions * 0.03 + rand());
  const out: Post[] = [];
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
  for (const [type, n] of [["lost", nLost], ["found", nFound]] as const) {
    for (let j = 0; j < n; j++) {
      const campus = rand() < 0.62 ? "인문캠퍼스" : "자연캠퍼스";
      const createdAt = dayMs(day) + Math.floor(rand() * DAY_MS);
      const custody = type === "found" && rand() < 0.45;
      const doneAt = createdAt + Math.round((1 + rand() * rand() * 300) * 3_600_000);
      const done = rand() < (type === "lost" ? 0.42 : 0.55) && doneAt <= nowMs;
      out.push({
        type,
        day,
        createdAt,
        campus,
        category: rand() < 0.04 ? "etc" : pick(CATEGORY_CODES),
        location: rand() < 0.1 ? null : rand() < 0.1 ? "정문 앞" : pick(CAMPUS_LOCATIONS[campus as keyof typeof CAMPUS_LOCATIONS]),
        custody,
        internal: custody,
        done,
        doneAt: done ? doneAt : null,
      });
    }
  }
  if (postsCache.size > 600) postsCache.clear();
  postsCache.set(key, out);
  return out;
}

function postsIn(scenario: SyntheticScenario, from: string, until: string, today: string, nowMs: number): Post[] {
  const out: Post[] = [];
  for (let day = from; day < until; day = addDaysIso(day, 1)) out.push(...postsOfDay(scenario, day, today, nowMs));
  return out;
}

const sumOf = (rows: [string, string, number][], match: (metric: string) => boolean) => rows.reduce((a, [, m, v]) => (match(m) ? a + v : a), 0);

export type SyntheticView = {
  data: OpsDashboard;
  hourly: HourlyCells;
  satisfaction: SatisfactionReport;
};

function buildParts(scenario: SyntheticScenario, range: ReportRange, today: string, now: Date) {
  const nowMs = now.getTime();
  const first = firstDayOf(today);
  const rows = rangeRows(scenario, range.from < first ? first : range.from, range.until, today);
  const buckets = bucketsOf(range);

  // ---- report ----
  const zeros = () => buckets.map(() => 0 as number | null);
  const core = Object.fromEntries(METRICS.map((m) => [m.key, zeros()])) as Record<MetricKey, (number | null)[]>;
  const visit = Object.fromEntries(VISIT_SERIES.map((s) => [s.key, zeros()])) as Record<VisitSeriesKey, (number | null)[]>;
  const completedByType = { lost: zeros(), found: zeros() };
  const bucketOf = (day: string) => buckets.indexOf(periodStart(day, range.unit));
  const add = (target: (number | null)[], day: string, n: number) => {
    const i = bucketOf(day);
    if (i >= 0) target[i] = (target[i] ?? 0) + n;
  };
  const seriesOf = new Map<string, VisitSeriesKey>(VISIT_SERIES.flatMap((s) => s.metrics.map((m) => [m, s.key] as const)));
  const visitTotals = new Map<string, number>();
  const devicePv = Object.fromEntries(DEVICE_KINDS.map((k) => [k, zeros()])) as Record<DeviceKind, (number | null)[]>;
  const deviceSession = Object.fromEntries(DEVICE_KINDS.map((k) => [k, zeros()])) as Record<DeviceKind, (number | null)[]>;
  const perDay = new Map<string, { starts: number; flows: number }>();
  for (const [day, metric, n] of rows) {
    if (metric.startsWith("visit.") || /^search\.[a-z]+\.[a-z]+$/.test(metric)) {
      if (!/^search\.(term|demand)\./.test(metric)) visitTotals.set(metric, (visitTotals.get(metric) ?? 0) + n);
    }
    const key = seriesOf.get(metric);
    if (key) add(visit[key], day, n);
    const device = /^visit\.device\.([a-z]+)\.(pv|session)$/.exec(metric);
    if (device && (DEVICE_KINDS as readonly string[]).includes(device[1])) add((device[2] === "pv" ? devicePv : deviceSession)[device[1] as DeviceKind], day, n);
    const d = perDay.get(day) ?? { starts: 0, flows: 0 };
    if (metric === "visit.session.anon" || metric === "visit.session.member") d.starts += n;
    if (metric.startsWith("visit.flow.sessions.")) d.flows += n;
    perDay.set(day, d);
    if (metric === "recommend.shown.member") add(core.recommend, day, n);
    if (metric === "search.keyword.member" || metric === "search.keyword.anon") add(core.searchKeyword, day, n);
    if (metric === "search.semantic.member" || metric === "search.semantic.anon") add(core.searchSemantic, day, n);
    if (metric === "search.image.member" || metric === "search.image.anon") add(core.searchImage, day, n);
  }
  // posts, sign-ups, chats and completions follow the day's visits
  const periodPosts = postsIn(scenario, range.from < first ? first : range.from, range.until, today, nowMs);
  for (const p of periodPosts) {
    add(p.type === "lost" ? core.lost : core.found, p.day, p.internal ? 0 : 1);
  }
  const memberSessions = (day: string) => dayCounters(scenario, day, today).get("visit.session.member") ?? 0;
  for (let day = range.from < first ? first : range.from; day < range.until; day = addDaysIso(day, 1)) {
    const c = dayCounters(scenario, day, today);
    if (!c.size) continue;
    const ms = memberSessions(day);
    add(core.signups, day, Math.round(ms * 0.12));
    const rooms = Math.round((core.lost[bucketOf(day)] === null ? 0 : 1) * ((c.get("post_funnel.v1.lost.member.complete") ?? 0) + (c.get("post_funnel.v1.found.member.complete") ?? 0) + ms * 0.08));
    add(core.chatRooms, day, rooms);
    add(core.messages, day, rooms * 7);
    add(core.active, day, Math.round(ms * 0.7));
  }
  for (const p of periodPosts) {
    if (!p.done || p.doneAt === null || p.internal) continue;
    const doneDay = new Date(p.doneAt + 9 * 3_600_000).toISOString().slice(0, 10);
    if (doneDay >= range.from && doneDay < range.until) {
      add(core.completed, doneDay, 1);
      add(completedByType[p.type], doneDay, 1);
    }
  }
  const coverageOf = (f: string, u: string): Coverage => coverageSinceDay(first, f, u);
  const coverage = {} as Report["coverage"];
  const totals = {} as Report["totals"];
  const totalCoverage = {} as Report["totalCoverage"];
  for (const [key, values] of [...Object.entries(core), ...Object.entries(visit)] as [MetricKey | VisitSeriesKey, (number | null)[]][]) {
    coverage[key] = buckets.map((b) => {
      const span = bucketSpan(range, b);
      return coverageOf(span.from, span.until);
    });
    coverage[key].forEach((c, i) => {
      if (c === "none") values[i] = null;
    });
    totalCoverage[key] = coverageOf(range.from, range.until);
    totals[key] = totalCoverage[key] === "none" ? null : values.reduce<number>((a, v) => a + (v ?? 0), 0);
  }
  // distinct members over the whole range: a member is active on several days of a week
  totals.active = totalCoverage.active === "none" ? null : Math.round((totals.active ?? 0) * 0.45);
  completedByType.lost.forEach((_, i) => {
    if (coverage.completed[i] === "none") completedByType.lost[i] = completedByType.found[i] = null;
  });
  const deviceCoverage = buckets.map((b) => {
    const span = bucketSpan(range, b);
    return coverageSinceDay(first, span.from, span.until);
  });
  for (const series of [devicePv, deviceSession]) for (const kind of DEVICE_KINDS) deviceCoverage.forEach((c, i) => c === "none" && (series[kind][i] = null));
  const deviceTotalCoverage = coverageSinceDay(first, range.from, range.until);
  const totalOfDevice = (series: Record<DeviceKind, (number | null)[]>) =>
    Object.fromEntries(DEVICE_KINDS.map((k) => [k, deviceTotalCoverage === "none" ? null : series[k].reduce<number>((a, v) => a + (v ?? 0), 0)])) as Record<DeviceKind, number | null>;

  const flow = flowReportOf(
    visitTotals,
    [...perDay].map(([day, v]) => ({ day, starts: v.starts, flows: v.flows })),
    { startSince: first, since: first, from: range.from, until: range.until },
  );
  for (const [metric, n] of visitTotals) {
    const m = /^visit\.page\.([a-z_]+)\.(anon|member)$/.exec(metric);
    if (m && (PAGE_KINDS as readonly string[]).includes(m[1])) flow.pageViewsSinceFlow[m[1] as PageKind] = (flow.pageViewsSinceFlow[m[1] as PageKind] ?? 0) + n;
  }

  // categories / buildings: every post of the span (cumulative) and the ones of the period
  const allPosts = postsIn(scenario, first, addDaysIso(today, 1), today, nowMs);
  const inPeriod = (p: Post) => p.day >= range.from && p.day < range.until;
  const catCounts = new Map<string, CategoryCount>();
  const bldCounts = new Map<string, BuildingCount>();
  for (const p of allPosts) {
    const audience = p.internal ? "internal" : "member";
    const ck = `${p.type}|${p.category}|${audience}|${inPeriod(p)}`;
    const c = catCounts.get(ck) ?? { type: p.type, code: p.category, audience, inPeriod: inPeriod(p), n: 0 };
    c.n++;
    catCounts.set(ck, c);
    const bk = `${p.type}|${p.campus}|${p.location}|${audience}|${inPeriod(p)}`;
    const b = bldCounts.get(bk) ?? { type: p.type, campus: p.campus, location: p.location, audience, inPeriod: inPeriod(p), n: 0 };
    b.n++;
    bldCounts.set(bk, b);
  }

  const report: Report = {
    range,
    buckets,
    generatedAt: kstNow(now),
    today,
    core,
    visit,
    completedByType,
    coverage,
    totals,
    totalCoverage,
    breakdown: totalCoverage.pvAnon === "none" ? breakdownOf(new Map()) : breakdownOf(visitTotals),
    flow,
    device: { since: first, coverage: deviceCoverage, totalCoverage: deviceTotalCoverage, pv: devicePv, session: deviceSession, totals: { pv: totalOfDevice(devicePv), session: totalOfDevice(deviceSession) } },
    internalSearches: sumOf(rows, (m) => /^search\.[a-z]+\.internal$/.test(m)),
    timings: timingsFor(scenario),
    capacity: { day: today, dbMb: 140, storageMb: 260, trendBase: { day: addDaysIso(today, -14), dbMb: 128, storageMb: 249 } },
    categories: categoryReport([...catCounts.values()]),
    buildings: buildingReport([...bldCounts.values()]),
  };
  return { report, rows, periodPosts, allPosts, first, nowMs };
}

export function assembleSynthetic(
  scenario: SyntheticScenario,
  range: ReportRange,
  today: string,
  hourDays: string[],
  now: Date = new Date(),
): SyntheticView {
  const { report, rows, periodPosts, allPosts, first, nowMs } = buildParts(scenario, range, today, now);

  // ---- the rest of the dashboard ----
  const entries = rows.map(([, m, v]) => [m, v] as [string, number]);
  const familySince = (prefix: RegExp) => (rows.some(([, m]) => prefix.test(m)) ? first : null);
  const funnelSince = familySince(/^post_funnel\./);
  const searchSince = familySince(/^search\.demand\./);
  const prev = previousRange(range);
  // 증감: the period before, only when it holds some measured days
  const previous = prev.until > first ? buildParts(scenario, prev, today, now).report : null;
  const cohortPosts: CohortPost[] = periodPosts.map((p) => ({ type: p.type, createdAt: p.createdAt, campus: p.campus, custody: p.custody, done: p.done, doneAt: p.doneAt }));
  const login = (re: RegExp) => sumOf(rows, (m) => re.test(m));
  const unclassifiedSince = rows.some(([, m]) => m === "auth.login.unclassified") ? addDaysIso(today, -9) : null;
  const campus = new Map<string, { campus: string; lost: number; found: number }>();
  for (const p of periodPosts) {
    if (p.internal) continue;
    const c = campus.get(p.campus) ?? { campus: p.campus, lost: 0, found: 0 };
    c[p.type]++;
    campus.set(p.campus, c);
  }
  const weeks = routeWeeks(range.from, range.until, today);
  const data: OpsDashboard = {
    report,
    previous,
    previousDays: Math.max(1, Math.round((Date.parse(`${prev.until}T00:00:00Z`) - Date.parse(`${prev.from}T00:00:00Z`)) / DAY_MS)),
    funnel: funnelReportOf(entries.filter(([m]) => m.startsWith("post_funnel."))),
    funnelSince,
    transitions: transitionReportOf(entries.filter(([m]) => m.startsWith("visit.step.")), first),
    search: searchDemandReportOf(entries.filter(([m]) => m.startsWith("search.demand.") || m.startsWith("search.term.")), { since: searchSince, termsFrom: searchSince }),
    searchSuccess: searchSuccessOf(entries.filter(([m]) => m.startsWith("visit.search_success.")), first),
    cohorts: returnCohortsOf(cohortPosts, nowMs),
    statusChecks: { sent: Math.round(periodPosts.length * 0.35), matured: Math.round(periodPosts.length * 0.3), doneWithin: Math.round(periodPosts.length * 0.09) },
    extras: {
      returns: periodPosts.filter((p) => p.done && p.doneAt !== null && !p.internal).length > 0 ? Math.round(periodPosts.filter((p) => p.done).length * 0.35) : 0,
      custodyFound: periodPosts.filter((p) => p.custody).length,
      staffedInstitutions: scenario === "low_sample" ? 1 : 6,
      campus: [...campus.values()].sort((a, b) => b.lost + b.found - (a.lost + a.found) || a.campus.localeCompare(b.campus)),
      signIns: { member: login(/^auth\.login\.hour\./), internal: login(/^auth\.login\.internal$/), unclassified: login(/^auth\.login\.unclassified$/), unclassifiedSince, excludedSince: funnelSince ? addDaysIso(today, -9) : null },
      returnRoutes: returnRouteReportOf(entries.filter(([m]) => m.startsWith("return.route.v1.")), first, first, weeks),
      zeroResult: zeroResultReportOf(entries.filter(([m]) => m.startsWith("conversion.zero_result.v1.")).map(([metric, value]) => ({ metric, value })), first),
      botTraffic: botTrafficReportOf(entries.filter(([m]) => m.startsWith("traffic.bot.v1.")).map(([metric, value]) => ({ metric, value })), first),
    },
  };

  // ---- 시간대 분석 ----
  const hourRows = hourDays.flatMap((day) => [...dayCounters(scenario, day, today)].filter(([m]) => /\.hour\.\d\d$/.test(m)).map(([metric, n]) => ({ day, metric, n })));
  const since = { day: first, minute: null };
  const hourly = buildCells(hourDays, hourRows, { pvMember: since, pvAnon: since, session: since, active: since, login: since }, now);

  // ---- 반환 만족도: consented ratings of the span's finished returns, not tied to the period ----
  const points: SatisfactionPoint[] = [];
  const rand = rng(`${scenario}|satisfaction`);
  for (const p of allPosts) {
    if (!p.done || p.doneAt === null || rand() > 0.4) continue;
    const hours = (p.doneAt - p.createdAt) / 3_600_000;
    const base = {
      duration: hours < 24 ? "same_day" : hours < 72 ? "d1_3" : hours < 168 ? "d4_7" : "d8_plus",
      category: p.category,
      route: p.custody ? "institution" : "person",
      viaRecommendation: rand() < 0.3,
      revisit: p.doneAt + 31 * DAY_MS > nowMs ? "pending" : rand() < 0.6 ? "yes" : "no",
    } as const;
    for (const side of ["owner", "finder"] as const) {
      if (rand() > 0.6) continue;
      const r = rand();
      points.push({ ...base, side, rating: r < 0.7 ? "good" : r < 0.9 ? "okay" : "bad" });
    }
  }
  return { data, hourly, satisfaction: satisfactionReportOf(points) };
}

function previousRange(range: ReportRange): ReportRange {
  const days = Math.max(1, Math.round((Date.parse(`${range.until}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / DAY_MS));
  return { from: addDaysIso(range.from, -days), until: range.from, unit: "month" };
}

function timingsFor(scenario: SyntheticScenario) {
  const k = scenario === "low_sample" ? 0.05 : 1;
  const row = (route: string, count: number, errors: number, avgMs: number, buckets: number[]) => ({ route, count: Math.round(count * k), errors: Math.round(errors * k), avgMs, p50: "≤ 100ms", p95: "≤ 400ms", totalMs: Math.round(count * k * avgMs), buckets: buckets.map((b) => Math.round(b * k)) });
  return [
    row("GET /api/posts", 4200, 3, 85, [900, 1400, 1200, 500, 150, 40, 8, 2, 0, 0]),
    row("POST /api/posts", 380, 4, 240, [20, 60, 120, 110, 50, 15, 4, 1, 0, 0]),
    row("GET /api/search", 1900, 9, 310, [100, 300, 600, 500, 250, 100, 40, 8, 2, 0]),
    row("ai:search-embed", 900, 2, 420, [0, 50, 200, 300, 250, 80, 15, 5, 0, 0]),
    row("db:ping", 2880, 0, 12, [2800, 70, 10, 0, 0, 0, 0, 0, 0, 0]),
  ];
}
