import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Every read answers "nothing recorded": an empty but measured environment.
vi.mock("@/lib/db/prisma", () => {
  const rows = async () => [];
  const model = { findFirst: async () => null, findMany: rows, groupBy: rows, count: async () => 0 };
  return { prisma: new Proxy({ $queryRaw: rows, $executeRaw: async () => 0 }, { get: (target, key) => (key in target ? target[key as keyof typeof target] : model) }) };
});

const { funnelReportOf } = await import("@/lib/metrics/postFunnelReport");
const { searchDemandReportOf } = await import("@/lib/metrics/searchDemandReport");
const { transitionReportOf } = await import("@/lib/metrics/transitions");
const { loadOpsDashboard } = await import("@/lib/metrics/opsDashboard");
const { biggestDropLine, flowSegments, FunnelChart } = await import("./charts");
const { DASHBOARD_AREAS, OpsDashboardView } = await import("./OpsDashboardView");

const range = { from: "2026-11-16", until: "2026-12-16", unit: "day" as const };
const slots = { optOut: null, dayVisits: <p>day-visits-slot</p>, hourly: <p>hourly-slot</p>, categories: null, exportPanel: <p>export-slot</p> };

async function render(patch: Record<string, unknown> = {}, { showAdminActivity = true, at = range } = {}) {
  const data = { ...(await loadOpsDashboard(at, "2026-12-15")), ...patch };
  return renderToStaticMarkup(<OpsDashboardView data={data as never} periodLabel="기간" showAdminActivity={showAdminActivity} slots={slots} />);
}
const signIns = (over: Record<string, unknown> = {}) => ({
  extras: { returns: 0, custodyFound: 0, staffedInstitutions: 0, campus: [], signIns: { member: 4, internal: 2, unclassified: 3, unclassifiedSince: "2026-11-01", excludedSince: "2026-11-01", ...over }, zeroResult: null, botTraffic: null },
});

// 반환 경로: the finished weeks of the default range (2026-11-16 ~ 2026-12-16, today 2026-12-15)
const WEEKS = { from: "2026-11-16", until: "2026-12-14", weeks: 4 };

describe("운영 통계 대시보드", () => {
  it("has the eight areas in reading order, each a table-of-contents entry", async () => {
    const html = await render();
    const areas = [...html.matchAll(/data-stats-section="([^"]+)" data-stats-level="1"/g)].map((m) => m[1]);
    expect(areas).toEqual(DASHBOARD_AREAS.map((a) => a.title));
    expect(html).toContain('data-stats-section="날짜별 방문 분석" data-stats-level="2"');
    expect(html).toContain("day-visits-slot");
    expect(html).toContain("export-slot");
  });

  it("names the 통합 검색 as a path of its own, not a total, and keeps the privacy wording", async () => {
    const search = searchDemandReportOf(
      [
        ["audience_v3.search.demand.v1.all.all", 30],
        ["audience_v3.search.demand.v1.all.zero", 3],
        ["audience_v3.search.demand.v1.lost.all", 5],
        ["audience_v3.search.demand.v1.lost.zero", 5],
      ],
      { since: "2026-12-01" },
    );
    const html = await render({ search });
    expect(html).toContain("통합 검색");
    expect(html).toContain("분실물 게시판 검색");
    expect(html).toContain("세 경로 합계");
    expect(html).not.toMatch(/>전체<\/th>/);
    expect(html).toContain("검색 글은 저장하지 않고");
    expect(html).toContain("기타 검색(내용 미저장)");
    // 5 of 5 lost-board searches found nothing: too few to read as 100%
    expect(html).toContain("표본 부족 (5/5)");
    expect(html).not.toContain("100.0%");
  });

  it("저장 용량 추이 (C-5): daily growth, days until the 70% plan line, and an early note when it is near", async () => {
    const base = await loadOpsDashboard(range, "2026-12-15");
    const at = (capacity: unknown) => renderToStaticMarkup(
      <OpsDashboardView data={{ ...base, report: { ...base.report, capacity } } as never} periodLabel="기간" showAdminActivity slots={slots} />,
    );
    // DB 200MB (+5MB a day over 10 days) → 350MB (70% of 500MB) in 30 days
    const soon = at({ day: "2026-12-15", dbMb: 200, storageMb: 300, trendBase: { day: "2026-12-05", dbMb: 150, storageMb: 300 } });
    expect(soon).toContain("최근 10일 +50.0MB(하루 5.00MB) · 이 속도면 70%까지 약 30일.");
    expect(soon).toContain("늘지 않고 있어 70% 도달 예상 없음.");
    expect(soon).toContain("약 30일 뒤 무료 한도의 70%(유료 전환 검토 기준)에 닿습니다.");
    const reached = at({ day: "2026-12-15", dbMb: 360, storageMb: 300, trendBase: null });
    expect(reached).toContain("유료 전환 검토 기준(70%)에 닿았습니다(운영 문서 13장, 소유자 승인 사항)");
    expect(reached).toContain("추이: 기록이 7일 이상 쌓이면 계산합니다.");
    const calm = at({ day: "2026-12-15", dbMb: 20, storageMb: 30 });
    expect(calm).not.toContain("유료 전환 검토 기준");
    expect(calm).not.toContain("사용(무료 한도 기준, 60%부터 주의)");
    expect(at({ day: "2026-12-15", dbMb: 310, storageMb: 30 })).toContain("사용(무료 한도 기준, 60%부터 주의)");
  });

  it("does not make up a return rate, and keeps completion apart from returns", async () => {
    const html = await render();
    expect(html).toContain("실제 반환(주인이 물건을 받은 것)은 확인하지 않습니다");
    expect(html).toContain("완료 표시 기준이므로 실제 반환율과 같지 않습니다");
    expect(html).not.toContain("반환율</span>");
    expect(html).toContain("작성자 완료 표시");
    expect(html).toContain("채팅에서 확인된 반환");
    expect(html).toContain("물건을 찾았다는 뜻은 아닙니다");
  });

  it("반환 경로: member answers for everyone with the tab, staff answers only within the admin-activity boundary", async () => {
    const { returnRouteReportOf } = await import("@/lib/metrics/returnRoutes");
    const returnRoutes = returnRouteReportOf(
      [
        ["return.route.v1.lost.desk.member", 3],
        ["return.route.v1.found.desk.internal", 5],
      ],
      "2026-12-01",
      "2026-12-01",
      WEEKS,
    );
    const extras = { returns: 0, custodyFound: 0, staffedInstitutions: 0, campus: [], signIns: null, returnRoutes };
    const all = await render({ extras }, { showAdminActivity: true });
    expect(all).toContain('data-stats-section="완료 시 반환 경로 (선택 응답)" data-stats-level="2"');
    expect(all).toContain("분실물 (돌려받은 사람)");
    expect(all).toContain("운영 측 · 습득물");
    const limited = await render({ extras }, { showAdminActivity: false });
    expect(limited).toContain("분실물 (돌려받은 사람)");
    expect(limited).not.toContain("운영 측 · 습득물");

    const none = await render({ extras: { ...extras, returnRoutes: returnRouteReportOf([], null) } });
    expect(none).toContain("아직 응답이 없거나 이 기능 배포 전 기간입니다.");
  });

  it("반환 경로: shows only finished weeks, and hides the numbers of rows under 5 answers", async () => {
    const { returnRouteReportOf } = await import("@/lib/metrics/returnRoutes");
    const rows: [string, number][] = [
      ["return.route.v1.lost.desk.member", 4],
      ["return.route.v1.found.desk.member", 3],
      ["return.route.v1.found.direct.member", 4],
    ];
    const returnRoutes = returnRouteReportOf(rows, "2026-11-01", "2026-11-01", WEEKS);
    const extras = { returns: 0, custodyFound: 0, staffedInstitutions: 0, campus: [], signIns: null, returnRoutes };
    const month = await render({ extras }, { showAdminActivity: false });
    // 분실물 row: 4 answers -> no numbers; 습득물 row: 7 answers -> shown
    expect(month).toMatch(/분실물 \(돌려받은 사람\)<\/th>(<td[^>]*>–<\/td>){4}<td data-return-route-small[^>]*>응답 5건 미만<\/td>/);
    expect(month).toMatch(/습득물 \(돌려준 사람\)<\/th>.*?>7<\/td>/);
    expect(month).not.toContain("data-return-route-short");
    expect(month).toContain("2026-11-16 ~ 2026-12-13 끝난 4주 합계 · 2026-11-01부터 집계");

    const noWeek = await render({ extras: { ...extras, returnRoutes: returnRouteReportOf(rows, "2026-11-01", "2026-11-01", null) } });
    expect(noWeek).toContain("data-return-route-short");
    expect(noWeek).toContain("조회 기간 안에 끝난 주(월~일)가 없어 보이지 않습니다.");
    expect(noWeek).not.toContain("분실물 (돌려받은 사람)");
  });

  it("반환 경로: outside the admin-activity boundary the first day comes from member answers only", async () => {
    const { returnRouteReportOf } = await import("@/lib/metrics/returnRoutes");
    const staffOnly = returnRouteReportOf([["return.route.v1.found.desk.internal", 6]], "2026-11-20", null, WEEKS);
    const extras = { returns: 0, custodyFound: 0, staffedInstitutions: 0, campus: [], signIns: null, returnRoutes: staffOnly };
    const limited = await render({ extras }, { showAdminActivity: false });
    expect(limited).toContain("아직 응답이 없거나 이 기능 배포 전 기간입니다.");
    expect(limited).not.toContain("2026-11-20");
    const all = await render({ extras }, { showAdminActivity: true });
    expect(all).toContain("2026-11-20부터 집계");
    expect(all).toContain("운영 측 · 습득물");
  });

  it("결과 없는 검색 뒤 행동: counts with their start day, 기록 없음 before any press, no made-up rate", async () => {
    const base = { returns: 0, custodyFound: 0, staffedInstitutions: 0, campus: [], signIns: null };
    const html = await render({ extras: { ...base, zeroResult: { since: "2026-12-01", alert: 12, alertCreated: 4, lostPost: 7 } } });
    expect(html).toContain('data-stats-section="결과 없는 검색 뒤 행동" data-stats-level="2"');
    expect(html).toMatch(/새 글 알림 받기 누름<\/dt><dd[^>]*>12/);
    expect(html).toMatch(/실제로 알림 추가<\/dt><dd[^>]*>4/);
    expect(html).toMatch(/분실물 글 올리기 누름<\/dt><dd[^>]*>7/);
    expect(html).toContain("2026-12-01부터 집계 · 그 전 기간은 포함되지 않음");
    expect(html).toContain("비율을 계산하지 않습니다");

    const full = await render({ extras: { ...base, zeroResult: { since: "2026-11-01", alert: 1, alertCreated: 0, lostPost: 0 } } });
    expect(full).toContain("2026-11-01부터 측정");

    const none = await render({ extras: { ...base, zeroResult: { since: null, alert: 0, alertCreated: 0, lostPost: 0 } } });
    expect(none).toContain("0회가 아니라 기록 없음");
    expect(none).not.toContain("data-zero-result-report");
  });

  it("공개 페이지 요청의 접속 종류: class counts with start day, 기록 없음 before any record", async () => {
    const base = { returns: 0, custodyFound: 0, staffedInstitutions: 0, campus: [], signIns: null, zeroResult: null };
    const counts = { ai: 10, search: 5, social: 0, tool: 0, other_bot: 0, unknown: 0, human: 85 };
    const html = await render({ extras: { ...base, botTraffic: { since: "2026-12-01", counts, total: 100, bots: 15 } } });
    expect(html).toContain("공개 페이지 요청의 접속 종류");
    expect(html).toContain("data-bot-traffic-report");
    expect(html).toContain("15.0%");
    expect(html).not.toMatch(/Googlebot|GPTBot/);

    const none = await render({ extras: { ...base, botTraffic: { since: null, counts, total: 0, bots: 0 } } });
    expect(none).toContain("0건이 아니라 기록 없음");
    expect(none).not.toContain("data-bot-traffic-report");
  });

  it("반환 코호트: a young cohort is 진행 중, few completion times are 표본 부족, and nothing is 0% by default", async () => {
    const { returnCohortsOf } = await import("@/lib/metrics/returnCohort");
    const now = Date.parse("2026-12-15T03:00:00Z");
    const posts = Array.from({ length: 3 }, (_, i) => ({ type: "found" as const, createdAt: now - (i + 1) * 3_600_000, campus: "인문캠퍼스", custody: false, done: i === 0, doneAt: i === 0 ? now - 1_000 : null }));
    const html = await render({ cohorts: returnCohortsOf(posts, now) });
    expect(html).toContain('data-stats-section="반환 코호트 (등록 기준)" data-stats-level="2"');
    expect(html).toContain("진행 중");
    expect(html).toContain("표본 부족 (1건)");
    expect(html).toContain("등록 후 7일이 지난 글 없음");
    expect(html).not.toMatch(/>0%</);

    expect(await render({ cohorts: null })).toContain("반환 코호트를 읽지 못했습니다");
    expect(await render()).toContain("이 기간에 등록된 게시글이 없습니다.");
  });

  it("검색 성공: 미측정 before its first day, 부터 집계 when partly measured, a rate past the sample size", async () => {
    expect(await render({ searchSuccess: { since: null, searches: 0, detail: 0 } })).toContain("수집 전 기간");
    expect(await render({ searchSuccess: { since: "2026-12-20", searches: 0, detail: 0 } })).toContain("수집 전 기간");
    const partly = await render({ searchSuccess: { since: "2026-12-10", searches: 40, detail: 10 } });
    expect(partly).toContain("2026-12-10부터 집계");
    expect(partly).toContain("25%");
    expect(await render({ searchSuccess: { since: "2026-11-01", searches: 4, detail: 2 } })).toContain("표본 부족 (2/4)");
  });

  it("상태 확인 알림: counts, a rate only past the sample size, nothing sent says so", async () => {
    const html = await render({ statusChecks: { sent: 30, matured: 25, doneWithin: 5 } });
    expect(html).toContain('data-stats-section="오래된 글 상태 확인 알림" data-stats-level="2"');
    expect(html).toMatch(/보낸 알림<\/dt><dd[^>]*>30/);
    expect(html).toContain("20%");
    expect(html).toContain("알림 때문에 바뀌었다고 단정할 수는 없습니다");
    expect(await render({ statusChecks: { sent: 4, matured: 3, doneWithin: 1 } })).toContain("표본 부족 (1/3)");
    expect(await render({ statusChecks: { sent: 0, matured: 0, doneWithin: 0 } })).toContain("이 기간에 보낸 상태 확인 알림이 없습니다.");
    expect(await render({ statusChecks: null })).toContain("상태 확인 알림을 읽지 못했습니다.");
  });

  it("shows a funnel without counters as 미측정, not as 0%", async () => {
    const html = await render();
    expect(html).toContain("이 환경에서는 아직 등록 전환을 집계하지 않았습니다.");
    expect(html).not.toContain("가장 큰 중단");
  });

  it("lists sign-ins left out of the statistics", async () => {
    const html = await render(signIns());
    expect(html).toContain("테스트 모드 계정 로그인");
    expect(html).toMatch(/테스트 모드 계정 로그인<\/dt><dd[^>]*>3/);
    expect(html).toMatch(/관리자 로그인<\/dt><dd[^>]*>2/);
  });

  it("shows admin activity totals only to viewers of every admin's activity", async () => {
    const html = await render(signIns(), { showAdminActivity: false });
    expect(html).not.toContain("관리자 페이지뷰");
    expect(html).not.toContain("관리자 로그인<");
    expect(html).not.toContain("관리자 검색</dt>");
    expect(html).not.toContain("관리자 페이지뷰(제외분)");
    expect(html).toMatch(/테스트 모드 계정 로그인<\/dt><dd[^>]*>3/);
    const all = await render(signIns(), { showAdminActivity: true });
    expect(all).toContain("관리자 검색</dt>");
    expect(all).toContain("관리자 페이지뷰(제외분)");
  });

  it("reads 테스트 모드 계정 로그인 as 미측정 before its first record, not 0", async () => {
    const never = await render(signIns({ unclassified: 0, unclassifiedSince: null }));
    expect(never).toMatch(/테스트 모드 계정 로그인<\/dt><dd[^>]*><span data-state="unmeasured"/);
    const later = await render(signIns({ unclassified: 0, unclassifiedSince: "2026-12-20" }));
    expect(later).toMatch(/테스트 모드 계정 로그인<\/dt><dd[^>]*><span data-state="unmeasured"/);
    const partly = await render(signIns({ unclassified: 1, unclassifiedSince: "2026-12-01" }));
    expect(partly).toContain("2026-12-01부터");
  });

  it("reads 검색 낱말 and 화면 이동 as 미측정 for a period before they began", async () => {
    const at = { from: "2026-11-01", until: "2026-11-08", unit: "day" as const };
    const html = await render(
      { search: searchDemandReportOf([], { since: "2026-12-12" }), transitions: transitionReportOf([], "2026-12-12") },
      { at },
    );
    expect(html).toContain("미측정: 검색 낱말은 2026-12-12부터 집계합니다.");
    expect(html).toContain("미측정: 화면 이동은 2026-12-12부터 집계합니다.");
    expect(html).not.toContain("검색 경로별");
    expect(html).toMatch(/정한 낱말이 없는 검색<\/span>[\s\S]{0,200}data-state="unmeasured"/);
  });

  it("marks totals over a partly measured period with their start", async () => {
    // 2026-10-01.. starts before 방문 통계 and 운영 지표 began, so those totals cover only part of it
    const html = await render({}, { at: { from: "2026-10-01", until: "2026-12-16", unit: "day" } });
    expect(html).toMatch(/방문 세션<\/span>[\s\S]{0,600}부터 집계/);
    expect(html).toMatch(/검색 이용<\/span>[\s\S]{0,900}부터 집계/);
  });
});

describe("등록 전환 퍼널", () => {
  const small = funnelReportOf([
    ["post_funnel.v1.lost.guest.enter", 3],
    ["post_funnel.v1.lost.guest.start", 3],
    ["post_funnel.v1.lost.guest.submit", 0],
  ])[0];
  const large = funnelReportOf([
    ["post_funnel.v1.lost.guest.enter", 100],
    ["post_funnel.v1.lost.guest.start", 80],
    ["post_funnel.v1.lost.guest.submit", 30],
    ["post_funnel.v1.lost.guest.login_start", 20],
    ["post_funnel.v1.lost.guest.login_success", 5],
    ["post_funnel.v1.lost.guest.login_excluded", 10],
  ])[0];

  it("does not turn a handful of attempts into a 100% drop", () => {
    const html = renderToStaticMarkup(<FunnelChart column={small} measured />);
    expect(html).toContain("진입 3건 · 비율 생략");
    expect(html.replace(/style="[^"]*"/g, "")).not.toContain("%"); // bar widths aside, no share is printed
    expect(html).not.toContain("가장 큰 중단");
    expect(biggestDropLine(small)).toBeNull();
  });

  it("names the biggest stop with enough attempts, and shows sign-ins set aside", () => {
    expect(biggestDropLine(large)).toBe("분실물 · 비로그인으로 작성 시작: 작성 시작 → 등록 클릭에서 50건 중단(63%)");
    const html = renderToStaticMarkup(<FunnelChart column={large} measured />);
    expect(html).toContain("가장 큰 중단");
    expect(html).toContain("집계 제외 계정으로 로그인 10건");
  });

  it("says 미측정 before the counters began", () => {
    expect(renderToStaticMarkup(<FunnelChart column={small} measured={false} />)).toContain("미측정");
  });
});

describe("화면 간 이동 흐름", () => {
  it("splits a screen's next actions into screens, the rest and the end of the visit", () => {
    const report = transitionReportOf(
      [
        ["visit.step.search.post", 30],
        ["visit.step.search.home", 5],
        ["visit.flow.exit.search.mobile", 15],
      ],
      "2026-12-01",
    );
    const segments = flowSegments(report.screens.find((s) => s.kind === "search")!);
    expect(segments.map((s) => [s.label, s.count])).toEqual([
      ["게시글 상세", 30],
      ["홈", 5],
      ["방문 종료", 15],
    ]);
    expect(segments.reduce((a, s) => a + s.share, 0)).toBeCloseTo(1);
  });
});
