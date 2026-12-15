import { recordZeroResultAction } from "@/app/zeroResultActions";

// Browser side of the 0건 화면 counters (S-1, lib/metrics/zeroResult.ts):
// nothing is sent from a browser that turned statistics off (설정 → 통계 수집
// 거부, the same key VisitBeacon and postFunnelClient read).

export function statsOptedOut(): boolean {
  try {
    return localStorage.getItem("mju-find:stats-opt-out") === "1";
  } catch {
    return true; // storage blocked: treat as opted out
  }
}

export function trackZeroResult(event: "alert" | "lost_post"): void {
  if (statsOptedOut()) return;
  void recordZeroResultAction(event).catch(() => {});
}
