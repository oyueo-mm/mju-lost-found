// enableAutoMerge on the owner's PC: the cloud proxy's REST route (pulls/<n>/ccr/auto_merge) answers 404 there
// (measured 2026-12-12 for PR #35/#36), so only that 404 falls back to GraphQL enablePullRequestAutoMerge.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRouteMissing } from "./github-write.mjs";

describe("enableAutoMerge route fallback", () => {
  it("only a missing route (404) is a reason to try GraphQL", () => {
    expect(isRouteMissing({ stderr: "gh: Not Found (HTTP 404)" })).toBe(true);
    expect(isRouteMissing(new Error("gh: Not Found (HTTP 404)"))).toBe(true);
    for (const e of [{ stderr: "gh: Resource not accessible by integration (HTTP 403)" }, { stderr: "gh: Validation Failed (HTTP 422)" }, new Error("ETIMEDOUT"), null, undefined]) expect(isRouteMissing(e)).toBe(false);
  });
  it("the fallback turns auto-merge on with the same merge method and nothing else", () => {
    const src = readFileSync("scripts/ci/github-write.mjs", "utf8");
    const body = src.slice(src.indexOf("export function enableAutoMerge"), src.indexOf("/** Close one Dependabot PR"));
    expect(body).toMatch(/GITHUB_ACTIONS === "true"\) throw/);
    expect(body).toMatch(/if \(!isRouteMissing\(e\)\) throw e;/);
    expect(body).toMatch(/enablePullRequestAutoMerge\(input:\{pullRequestId:\$id,mergeMethod:\$\{MERGE_METHOD\.toUpperCase\(\)\}\}\)/);
    expect(body).not.toMatch(/mergePullRequest|\/merge"|approve/i);
  });
});
