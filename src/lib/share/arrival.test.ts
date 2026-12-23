import { describe, expect, it } from "vitest";

import { channelOf, siteLabel, siteOf } from "@/lib/metrics/visits";
import { isShareArrival } from "./arrival";

const h = (values: Record<string, string>) => new Headers({ host: "mju-find.vercel.app", ...values });

describe("share arrival", () => {
  it("recognises utm_source=share, also when the referrer is another site", () => {
    expect(isShareArrival("share", h({}))).toBe(true);
    expect(isShareArrival(["SHARE"], h({ referer: "https://www.google.com/" }))).toBe(true);
  });
  it("does not treat other sources or a bare referrer as a share", () => {
    expect(isShareArrival("everytime", h({}))).toBe(false);
    expect(isShareArrival(undefined, h({}))).toBe(false);
    expect(isShareArrival("share extra", h({}))).toBe(false);
  });
  it("is its own labelled site in the inflow statistics", () => {
    expect(siteOf(channelOf("direct", "share"))).toBe("share");
    expect(siteLabel("share")).toContain("공유");
  });
});
