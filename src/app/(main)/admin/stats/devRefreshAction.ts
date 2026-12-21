"use server";

import { revalidatePath, revalidateTag } from "next/cache";

import { requireAdmin } from "@/lib/auth/session";
import { resetCommitFeedBackoff } from "@/lib/devstats/github";
import { resetLiveBackoff } from "@/lib/devstats/live";
import { resetVercelBackoff } from "@/lib/devstats/vercel";

export type DevRefreshState = { error: string } | { ok: true; at: string };

// Same gate as the 개발 통계 tab itself (a full administrator, re-read on
// every call). Marks the tab's four outside reads stale; the next view
// fetches them again. The pause keeps a held-down button from turning into
// a stream of GitHub / Vercel requests (limits are shared by every admin).
const MIN_GAP_MS = 20_000;
let lastRefresh = 0;

export async function refreshDevStatsAction(): Promise<DevRefreshState> {
  await requireAdmin();
  const now = Date.now();
  if (now - lastRefresh < MIN_GAP_MS) return { error: "방금 갱신했습니다. 잠시 뒤 다시 눌러 주세요." };
  lastRefresh = now;
  for (const tag of ["github-commit-feed", "github-branch-head", "vercel-deployment-feed", "live-production-version"]) revalidateTag(tag, { expire: 0 });
  resetCommitFeedBackoff();
  resetVercelBackoff();
  resetLiveBackoff();
  revalidatePath("/admin/stats");
  return { ok: true, at: new Date(now).toISOString() };
}
