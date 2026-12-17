import { describe, expect, it } from "vitest";
import { photoFirstDeviceOf } from "./photoFirstDevice";

const headersOf = (values: Record<string, string>) => new Headers(values);

describe("photo-first found registration on phones and tablets (X-1)", () => {
  it("starts from the photos on a phone or tablet", () => {
    expect(photoFirstDeviceOf(headersOf({ "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" }))).toBe(true);
    expect(photoFirstDeviceOf(headersOf({ "user-agent": "Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36" }))).toBe(true);
    expect(photoFirstDeviceOf(headersOf({ "user-agent": "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" }))).toBe(true);
    // Chromium's reduced UA on a phone: only the client hint says mobile
    expect(photoFirstDeviceOf(headersOf({ "user-agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "sec-ch-ua-mobile": "?1" }))).toBe(true);
  });

  it("keeps the usual order on a computer or an unknown client", () => {
    expect(photoFirstDeviceOf(headersOf({ "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "sec-ch-ua-mobile": "?0" }))).toBe(false);
    expect(photoFirstDeviceOf(headersOf({ "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15" }))).toBe(false);
    expect(photoFirstDeviceOf(headersOf({}))).toBe(false);
  });
});
