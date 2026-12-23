import { beforeEach, describe, expect, it, vi } from "vitest";

let userAgent: string | null = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1";
let ip = "203.0.113.1";
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (name: string) => (name === "user-agent" ? userAgent : name === "x-forwarded-for" ? `${ip}, 10.0.0.1` : null) }),
}));
let ipCounter = 0;

const counts = new Map<string, number>();
let audience: "anon" | "member" | "internal" = "anon";
vi.mock("@/lib/metrics/record", () => ({
  addDailyCount: (metric: string, n = 1) => counts.set(metric, (counts.get(metric) ?? 0) + n),
  addDailyMinimum: (metric: string, n: number) => counts.set(metric, Math.min(counts.get(metric) ?? n, n)),
  currentAudience: async () => audience,
  recordRoleDimensions: async () => {},
}));

const { recordVisitsAction } = await import("./visitActions");

// The counters these tests compare exactly; visit.start.* (start hour, first
// screen), the page views by hour and 검색 성공 are checked on their own below.
const counted = () =>
  Object.fromEntries(
    [...counts].filter(([k]) => k !== "meta.first.utm_content_v1" && !k.startsWith("visit.start.") && !k.startsWith("visit.search_success.") && !/^visit\.(anon|member)\.hour\./.test(k)),
  );

beforeEach(() => {
  counts.clear();
  audience = "anon";
  userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1";
  ip = `203.0.113.${++ipCounter}`; // a fresh client per test (the per-minute limit is per client)
});

describe("방문 통계 server action", () => {
  it("leaves ordinary metrics intact but cannot activate Content on a non-live Production host", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    try {
      await recordVisitsAction([{ kind: "home", sessionStart: true, utmSource: "poster_qr", utmContent: "h_jonghap_guard_reg" }]);
      expect(counts.get("visit.utm_source.poster_qr")).toBe(1);
      expect(counts.get("visit.session.anon")).toBe(1);
      expect([...counts.keys()].some(k => k.startsWith("meta.first.") || k.startsWith("visit.utm_content_v1."))).toBe(false);
    } finally { vi.unstubAllEnvs(); }
  });
  it("does not activate the new interval for admins, bots, opt-out or an existing session", async () => {
    const event = { kind: "home", sessionStart: true };
    audience = "internal";
    await recordVisitsAction([event]);
    expect(counts.has("meta.first.utm_content_v1")).toBe(false);
    counts.clear(); audience = "anon"; userAgent = "HeadlessChrome";
    await recordVisitsAction([event]);
    expect(counts.size).toBe(0);
    userAgent = "Mozilla/5.0 Safari/604.1";
    await recordVisitsAction([event], { optedOut: true });
    await recordVisitsAction([{ ...event, sessionStart: false }]);
    expect(counts.has("meta.first.utm_content_v1")).toBe(false);
  });
  it("collects all four tags before login, counts Content/pair once and excludes administrators", async () => {
    const { landingTags, postLandingPath } = await import("@/lib/metrics/landing");
    const callback = postLandingPath("/found/new", { utm_source: "poster_qr", utm_medium: "offline", utm_campaign: "poster_2026_11", utm_content: "h_jonghap_guard_reg" });
    const tags = landingTags(`?callbackUrl=${encodeURIComponent(callback)}`);
    const event = { kind: "login", sessionStart: true, ref: "direct", utmSource: tags.get("utm_source"), utmMedium: tags.get("utm_medium"), utmCampaign: tags.get("utm_campaign"), utmContent: tags.get("utm_content") };
    await recordVisitsAction([event]);
    audience = "member";
    await recordVisitsAction([{ ...event, kind: "onboarding", sessionStart: false }, { ...event, kind: "write", sessionStart: false }]);
    expect(counts.get("visit.utm_content_v1.h_jonghap_guard_reg")).toBe(1);
    expect(counts.get("visit.utm_pair_v1.poster_2026_11.h_jonghap_guard_reg")).toBe(1);
    expect(counts.get("visit.utm_source.poster_qr")).toBe(1);
    expect(counts.get("visit.utm_medium.offline")).toBe(1);
    expect(counts.get("visit.utm_campaign.poster_2026_11")).toBe(1);
    const first = counts.get("meta.first.utm_content_v1");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(86400);
    expect([...counts.keys()].some(k => k === "meta.since.utm_content" || k.startsWith("visit.utm_content.") || k.startsWith("visit.utm_pair."))).toBe(false);
    audience = "internal";
    await recordVisitsAction([event]);
    expect(counts.get("visit.utm_content_v1.h_jonghap_guard_reg")).toBe(1);
    expect(counts.get("meta.first.utm_content_v1")).toBe(first);
  });

  it("bounds unknown Content/pairs and ignores invalid values without changing legacy sessions", async () => {
    await recordVisitsAction([
      { kind: "search", sessionStart: true, utmCampaign: "unknown_campaign", utmContent: "h_jonghap_guard_find" },
      { kind: "search", sessionStart: true, utmContent: "arbitrary_location" },
      { kind: "search", sessionStart: true, utmContent: "email@example.com" },
      { kind: "search", sessionStart: true },
    ]);
    expect(counts.get("visit.utm_content_v1.h_jonghap_guard_find")).toBe(1);
    expect(counts.get("visit.utm_content_v1.unregistered")).toBe(1);
    expect(counts.get("visit.utm_pair_v1.unregistered.unregistered")).toBe(2);
    expect(counts.get("visit.session.anon")).toBe(4);
    expect(counts.get("meta.first.utm_content_v1")).toBeLessThan(86400);
  });
  it("counts a poster registration campaign once through login and registration, excluding admins", async () => {
    const { landingTags, postLandingPath } = await import("@/lib/metrics/landing");
    const callback = postLandingPath("/found/new", { utm_source: "poster_qr", utm_medium: "offline", utm_campaign: "h_guard01_register" });
    const tags = landingTags(`?callbackUrl=${encodeURIComponent(callback)}`);
    const event = { kind: "login", sessionStart: true, ref: "direct", utmSource: tags.get("utm_source"), utmMedium: tags.get("utm_medium"), utmCampaign: tags.get("utm_campaign") };
    await recordVisitsAction([event]);
    audience = "member";
    await recordVisitsAction([{ ...event, kind: "onboarding", sessionStart: false }, { ...event, kind: "write", sessionStart: false }]);
    expect(counts.get("visit.utm_campaign.h_guard01_register")).toBe(1);
    expect(counts.get("visit.utm_source.poster_qr")).toBe(1);
    expect(counts.get("visit.utm_medium.offline")).toBe(1);
    expect(counts.get("visit.session.anon")).toBe(1);
    expect(counts.has("visit.session.member")).toBe(false);
    audience = "internal";
    await recordVisitsAction([event]);
    expect(counts.get("visit.utm_campaign.h_guard01_register")).toBe(1);
  });
  it("counts a signed-out session start with its referrer and UTM, then plain views", async () => {
    await recordVisitsAction([
      { kind: "home", sessionStart: true, ref: "everytime", utmSource: "everytime", utmCampaign: "launch" },
      { kind: "found", sessionStart: false },
      { kind: "post", sessionStart: false },
    ]);
    expect(counts.get("visit.start.page.home")).toBe(1);
    expect(counted()).toEqual({
      "visit.pv.anon": 3,
      "visit.page.home.anon": 1,
      "visit.page.found.anon": 1,
      "visit.page.post.anon": 1,
      "visit.session.anon": 1,
      "visit.ref.everytime": 1,
      "visit.utm_source.everytime": 1,
      "visit.utm_campaign.launch": 1,
      // 유입 경로: the session once, by source (UTM first) and login state / first screen
      "visit.src.utm.everytime.anon": 1,
      "visit.entry.utm.everytime.home": 1,
      "visit.device.mobile.pv": 3,
      "visit.device.mobile.session": 1,
    });
  });

  it("decides signed in / out on the server", async () => {
    audience = "member";
    await recordVisitsAction([{ kind: "lost", sessionStart: true, ref: "direct" }]);
    expect(counts.get("visit.pv.member")).toBe(1);
    expect(counts.get("visit.session.member")).toBe(1);
    expect(counts.has("visit.pv.anon")).toBe(false);
  });

  it("keeps admins' views apart", async () => {
    audience = "internal";
    await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "direct" }, { kind: "lost", sessionStart: false }]);
    expect(Object.fromEntries(counts)).toEqual({ "visit.internal.pv": 2, "visit.internal.session": 1 });
  });

  it("drops bots, unknown kinds, unsafe UTM values and anything past the per-call cap", async () => {
    userAgent = "Mozilla/5.0 (compatible; Googlebot/2.1)";
    await recordVisitsAction([{ kind: "home", sessionStart: true }]);
    expect(counts.size).toBe(0);

    userAgent = "Mozilla/5.0 Safari";
    await recordVisitsAction([
      { kind: "admin", sessionStart: false },
      { kind: "home", sessionStart: true, ref: "https://evil.example", utmSource: "<script>", utmCampaign: "에브리타임" },
      "not an object",
    ]);
    expect(counted()).toEqual({
      "visit.pv.anon": 1,
      "visit.page.home.anon": 1,
      "visit.session.anon": 1,
      "visit.ref.other": 1,
      "visit.src.ref.other.anon": 1,
      "visit.entry.ref.other.home": 1,
      "visit.device.other.pv": 1,
      "visit.device.other.session": 1,
    });

    counts.clear();
    await recordVisitsAction(Array.from({ length: 50 }, () => ({ kind: "home", sessionStart: false })));
    expect(counts.get("visit.pv.anon")).toBe(20);

    counts.clear();
    await recordVisitsAction("nonsense");
    await recordVisitsAction([]);
    expect(counts.size).toBe(0);
  });

  it("an opted-out browser: admin views stay internal, anyone else's are dropped", async () => {
    audience = "internal";
    expect(await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "direct" }], { optedOut: true })).toEqual({ admin: true });
    expect(Object.fromEntries(counts)).toEqual({ "visit.internal.pv": 1, "visit.internal.session": 1 });

    counts.clear();
    for (const who of ["anon", "member"] as const) {
      audience = who;
      expect(await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "direct" }], { optedOut: true })).toEqual({ admin: false });
    }
    expect(counts.size).toBe(0);

    // not opted out: counted as usual, and the reply says "not an admin"
    expect(await recordVisitsAction([{ kind: "home", sessionStart: false }])).toEqual({ admin: false });
    expect(Object.fromEntries([...counts].filter(([k]) => !k.startsWith("visit.member.hour.")))).toEqual({ "visit.pv.member": 1, "visit.page.home.member": 1, "visit.device.mobile.pv": 1 });
    expect([...counts.keys()].filter((k) => k.startsWith("visit.member.hour."))).toHaveLength(1); // 사용자 통계: by hour
  });

  it("counts page views by KST hour and login state at each view (member + anon = all views); admins stay out", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-16T05:30:00Z")); // 14:30 KST
      await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "direct" }, { kind: "lost", sessionStart: false }]);
      audience = "member";
      vi.setSystemTime(new Date("2026-10-16T14:59:59Z")); // 23:59 KST
      await recordVisitsAction([{ kind: "post", sessionStart: false }]);
      audience = "internal";
      await recordVisitsAction([{ kind: "post", sessionStart: false }]);
      const hourly = Object.fromEntries([...counts].filter(([k]) => /^visit\.[a-z]+\.hour\./.test(k)));
      // (visit.start.hour.14: the session that began then -- a separate measure)
      expect(hourly).toEqual({ "visit.anon.hour.14": 2, "visit.member.hour.23": 1, "visit.start.hour.14": 1 });
      expect(hourly["visit.anon.hour.14"] + hourly["visit.member.hour.23"]).toBe(counts.get("visit.pv.anon")! + counts.get("visit.pv.member")!);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps one client at 60 events a minute, without affecting another client", async () => {
    for (let i = 0; i < 5; i++) await recordVisitsAction(Array.from({ length: 20 }, () => ({ kind: "home", sessionStart: false })));
    expect(counts.get("visit.pv.anon")).toBe(60);
    ip = "198.51.100.77";
    await recordVisitsAction([{ kind: "home", sessionStart: false }]);
    expect(counts.get("visit.pv.anon")).toBe(61);
  });

  it("counts at most 30 distinct UTM campaigns a day; later new ones as etc", async () => {
    for (let i = 0; i < 40; i++) {
      ip = `192.0.2.${i}`;
      await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "direct", utmCampaign: `spam${i}` }]);
    }
    const campaigns = [...counts.keys()].filter((k) => k.startsWith("visit.utm_campaign."));
    expect(campaigns.length).toBeLessThanOrEqual(31);
    expect(counts.get("visit.utm_campaign.etc")).toBeGreaterThanOrEqual(10);
    // an already-seen campaign keeps its own name
    ip = "192.0.2.250";
    await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "direct", utmCampaign: "spam0" }]);
    expect(counts.get("visit.utm_campaign.spam0")).toBe(2);
  });

  it("splits the same views and sessions by device, never adding to the totals", async () => {
    userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
    await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "direct" }, { kind: "lost", sessionStart: false }], { touch: true });
    expect(counts.get("visit.device.tablet.session")).toBe(1); // iPadOS: Mac User-Agent with a touch screen
    expect(counts.get("visit.device.tablet.pv")).toBe(2);
    expect(counts.get("visit.pv.anon")).toBe(2);
    expect(counts.get("visit.session.anon")).toBe(1);

    counts.clear();
    ip = "198.51.100.9";
    await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "direct" }]); // same Mac, no touch
    expect(counts.get("visit.device.pc.session")).toBe(1);

    counts.clear();
    audience = "internal";
    await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "direct" }]);
    expect([...counts.keys()].some((k) => k.startsWith("visit.device."))).toBe(false); // admins stay out
  });

  it("counts start hour and first screen with each session, and applies flow reports on their own day", async () => {
    await recordVisitsAction([{ kind: "lost", sessionStart: true, ref: "direct" }], {
      flow: [
        { day: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), init: true, to: { first: "lost", exit: "lost", pages: "1", dur: "lt10s", hour: 10 } },
        { day: "2000-01-01", init: true, to: { first: "lost", exit: "lost", pages: "1", dur: "lt10s", hour: 10 } }, // too old: dropped
      ],
    });
    expect(counts.get("visit.start.page.lost")).toBe(1);
    expect([...counts.keys()].filter((k) => k.startsWith("visit.start.hour.")).length).toBe(1);
    expect(counts.get("visit.flow.sessions.mobile")).toBe(1);
    expect(counts.get("visit.flow.exit.lost.mobile")).toBe(1);

    // a report without page views (a backgrounded tab) is accepted too
    counts.clear();
    ip = "198.51.100.30";
    const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    const s1 = { first: "lost", exit: "lost", pages: "1", dur: "lt10s", hour: 10 };
    await recordVisitsAction([], { flow: [{ day: today, from: s1, to: { ...s1, dur: "30to60s" }, durSec: 40 }] });
    expect(Object.fromEntries(counts)).toEqual({
      "visit.flow.dur.lt10s.mobile": -1,
      "visit.flow.dur.30to60s.mobile": 1,
      "visit.flow.dursec.mobile": 40,
    });

    // admins and opted-out browsers: nothing
    counts.clear();
    audience = "internal";
    await recordVisitsAction([], { flow: [{ day: today, init: true, to: s1 }] });
    expect(counts.size).toBe(0);
  });

  it("유입 경로: one count per session start, UTM before the referrer, sources adding up to sessions", async () => {
    await recordVisitsAction([
      { kind: "post", sessionStart: true, ref: "instagram", utmSource: "poster_qr", utmMedium: "offline" },
      { kind: "home", sessionStart: false, ref: "google" }, // same session: not a new inflow
      { kind: "found", sessionStart: true, ref: "direct" },
      { kind: "lost", sessionStart: true, ref: "naver", utmSource: "010-1234-5678", utmMedium: "https://x.y" }, // invalid tags dropped
    ]);
    const src = [...counts].filter(([k]) => k.startsWith("visit.src."));
    expect(Object.fromEntries(src)).toEqual({ "visit.src.utm.poster_qr.anon": 1, "visit.src.ref.direct.anon": 1, "visit.src.ref.naver.anon": 1 });
    expect(src.reduce((a, [, n]) => a + n, 0)).toBe(counts.get("visit.session.anon"));
    expect(counts.get("visit.entry.utm.poster_qr.post")).toBe(1);
    expect(counts.get("visit.entry.ref.direct.found")).toBe(1);
    expect(counts.get("visit.utm_medium.offline")).toBe(1);
    expect([...counts.keys()].some((k) => k.includes("1234") || k.includes("https"))).toBe(false);
    // the referrer counter itself is unchanged by UTM
    expect(counts.get("visit.ref.instagram")).toBe(1);

    counts.clear();
    audience = "internal";
    await recordVisitsAction([{ kind: "home", sessionStart: true, ref: "everytime", utmSource: "everytime" }]);
    expect([...counts.keys()].filter((k) => k.startsWith("visit.src.") || k.startsWith("visit.entry."))).toEqual([]);
  });

  it("화면 이동: one count per continuing view under its previous screen kind, fixed names only, admins out", async () => {
    await recordVisitsAction([
      { kind: "home", sessionStart: true, from: "search" }, // a session start never carries a step
      { kind: "search", sessionStart: false, from: "home" },
      { kind: "post", sessionStart: false, from: "search" },
      { kind: "post", sessionStart: false, from: "post" },
      { kind: "write", sessionStart: false, from: "admin" }, // admin screens are not a step source
      { kind: "write", sessionStart: false, from: "/post/123" }, // not a kind: dropped
      { kind: "write", sessionStart: false }, // no previous screen in this tab
    ]);
    const steps = Object.fromEntries([...counts].filter(([k]) => k.startsWith("visit.step.")));
    expect(steps).toEqual({ "visit.step.home.search": 1, "visit.step.search.post": 1, "visit.step.post.post": 1 });
    expect(counts.get("visit.pv.anon")).toBe(7); // page views are unchanged

    counts.clear();
    audience = "internal";
    await recordVisitsAction([{ kind: "search", sessionStart: false, from: "home" }]);
    expect([...counts.keys()].some((k) => k.startsWith("visit.step."))).toBe(false);
  });

  it("검색 성공: search screen views, and only post views the browser marked; fixed names, admins and opt-out out", async () => {
    await recordVisitsAction([
      { kind: "search", sessionStart: true },
      { kind: "post", sessionStart: false, from: "search", searchHit: true },
      { kind: "post", sessionStart: false, from: "post" }, // not marked
      { kind: "home", sessionStart: false, searchHit: true }, // only a post view can be a hit
      { kind: "post", sessionStart: false, searchHit: "yes" }, // only `true`
      { kind: "search", sessionStart: false, from: "post" },
    ]);
    const success = Object.fromEntries([...counts].filter(([k]) => k.startsWith("visit.search_success.")));
    expect(success).toEqual({ "visit.search_success.v1.search": 2, "visit.search_success.v1.detail": 1 });

    for (const [who, optedOut] of [["internal", false], ["member", true]] as const) {
      counts.clear();
      audience = who;
      await recordVisitsAction([{ kind: "search", sessionStart: true }, { kind: "post", sessionStart: false, searchHit: true }], { optedOut });
      expect([...counts.keys()].some((k) => k.startsWith("visit.search_success."))).toBe(false);
    }
  });
});
