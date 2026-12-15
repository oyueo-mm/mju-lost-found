import { sendStatusChecks } from "@/lib/posts/statusCheck";
import { prunePushOutbox } from "@/lib/push/service";
import { cleanExpiredChatRealtimeGrants } from "@/lib/chat/realtimeGrants";
import { NextRequest } from "next/server";
import { z } from "zod";

import { jsonError, jsonOk, requireAdminForApi, withErrorHandling } from "@/lib/moderation/http";
import { setGoogleTestMode } from "@/lib/settings/service";
import { runRetention } from "@/lib/retention/service";
import { sweepUnattachedUploads } from "@/lib/images/uploadIntents";
import { hasImagePurgeApi } from "@/lib/images/imageCache";
import { recordCapacity } from "@/lib/metrics/record";
import { recordAdminActivity } from "@/lib/admin/activityLog";
import { fetchVercelFeed, hasVercelToken, storeVercelFeed } from "@/lib/devstats/vercel";

const patchSettingsSchema = z.object({
  googleTestModeEnabled: z.boolean(),
});

// PATCH /api/admin/settings { googleTestModeEnabled: boolean }
// -- currently the only mutable app-wide setting (see schema.prisma's
// AppSettings model). requireAdminForApi() is the actual security
// boundary here (re-verifies a fresh DB-sourced isAdmin, never a
// client-supplied claim) -- the admin page hiding this control from a
// non-admin is UX only, same convention every other admin mutation in
// this app already follows.
export const PATCH = withErrorHandling(async (request: NextRequest) => {
  const auth = await requireAdminForApi("settings.manage");
  if ("response" in auth) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "잘못된 요청 본문입니다.");
  }

  const parsed = patchSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다.");
  }

  const result = await setGoogleTestMode(auth.user, parsed.data.googleTestModeEnabled);
  if (result.kind === "forbidden") return jsonError(403, "관리자 권한이 필요합니다.");
  await recordAdminActivity(auth.user.id, "settings.update");
  return jsonOk(result.data);
});

// GET /api/admin/settings -- the daily clean-up of 회원탈퇴 보유정책
// (lib/retention/service.ts), called by Vercel Cron (vercel.json). It lives
// in this existing route file because the Hobby plan caps a deployment at 12
// serverless functions and a new route (or a route-specific config such as
// maxDuration, which splits it into its own function) would be a 13th. Not an admin
// endpoint: Vercel sends `Authorization: Bearer <CRON_SECRET>`; anything
// else is refused, and without a configured secret nothing runs at all.
export const GET = withErrorHandling(async (request: NextRequest) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return jsonError(503, "CRON_SECRET is not configured.");
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return jsonError(401, "Unauthorized");

  const result = await runRetention();
  await cleanExpiredChatRealtimeGrants();
  // 운영 통계: the daily DB/Storage size snapshot rides on this same cron.
  const capacity = await recordCapacity();
  // 배포 이력: with a Vercel API token, the day's deployments are kept
  // before Vercel's retention removes them (one list request a day, on this
  // same cron -- no polling). Never fails the clean-up.
  let deployments: number | null = null;
  if (hasVercelToken()) {
    const feed = await fetchVercelFeed().catch(() => null);
    if (feed?.ok) {
      await storeVercelFeed(feed).catch(() => {});
      deployments = feed.deployments.length;
    }
  }
  // 오래된 글 상태 확인 알림 (R-3): in-app only, bounded, once per post and
  // mark (lib/posts/statusCheck.ts). Never fails the clean-up.
  const statusChecks = await sendStatusChecks().catch(() => null);
  // 채팅 웹 푸시: delivery rows older than 7 days (never fails the clean-up)
  const pushOutboxPruned = await prunePushOutbox().catch(() => null);
  // Security audit A-3: uploads never attached within a day are removed
  // (bounded per run; never fails the clean-up).
  const unattachedUploads = await sweepUnattachedUploads().catch(() => null);
  // 이미지 캐시 제거: whether this deployment's functions can purge the
  // image cache at all (lib/images/imageCache.ts) -- a daily check that
  // deletes nothing, readable before any photo is deleted.
  const imageCachePurge = hasImagePurgeApi() ? "available" : "unavailable";
  console.log("retention run", JSON.stringify({ ...result, capacity, deployments, statusChecks, pushOutboxPruned, unattachedUploads, imageCachePurge }));
  return jsonOk(result);
});
