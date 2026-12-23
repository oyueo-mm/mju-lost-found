"use server";

import { createHash } from "node:crypto";
import { registeredAttribution } from "@/lib/metrics/qrRegistry";
import { headers } from "next/headers";

import { addDailyCount, addDailyMinimum, currentAudience, recordRoleDimensions } from "@/lib/metrics/record";
import { CONTENT_FIRST, CONTENT_PREFIX, CONTENT_PAIR_PREFIX, isContentCollectionHost } from "@/lib/metrics/contentMeasurement";
import { flowCounterChanges, parseFlowUpdate } from "@/lib/metrics/flow";
import { SEARCH_SUCCESS_METRICS } from "@/lib/metrics/searchSuccess";
import { STEP_PREFIX } from "@/lib/metrics/transitions";
import { channelOf, deviceOf, isBotUserAgent, isPageKind, isRefSource, MAX_EVENTS_PER_CALL, sanitizeUtm } from "@/lib/metrics/visits";

// 방문 통계: page views from components/layout/VisitBeacon (real browser
// renders only -- a prefetch never runs it). A server action, not a new API
// route: the Hobby plan's function cap is used up (see next.config.ts).
// Every value is re-checked here against the fixed lists in
// lib/metrics/visits.ts; anything else is dropped. Only per-day counters
// are written (MetricDaily, batched after the response); nothing identifies
// the visitor.
//
// Counters (all "visit.*"):
//   pv.<aud>                    page views          aud = anon | member
//   page.<kind>.<aud>           page views by page kind
//   session.<aud>               visit sessions started
//   ref.<source>                sessions by referrer category
//   utm_source.<v>, utm_medium.<v>, utm_campaign.<v>   sessions with UTM tags
//   src.<channel>.<aud>          sessions by source (utm.<v> if a valid
//                               utm_source, else ref.<category>) and login
//                               state at the first view -- one per session,
//                               so they add up to session.<aud>
//   entry.<channel>.<kind>       the same sessions by source and first screen
//   internal.pv                 admins' page views (kept out of the above)
//   device.<kind>.pv, device.<kind>.session   the same page views / sessions
//                               by device class (lib/metrics/visits.ts
//                               deviceOf) -- a split of pv / session, never
//                               added to them
//   start.hour.<HH>, start.page.<kind>   sessions by KST start hour / first
//                               screen (counted with session.<aud>)
//   member.hour.<HH>, anon.hour.<HH>   page views by KST hour, signed in /
//                               signed out (anon: from 시간대 분석's release)
//   flow.*                      방문 시간·이탈 (lib/metrics/flow.ts): each
//                               session's latest end screen, duration,
//                               page count and end hour, moved between
//                               buckets as the browser reports changes
//   step.<from>.<to>            화면 이동 (lib/metrics/transitions.ts): views
//                               that continue a session in the same tab, by
//                               the tab's previous screen kind and this one
//                               (16 x 16 fixed names at most)
//
// A browser opted out ("내 방문 통계에서 제외", on by default once an admin
// has signed in there) still sends its views with `optedOut`: signed in as
// an admin they count as internal.pv as before; otherwise (signed out, or a
// member account on that browser) they are dropped. The reply tells the
// beacon when the viewer is an admin, so it can turn the opt-out on.
//
// Abuse limits (per server instance, memory only): at most
// MAX_EVENTS_PER_MINUTE events per client per minute (the client is a
// truncated hash of the forwarded IP, never stored), and at most
// MAX_UTM_VALUES distinct UTM sources / campaigns a day -- later new values
// are counted as "etc". Every counter name is from a fixed list or one of
// those capped values, and all writes go through the existing batched
// write (one statement every 20 s at most), so no request pattern can
// multiply DB writes or grow the table without bound.
const MAX_EVENTS_PER_MINUTE = 60;
const MAX_UTM_VALUES = 30;
// A report carries at most the ending session and the current one.
const MAX_FLOW_UPDATES = 3;
const recentByClient = new Map<string, { start: number; count: number }>();
const utmSeen = new Map<string, Set<string>>();

function admit(client: string, wanted: number, now = Date.now()): number {
  let entry = recentByClient.get(client);
  if (!entry || now - entry.start > 60_000) {
    entry = { start: now, count: 0 };
    recentByClient.set(client, entry);
    if (recentByClient.size > 5000) {
      for (const [key, value] of recentByClient) if (now - value.start > 60_000) recentByClient.delete(key);
    }
  }
  const allowed = Math.max(0, Math.min(wanted, MAX_EVENTS_PER_MINUTE - entry.count));
  entry.count += allowed;
  return allowed;
}

function cappedUtm(kind: "source" | "medium" | "campaign", value: string, day: string): string {
  const key = `${day}|${kind}`;
  let seen = utmSeen.get(key);
  if (!seen) {
    for (const k of utmSeen.keys()) if (!k.startsWith(day)) utmSeen.delete(k);
    seen = new Set();
    utmSeen.set(key, seen);
  }
  if (seen.has(value)) return value;
  if (seen.size >= MAX_UTM_VALUES) return "etc";
  seen.add(value);
  return value;
}

export async function recordVisitsAction(
  events: unknown,
  options?: { optedOut?: boolean; touch?: boolean; flow?: unknown },
): Promise<{ admin: boolean } | void> {
  try {
    if (!Array.isArray(events)) return;
    const flows = Array.isArray(options?.flow) ? options.flow.slice(0, MAX_FLOW_UPDATES) : [];
    if (events.length === 0 && flows.length === 0) return;
    const requestHeaders = await headers();
    const collectContent = isContentCollectionHost(requestHeaders.get("host"), process.env.VERCEL_ENV);
    if (isBotUserAgent(requestHeaders.get("user-agent"))) return;
    const ip = (requestHeaders.get("x-forwarded-for") ?? requestHeaders.get("x-real-ip") ?? "").split(",")[0].trim();
    const client = createHash("sha256").update(`visit-limit:${ip}`).digest("base64url").slice(0, 16);
    // A report without page views (the tab was backgrounded) costs one.
    const admitted = admit(client, Math.max(1, Math.min(events.length, MAX_EVENTS_PER_CALL)));
    if (admitted === 0) return;
    const audience = await currentAudience();
    if (audience === "unclassified") return { admin: false };
    let internalPv = 0, internalSessions = 0;
    if (audience !== "internal" && options?.optedOut === true) return { admin: false };
    const kstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const day = kstNow.toISOString().slice(0, 10);
    const device = deviceOf(requestHeaders.get("user-agent"), requestHeaders.get("sec-ch-ua-mobile"), options?.touch === true);

    for (const raw of events.slice(0, admitted)) {
      if (typeof raw !== "object" || raw === null) continue;
      const event = raw as Record<string, unknown>;
      if (!isPageKind(event.kind)) continue;
      if (event.kind === "admin" && audience !== "internal") continue;
      if (audience === "internal") {
        internalPv++; if (event.sessionStart === true) internalSessions++;
        addDailyCount("visit.internal.pv");
        if (event.sessionStart === true) addDailyCount("visit.internal.session");
        continue;
      }
      addDailyCount(`visit.pv.${audience}`);
      addDailyCount(`visit.page.${event.kind}.${audience}`);
      addDailyCount(`visit.device.${device}.pv`);
      // 사용자 통계 / 시간대 분석: page views by KST hour and login state,
      // judged at each view (a visit that signs in midway counts from that
      // point on); member + anon = all page views of that hour
      addDailyCount(`visit.${audience}.hour.${String(kstNow.getUTCHours()).padStart(2, "0")}`);
      // 검색 성공: search screen views, and the detail views the browser marked
      // as the first one within the window after its tab's last search view
      if (event.kind === "search") addDailyCount(SEARCH_SUCCESS_METRICS.search);
      else if (event.kind === "post" && event.searchHit === true) addDailyCount(SEARCH_SUCCESS_METRICS.detail);
      if (event.sessionStart !== true) {
        // 화면 이동: the same tab moved here from that screen kind
        if (isPageKind(event.from) && event.from !== "admin") addDailyCount(`${STEP_PREFIX}${event.from}.${event.kind}`);
        continue;
      }
      addDailyCount(`visit.session.${audience}`);
      // No legacy marker/counter writes. First ordinary observations are saved
      // atomically with this release's counters, even without a Content tag.
      if (collectContent) addDailyMinimum(CONTENT_FIRST, kstNow.getUTCHours() * 3600 + kstNow.getUTCMinutes() * 60 + kstNow.getUTCSeconds(), day);
      addDailyCount(`visit.device.${device}.session`);
      addDailyCount(`visit.start.hour.${String(kstNow.getUTCHours()).padStart(2, "0")}`);
      addDailyCount(`visit.start.page.${event.kind}`);
      const ref = isRefSource(event.ref) ? event.ref : "other";
      addDailyCount(`visit.ref.${ref}`);
      const utmSource = sanitizeUtm(typeof event.utmSource === "string" ? event.utmSource : null);
      const utmMedium = sanitizeUtm(typeof event.utmMedium === "string" ? event.utmMedium : null);
      const utmCampaign = sanitizeUtm(typeof event.utmCampaign === "string" ? event.utmCampaign : null);
      const source = utmSource ? cappedUtm("source", utmSource, day) : null;
      if (source) addDailyCount(`visit.utm_source.${source}`);
      if (utmMedium) addDailyCount(`visit.utm_medium.${cappedUtm("medium", utmMedium, day)}`);
      if (utmCampaign) addDailyCount(`visit.utm_campaign.${cappedUtm("campaign", utmCampaign, day)}`);
      const utmContent = sanitizeUtm(typeof event.utmContent === "string" ? event.utmContent : null);
      if (utmContent && collectContent) {
        // Finite registry keys, without changing the legacy 30-value caps.
        // Untrusted values/pairs share one bucket; there is no N×M expansion.
        const tracked = registeredAttribution(utmCampaign, utmContent);
        addDailyCount(`${CONTENT_PREFIX}${tracked.content}`);
        addDailyCount(`${CONTENT_PAIR_PREFIX}${tracked.pair}`);
      }
      // 유입 경로: the same session once, by source and login state, and by
      // source and first screen (the capped UTM value keeps the names bounded)
      const channel = channelOf(ref, source);
      addDailyCount(`visit.src.${channel}.${audience}`);
      addDailyCount(`visit.entry.${channel}.${event.kind}`);
    }
    // 방문 시간·이탈: admins' sessions stay out, like their page views.
    if (audience !== "internal") {
      for (const raw of flows) {
        const update = parseFlowUpdate(raw, day);
        if (!update) continue;
        for (const [metric, n] of flowCounterChanges(update, device)) addDailyCount(metric, n, update.day);
      }
    }
    if (audience === "internal") await recordRoleDimensions([{ metric: "visit.internal.pv", n: internalPv }, { metric: "visit.internal.session", n: internalSessions }]);
    return { admin: audience === "internal" };
  } catch {
    // Statistics never fail a visit.
  }
}
