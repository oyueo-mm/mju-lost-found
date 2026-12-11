import { createHmac } from "node:crypto";
import { after } from "next/server";

import { prisma } from "@/lib/db/prisma";
import { addDailyCount, currentAudience, firstSeen } from "./record";

// 검색어·미충족 수요 (운영 통계): which words are searched for, and which of
// them found nothing, as anonymous daily totals only -- "this word was
// searched N times on this KST day, M of them with no result". Rules:
// - Never linked to a person: no user id, no IP, no session, no time of day,
//   no board or filter. A total is one MetricDaily row per (day, word).
// - Only a short plain word passes (normalizeSearchTerm): anything that can
//   carry a person's data -- a phone or student number, an e-mail, a link, a
//   long sentence -- is dropped, not stored in part.
// - Shown to admins only from MIN_SHOWN_COUNT searches in the chosen range;
//   a rarer word (possibly one person's) is hidden and only counted.
// - Kept SEARCH_TERM_RETENTION_DAYS (lib/retention/policy.ts), then deleted.
// - Admins' own searches are not counted. Recording never fails a request.

export const SEARCH_TERM_PREFIX = "terms.q.";
export const ZERO_TERM_PREFIX = "terms.zero.";
export const MIN_SHOWN_COUNT = 3;
export const MAX_TERM_LENGTH = 20;
export const MAX_TERM_WORDS = 4;
// Distinct new words one instance records per KST day: bounds row growth
// against a flood of random queries (known words keep counting).
export const MAX_NEW_TERMS_PER_INSTANCE_DAY = 300;

// A plain, short word or two. Lower-cased, one space between words.
// Returns null for anything that must not be kept.
export function normalizeSearchTerm(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const term = raw.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  const length = [...term].length;
  if (length < 2 || length > MAX_TERM_LENGTH) return null;
  // letters, digits, spaces, hyphen and underscore only ("|" would also break
  // the batched write's key format; "@", ":" and "/" mark e-mails and links)
  if (!/^[\p{L}\p{N} _-]+$/u.test(term) || !/\p{L}/u.test(term)) return null;
  if (term.split(" ").length > MAX_TERM_WORDS) return null;
  // phone, student, card and serial numbers: any run of 4+ digits, or 5+
  // digits in all ("아이폰 15" and "갤럭시 s24" stay)
  if (/\d{4,}/.test(term) || (term.match(/\d/g)?.length ?? 0) >= 5) return null;
  return term;
}

const seenTerms = new Map<string, Set<string>>();
function admitNewTerm(day: string, term: string): boolean {
  for (const key of seenTerms.keys()) if (key !== day) seenTerms.delete(key);
  let set = seenTerms.get(day);
  if (!set) seenTerms.set(day, (set = new Set()));
  if (set.has(term)) return true;
  if (set.size >= MAX_NEW_TERMS_PER_INSTANCE_DAY) return false;
  set.add(term);
  return true;
}

// Counts one search (first page only, by the caller) and, when it found
// nothing, one unmet search. Must be called inside a request; swallows every
// error. `total` is the number of results the search found.
export function recordSearchTerm(raw: string | null | undefined, total: number): Promise<void> {
  const term = normalizeSearchTerm(raw);
  if (!term || !Number.isFinite(total)) return Promise.resolve();
  const task = (async () => {
    try {
      if ((await currentAudience()) === "internal") return;
      // The same word seen again within seconds (refresh, double render,
      // back/forward) counts once; held in memory as a hash only.
      const signature = createHmac("sha256", "search-term-dedupe").update(term).digest("base64url");
      if (!firstSeen(`${signature}:${total > 0 ? "hit" : "zero"}`)) return;
      const day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      if (!admitNewTerm(day, term)) return;
      addDailyCount(`${SEARCH_TERM_PREFIX}${term}`, 1, day);
      if (total <= 0) addDailyCount(`${ZERO_TERM_PREFIX}${term}`, 1, day);
    } catch {
      // Outside a request (scripts, tests) or an unreachable session: no data.
    }
  })();
  try {
    after(() => task);
  } catch {
    // Outside a request nothing keeps the process for the write.
  }
  return task;
}

// ---------- read side ----------

export type SearchTermRow = { term: string; searches: number; zero: number; zeroRate: number };
export type SearchTermReport = {
  since: string | null; // first day with search words (null: not measured yet)
  minCount: number; // a word is shown from this many searches in the range
  popular: SearchTermRow[]; // most searched first
  unmet: SearchTermRow[]; // most searches with no result first (zero >= minCount)
  shownTerms: number;
  hiddenTerms: number; // words below the threshold: counted, never named
};

// From summed counters (metric name -> total over the range). Unknown names
// and negative totals are ignored.
export function searchTermReportOf(totals: Iterable<[string, number]>, since: string | null, minCount = MIN_SHOWN_COUNT, limit = 20): SearchTermReport {
  const rows = new Map<string, { searches: number; zero: number }>();
  const entry = (term: string) => rows.get(term) ?? rows.set(term, { searches: 0, zero: 0 }).get(term)!;
  for (const [metric, raw] of totals) {
    const n = Math.max(0, Math.floor(Number(raw) || 0));
    if (!n) continue;
    if (metric.startsWith(SEARCH_TERM_PREFIX)) entry(metric.slice(SEARCH_TERM_PREFIX.length)).searches += n;
    else if (metric.startsWith(ZERO_TERM_PREFIX)) entry(metric.slice(ZERO_TERM_PREFIX.length)).zero += n;
  }
  const shown: SearchTermRow[] = [];
  let hidden = 0;
  for (const [term, { searches, zero }] of rows) {
    // a term stored by an old rule can never be shown: it must pass again
    const total = Math.max(searches, zero);
    if (total < minCount || normalizeSearchTerm(term) !== term) hidden += 1;
    else shown.push({ term, searches: total, zero: Math.min(zero, total), zeroRate: Math.min(zero, total) / total });
  }
  const byTerm = (a: SearchTermRow, b: SearchTermRow) => a.term.localeCompare(b.term);
  return {
    since,
    minCount,
    popular: [...shown].sort((a, b) => b.searches - a.searches || byTerm(a, b)).slice(0, limit),
    unmet: shown.filter((r) => r.zero >= minCount).sort((a, b) => b.zero - a.zero || b.zeroRate - a.zeroRate || byTerm(a, b)).slice(0, limit),
    shownTerms: shown.length,
    hiddenTerms: hidden,
  };
}

const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
const MAX_ROWS = 1000;

// `from` inclusive, `until` exclusive, both KST "YYYY-MM-DD". A missing table
// or an unreachable DB reads as "not measured".
export async function loadSearchTerms(from: string, until: string): Promise<SearchTermReport> {
  try {
    const first = await prisma.metricDaily.findFirst({
      where: { metric: { startsWith: SEARCH_TERM_PREFIX } },
      orderBy: { day: "asc" },
      select: { day: true },
    });
    const since = first ? first.day.toISOString().slice(0, 10) : null;
    if (!since || since >= until) return searchTermReportOf([], since);
    const start = since > from ? since : from;
    const sum = (prefix: string) =>
      prisma.metricDaily.groupBy({
        by: ["metric"],
        where: { day: { gte: dateOf(start), lt: dateOf(until) }, metric: { startsWith: prefix } },
        _sum: { value: true },
        orderBy: { _sum: { value: "desc" } },
        take: MAX_ROWS,
      });
    const [searched, zero] = await Promise.all([sum(SEARCH_TERM_PREFIX), sum(ZERO_TERM_PREFIX)]);
    return searchTermReportOf([...searched, ...zero].map((r) => [r.metric, r._sum.value ?? 0] as [string, number]), since);
  } catch {
    return searchTermReportOf([], null);
  }
}
