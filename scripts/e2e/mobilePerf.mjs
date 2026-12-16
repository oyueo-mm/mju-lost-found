// X-3 모바일 성능 예산: release-check의 "mobile-perf" 검사가 쓰는 측정 도구.
//
// 측정 조건은 Lighthouse 모바일 기본값과 같은 수준으로 맞춘다(Chromium CDP):
// CPU 4배 감속, RTT 150ms, 내려받기 1.6Mbps, 올리기 675kbps, 390×844 화면.
// 매 화면을 새 브라우저 컨텍스트(빈 캐시)로 연다 = 처음 들어온 사람의 화면.
//
// LCP: largest-contentful-paint 마지막 항목(첫 입력 전에 읽는다).
// INP: event 타이밍(interactionId가 있는 항목)의 상호작용별 최대 지속 시간 중 최댓값.
//      상호작용이 50개 미만이면 web-vitals도 최댓값을 INP로 쓴다. 값은 8ms 단위로 반올림된다.
//      16ms 미만 event는 보고되지 않으므로 first-input(길이와 무관하게 보고)을 함께 넣어
//      입력이 모두 빨라도 값이 null이 되지 않게 한다.
//
// 이 값은 에뮬레이션 수치다. 실제 저사양 휴대폰과 같지 않고, 같은 기계에서 화면끼리·
// 릴리스끼리 비교하는 용도다(docs/operations/release-verification.md).

// web.dev "좋음" 기준(75번째 백분위 목표)을 예산으로 쓴다.
export const PERF_BUDGET = Object.freeze({ lcpMs: 2500, inpMs: 200 });

export const PERF_THROTTLE = Object.freeze({
  cpuRate: 4,
  latencyMs: 150,
  downloadBytesPerSec: Math.round((1.6 * 1024 * 1024) / 8),
  uploadBytesPerSec: Math.round((675 * 1024) / 8),
});

// Runs in the page before any script (page.addInitScript). Keeps only numbers.
export function installPerfObservers() {
  const state = { lcp: null, lcpElement: null, interactions: {} };
  Object.defineProperty(window, "__mjuPerf", { value: state, configurable: true });
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        state.lcp = entry.startTime;
        state.lcpElement = entry.element ? entry.element.tagName.toLowerCase() : null;
      }
    }).observe({ type: "largest-contentful-paint", buffered: true });
  } catch { /* unsupported: stays null */ }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.interactionId) continue;
        const prev = state.interactions[entry.interactionId] ?? 0;
        state.interactions[entry.interactionId] = Math.max(prev, entry.duration);
      }
    }).observe({ type: "event", durationThreshold: 16, buffered: true });
  } catch { /* unsupported: stays empty */ }
  // "event" entries under 16ms are never reported, so a page whose every input
  // is fast would have no INP at all. first-input is reported whatever its
  // duration: it guarantees one value (the fast case reads as that value).
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const id = entry.interactionId || "first-input";
        state.interactions[id] = Math.max(state.interactions[id] ?? 0, entry.duration);
      }
    }).observe({ type: "first-input", buffered: true });
  } catch { /* unsupported: stays as is */ }
}

export function inpOf(interactions) {
  const values = Object.values(interactions ?? {});
  return values.length ? Math.max(...values) : null;
}

// rows: [{ name, lcp, inp, interactions }] → overruns and a one-line summary.
export function judgePerf(rows, budget = PERF_BUDGET) {
  const over = [];
  const unmeasured = [];
  for (const row of rows) {
    if (row.lcp === null) unmeasured.push(`${row.name}:LCP`);
    else if (row.lcp > budget.lcpMs) over.push(`${row.name} LCP ${Math.round(row.lcp)}ms`);
    if (row.inp === null) unmeasured.push(`${row.name}:INP`);
    else if (row.inp > budget.inpMs) over.push(`${row.name} INP ${Math.round(row.inp)}ms`);
  }
  const overPages = new Set(over.map((s) => s.split(" ")[0])).size;
  const table = rows.map((r) => `${r.name} LCP ${r.lcp === null ? "-" : Math.round(r.lcp)}ms / INP ${r.inp === null ? "-" : Math.round(r.inp)}ms`).join("; ");
  return { over, overPages, unmeasured, summary: `예산 LCP≤${budget.lcpMs}ms·INP≤${budget.inpMs}ms, 초과 화면 ${overPages}/${rows.length}: ${table}` };
}
