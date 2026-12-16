import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { A11Y_BLOCKING, A11Y_TAGS, axeSourcePath, summarizeA11y } from "./a11y.mjs";

describe("X-5 accessibility check helpers", () => {
  it("covers WCAG 2.0-2.2 A/AA and blocks only critical and serious", () => {
    expect(A11Y_TAGS).toEqual(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
    expect(A11Y_BLOCKING).toEqual(["critical", "serious"]);
  });

  it("resolves the axe-core bundle that the check injects", () => {
    expect(existsSync(axeSourcePath())).toBe(true);
  });

  it("counts nodes per impact and rule, and lists only blocking violations", () => {
    const rows = [
      { page: "home", profile: "mobile-390", violations: [
        { id: "color-contrast", impact: "serious", nodes: 3, targets: [".a"] },
        { id: "region", impact: "moderate", nodes: 2, targets: [".b"] },
      ] },
      { page: "login", profile: "desktop-1440", violations: [{ id: "color-contrast", impact: "serious", nodes: 1, targets: [".c"] }] },
      { page: "guide", profile: "dark-390", violations: [] },
    ];
    const verdict = summarizeA11y(rows);
    expect(verdict.byImpact).toEqual({ serious: 4, moderate: 2 });
    expect(verdict.blockers).toEqual(["mobile-390 home color-contrast(3) .a", "desktop-1440 login color-contrast(1) .c"]);
    expect(verdict.summary).toBe("3개 화면: 위반 serious 4, moderate 2 (규칙: color-contrast 4, region 2)");
  });

  it("reports zero violations plainly and honours a stricter blocking list", () => {
    expect(summarizeA11y([{ page: "home", profile: "mobile-390", violations: [] }]).summary).toBe("1개 화면: 위반 0");
    const minor = [{ page: "home", profile: "mobile-390", violations: [{ id: "x", impact: "minor", nodes: 1, targets: [] }] }];
    expect(summarizeA11y(minor).blockers).toEqual([]);
    expect(summarizeA11y(minor, ["critical", "serious", "moderate", "minor"]).blockers).toHaveLength(1);
  });
});
