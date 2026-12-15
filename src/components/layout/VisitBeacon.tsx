"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { landingTags } from "@/lib/metrics/landing";

import { recordVisitsAction } from "@/app/visitActions";
import { ACTIVITY_THROTTLE_MS, changesBuckets, markSent, pendingUpdate, type FlowRecord, type FlowUpdate } from "@/lib/metrics/flow";
import { creditSearch, parseSearchMark, type SearchMark } from "@/lib/metrics/searchSuccess";
import { pageKindOf, refSourceOf, sanitizeUtm, SESSION_IDLE_MS, MAX_EVENTS_PER_CALL, stepFrom, type PageKind, type VisitEvent } from "@/lib/metrics/visits";

// 방문 통계 beacon (운영 통계). One event per page the browser actually shows
// (a path change -- filter or page changes on the same screen are not new
// views); prefetches never run this. Events are queued and sent together a
// moment after the last one, off the rendering path, so a quick series of
// navigations is one server call. The queue lives in sessionStorage: a full
// page load (a refresh, a plain link) that cuts the wait short leaves it
// for the next page in the same tab to send, and backgrounding the tab
// sends it at once. An event is taken off the queue just before it is sent
// and put back if the request fails, so it is lost only when the tab closes
// with it in flight; it is sent twice only if the server handled a request
// whose reply never arrived (rare).
//
// Visit session: kept only in this browser (localStorage: the last view's
// time and KST day). Nothing identifying is sent -- just whether this view
// starts a session, and for that first view the referrer category and the
// UTM tags (source, medium, campaign; validated values only).
//
// 방문 시간·이탈 (lib/metrics/flow.ts): this browser also keeps its current
// session's own summary in localStorage -- start time, first and last
// screen kind, how many screens, last confirmed activity (a page view, or
// input while the tab is visible; a background tab adds nothing) -- and
// each report carries only what changed since the last one. When the next
// session starts here, the previous one is reported as ended. localStorage
// (not the tab's sessionStorage) so a tab closed before it could report is
// still reported on the next visit.
//
// 화면 이동 (lib/metrics/transitions.ts): a view that continues the session
// in the same tab also carries the kind of the tab's previous screen (kept
// in this tab's sessionStorage), so the server can add one to the "from ->
// to" daily total. Nothing else about the path is sent or stored.
//
// Not counted: browsers driven by automation (navigator.webdriver) and admin
// pages. An opted-out browser ("내 방문 통계에서 제외" on /admin/stats) still
// sends its views, flagged: the server counts them as internal while an admin
// is signed in and drops them otherwise. The opt-out turns on by itself the
// first time an admin is seen in this browser (the server's reply), and stays
// after sign-out; once someone sets it by hand, that choice is kept.
export const STATS_OPT_OUT_KEY = "mju-find:stats-opt-out";
export const STATS_OPT_OUT_SET_KEY = "mju-find:stats-opt-out-set";
export const STATS_OPT_OUT_EVENT = "mju-find:stats-opt-out";

// First time an admin uses this browser: exclude it by default (not if a
// choice was already made here).
export function defaultOptOutForAdmin() {
  try {
    if (window.localStorage.getItem(STATS_OPT_OUT_SET_KEY)) return;
    window.localStorage.setItem(STATS_OPT_OUT_KEY, "1");
    window.localStorage.setItem(STATS_OPT_OUT_SET_KEY, "admin-default");
  } catch {
    return; // no storage: nothing to remember
  }
  window.dispatchEvent(new Event(STATS_OPT_OUT_EVENT));
}

function optedOut(): boolean {
  try {
    return window.localStorage.getItem(STATS_OPT_OUT_KEY) === "1";
  } catch {
    return false;
  }
}
const SESSION_KEY = "mju-find:visit";
const FLOW_KEY = "mju-find:visit-flow";
const QUEUE_KEY = "mju-find:visit-queue";
// 화면 이동: this tab's last screen kind and when (sessionStorage, per tab).
const PREV_KEY = "mju-find:visit-prev";
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const SEND_DELAY_MS = 1500;
const kstDay = (ms: number) => new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);

let timer: ReturnType<typeof setTimeout> | null = null;
let lastPath: { path: string; at: number } | null = null;
let memorySession: number | null = null; // when storage is unavailable
let memoryQueue: VisitEvent[] = []; // when storage is unavailable
let memoryPrev: { kind: PageKind; at: number } | null = null; // when storage is unavailable

// The tab's previous screen, replaced by this one.
function swapPrevious(kind: PageKind, now: number): { kind: unknown; at: unknown } | null {
  let prev: { kind: unknown; at: unknown } | null = memoryPrev;
  try {
    const raw = window.sessionStorage.getItem(PREV_KEY);
    prev = raw ? (JSON.parse(raw) as { kind: unknown; at: unknown }) : null;
    window.sessionStorage.setItem(PREV_KEY, JSON.stringify({ kind, at: now }));
  } catch {
    memoryPrev = { kind, at: now };
  }
  return prev;
}
// 검색 성공 (lib/metrics/searchSuccess.ts): this tab's last search screen
// view (time, and whether a detail view has already been credited to it).
const SEARCH_MARK_KEY = "mju-find:visit-search";
let memorySearchMark: SearchMark | null = null; // when storage is unavailable

function readSearchMark(): SearchMark | null {
  try {
    const raw = window.sessionStorage.getItem(SEARCH_MARK_KEY);
    return raw ? parseSearchMark(JSON.parse(raw)) : null;
  } catch {
    return memorySearchMark;
  }
}

function writeSearchMark(mark: SearchMark) {
  try {
    window.sessionStorage.setItem(SEARCH_MARK_KEY, JSON.stringify(mark));
  } catch {
    memorySearchMark = mark;
  }
}

// A search screen view starts a new window; a detail view inside it is
// marked once.
function noteSearchStep(kind: PageKind, now: number): boolean {
  if (kind === "search") {
    writeSearchMark({ at: now, hit: false });
    return false;
  }
  if (kind !== "post") return false;
  const { hit, next } = creditSearch(readSearchMark(), now);
  if (next) writeSearchMark(next);
  return hit;
}
let unloading = false;
let lastActivityNote = 0;

type FlowStore = { current: FlowRecord | null; closing: FlowRecord | null };
let memoryFlow: FlowStore = { current: null, closing: null };

function readFlow(): FlowStore {
  try {
    const raw = window.localStorage.getItem(FLOW_KEY);
    return raw ? (JSON.parse(raw) as FlowStore) : { current: null, closing: null };
  } catch {
    return memoryFlow;
  }
}

function writeFlow(store: FlowStore) {
  try {
    window.localStorage.setItem(FLOW_KEY, JSON.stringify(store));
  } catch {
    memoryFlow = store;
  }
}

function notePageView(kind: PageKind, now: number, sessionStart: boolean) {
  const store = readFlow();
  if (sessionStart) {
    // the previous session ends here; reported with the next send
    if (store.current && !store.current.closed) store.closing = store.current;
    store.current = { day: kstDay(now), start: now, first: kind, last: kind, pages: 1, active: now, sent: null, sentDur: 0 };
  } else if (store.current && !store.current.closed) {
    store.current = { ...store.current, last: kind, pages: store.current.pages + 1, active: now };
  }
  // (a session already running before this tracking began is left alone:
  // its first screen is unknown, so it starts with the next session)
  writeFlow(store);
}

function lastViewAt(): number {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    return raw ? ((JSON.parse(raw) as { last?: number }).last ?? 0) : 0;
  } catch {
    return memorySession ?? 0;
  }
}

// Input on a visible page: the session is still being used. Only within the
// session's own idle window and day, so it never stretches past its end.
function noteActivity() {
  const now = Date.now();
  if (document.visibilityState !== "visible" || now - lastActivityNote < ACTIVITY_THROTTLE_MS) return;
  lastActivityNote = now;
  const store = readFlow();
  const current = store.current;
  if (!current || current.closed || current.day !== kstDay(now) || now - lastViewAt() > SESSION_IDLE_MS) return;
  store.current = { ...current, active: Math.max(current.active, now) };
  writeFlow(store);
}

// One flow report in flight at a time (per tab), so a failed one can be
// taken back safely: nothing else was marked on top of it.
let flowInFlightSince = 0;
const FLOW_IN_FLIGHT_MAX_MS = 20_000;

type FlowTaken = { updates: FlowUpdate[]; closing: FlowRecord | null; before: FlowRecord | null; after: FlowRecord | null };

// Changes to report, marked as sent when taken (see restoreFlow for a
// failed request). `bucketsOnly`: a report the tab sends on its own (it was
// backgrounded, no page views waiting) goes only if a session moves between
// buckets -- seconds alone wait for the next report.
function takeFlowUpdates(bucketsOnly: boolean): FlowTaken | null {
  if (flowInFlightSince && Date.now() - flowInFlightSince < FLOW_IN_FLIGHT_MAX_MS) return null;
  const store = readFlow();
  const taken: FlowTaken = { updates: [], closing: null, before: null, after: null };
  if (store.closing) {
    const update = pendingUpdate(store.closing, true);
    if (update) taken.updates.push(update);
    taken.closing = store.closing;
    store.closing = null;
  }
  if (store.current && !store.current.closed) {
    const update = pendingUpdate(store.current);
    if (update && (!bucketsOnly || changesBuckets(update) || taken.updates.length)) {
      taken.updates.push(update);
      taken.before = store.current;
      store.current = markSent(store.current, update);
      taken.after = store.current;
    }
  }
  if (!taken.updates.length && !taken.closing) return null;
  writeFlow(store);
  return taken;
}

// The request failed: take the marks back, so the next report starts from
// what the server really has (unless this browser moved on meanwhile).
function restoreFlow(taken: FlowTaken) {
  const store = readFlow();
  if (taken.closing && !store.closing) store.closing = taken.closing;
  if (taken.before && taken.after && store.current?.start === taken.after.start && store.current.sentDur === taken.after.sentDur) {
    store.current = { ...store.current, sent: taken.before.sent, sentDur: taken.before.sentDur };
  }
  writeFlow(store);
}

function hasPendingFlow(): boolean {
  const store = readFlow();
  const update = store.current && !store.current.closed ? pendingUpdate(store.current) : null;
  return !!store.closing || (!!update && changesBuckets(update));
}

function readQueue(): VisitEvent[] {
  try {
    const raw = window.sessionStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as VisitEvent[]) : [];
  } catch {
    return memoryQueue;
  }
}

function writeQueue(events: VisitEvent[]) {
  // A long-unsent queue (a tab backgrounded offline) is capped, oldest dropped.
  const capped = events.slice(-MAX_EVENTS_PER_CALL * 3);
  try {
    if (capped.length) window.sessionStorage.setItem(QUEUE_KEY, JSON.stringify(capped));
    else window.sessionStorage.removeItem(QUEUE_KEY);
  } catch {
    memoryQueue = capped;
  }
}

function send() {
  if (timer) clearTimeout(timer);
  timer = null;
  const queue = readQueue();
  const taken = takeFlowUpdates(queue.length === 0);
  if (queue.length === 0 && !taken) return;
  const batch = queue.slice(0, MAX_EVENTS_PER_CALL);
  writeQueue(queue.slice(MAX_EVENTS_PER_CALL));
  if (taken) flowInFlightSince = Date.now();
  // touch: whether this browser has a touch screen -- the one detail the
  // server can't see, needed to tell an iPad (Mac User-Agent) from a Mac.
  recordVisitsAction(batch, { optedOut: optedOut(), touch: navigator.maxTouchPoints > 1, flow: taken?.updates ?? [] })
    .then((reply) => {
      if (taken) flowInFlightSince = 0;
      if (reply?.admin) defaultOptOutForAdmin();
    })
    .catch(() => {
      // The request failed (offline, timed out): put the views back in front
      // of the queue and take the flow marks back, so both go with the next
      // report -- together, so sessions and their flow stay in step.
      writeQueue([...batch, ...readQueue()]);
      if (taken) {
        restoreFlow(taken);
        flowInFlightSince = 0;
      }
    });
  if (queue.length > MAX_EVENTS_PER_CALL) timer = setTimeout(send, SEND_DELAY_MS);
}

function schedule(delay = SEND_DELAY_MS) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(send, delay);
}

function startsSession(now: number): boolean {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    const prev = raw ? (JSON.parse(raw) as { last?: number; day?: string }) : null;
    window.localStorage.setItem(SESSION_KEY, JSON.stringify({ last: now, day: kstDay(now) }));
    return !prev?.last || now - prev.last > SESSION_IDLE_MS || prev.day !== kstDay(now);
  } catch {
    const fresh = memorySession === null || now - memorySession > SESSION_IDLE_MS;
    memorySession = now;
    return fresh;
  }
}

export function VisitBeacon() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname) return;
    if (navigator.webdriver) return;
    const kind = pageKindOf(pathname);
    if (!kind) return;
    const now = Date.now();
    // The same screen reported twice in a row within 2s (a remount) is one view.
    if (lastPath && lastPath.path === pathname && now - lastPath.at < 2000) return;
    lastPath = { path: pathname, at: now };

    const event: VisitEvent = { kind, sessionStart: startsSession(now) };
    const from = stepFrom(swapPrevious(kind, now), event.sessionStart, now);
    if (from) event.from = from;
    if (noteSearchStep(kind, now)) event.searchHit = true;
    notePageView(kind, now, event.sessionStart);
    if (event.sessionStart) {
      const params = landingTags(window.location.search);
      event.ref = refSourceOf(document.referrer, window.location.host);
      event.utmSource = sanitizeUtm(params.get("utm_source"));
      event.utmMedium = sanitizeUtm(params.get("utm_medium"));
      event.utmCampaign = sanitizeUtm(params.get("utm_campaign"));
      event.utmContent = sanitizeUtm(params.get("utm_content"));
    }
    writeQueue([...readQueue(), event]);
    schedule();
  }, [pathname]);

  useEffect(() => {
    // Left by the previous page in this tab (it unloaded before sending), or
    // an earlier visit's session summary that never got reported.
    if (readQueue().length || hasPendingFlow()) schedule(300);
    // Backgrounding the tab: send now (the page stays alive). Unloading
    // (pagehide comes first) keeps the queue for the next page instead --
    // a request started while unloading is usually cut off.
    const onPageHide = () => {
      unloading = true;
    };
    const onPageShow = () => {
      unloading = false;
    };
    const onHide = () => {
      if (document.visibilityState === "hidden" && !unloading) send();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onHide);
    const activity = ["pointerdown", "keydown", "scroll", "touchstart"] as const;
    for (const type of activity) window.addEventListener(type, noteActivity, { passive: true });
    return () => {
      for (const type of activity) window.removeEventListener(type, noteActivity);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  return null;
}
