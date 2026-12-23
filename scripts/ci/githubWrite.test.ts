// enableAutoMerge on the owner's PC: the cloud proxy's REST route (pulls/<n>/ccr/auto_merge) answers 404 there
// (measured 2026-12-12 for PR #35/#36), so only that 404 falls back to GraphQL enablePullRequestAutoMerge.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GUARD_CONTEXT, PROBE_CONTEXT, isRouteMissing, postAppProbeStatus } from "./github-write.mjs";

describe("App status-posting probe (hardening setup pre-check)", () => {
  it("posts only a success status under its own context, never merge-guard", () => {
    expect(PROBE_CONTEXT).not.toBe(GUARD_CONTEXT);
    const src = readFileSync("scripts/ci/github-write.mjs", "utf8");
    const body = src.slice(src.indexOf("export function postAppProbeStatus"), src.indexOf("/** Owner approval request"));
    expect(body).toMatch(/actionsOnly\("postAppProbeStatus"\)/);
    expect(body).toMatch(/state: "success", context: PROBE_CONTEXT/);
    expect(body).toMatch(/`repos\/\$\{repo\}\/statuses\/\$\{sha\}`/);
    expect(body).not.toMatch(/GUARD_CONTEXT|\/merge|\/pulls|comments|dispatches/);
  });
  it("refuses outside Actions, a bad sha or a bad run id before any request", () => {
    const old = { GITHUB_ACTIONS: process.env.GITHUB_ACTIONS, MJU_MERGE_TOKEN: process.env.MJU_MERGE_TOKEN };
    try {
      process.env.GITHUB_ACTIONS = "false";
      expect(() => postAppProbeStatus("oyueo-mm/mju-lost-found", "a".repeat(40), { runId: "1" })).toThrow(/only inside GitHub Actions/);
      process.env.GITHUB_ACTIONS = "true";
      delete process.env.MJU_MERGE_TOKEN;
      expect(() => postAppProbeStatus("oyueo-mm/mju-lost-found", "a".repeat(39), { runId: "1" })).toThrow(/bad sha/);
      expect(() => postAppProbeStatus("oyueo-mm/mju-lost-found", "a".repeat(40), { runId: "1; rm" })).toThrow(/bad run id/);
      expect(() => postAppProbeStatus("oyueo-mm/mju-lost-found", "a".repeat(40), { runId: "123" })).toThrow(/MJU_MERGE_TOKEN/);
      expect(() => postAppProbeStatus("someone/else", "a".repeat(40), { runId: "123" })).toThrow();
    } finally {
      for (const [k, v] of Object.entries(old)) if (v == null) delete process.env[k]; else process.env[k] = v;
    }
  });
});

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
