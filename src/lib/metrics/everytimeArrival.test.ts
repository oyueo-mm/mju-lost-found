import { describe, expect, it } from "vitest";
import { isEverytimeArrival } from "./everytimeArrival";

const h = (values: Record<string, string>) => new Headers({ host: "mju-find.vercel.app", ...values });

describe("everytime arrival (E-3)", () => {
  it("recognises the everytime UTM spellings and a referrer from everytime.kr", () => {
    expect(isEverytimeArrival("everytime", h({}))).toBe(true);
    expect(isEverytimeArrival("ET", h({}))).toBe(true);
    expect(isEverytimeArrival(["everytime", "x"], h({}))).toBe(true);
    expect(isEverytimeArrival(undefined, h({ referer: "https://everytime.kr/123/v/456" }))).toBe(true);
    expect(isEverytimeArrival(undefined, h({ referer: "https://m.everytime.kr/" }))).toBe(true);
  });

  it("lets a campaign UTM win over the referrer, like the visit statistics", () => {
    expect(isEverytimeArrival("instagram", h({ referer: "https://everytime.kr/" }))).toBe(false);
    expect(isEverytimeArrival("everytime", h({ referer: "https://www.google.com/" }))).toBe(true);
  });

  it("stays off for other or unknown sources and for invalid UTM values", () => {
    expect(isEverytimeArrival(undefined, h({}))).toBe(false);
    expect(isEverytimeArrival(undefined, h({ referer: "https://mju-find.vercel.app/lost" }))).toBe(false);
    expect(isEverytimeArrival(undefined, h({ referer: "https://everytime.kr.example.com/" }))).toBe(false);
    expect(isEverytimeArrival("every time!", h({}))).toBe(false);
  });
});
