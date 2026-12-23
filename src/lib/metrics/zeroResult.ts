import { createHash } from "node:crypto";
import { headers } from "next/headers";

import { addDailyCount, currentAudience, firstSeen } from "./record";
import { isZeroResultEvent, ZERO_RESULT_PREFIX } from "./zeroResultCodes";

// 0건 화면의 다음 행동 (S-1, docs/SERVICE_IMPROVEMENT_CANDIDATES.md): how often
// someone who found nothing took the next step offered there. Daily totals
// with fixed names only -- conversion.zero_result.v1.<event> -- no query,
// no post, no person. Admins, test-mode accounts and browsers that opted out
// of statistics (checked in the browser) are left out, like the visit
// counters. Event names: ./zeroResultCodes.ts.

// The browser call needs no sign-in, so besides the few-seconds dedupe a
// client (hashed address, this instance's memory only) is counted at most
// ZERO_RESULT_MAX_PER_HOUR times an hour -- checked before the session is
// read, so a script cannot make each call cost a database read either.
// Across instances a script can still add a little; these are rough counts.
export const ZERO_RESULT_MAX_PER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;
const recentByClient = new Map<string, { start: number; count: number }>();
export function admitZeroResult(client: string, now = Date.now()): boolean {
  let entry = recentByClient.get(client);
  if (!entry || now - entry.start > HOUR_MS) {
    entry = { start: now, count: 0 };
    recentByClient.set(client, entry);
    if (recentByClient.size > 5000) {
      for (const [key, value] of recentByClient) if (now - value.start > HOUR_MS) recentByClient.delete(key);
    }
  }
  if (entry.count >= ZERO_RESULT_MAX_PER_HOUR) return false;
  entry.count += 1;
  return true;
}

export async function recordZeroResult(event: unknown): Promise<boolean> {
  if (!isZeroResultEvent(event)) return false;
  try {
    const forwarded = (await headers()).get("x-forwarded-for") ?? "";
    const client = createHash("sha256").update(`zero-result:${forwarded.split(",")[0].trim()}`).digest("base64url").slice(0, 16);
    if (!admitZeroResult(client)) return false;
    const audience = await currentAudience();
    if (audience !== "anon" && audience !== "member") return false;
    // a double tap or a replayed request within a few seconds counts once (per client, in memory)
    if (!firstSeen(`zero-result:${client}:${event}`)) return false;
    addDailyCount(`${ZERO_RESULT_PREFIX}${event}`);
    return true;
  } catch {
    return false; // statistics never fail the page
  }
}
