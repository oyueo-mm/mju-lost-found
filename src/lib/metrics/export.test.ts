import { inflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

const { datasetsOf, toCsv, toSheets, toXlsx, CAVEATS } = await import("./export");
const { buildCsv, crc32, safeText } = await import("./xlsx");
const { categoryReport } = await import("./categories");
type Report = import("./report").Report;

// A three-day report: 10/14 is before 방문 통계 began (미측정), 10/15 partial.
function fakeReport(): Report {
  const range = { from: "2026-10-14", until: "2026-10-17", unit: "day" as const };
  const n = (a: number | null, b: number | null, c: number | null) => [a, b, c];
  const core = {
    signups: n(1, 4, 2),
    active: n(null, 9, 5),
    lost: n(0, 1, 0),
    found: n(2, 0, 1),
    searchKeyword: n(null, 1, 3),
    searchSemantic: n(null, 3, 0),
    searchImage: n(null, 0, 1),
    recommend: n(null, 0, 2),
    chatRooms: n(0, 1, 0),
    messages: n(0, 5, 2),
    completed: n(1, 0, 1),
  };
  const visit = {
    pvAnon: n(null, 71, 20),
    pvMember: n(null, 38, 10),
    sessionAnon: n(null, 21, 6),
    sessionMember: n(null, 0, 2),
    searchAnon: n(null, 0, 2),
    searchMember: n(null, 0, 1),
    internalPv: n(null, 58, 3),
  };
  const coverage = Object.fromEntries(
    [...Object.keys(core), ...Object.keys(visit)].map((k) => [k, ["signups", "lost", "found", "chatRooms", "messages", "completed"].includes(k) ? ["full", "full", "full"] : ["none", "partial", "full"]]),
  );
  const totals = Object.fromEntries(
    Object.entries({ ...core, ...visit }).map(([k, v]) => [k, v.reduce<number>((a, x) => a + (x ?? 0), 0)]),
  ) as Report["totals"];
  totals.active = 12;
  return {
    range,
    buckets: ["2026-10-14", "2026-10-15", "2026-10-16"],
    generatedAt: "2026-10-16 09:30",
    today: "2026-10-16",
    core,
    visit,
    completedByType: { lost: n(1, 0, 0), found: n(0, 0, 1) },
    coverage: coverage as Report["coverage"],
    totals,
    totalCoverage: Object.fromEntries(Object.entries(coverage).map(([k, c]) => [k, c[0] === "full" ? "full" : "partial"])) as Report["totalCoverage"],
    breakdown: {
      pages: [{ kind: "home", anon: 40, member: 8 }],
      refs: [
        { source: "everytime", sessions: 17 },
        { source: "direct", sessions: 12 },
      ],
      utmSources: [{ value: "everytime", sessions: 5 }],
      utmCampaigns: [{ value: "-launch", sessions: 2 }],
    },
    internalSearches: 0,
    flow: {
      startSince: "2026-10-16",
      since: "2026-10-16",
      coverage: "partial",
      startCoverage: "partial",
      startHour: Array.from({ length: 24 }, (_, h) => (h === 10 ? 3 : h === 21 ? 2 : 0)),
      endHour: Array.from({ length: 24 }, (_, h) => (h === 10 ? 2 : h === 22 ? 2 : 0)),
      startDow: [0, 0, 0, 0, 5, 0, 0],
      endDow: [0, 0, 0, 0, 4, 0, 0],
      firstPage: { home: 3, lost: 2 },
      exitPage: { post: 2, home: 1, found: 1 },
      pageViewsSinceFlow: { post: 4, home: 5, found: 2, lost: 3 },
      exitByDevice: { mobile: { post: 2, home: 1 }, pc: { found: 1 }, tablet: {}, other: {} },
      paths: [
        { first: "home", last: "post", sessions: 2 },
        { first: "home", last: "home", sessions: 1 },
      ],
      duration: { lt10s: 1, "10to30s": 0, "30to60s": 1, "1to3m": 2, "3to5m": 0, "5to10m": 0, "10mplus": 0 },
      durationByDevice: {
        mobile: { lt10s: 1, "10to30s": 0, "30to60s": 0, "1to3m": 2, "3to5m": 0, "5to10m": 0, "10mplus": 0 },
        pc: { lt10s: 0, "10to30s": 0, "30to60s": 1, "1to3m": 0, "3to5m": 0, "5to10m": 0, "10mplus": 0 },
        tablet: { lt10s: 0, "10to30s": 0, "30to60s": 0, "1to3m": 0, "3to5m": 0, "5to10m": 0, "10mplus": 0 },
        other: { lt10s: 0, "10to30s": 0, "30to60s": 0, "1to3m": 0, "3to5m": 0, "5to10m": 0, "10mplus": 0 },
      },
      durationSeconds: { mobile: 250, pc: 40, tablet: 0, other: 0 },
      flowSessions: { mobile: 3, pc: 1, tablet: 0, other: 0 },
      pages: { "1": 1, "2": 1, "3to4": 2, "5to9": 0, "10plus": 0 },
      open: 3,
      closed: 1,
      issues: [],
    },
    device: {
      since: "2026-10-16",
      coverage: ["none", "none", "partial"],
      totalCoverage: "partial",
      pv: { mobile: n(null, null, 20), pc: n(null, null, 8), tablet: n(null, null, 2), other: n(null, null, 0) },
      session: { mobile: n(null, null, 5), pc: n(null, null, 2), tablet: n(null, null, 1), other: n(null, null, 0) },
      totals: { pv: { mobile: 20, pc: 8, tablet: 2, other: 0 }, session: { mobile: 5, pc: 2, tablet: 1, other: 0 } },
    },
    timings: [
      { route: "GET /api/posts", count: 10, errors: 1, avgMs: 250, p50: "≤ 200ms", p95: "≤ 800ms", totalMs: 2500, buckets: [0, 0, 0, 5, 4, 1, 0, 0, 0, 0] },
      { route: "ai:text-embed", count: 3, errors: 0, avgMs: 600, p50: "≤ 800ms", p95: "≤ 800ms", totalMs: 1800, buckets: [0, 0, 0, 0, 0, 3, 0, 0, 0, 0] },
    ],
    capacity: { day: "2026-10-16", dbMb: 17, storageMb: 13 },
    categories: categoryReport([
      { type: "lost", code: "wallet", audience: "member", inPeriod: true, n: 2 },
      { type: "lost", code: "wallet", audience: "internal", inPeriod: true, n: 1 },
      { type: "found", code: "wallet", audience: "internal", inPeriod: true, n: 1 },
      { type: "found", code: "phone", audience: "member", inPeriod: true, n: 2 },
      { type: "lost", code: null, audience: "unclassified", inPeriod: true, n: 1 },
      { type: "found", code: "bag", audience: "internal", inPeriod: false, n: 5 },
    ]),
  };
}

// Minimal unzip for the test: entry name -> text.
function unzip(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = inflateRawSync(buf.subarray(dataStart, dataStart + size));
    expect(crc32(data)).toBe(crc);
    out.set(name, data.toString("utf8"));
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

describe("운영 통계 내보내기", () => {
  it("builds six sheets whose totals match the report (the dashboard's numbers)", () => {
    const report = fakeReport();
    const sets = datasetsOf(report, undefined, undefined, undefined, undefined, { adminActivity: true });
    expect(sets.map((s) => s.name)).toEqual(["운영 요약", "방문 통계", "유입 분석", "서비스 이용", "카테고리별 현황", "완료 처리", "서버 운영", "방문 시간·이탈"]);
    const summary = sets[0].tables[0].rows;
    const value = (label: string) => summary.find((r) => r[1] === label)?.[2];
    expect(value("페이지뷰 합계")).toBe(71 + 20 + 38 + 10);
    expect(value("방문 세션 합계")).toBe(21 + 6 + 0 + 2);
    expect(value("검색 합계")).toBe(1 + 3 + 3 + 0 + 0 + 1);
    expect(value("로그인 구분 집계 전 검색")).toBe(8 - 3);
    expect(value("에브리타임 유입 방문 세션")).toBe(17);
    expect(value("활성 회원(기간 내 서로 다른 로그인 회원)")).toBe(12);
    // a 미측정 day stays null, never 0
    expect(sets[1].tables[0].rows[0]).toEqual(["2026-10-14", null, null, null, null, null, null, null, null, null]);
  });

  it("adds the device split to the summary and the 방문 통계 sheet (미측정 before it began)", () => {
    const sets = datasetsOf(fakeReport());
    const summary = sets[0].tables[0].rows;
    expect(summary.find((r) => r[1] === "방문 세션(모바일(스마트폰))")?.[2]).toBe(5);
    expect(summary.find((r) => r[1] === "방문 세션(태블릿)")?.[2]).toBe(1);
    const device = sets[1].tables[1];
    expect(device.title).toContain("접속 기기별");
    expect(device.rows[0]).toEqual(["2026-10-14", null, null, null, null, null, null, null, null]);
    expect(device.rows[2]).toEqual(["2026-10-16", 5, 2, 1, 0, 20, 8, 2, 0]);
    expect(device.total).toEqual(["합계", 5, 2, 1, 0, 20, 8, 2, 0]);
    expect(toCsv(fakeReport(), "visits")).toContain("2026-10-16,5,2,1,0,20,8,2,0");
  });

  it("adds 방문 시간·이탈: start/exit by hour, durations (estimates), screens, open sessions", () => {
    const flow = datasetsOf(fakeReport()).find((d) => d.key === "flow")!;
    const summary = Object.fromEntries(flow.tables[0].rows.map((r) => [r[0], r[1]]));
    expect(summary["평균 체류 시간 (초)"]).toBe(73); // (250 + 40) / 4
    expect(summary["체류 시간 중앙값 (구간)"]).toBe("30초~1분");
    expect(summary["한 화면만 보고 끝난 방문 비율 (÷ 체류·이탈 집계 방문)"]).toBe("25.0%");
    expect(summary["종료 미확인 방문 (다시 오지 않아 끝을 확인 못 함, 대부분 이미 떠남)"]).toBe(3);
    // 마지막 이용 화면 비중: exits ÷ the flow sessions (post: 2 ÷ 4); page views kept as a raw count
    const post = flow.tables[5].rows.find((r) => r[0] === "게시글 상세")!;
    expect(post.slice(0, 5)).toEqual(["게시글 상세", 0, 2, 0.5, 4]);
    expect(summary["데이터 점검"]).toBe("이상 없음");
    expect(flow.tables[1].rows[10]).toEqual(["10시", 3, 2]);
    expect(flow.tables[1].rows[22]).toEqual(["22시", 0, 2]);
    expect(flow.tables[2].rows[4]).toEqual(["금", 5, 4]);
    expect(flow.notes.join(" ")).toContain("추정치");
    expect(toCsv(fakeReport(), "flow")).toContain("# 명지대학교 분실물 센터 운영 통계 - 방문 시간·이탈");
  });

  it("adds 사용자 통계 when a UserReport is given, with its numbers and definitions", async () => {
    const users = {
      range: { from: "2026-10-14", until: "2026-10-17", unit: "day" },
      buckets: ["2026-10-14", "2026-10-15", "2026-10-16"],
      generatedAt: "2026-10-16 09:30",
      today: "2026-10-16",
      accounts: { total: 6, current: 5, available: 4, deactivated: 1, withdrawn: 1, onboarded: 3, notOnboarded: 1, admins: 1, suspended: 0, external: 0 },
      signups: { inRange: 3, perBucket: [1, 2, 0], cumulative: [4, 6, 6], byHour: Array.from({ length: 24 }, (_, h) => (h === 21 ? 3 : 0)), byDow: [0, 0, 1, 2, 0, 0, 0], peakDay: { day: "2026-10-15", n: 2 }, peakDow: { dow: 3, n: 2 }, peakHour: { hour: 21, n: 3 } },
      withdrawals: { inRange: 1, perBucket: [0, 0, 1] },
      activity: { since: "2026-10-15 03:35", retainedFrom: "2025-09-11", expiredInRange: false, coverage: "partial", perBucketCoverage: ["none", "partial", "full"], refDay: "2026-10-16", windows: { dau: "full", wau: "partial", mau: "partial" }, dau: 2, wau: 3, mau: 3, unique: 3, perBucket: [null, 2, 2], newPerBucket: [null, 1, 1], existingPerBucket: [null, 1, 1], memberDaysByDow: [0, 0, 0, 2, 2, 0, 0], daysByDow: [0, 0, 0, 1, 1, 0, 0], repeat: { active: 3, multiDay: 1 }, retention: { windowDays: 7, cohort: 3, eligible: 0, returned: 0, pending: 2, beforeCollection: 1, expired: 0, nextReadyDay: "2026-10-23" }, retention30: { windowDays: 30, cohort: 3, eligible: 0, returned: 0, pending: 2, beforeCollection: 1, expired: 0, nextReadyDay: "2026-11-15" } },
      hourly: { memberPvSince: null, memberPvCoverage: "none", memberPv: null, memberPvTotal: null, loginSince: null, loginCoverage: "none", logins: null, loginTotal: null },
      participation: { posters: 2, chatters: 1, activeWithPost: 1, activeWithChat: 1, newSignups: 3, newActive: 2, newBeforeCollection: 1, newPosted: 1, newChatted: 0 },
    } as unknown as import("./userReport").UserReport;
    const sets = datasetsOf(fakeReport(), users);
    expect(sets.map((s) => s.name).at(-1)).toBe("사용자 통계");
    const u = sets.at(-1)!;
    const summary = Object.fromEntries(u.tables[0].rows.map((r) => [r[0], r[1]]));
    expect(summary["기간 신규 가입"]).toBe(3);
    expect(summary["MAU"]).toBe(3);
    // B4: 현재 = 이용 가능 + 비활성화
    expect([summary["가입 회원 (현재, 탈퇴 제외)"], summary["이용 가능 회원"], summary["비활성화 회원"]]).toEqual([5, 4, 1]);
    // B1: no sign-up judged yet -> 집계 대기 (not 0, not 미측정), reasons apart
    expect(summary["가입 후 7일 내 재방문"]).toBe("집계 대기");
    // U-4: the 30-day window follows with its own rows
    expect(summary["가입 후 30일 내 재방문"]).toBe("집계 대기");
    const titles = u.tables[0].rows.map((r) => r[0]);
    expect(titles.indexOf("가입 후 30일 내 재방문")).toBeGreaterThan(titles.indexOf("가입 후 7일 내 재방문"));
    expect(u.tables[0].rows.find((r) => r[0] === "  제외: 집계 대기" && String(r[2]).includes("2026-11-15"))?.[2]).toBe("30일이 아직 안 지남 · 2026-11-15부터 산출");
    expect([summary["  제외: 집계 대기"], summary["  제외: 미측정(기록 시작 전)"], summary["  제외: 미측정(보관기한 경과)"]]).toEqual([2, 1, 0]);
    const basis = Object.fromEntries(u.tables[0].rows.map((r) => [r[0], r[2]]));
    expect(basis["WAU"]).toBe("기준일 포함 7일 · 부분 측정(2026-10-15 03:35부터만 기록)");
    expect(summary["로그인 완료 (횟수)"]).toBeNull(); // not collected in this environment yet
    expect(u.tables[1].rows[0]).toEqual(["2026-10-14", 1, 4, 0, null, null, null]); // activity 미측정 before it began
    expect(u.tables[2].rows[21]).toEqual(["21시", 3, null, null]); // hourly activity not collected yet
    expect(u.tables[4].rows[2]).toEqual(["활성 회원 중 게시글 등록", 1, 3, 1 / 3]);
    expect(u.notes.join(" ")).toContain("실명·이메일·학과·학번");
    expect(toCsv(fakeReport(), "users", undefined, users)).toContain("# 명지대학교 분실물 센터 운영 통계 - 사용자 통계");
    expect(datasetsOf(fakeReport()).some((d) => d.key === "users")).toBe(false);
    // Preview / local: the test-data notice heads every file
    expect(toCsv(fakeReport(), "users", undefined, users, "테스트 데이터")).toContain("# 주의: 테스트 데이터");
    expect(toCsv(fakeReport(), "users", undefined, users, null)).not.toContain("테스트 데이터");
    const sheet = toSheets(fakeReport(), undefined, datasetsOf(fakeReport(), users), "테스트 데이터").at(-1)!;
    expect(sheet.rows.flat().some((c) => c && typeof c === "object" && c.v === "주의: 테스트 데이터")).toBe(true);
  });

  it("adds 날짜·시간대별 only when hourly cells are given, as a sheet and a CSV", async () => {
    const { buildCells } = await import("./hourly");
    const none = { pvMember: null, pvAnon: null, session: null, active: null, login: null };
    const cells = buildCells(
      ["2026-10-16"],
      [{ day: "2026-10-16", metric: "visit.anon.hour.10", n: 7 }],
      { ...none, pvMember: { day: "2026-10-15", minute: 0 }, pvAnon: { day: "2026-10-15", minute: 0 } },
      new Date("2026-10-17T05:30:00Z"),
    );
    expect(datasetsOf(fakeReport()).some((d) => d.key === "hourly")).toBe(false);
    expect(datasetsOf(fakeReport(), undefined, cells).at(-1)?.name).toBe("날짜·시간대별");
    const csv = toCsv(fakeReport(), "hourly", undefined, undefined, null, cells);
    expect(csv).toContain("2026-10-16,10시,7,0,7,,,,"); // 세션·활성·로그인: 미측정 (blank)
    expect(csv).toContain("# 주의: 시간대별 활성 회원은");
  });

  it("states the required caveats in every file", () => {
    const text = CAVEATS.join("\n");
    expect(text).toContain("고유 방문자 수가 아닙니다");
    expect(text).toContain("실제 물품 반환을 확인한 수치가 아닙니다");
    expect(text).toContain("미측정");
    expect(text).toContain("직접 비교하지 마세요");
    const sheets = toSheets(fakeReport());
    for (const sheet of sheets) {
      const cells = sheet.rows.flat().map((c) => (c && typeof c === "object" ? c.v : c));
      expect(cells[0]).toContain("명지대학교 분실물 센터 운영 통계");
      expect(cells.some((v) => typeof v === "string" && v.startsWith("통계 기간: 2026-10-14 ~ 2026-10-16"))).toBe(true);
      expect(cells.some((v) => typeof v === "string" && v.startsWith("생성 일시: 2026-10-16 09:30 (KST)"))).toBe(true);
    }
  });

  it("writes a valid xlsx package: six sheets, dates as dates, 미측정 as text, no formulas", () => {
    const files = unzip(toXlsx(fakeReport()));
    expect([...files.keys()]).toEqual(
      expect.arrayContaining(["[Content_Types].xml", "xl/workbook.xml", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet6.xml"]),
    );
    expect(files.get("xl/workbook.xml")).toContain('<sheet name="운영 요약"');
    const visits = files.get("xl/worksheets/sheet2.xml")!;
    expect(visits).toContain("<v>46309</v>"); // 2026-10-15 as an Excel date
    expect(visits).toContain("미측정");
    expect([...files.values()].join("")).not.toContain("<f>");
    // a value that looks like a formula is written as text with a leading apostrophe
    expect(files.get("xl/worksheets/sheet3.xml")).toContain("&apos;-launch".replace("&apos;", "'"));
  });

  it("lists each API with its role in the 서버 운영 sheet", () => {
    const server = datasetsOf(fakeReport()).find((d) => d.key === "server")!;
    expect(server.tables[1].columns.map((c) => c.label)).toContain("비고(기능)");
    expect(server.tables[1].rows[0].slice(0, 3)).toEqual(["GET /api/posts", "분실물·습득물 게시글 목록·키워드 검색", 10]);
    expect(server.tables[2].rows[0].slice(0, 2)).toEqual(["ai:text-embed", "AI 문장 임베딩 1건 계산 (검색어·게시글)"]);
  });

  it("carries admin page views only for viewers of every admin's activity", () => {
    const hidden = datasetsOf(fakeReport())[1].tables[0];
    expect(hidden.columns.map((c) => c.label)).not.toContain("관리자 페이지뷰(제외분)");
    expect(hidden.rows[1]).toEqual(["2026-10-15", 71, 38, 109, 21, 0, 21, 71 / 109, 9]);
    expect(hidden.total).toHaveLength(hidden.columns.length);
    expect(toCsv(fakeReport(), "visits")).toContain("\r\n2026-10-15,71,38,109,21,0,21,65.1,9\r\n");
    const shown = datasetsOf(fakeReport(), undefined, undefined, undefined, undefined, { adminActivity: true })[1].tables[0];
    expect(shown.columns.at(-1)?.label).toBe("관리자 페이지뷰(제외분)");
    expect(shown.total).toHaveLength(shown.columns.length);
  });

  it("writes one CSV per data kind, with notes on top and blanks for 미측정", () => {
    const csv = toCsv(fakeReport(), "visits", undefined, undefined, undefined, undefined, undefined, undefined, { adminActivity: true });
    expect(csv.startsWith("﻿# 명지대학교 분실물 센터 운영 통계 - 방문 통계")).toBe(true);
    expect(csv).toContain("# 통계 기간: 2026-10-14 ~ 2026-10-16 · 집계 단위 일별");
    expect(csv).toContain("# 빈 칸은 미측정");
    expect(csv).toContain("\r\n2026-10-14,,,,,,,,,\r\n");
    expect(csv).toContain("2026-10-15,71,38,109,21,0,21,65.1,9,58");
    expect(toCsv(fakeReport(), "referrals")).toContain("'-launch,2");
    expect(toCsv(fakeReport(), "visits", "이번 주 (2026-10-12 ~ 2026-10-16)")).toContain("# 통계 기간: 이번 주 (2026-10-12 ~ 2026-10-16) · 집계 단위 일별");
  });

  it("neutralizes spreadsheet formulas in CSV and quotes separators", () => {
    expect(safeText("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(safeText("+1")).toBe("'+1");
    expect(safeText("@SUM")).toBe("'@SUM");
    expect(safeText("GET /api/posts")).toBe("GET /api/posts");
    expect(buildCsv([["=1+1", 'a,"b"', -5, null]])).toBe('﻿\'=1+1,"a,""b""",-5,\r\n');
  });
});

describe("카테고리별 현황 내보내기", () => {
  it("one sheet / CSV with counts, shares and ranks per category, 미분류 included, totals matching", () => {
    const ds = datasetsOf(fakeReport()).find((d) => d.key === "categories")!;
    expect(ds.name).toBe("카테고리별 현황");
    // 조회 기간 / 전체 누적 x 전체 / 일반 사용자 / 관리자
    expect(ds.tables).toHaveLength(6);
    const [table, member, internal, cumulative] = ds.tables;
    expect(table.title).toContain("조회 기간 등록 · 전체");
    expect(member.total).toEqual(["합계", 2, 1, "", 2, 1, "", 4]);
    expect(internal.total).toEqual(["합계", 1, 1, "", 1, 1, "", 2]);
    expect(cumulative.title).toContain("전체 누적 · 전체");
    expect(cumulative.total).toEqual(["합계", 4, 1, "", 8, 1, "", 12]);
    expect(table.rows[0]).toEqual(["지갑", 3, 0.75, 1, 1, 1 / 3, 2, 4]);
    expect(table.rows.find((r) => r[0] === "휴대폰")).toEqual(["휴대폰", 0, 0, "-", 2, 2 / 3, 1, 2]);
    expect(table.rows.find((r) => r[0] === "미분류")).toEqual(["미분류", 1, 0.25, 2, 0, 0, "-", 1]);
    expect(table.total).toEqual(["합계", 4, 1, "", 3, 1, "", 7]);
    const csv = toCsv(fakeReport(), "categories");
    expect(csv).toContain("카테고리,분실물,분실물 비율(%),분실물 순위,습득물,습득물 비율(%),습득물 순위,합계");
    expect(csv).toContain("미분류,1,25");
    // counts go back to the start: no cell is 미측정
    expect(csv).not.toMatch(/(^|,)미측정(,|\r|$)/m);
  });
});
