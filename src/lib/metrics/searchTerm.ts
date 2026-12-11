// 검색어·미충족 수요 (운영 통계): which words people search for, and which
// of them find nothing -- the demand the boards do not meet yet. Kept as
// anonymous daily totals per board (MetricDaily, the same batched write as
// the other counters; recorded by lib/metrics/searchDemand.ts, read by
// lib/metrics/searchDemandReport.ts):
//
//   search.term.v1.<board>.n.<term>   searches for the term
//   search.term.v1.<board>.z.<term>   of those, searches that found nothing
//                                     without a narrowing filter (below)
//   search.demand.v1.<board>.all      every counted search (also the ones
//                                     whose words are not kept)
//   search.demand.v1.<board>.zero     of those, unfiltered zero-result ones
//   search.demand.v1.<board>.skip     searches whose words were not kept
//   search.demand.v1.<board>.overflow searches past an instance's daily
//                                     limit of distinct terms
//
// Minimum collection (docs/operations/search-demand.md):
// - Only the normalized words. Never with a user id, IP, device, post or
//   time of day; nothing links two searches to one person.
// - Words that may identify someone are not kept (counted as skip only):
//   five or more digits in a row (student numbers, phone numbers), anything
//   that looks like an e-mail or web address, and long sentences (over
//   MAX_TERM_CHARS characters or MAX_TERM_WORDS words -- natural-language
//   searches that may describe a person or a situation).
// - Term totals are deleted after SEARCH_TERM_RETENTION_DAYS (lib/retention,
//   daily run). The board totals have no words and stay.
// - A term is shown only once MIN_TERM_COUNT searches over the chosen
//   period name it (the report module enforces it; nothing below it leaves
//   that module).
//
// "Found nothing" is a zero total on the first page. It counts as unmet
// demand only without a narrowing filter (category, campus, date range):
// a filtered miss may just be the filter. The board's status filter is not
// counted as narrowing -- the boards apply an in-progress status by
// default.

export const SEARCH_TERM_PREFIX = "search.term.v1.";
export const SEARCH_DEMAND_PREFIX = "search.demand.v1.";
// addDailyCount files "search.*" names under this namespace
export const STORED_PREFIX = "audience_v3.";
export const MIN_TERM_COUNT = 3;
export const MAX_TERM_CHARS = 30;
export const MAX_TERM_WORDS = 4;

export const SEARCH_BOARDS = ["lost", "found", "all"] as const;
export type SearchBoard = (typeof SEARCH_BOARDS)[number];
export type SkipReason = "long" | "number" | "address";
export const isSearchBoard = (v: unknown): v is SearchBoard => (SEARCH_BOARDS as readonly unknown[]).includes(v);

const EDGE = "[\\s\"'`.,!?~·…()\\[\\]{}<>\\-_/\\\\|:;*#+=]+";
const EDGE_PUNCTUATION = new RegExp(`^${EDGE}|${EDGE}$`, "gu");
// Five or more digits with nothing but separators between them (spaces,
// punctuation of any kind): 60231234, 010-1234-5678, 010,1234,5678,
// "010 -1234 -5678". A letter between numbers breaks the run (아이폰 15 프로).
const DIGIT_RUN = /\d(?:[^\p{L}\d]*\d){4,}/u;
const ADDRESS = /@|https?:|www\.|:\/\/|\.(?:com|net|org|kr|io|me|ly)\b/iu;

// The term a search is counted under, or why its words are not kept
// (null: no words at all).
export function searchTermOf(raw: string | null | undefined): { term: string } | { skip: SkipReason } | null {
  if (!raw) return null;
  const text = raw
    .normalize("NFKC")
    .toLowerCase()
    // "|" separates a counter's day and name in the batched write
    // (record.ts): never part of a stored name
    .replace(/[\p{Cc}\p{Cf}|]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(EDGE_PUNCTUATION, "");
  if (!text) return null;
  if (DIGIT_RUN.test(text)) return { skip: "number" };
  if (ADDRESS.test(text)) return { skip: "address" };
  if (Array.from(text).length > MAX_TERM_CHARS || text.split(" ").length > MAX_TERM_WORDS) return { skip: "long" };
  return { term: text };
}

// Does the search narrow its results beyond the board (so a miss may be the
// filter's)? See the note above on status.
export function narrowsResults(params: Record<string, unknown>): boolean {
  return ["category", "categoryCode", "subcategory", "campus", "period", "from", "to", "eventFrom", "eventTo"].some((key) => {
    const value = params[key];
    return typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null;
  });
}

export type SearchObservation = { board: string; q: string | null | undefined; total: number; filtered: boolean };

// The counters one admitted search adds ([metric, n]; plain names).
// keepTerm=false: past the daily limit of new terms (board totals only).
export function searchDemandCounts(o: SearchObservation, keepTerm = true): [string, number][] | null {
  if (!isSearchBoard(o.board)) return null;
  const found = searchTermOf(o.q);
  if (!found) return null;
  const zero = o.total === 0 && !o.filtered;
  const base = `${SEARCH_DEMAND_PREFIX}${o.board}.`;
  const counts: [string, number][] = [[`${base}all`, 1]];
  if (zero) counts.push([`${base}zero`, 1]);
  if ("skip" in found) counts.push([`${base}skip`, 1]);
  else if (!keepTerm) counts.push([`${base}overflow`, 1]);
  else {
    counts.push([`${SEARCH_TERM_PREFIX}${o.board}.n.${found.term}`, 1]);
    if (zero) counts.push([`${SEARCH_TERM_PREFIX}${o.board}.z.${found.term}`, 1]);
  }
  return counts;
}
