import { SESSION_IDLE_MS } from "./visits";

// 검색 성공 (S-2, docs/SERVICE_IMPROVEMENT_CANDIDATES.md): of the search
// screen views, how many were followed -- in the same tab, within
// SEARCH_SUCCESS_WINDOW_MS -- by opening a post's detail screen. One search
// screen view is credited at most once, so the rate never passes 100%.
//
// Only two daily totals with fixed names are kept (MetricDaily, the same
// batched write as the other visit counters, so admins and opted-out
// browsers stay out the same way): no query, post id, path or person.
// The browser keeps the tab's last search view time in sessionStorage
// (components/layout/VisitBeacon) and marks the first detail view after it.
//
// What it is not: opening a detail is not finding the item. Searches inside
// the 분실물·습득물 boards are not search screen views (a query change on the
// same screen is not a new view), so this is the 검색 화면 only. A detail
// opened in a new tab usually starts without the tab's search time and is
// missed; a duplicated tab (or one with an opener) may copy sessionStorage
// and credit the same search twice, and a crafted request can add to the
// numerator (bounded by the visit rate limit) -- a rate past 100% means that.
// A detail credited just after midnight counts on the new day while its
// search view counted on the day before.

export const SEARCH_SUCCESS_WINDOW_MS = SESSION_IDLE_MS; // 30 minutes
// addDailyCount files "visit.*" under the audience_v3 namespace
export const SEARCH_SUCCESS_PREFIX = "visit.search_success.v1.";
export const SEARCH_SUCCESS_METRICS = { search: `${SEARCH_SUCCESS_PREFIX}search`, detail: `${SEARCH_SUCCESS_PREFIX}detail` } as const;
export const STORED_SEARCH_SUCCESS = { search: `audience_v3.${SEARCH_SUCCESS_METRICS.search}`, detail: `audience_v3.${SEARCH_SUCCESS_METRICS.detail}` } as const;

// The tab's last search screen view, as VisitBeacon keeps it.
export type SearchMark = { at: number; hit: boolean };

export function parseSearchMark(raw: unknown): SearchMark | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { at, hit } = raw as Record<string, unknown>;
  return typeof at === "number" && Number.isFinite(at) ? { at, hit: hit === true } : null;
}

// Whether a detail view at `now` credits the tab's last search view, and the
// mark to keep afterwards (null: leave it as it is).
export function creditSearch(mark: SearchMark | null, now: number): { hit: boolean; next: SearchMark | null } {
  if (!mark || mark.hit) return { hit: false, next: null };
  const age = now - mark.at;
  if (age < 0 || age > SEARCH_SUCCESS_WINDOW_MS) return { hit: false, next: null };
  return { hit: true, next: { at: mark.at, hit: true } };
}

export type SearchSuccess = {
  since: string | null; // first KST day with search screen views counted here (null: not measured yet)
  searches: number; // search screen views
  detail: number; // of those, followed by a detail view within the window
};

// From summed counters (stored or plain names). Unknown names are ignored.
export function searchSuccessOf(totals: Iterable<[string, number]>, since: string | null): SearchSuccess {
  const out: SearchSuccess = { since, searches: 0, detail: 0 };
  for (const [metric, raw] of totals) {
    const n = Math.max(0, Number(raw) || 0);
    if (metric === STORED_SEARCH_SUCCESS.search || metric === SEARCH_SUCCESS_METRICS.search) out.searches += n;
    else if (metric === STORED_SEARCH_SUCCESS.detail || metric === SEARCH_SUCCESS_METRICS.detail) out.detail += n;
  }
  return out;
}
