import { addDaysIso, SYNTHETIC_SPAN_DAYS, type SyntheticScenario } from "./windows";

// 가상 통계 generator: the counters of ONE day of one scenario, as the
// OperationalMetricDaily names the reports read ("visit.pv.anon", not the
// stored "audience_v3." form). Pure and deterministic: a day's numbers depend
// only on (scenario, day, how many days before today it is), so any period
// or filter the dashboard asks for is consistent with every other one and
// nothing is stored anywhere.
//
// The base day is the same shape of data the local admin-stats fixture uses
// (the counters every /admin/stats area reads); scenarios reshape it.

export type DayCounters = Map<string, number>;

const KINDS = ["home", "lost", "found", "search", "post", "write", "chat", "me", "login"];
const DEVICES = ["mobile", "pc", "tablet", "other"];
const DUR = ["lt10s", "10to30s", "30to60s", "1to3m", "3to5m", "5to10m", "10mplus"];
const PAGES = ["1", "2", "3to4", "5to9", "10plus"];
const INT_MAX = 2_147_483_647;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function split(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  parts[0] += total - parts.reduce((a, p) => a + p, 0);
  return parts;
}

// share of a day's activity by KST hour: quiet at night, busy around lunch and the evening
const HOURS = [1, 0.5, 0.3, 0.2, 0.2, 0.3, 0.6, 1.5, 3, 4, 4, 5, 6, 5, 4.5, 4.5, 4, 4, 4.5, 5, 5.5, 5, 3.5, 2];
const SEASON: Record<number, number> = { 1: 0.5, 2: 0.7, 3: 1.5, 4: 1.2, 5: 1.0, 6: 0.8, 7: 0.4, 8: 0.5, 9: 1.5, 10: 1.2, 11: 1.0, 12: 0.6 };

/** How busy the day is relative to the base (1 = base). `i`: days before today. */
export function scaleOf(scenario: SyntheticScenario, i: number, day: string): number {
  switch (scenario) {
    case "low_sample":
      return 0.05;
    case "spike":
      return i >= 10 && i <= 12 ? 6 : 1;
    case "long_trend":
      return (0.4 + 1.2 * (1 - i / SYNTHETIC_SPAN_DAYS)) * SEASON[Number(day.slice(5, 7))];
    default:
      return 1;
  }
}

/** First day with data: nothing before it is measured (미측정). */
export const firstDayOf = (today: string) => addDaysIso(today, -(SYNTHETIC_SPAN_DAYS - 1));

const daysBefore = (today: string, day: string) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);

const cache = new Map<string, DayCounters>();

export function dayCounters(scenario: SyntheticScenario, day: string, today: string): DayCounters {
  const i = daysBefore(today, day);
  if (i < 0 || i >= SYNTHETIC_SPAN_DAYS) return new Map();
  const key = `${scenario}|${day}|${today}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const out = build(scenario, day, i);
  if (cache.size > 2000) cache.clear();
  cache.set(key, out);
  return out;
}

function build(scenario: SyntheticScenario, day: string, i: number): DayCounters {
  // missing: five days nothing was recorded
  if (scenario === "missing" && i >= 5 && i <= 9) return new Map();
  const rand = mulberry32(hash(`${scenario}|${day}`));
  const int = (lo: number, hi: number) => Math.floor(lo + rand() * (hi - lo + 1));
  const k = scaleOf(scenario, i, day);
  const out: DayCounters = new Map();
  const put = (metric: string, value: number) => {
    const v = Math.round(value);
    if (v > 0) out.set(metric, (out.get(metric) ?? 0) + v);
  };
  const weekend = [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
  const sessions = Math.max(1, Math.round((int(weekend ? 25 : 45, weekend ? 45 : 90) + 40) * k));
  const [sAnon, sMember] = split(sessions, [3, 1]);
  put("visit.session.anon", sAnon);
  put("visit.session.member", sMember);
  const pv = sessions * int(2, 4);
  const [pAnon, pMember] = split(pv, [2, 1]);
  put("visit.pv.anon", pAnon);
  put("visit.pv.member", pMember);
  put("visit.internal.pv", int(0, 6));
  split(sessions, [6, 3, 1, 0.2]).forEach((n, j) => put(`visit.device.${DEVICES[j]}.session`, n));
  split(pv, [6, 3, 1, 0.2]).forEach((n, j) => put(`visit.device.${DEVICES[j]}.pv`, n));
  split(sessions, [5, 3, 2, 0.6, 0.4, 0.3]).forEach((n, j) => put(`visit.ref.${["direct", "everytime", "internal", "google", "naver", "kakao"][j]}`, n));
  if (i < 60) put("visit.utm_source.everytime", int(2, 8) * k);
  if (i < 60) put("visit.utm_campaign.launch", int(1, 6) * k);
  if (i < 30) put("visit.utm_source.poster", int(0, 4) * k);
  split(pv, [5, 3, 2, 2, 4, 1, 1, 0.5, 0.7]).forEach((n, j) => {
    const [a, m] = split(n, [2, 1]);
    put(`visit.page.${KINDS[j]}.anon`, a);
    put(`visit.page.${KINDS[j]}.member`, m);
  });
  split(sessions, [5, 2, 2, 1, 0.5]).forEach((n, j) => put(`visit.start.page.${["home", "lost", "post", "search", "found"][j]}`, n));
  split(sessions, HOURS).forEach((n, h) => put(`visit.start.hour.${String(h).padStart(2, "0")}`, n));
  split(pMember, HOURS).forEach((n, h) => put(`visit.member.hour.${String(h).padStart(2, "0")}`, n));
  split(pAnon, HOURS).forEach((n, h) => put(`visit.anon.hour.${String(h).padStart(2, "0")}`, n));
  split(Math.max(1, Math.round(sMember * 0.7)), HOURS).forEach((n, h) => put(`active.member.hour.${String(h).padStart(2, "0")}`, n));
  split(sessions, [6, 3, 1, 0.2]).forEach((n, j) => {
    put(`visit.flow.sessions.${DEVICES[j]}`, n);
    put(`visit.flow.dursec.${DEVICES[j]}`, n * int(60, 160));
    split(n, [3, 2, 2, 3, 1, 1, 0.5]).forEach((m, x) => put(`visit.flow.dur.${DUR[x]}.${DEVICES[j]}`, m));
    split(n, [4, 3, 2, 1, 1]).forEach((m, x) => put(`visit.flow.exit.${["home", "post", "lost", "search", "found"][x]}.${DEVICES[j]}`, m));
  });
  split(sessions, [4, 3, 2, 1, 0.3]).forEach((n, j) => put(`visit.flow.pages.${PAGES[j]}`, n));
  split(sessions, [3, 3, 2, 1, 1]).forEach((n, j) => put(`visit.flow.path.${["home", "home", "lost", "post", "search"][j]}.${["home", "post", "post", "post", "post"][j]}`, n));
  split(sessions, [1, 1, 2, 3, 3, 2, 1]).forEach((n, j) => put(`visit.flow.endhour.${String(9 + j * 2).padStart(2, "0")}`, n));
  const closed = Math.floor(sessions * 0.8);
  put("visit.flow.closed", closed);
  put("visit.flow.open", sessions - closed);
  for (const [from, to, w] of [["home", "lost", 6], ["home", "found", 4], ["home", "search", 3], ["lost", "post", 7], ["found", "post", 4], ["search", "post", 3], ["post", "chat", 1], ["post", "lost", 2], ["home", "write", 1], ["write", "login", 1], ["login", "write", 1]] as const) {
    put(`visit.step.${from}.${to}`, int(1, 3) * w * k);
  }
  const searchViews = int(3, 9);
  put("visit.search_success.v1.search", searchViews * k);
  put("visit.search_success.v1.detail", int(0, searchViews) * k);
  for (const kind of ["keyword", "semantic", "image"]) {
    const n = (kind === "keyword" ? int(10, 30) : kind === "semantic" ? int(2, 8) : int(0, 2)) * k;
    const [a, m] = split(Math.round(n), [3, 1]);
    put(`search.${kind}.anon`, a);
    put(`search.${kind}.member`, m);
  }
  put("search.keyword.internal", int(0, 3));
  put("recommend.shown.member", int(3, 12) * k);
  for (const board of ["all", "lost", "found"]) {
    const all = Math.round(int(board === "all" ? 6 : 4, board === "all" ? 14 : 10) * k);
    put(`search.demand.v1.${board}.all`, all);
    put(`search.demand.v1.${board}.zero`, int(0, Math.ceil(all / 3)));
    put(`search.demand.v1.${board}.other`, int(0, 3));
    put(`search.demand.v1.${board}.otherzero`, int(0, 1));
  }
  for (const [term, w] of [["지갑", 5], ["에어팟", 4], ["학생증", 3], ["우산", 2], ["이어폰", 2], ["노트북", 1], ["텀블러", 1], ["안경", 0.4]] as const) {
    const board = ["all", "lost", "found"][int(0, 2)];
    put(`search.term.v1.${board}.n.${term}`, Math.round(int(0, 2) * w * k));
    put(`search.term.v1.${board}.z.${term}`, term === "에어팟" || term === "노트북" ? int(0, 2) : int(0, 1) * (rand() < 0.2 ? 1 : 0));
  }
  split(Math.round(int(1, 5) * k), HOURS).forEach((n, h) => put(`auth.login.hour.${String(h).padStart(2, "0")}`, n));
  put("auth.login.internal", int(0, 2));
  if (i < 10) put("auth.login.unclassified", int(0, 3));
  // 등록 전환
  for (const board of ["lost", "found"]) {
    const enter = Math.round(int(board === "lost" ? 6 : 3, board === "lost" ? 14 : 8) * k);
    const start = Math.round(enter * 0.7), submit = Math.round(start * 0.6), ls = Math.round(submit * 0.8), ok = Math.round(ls * 0.75), done = Math.round(ok * 0.9);
    ([["enter", enter], ["start", start], ["submit", submit], ["login_start", ls], ["login_success", ok], ["complete", done]] as const).forEach(([s, n]) => put(`post_funnel.v1.${board}.guest.${s}`, n));
    if (i < 10) put(`post_funnel.v1.${board}.guest.login_excluded`, int(0, 2));
    const me = Math.round(int(1, 4) * k);
    ([["enter", me], ["start", me], ["submit", Math.max(0, me - 1)], ["complete", Math.max(0, me - 1)]] as const).forEach(([s, n]) => put(`post_funnel.v1.${board}.member.${s}`, n));
  }
  // 반환 경로·0건 뒤 행동·봇 분류
  for (const board of ["lost", "found"]) for (const route of ["desk", "direct", "chat", "other"]) put(`return.route.v1.${board}.${route}.member`, int(0, 3) * k);
  put("return.route.v1.found.desk.internal", int(0, 2));
  put("conversion.zero_result.v1.alert", int(0, 4) * k);
  put("conversion.zero_result.v1.lost_post", int(0, 3) * k);
  put("conversion.zero_result.v1.alert_created", int(0, 2) * k);
  put("traffic.bot.v1.human", int(200, 420) * k);
  put("traffic.bot.v1.search_engine", int(20, 60) * k);
  put("traffic.bot.v1.ai_crawler", int(5, 30) * k);
  put("traffic.bot.v1.preview", int(10, 40) * k);

  switch (scenario) {
    case "missing":
      // families that were never counted here
      for (const metric of [...out.keys()]) if (metric.startsWith("post_funnel.") || /^search\.(term|demand)\./.test(metric)) out.delete(metric);
      break;
    case "error":
      if (i === 3 || i === 8 || i === 14) {
        for (const [metric, v] of [...out]) {
          if (/^visit\.device\.[a-z]+\.session$/.test(metric)) out.set(metric, v * 3); // devices exceed total sessions
          if (/^post_funnel\.v1\.[a-z]+\.guest\.complete$/.test(metric)) out.set(metric, v + 40); // completed more than entered
        }
      }
      if (i === 2) {
        out.delete("visit.session.anon");
        out.delete("visit.session.member"); // page views without any session
      }
      if (i === 6) out.set("visit.pv.anon", INT_MAX - 100); // near the int limit
      if (i === 7) out.set("visit.unknown.metric", 7); // a name no report knows
      break;
    default:
  }
  return out;
}

/** Counters of every day in [from, until), as [day, metric, value] rows. */
export function rangeRows(scenario: SyntheticScenario, from: string, until: string, today: string): [string, string, number][] {
  const rows: [string, string, number][] = [];
  for (let day = from; day < until; day = addDaysIso(day, 1)) {
    for (const [metric, value] of dayCounters(scenario, day, today)) rows.push([day, metric, value]);
  }
  return rows;
}
