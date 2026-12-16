import { LONGEST_SURFACE, PARTICLES, VOCABULARY, type VocabularyWord } from "./searchVocabulary";

// 검색어 통계 (운영 통계): what people search for, and which searches find
// nothing -- the demand the boards do not meet yet. Kept as anonymous daily
// totals per board (MetricDaily, the same batched write as the other
// counters; recorded by lib/metrics/searchDemand.ts, read by
// lib/metrics/searchDemandReport.ts). A search's text itself is never
// stored: only words from a fixed vocabulary of item names, brands, models,
// colors and plain details (lib/metrics/searchVocabulary.ts) are kept.
//
//   search.term.v1.<board>.n.<term>   searches made only of vocabulary words
//   search.term.v1.<board>.z.<term>   of those, searches that found nothing
//                                     without a narrowing filter (below)
//   search.term.v1.<board>.p.<term>   searches reduced to the term after
//                                     other words were dropped
//   search.demand.v1.<board>.all       every counted search
//   search.demand.v1.<board>.zero      of those, unfiltered zero-result ones
//   search.demand.v1.<board>.partial   searches some of whose words were
//                                     dropped (counted under .p. above)
//   search.demand.v1.<board>.other     searches with no vocabulary word:
//                                     nothing of their text is kept
//   search.demand.v1.<board>.otherzero of those, unfiltered zero-result ones
//   search.demand.v1.<board>.overflow  searches past an instance's daily
//                                     limit of distinct terms
//
// Minimum collection (docs/operations/search-demand.md):
// - Only vocabulary words, rewritten to their canonical form. Any other word
//   -- a name, a student or phone number, an e-mail or web address, a
//   sentence -- is dropped before anything is counted, whatever it is.
// - Numbers: one model number of at most three digits (아이폰 15, 갤럭시
//   s24) is kept, and only in a search that names a brand or model. No
//   number is kept when the search holds five or more digits of any script
//   in total (a split student or phone number).
// - Never with a user id, IP, device, post or time of day; nothing links two
//   searches to one person.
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
// default. A search reduced to its vocabulary words (.p.) adds no zero to
// the term: the dropped words may be why it found nothing.

export const SEARCH_TERM_PREFIX = "search.term.v1.";
export const SEARCH_DEMAND_PREFIX = "search.demand.v1.";
// addDailyCount files "search.*" names under this namespace
export const STORED_PREFIX = "audience_v3.";
export const MIN_TERM_COUNT = 3;
export const MAX_TERM_WORDS = 4;
// How much of a search is looked at (the boards accept 100 characters).
export const MAX_SEARCH_CHARS = 100;
const MAX_TOKEN_CHARS = 24;
const MAX_NUMBER_DIGITS_IN_SEARCH = 4;

export const SEARCH_BOARDS = ["lost", "found", "all"] as const;
export type SearchBoard = (typeof SEARCH_BOARDS)[number];
export const isSearchBoard = (v: unknown): v is SearchBoard => (SEARCH_BOARDS as readonly unknown[]).includes(v);

// What a search is counted as. `text` is the normalized search, used only
// in memory to tell a repeat of the same search (searchDemand.ts hashes it
// with a per-instance salt) and never stored. `term` is what may be stored:
// canonical vocabulary words joined by a space, or null when the search has
// none. `exact`: every word of the search was a vocabulary word.
export type SearchTerm = { text: string; term: string | null; exact: boolean };

export function normalizeSearchText(raw: string | null | undefined): string {
  if (!raw) return "";
  return Array.from(
    raw
      .normalize("NFKC")
      .toLowerCase()
      // "|" separates a counter's day and name in the batched write
      // (record.ts); control and format characters hide in pasted text
      .replace(/[\p{Cc}\p{Cf}|]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim(),
  )
    .slice(0, MAX_SEARCH_CHARS)
    .join("");
}

// One particle, or two in a row ("가방이요": 이 + 요).
// The second only after a word of two or more characters.
const isParticles = (s: string, last: string) =>
  PARTICLES.includes(s) || (last.length >= 2 && PARTICLES.some((p) => s.startsWith(p) && PARTICLES.includes(s.slice(p.length))));

type Piece = VocabularyWord | { word: string; kind: "number" };
// One model number: a letter at most, one to three ASCII digits, not part of
// a longer run of digits (NFKC has already made full-width digits ASCII).
const MODEL_NUMBER = /[a-z]?[0-9]{1,3}(?![0-9])/y;

// The vocabulary words (and model numbers) one word of a search is made of,
// or null when any part of it is not in the vocabulary. Words of two or
// more letters may be run together ("검정지갑", "아이폰15프로"); a one-letter
// word only stands alone; a particle may end the word ("지갑을").
function piecesOf(token: string, numbers: boolean): Piece[] | null {
  if (token.length > MAX_TOKEN_CHARS) return null;
  // The word itself, without one particle, or without two in a row -- the
  // second only from a base of two or more characters, so a one-character
  // word (a surname such as 공) never absorbs a name made of particles.
  const bases = [token];
  for (const p of PARTICLES) if (token.length > p.length && token.endsWith(p)) bases.push(token.slice(0, -p.length));
  for (const one of bases.slice(1)) {
    for (const p of PARTICLES) if (one.length > p.length + 1 && one.endsWith(p)) bases.push(one.slice(0, -p.length));
  }
  for (const base of bases) {
    const whole = VOCABULARY.get(base);
    if (whole) return [whole];
  }
  // reach[i]: the pieces that cover token[0, i), when any do
  const reach: (Piece[] | null)[] = Array.from({ length: token.length + 1 }, () => null);
  reach[0] = [];
  for (let i = 0; i < token.length; i++) {
    const before = reach[i];
    if (!before) continue;
    for (let len = Math.min(LONGEST_SURFACE, token.length - i); len >= 2; len--) {
      const word = VOCABULARY.get(token.slice(i, i + len));
      if (word && !reach[i + len]) reach[i + len] = [...before, word];
    }
    if (numbers && (i === 0 || !/[0-9]/.test(token[i - 1]))) {
      MODEL_NUMBER.lastIndex = i;
      const m = MODEL_NUMBER.exec(token);
      if (m && !reach[i + m[0].length]) reach[i + m[0].length] = [...before, { word: m[0], kind: "number" }];
    }
    if (i > 0 && isParticles(token.slice(i), before.at(-1)?.word ?? "") && before.length) return before;
  }
  return reach[token.length];
}

// The term a search is counted under (null: no words at all).
export function searchTermOf(raw: string | null | undefined): SearchTerm | null {
  const text = normalizeSearchText(raw);
  const tokens = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!tokens.length) return null;
  const numbersAllowed = (text.match(/\p{Nd}/gu)?.length ?? 0) <= MAX_NUMBER_DIGITS_IN_SEARCH;
  let exact = true;
  const pieces: Piece[] = [];
  for (const token of tokens) {
    const found = piecesOf(token, numbersAllowed);
    if (found) pieces.push(...found);
    else exact = false;
  }
  // A number is kept only beside a brand or model word, and only one.
  const modelNamed = pieces.some((p) => p.kind === "brand" || p.kind === "model");
  const words: string[] = [];
  let numberKept = false;
  for (const piece of pieces) {
    if (piece.kind === "number" && (!modelNamed || numberKept)) {
      exact = false;
      continue;
    }
    if (piece.kind === "number") numberKept = true;
    for (const word of piece.word.split(" ")) if (!words.includes(word)) words.push(word);
  }
  if (words.length > MAX_TERM_WORDS) {
    words.length = MAX_TERM_WORDS;
    exact = false;
  }
  return { text, term: words.length ? words.join(" ") : null, exact: exact && words.length > 0 };
}

const CANONICAL = new Set([...VOCABULARY.values()].flatMap((w) => w.word.split(" ")));
const STORED_NUMBER = /^[a-z]?[0-9]{1,3}$/;
// Could searchTermOf have produced this term? The report shows nothing
// else, whatever a row holds (rows written by other code, or by hand).
export function isVocabularyTerm(term: string): boolean {
  const words = term.split(" ");
  if (!words.length || words.length > MAX_TERM_WORDS) return false;
  return words.filter((w) => STORED_NUMBER.test(w)).length <= 1 && words.every((w) => CANONICAL.has(w) || STORED_NUMBER.test(w));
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
export function searchDemandCounts(o: SearchObservation, keepTerm = true, found: SearchTerm | null = searchTermOf(o.q)): [string, number][] | null {
  if (!isSearchBoard(o.board) || !found) return null;
  const zero = o.total === 0 && !o.filtered;
  const base = `${SEARCH_DEMAND_PREFIX}${o.board}.`;
  const counts: [string, number][] = [[`${base}all`, 1]];
  if (zero) counts.push([`${base}zero`, 1]);
  if (found.term === null) {
    counts.push([`${base}other`, 1]);
    if (zero) counts.push([`${base}otherzero`, 1]);
    return counts;
  }
  if (!found.exact) counts.push([`${base}partial`, 1]);
  if (!keepTerm) {
    counts.push([`${base}overflow`, 1]);
    return counts;
  }
  const term = `${SEARCH_TERM_PREFIX}${o.board}.`;
  if (!found.exact) counts.push([`${term}p.${found.term}`, 1]);
  else {
    counts.push([`${term}n.${found.term}`, 1]);
    if (zero) counts.push([`${term}z.${found.term}`, 1]);
  }
  return counts;
}
