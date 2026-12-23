import { createHash, randomBytes } from "node:crypto";
import { headers } from "next/headers";

import { addDailyCount, currentAudience, keepMetricsTask, kstDay } from "./record";
import { isSearchBoard, searchDemandCounts, searchTermOf, type SearchObservation } from "./searchTerm";
import { isBotUserAgent } from "./visits";

export { narrowsResults } from "./searchTerm";

// Recording side of 검색어 통계 (what is counted, and why no search text is
// ever kept: lib/metrics/searchTerm.ts).
// - Admins (and unclassified sign-ins) are left out like every visit
//   counter; so are bots. Callers count only a query's first page.
// - The same search from the same client (network + browser) counts once
//   per REPEAT_WINDOW_MS on a server instance (a refresh, back/forward,
//   paging back to page 1, the page and the search API both reporting it),
//   and one client adds at most MAX_TERMS_PER_CLIENT searches a day -- held
//   as a salted hash in this instance's memory only, never stored, dropped
//   at the next day. A person searching the same words on several days
//   still counts each time; what is stored is only vocabulary words, so a
//   repeated search can raise an item's count but never put a person's
//   words in view.
// - At most MAX_NEW_TERMS_PER_DAY distinct terms a day per instance become
//   counter names; later new terms count in the board totals only, so no
//   request pattern can grow the table without bound.

export const MAX_TERMS_PER_CLIENT = 50;
export const REPEAT_WINDOW_MS = 30 * 60 * 1000;
export const MAX_NEW_TERMS_PER_DAY = 500;
const MAX_SEEN = 20_000;

const salt = randomBytes(16);
let limitsDay = "";
const seen = new Map<string, number>(); // hashed (client, board, words) -> last time counted
const perClient = new Map<string, number>(); // hashed client -> searches counted today
const termsToday = new Set<string>(); // "<board>.<term>" counted today on this instance

function resetFor(day: string) {
  if (limitsDay === day) return;
  limitsDay = day;
  seen.clear();
  perClient.clear();
  termsToday.clear();
}

const hashOf = (...parts: string[]) => createHash("sha256").update(salt).update(parts.join("\u0000")).digest("base64url").slice(0, 22);

// Admission for one observation: not a repeat of the same search by the
// same client within REPEAT_WINDOW_MS, within the client's daily share, and
// may its term (vocabulary words; null: none) still become a counter name
// today? The client is the network and browser together (a campus network
// is shared by many people). `text` is the normalized search, only hashed.
export function admitSearch(
  client: string,
  board: string,
  text: string,
  term: string | null,
  day: string,
  now = Date.now(),
): { count: boolean; keepTerm: boolean } {
  resetFor(day);
  const who = hashOf("client", client);
  const key = hashOf("search", client, board, text);
  const last = seen.get(key);
  if (last !== undefined && now - last < REPEAT_WINDOW_MS) return { count: false, keepTerm: false };
  const used = perClient.get(who) ?? 0;
  if (used >= MAX_TERMS_PER_CLIENT) return { count: false, keepTerm: false };
  if (last === undefined && seen.size >= MAX_SEEN) return { count: false, keepTerm: false };
  seen.set(key, now);
  perClient.set(who, used + 1);
  if (term === null) return { count: true, keepTerm: false };
  const name = `${board}.${term}`;
  if (termsToday.has(name)) return { count: true, keepTerm: true };
  if (termsToday.size >= MAX_NEW_TERMS_PER_DAY) return { count: true, keepTerm: false };
  termsToday.add(name);
  return { count: true, keepTerm: true };
}

// Records one first-page search with its result total. Call it while the
// request is being handled (it reads the request's headers and sign-in at
// once); writing happens after the response and never fails the search.
export function recordSearchDemand(o: SearchObservation): void {
  if (!isSearchBoard(o.board)) return;
  let found: ReturnType<typeof searchTermOf>;
  try {
    found = searchTermOf(o.q);
  } catch {
    return; // statistics never fail a search
  }
  if (!found) return;
  const task = (async () => {
    try {
      const h = await headers();
      if (isBotUserAgent(h.get("user-agent"))) return false;
      const audience = await currentAudience();
      if (audience !== "anon" && audience !== "member") return false;
      const network = (h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "").split(",")[0].trim() || "unknown";
      const day = kstDay();
      const admitted = admitSearch(`${network}\u0000${h.get("user-agent") ?? ""}`, o.board, found.text, found.term, day);
      if (!admitted.count) return false;
      for (const [metric, n] of searchDemandCounts(o, admitted.keepTerm, found) ?? []) addDailyCount(metric, n, day);
      return true;
    } catch {
      return false; // statistics never fail a search
    }
  })();
  try {
    keepMetricsTask(task);
  } catch {
    // outside the metrics runtime (scripts, tests): nothing to keep alive
  }
}
