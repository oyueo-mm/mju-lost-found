import { SYNTHETIC_SPECS, windowOf, type SyntheticScenario } from "./windows";

// Preview 가상 통계 generator: deterministic MetricDaily rows (day, metric,
// value) for one scenario. Pure -- no database, no clock -- so the same
// scenario always draws the same numbers (tests, screenshots, comparisons).
// The base day below is the same shape of data the local admin-stats fixture
// uses (the counters every /admin/stats area reads); scenarios then reshape
// it. Counters only: no posts, no accounts, nothing personal.

export type MetricRow = [day: string, metric: string, value: number];

const KINDS = ["home", "lost", "found", "search", "post", "write", "chat", "me", "login"];
const DEVICES = ["mobile", "pc", "tablet", "other"];
const DUR = ["lt10s", "10to30s", "30to60s", "1to3m", "3to5m", "5to10m", "10mplus"];
const PAGES = ["1", "2", "3to4", "5to9", "10plus"];
const INT_MAX = 2_147_483_647;

// Names that addDailyCount stores under audience_v3. (record.ts); the view strips it.
const stored = (metric: string) => (/^(visit\.|search\.|recommend\.|active\.|auth\.login\.)/.test(metric) ? `audience_v3.${metric}` : metric);

function split(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  parts[0] += total - parts.reduce((a, p) => a + p, 0);
  return parts;
}

// `scale(day index)`: how busy a day is relative to the base (1 = base).
function baseRows(days: string[], seed: number, scale: (idx: number, day: string) => number): MetricRow[] {
  let seedValue = seed;
  const rand = () => ((seedValue = (seedValue * 1103515245 + 12345) % 2147483648) / 2147483648);
  const int = (lo: number, hi: number) => Math.floor(lo + rand() * (hi - lo + 1));
  const rows: MetricRow[] = [];
  const total = days.length;
  days.forEach((day, idx) => {
    const i = total - 1 - idx; // days before the window's last day
    const k = scale(idx, day);
    const put = (metric: string, value: number) => {
      const v = Math.round(value);
      if (v > 0) rows.push([day, metric, v]);
    };
    const weekend = [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
    const sessions = Math.max(1, Math.round((int(weekend ? 25 : 45, weekend ? 45 : 90) + Math.min(total, 60) - Math.min(i, 60)) * k));
    const [sAnon, sMember] = split(sessions, [3, 1]);
    put(stored("visit.session.anon"), sAnon);
    put(stored("visit.session.member"), sMember);
    const pv = sessions * int(2, 4);
    const [pAnon, pMember] = split(pv, [2, 1]);
    put(stored("visit.pv.anon"), pAnon);
    put(stored("visit.pv.member"), pMember);
    put(stored("visit.internal.pv"), int(0, 6));
    split(sessions, [6, 3, 1, 0.2]).forEach((n, j) => put(stored(`visit.device.${DEVICES[j]}.session`), n));
    split(pv, [6, 3, 1, 0.2]).forEach((n, j) => put(stored(`visit.device.${DEVICES[j]}.pv`), n));
    split(sessions, [5, 3, 2, 0.6, 0.4, 0.3]).forEach((n, j) => put(stored(`visit.ref.${["direct", "everytime", "internal", "google", "naver", "kakao"][j]}`), n));
    if (i < 20) put(stored("visit.utm_source.everytime"), int(2, 8) * k);
    if (i < 20) put(stored("visit.utm_campaign.launch"), int(1, 6) * k);
    split(pv, [5, 3, 2, 2, 4, 1, 1, 0.5, 0.7]).forEach((n, j) => {
      const [a, m] = split(n, [2, 1]);
      put(stored(`visit.page.${KINDS[j]}.anon`), a);
      put(stored(`visit.page.${KINDS[j]}.member`), m);
    });
    split(sessions, [5, 2, 2, 1, 0.5]).forEach((n, j) => put(stored(`visit.start.page.${["home", "lost", "post", "search", "found"][j]}`), n));
    split(sessions, [1, 1, 2, 3, 3, 2, 1]).forEach((n, j) => put(stored(`visit.start.hour.${String(8 + j * 2).padStart(2, "0")}`), n));
    split(sessions, [6, 3, 1, 0.2]).forEach((n, j) => {
      put(stored(`visit.flow.sessions.${DEVICES[j]}`), n);
      put(stored(`visit.flow.dursec.${DEVICES[j]}`), n * int(60, 160));
      split(n, [3, 2, 2, 3, 1, 1, 0.5]).forEach((m, x) => put(stored(`visit.flow.dur.${DUR[x]}.${DEVICES[j]}`), m));
      split(n, [4, 3, 2, 1, 1]).forEach((m, x) => put(stored(`visit.flow.exit.${["home", "post", "lost", "search", "found"][x]}.${DEVICES[j]}`), m));
    });
    split(sessions, [4, 3, 2, 1, 0.3]).forEach((n, j) => put(stored(`visit.flow.pages.${PAGES[j]}`), n));
    split(sessions, [3, 3, 2, 1, 1]).forEach((n, j) => put(stored(`visit.flow.path.${["home", "home", "lost", "post", "search"][j]}.${["home", "post", "post", "post", "post"][j]}`), n));
    split(sessions, [1, 1, 2, 3, 3, 2, 1]).forEach((n, j) => put(stored(`visit.flow.endhour.${String(9 + j * 2).padStart(2, "0")}`), n));
    const closed = Math.floor(sessions * 0.8);
    put(stored("visit.flow.closed"), closed);
    put(stored("visit.flow.open"), sessions - closed);
    for (const [from, to, w] of [["home", "lost", 6], ["home", "found", 4], ["home", "search", 3], ["lost", "post", 7], ["found", "post", 4], ["search", "post", 3], ["post", "chat", 1], ["post", "lost", 2], ["home", "write", 1], ["write", "login", 1], ["login", "write", 1]] as const) {
      put(stored(`visit.step.${from}.${to}`), int(1, 3) * w * k);
    }
    const searchViews = int(3, 9);
    put(stored("visit.search_success.v1.search"), searchViews * k);
    put(stored("visit.search_success.v1.detail"), int(0, searchViews) * k);
    for (const kind of ["keyword", "semantic", "image"]) {
      const n = (kind === "keyword" ? int(10, 30) : kind === "semantic" ? int(2, 8) : int(0, 2)) * k;
      const [a, m] = split(Math.round(n), [3, 1]);
      put(stored(`search.${kind}.anon`), a);
      put(stored(`search.${kind}.member`), m);
    }
    put(stored("recommend.shown.member"), int(3, 12) * k);
    if (i < 25) {
      for (const board of ["all", "lost", "found"]) {
        const all = Math.round(int(board === "all" ? 6 : 4, board === "all" ? 14 : 10) * k);
        put(stored(`search.demand.v1.${board}.all`), all);
        put(stored(`search.demand.v1.${board}.zero`), int(0, Math.ceil(all / 3)));
        put(stored(`search.demand.v1.${board}.other`), int(0, 3));
        put(stored(`search.demand.v1.${board}.otherzero`), int(0, 1));
      }
      for (const [term, w] of [["지갑", 5], ["에어팟", 4], ["학생증", 3], ["우산", 2], ["이어폰", 2], ["노트북", 1], ["텀블러", 1], ["안경", 0.4]] as const) {
        const board = ["all", "lost", "found"][int(0, 2)];
        put(stored(`search.term.v1.${board}.n.${term}`), Math.round(int(0, 2) * w * k));
        put(stored(`search.term.v1.${board}.z.${term}`), term === "에어팟" || term === "노트북" ? int(0, 2) : int(0, 1) * (rand() < 0.2 ? 1 : 0));
      }
    }
    if (i < 30) put(stored(`auth.login.hour.${String(int(9, 22)).padStart(2, "0")}`), int(1, 5) * k);
    if (i < 30) put(stored("auth.login.internal"), int(0, 2));
    if (i < 5) put(stored("auth.login.unclassified"), int(1, 3));
    if (i < 5) put("post_funnel.v1.lost.guest.login_excluded", int(0, 2));
    if (i < 14) {
      for (const board of ["lost", "found"]) {
        const enter = Math.round(int(board === "lost" ? 6 : 3, board === "lost" ? 14 : 8) * k);
        const start = Math.round(enter * 0.7), submit = Math.round(start * 0.6), ls = Math.round(submit * 0.8), ok = Math.round(ls * 0.75), done = Math.round(ok * 0.9);
        ([["enter", enter], ["start", start], ["submit", submit], ["login_start", ls], ["login_success", ok], ["complete", done]] as const).forEach(([s, n]) => put(`post_funnel.v1.${board}.guest.${s}`, n));
        const me = Math.round(int(1, 4) * k);
        ([["enter", me], ["start", me], ["submit", Math.max(0, me - 1)], ["complete", Math.max(0, me - 1)]] as const).forEach(([s, n]) => put(`post_funnel.v1.${board}.member.${s}`, n));
      }
    }
  });
  return rows;
}

const SEASON: Record<number, number> = { 1: 0.5, 2: 0.7, 3: 1.5, 4: 1.2, 5: 1.0, 6: 0.8, 7: 0.4, 8: 0.5, 9: 1.5, 10: 1.2, 11: 1.0, 12: 0.6 };

/** All counters of one scenario, one row per (day, metric); values fit PostgreSQL's int. */
export function generateScenario(scenario: SyntheticScenario): MetricRow[] {
  const spec = SYNTHETIC_SPECS[scenario];
  const { days } = windowOf(scenario);
  switch (scenario) {
    case "normal":
      return baseRows(days, spec.seed, () => 1);
    case "low_sample":
      // a handful of visits a day: whatever survives rounding is tiny
      return baseRows(days, spec.seed, () => 0.05);
    case "spike": {
      const start = 21; // three days, three weeks in
      return baseRows(days, spec.seed, (idx) => (idx >= start && idx < start + 3 ? 6 : 1));
    }
    case "long_trend":
      return baseRows(days, spec.seed, (idx, day) => (0.4 + (1.2 * idx) / days.length) * SEASON[Number(day.slice(5, 7))]);
    case "missing": {
      const gapFrom = days[20], gapTo = days[24];
      return baseRows(days, spec.seed, () => 1).filter(([day, metric]) => {
        if (day >= gapFrom && day <= gapTo) return false; // five days nothing was recorded
        if (metric.startsWith("post_funnel.")) return false; // a family that was never counted here
        if (/^(audience_v3\.)?search\.(term|demand)\./.test(metric)) return false;
        return true;
      });
    }
    case "error": {
      const rows = baseRows(days, spec.seed, () => 1);
      const bad = [days[3], days[10], days[17]];
      const out: MetricRow[] = [];
      for (const [day, metric, value] of rows) {
        if (bad.includes(day) && /\.device\.[a-z]+\.session$/.test(metric)) out.push([day, metric, value * 3]); // devices exceed total sessions
        else if (bad.includes(day) && /^post_funnel\.v1\.[a-z]+\.guest\.complete$/.test(metric)) out.push([day, metric, value + 40]); // completed more than entered
        else if (day === days[5] && /visit\.session\.(anon|member)$/.test(metric)) continue; // page views without any session
        else if (day === days[8] && metric === "audience_v3.visit.pv.anon") out.push([day, metric, INT_MAX - 100]); // near the int limit
        else out.push([day, metric, value]);
      }
      out.push([days[9], "audience_v3.visit.unknown.metric", 7]); // a name no report knows
      return out;
    }
  }
}
