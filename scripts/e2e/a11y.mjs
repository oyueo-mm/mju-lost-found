// X-5 접근성 자동 점검: release-check의 "a11y" 검사가 쓰는 도구.
//
// axe-core(eslint-plugin-jsx-a11y가 이미 설치하는 패키지, 새 의존성 없음)를 페이지에
// 넣어 WCAG 2.0/2.1/2.2 A·AA 규칙을 돌린다. 2.2 AA의 target-size(터치 영역 24px)도
// 포함한다. 확대 200%는 별도 규칙이 아니라 320px 화면(1280px의 400%에 해당)에서
// 가로 넘침이 없는지로 본다(regression-pages가 이미 확인).
//
// 자동 검사는 문제의 일부만 찾는다(대략 3분의 1). 스크린 리더로 실제 흐름을 듣는
// 확인은 따로 해야 한다(docs/operations/release-verification.md).
import { createRequire } from "node:module";

export const A11Y_TAGS = Object.freeze(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
// Fail on these impacts by default; "moderate"/"minor" are recorded only.
export const A11Y_BLOCKING = Object.freeze(["critical", "serious"]);

export function axeSourcePath() {
  return createRequire(import.meta.url).resolve("axe-core/axe.min.js");
}

// Runs in the page after axe is injected. Returns only rule ids, impact and
// how many nodes -- plus a short CSS target of the first few, never page text.
export async function runAxeInPage(tags) {
  const result = await window.axe.run(document, { runOnly: { type: "tag", values: tags }, resultTypes: ["violations"] });
  return result.violations.map((v) => ({
    id: v.id,
    impact: v.impact ?? "unknown",
    nodes: v.nodes.length,
    targets: v.nodes.slice(0, 3).map((n) => String(n.target?.[0] ?? "").slice(0, 120)),
    // axe's own explanation (colors, ratios, sizes); it does not quote page text
    why: v.nodes.slice(0, 3).map((n) => String(n.failureSummary ?? "").replace(/\s+/g, " ").slice(0, 240)),
  }));
}

// rows: [{ page, profile, violations: [...] }] → totals per impact and the blocking list.
export function summarizeA11y(rows, blocking = A11Y_BLOCKING) {
  const byImpact = {};
  const blockers = [];
  const rules = new Map();
  for (const row of rows) {
    for (const v of row.violations) {
      byImpact[v.impact] = (byImpact[v.impact] ?? 0) + v.nodes;
      rules.set(v.id, (rules.get(v.id) ?? 0) + v.nodes);
      if (blocking.includes(v.impact)) blockers.push(`${row.profile} ${row.page} ${v.id}(${v.nodes}) ${v.targets.join(" ")}`);
    }
  }
  const ruleList = [...rules].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${id} ${n}`);
  const impacts = ["critical", "serious", "moderate", "minor", "unknown"].filter((k) => byImpact[k]).map((k) => `${k} ${byImpact[k]}`);
  return { byImpact, blockers, summary: `${rows.length}개 화면: 위반 ${impacts.join(", ") || "0"}${ruleList.length ? ` (규칙: ${ruleList.join(", ")})` : ""}` };
}
