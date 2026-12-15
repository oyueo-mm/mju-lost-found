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

export async function recordZeroResult(event: unknown): Promise<boolean> {
  if (!isZeroResultEvent(event)) return false;
  try {
    const audience = await currentAudience();
    if (audience !== "anon" && audience !== "member") return false;
    // a double tap or a replayed request within a few seconds counts once (per client, in memory)
    const forwarded = (await headers()).get("x-forwarded-for") ?? "";
    const client = createHash("sha256").update(`zero-result:${forwarded.split(",")[0].trim()}`).digest("base64url").slice(0, 16);
    if (!firstSeen(`zero-result:${client}:${event}`)) return false;
    addDailyCount(`${ZERO_RESULT_PREFIX}${event}`);
    return true;
  } catch {
    return false; // statistics never fail the page
  }
}
