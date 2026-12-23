"use server";
import { recordZeroResult } from "@/lib/metrics/zeroResult";

// 0건 화면의 다음 행동 (S-1): one fixed event name, nothing else. Only the
// two button presses come from the browser; "alert_created" is counted by
// the keyword-alert action itself after a real create.
export async function recordZeroResultAction(event: unknown): Promise<void> {
  if (event !== "alert" && event !== "lost_post") return;
  await recordZeroResult(event);
}
