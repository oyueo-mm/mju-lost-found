import { beforeEach, describe, expect, it, vi } from "vitest";

const { addDailyCount, state } = vi.hoisted(() => {
  const state = { fail: false };
  return {
    state,
    addDailyCount: vi.fn(() => {
      if (state.fail) throw new Error("boom");
    }),
  };
});
vi.mock("./record", () => ({ addDailyCount }));

import { botClassOf, recordBotTraffic } from "./botTraffic";
import { botTrafficReportOf } from "./botTrafficReport";

beforeEach(() => {
  addDailyCount.mockClear();
  state.fail = false;
});

describe("botClassOf", () => {
  it.each([
    ["Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)", "ai"],
    ["Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)", "ai"],
    ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "search"],
    ["Mozilla/5.0 (compatible; Yeti/1.1; +http://naver.me/spd)", "search"],
    ["facebookexternalhit/1.1", "social"],
    ["kakaotalk-scrap/1.0", "social"],
    ["curl/8.5.0", "tool"],
    ["python-requests/2.31", "tool"],
    ["SomethingBot/3.0", "other_bot"],
    ["", "unknown"],
    [null, "unknown"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", "human"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36", "human"],
  ])("%s -> %s", (ua, expected) => {
    expect(botClassOf(ua)).toBe(expected);
  });
});

describe("recordBotTraffic", () => {
  it("writes only a fixed class counter, never the user agent", () => {
    recordBotTraffic("Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)");
    expect(addDailyCount).toHaveBeenCalledTimes(1);
    expect(addDailyCount).toHaveBeenCalledWith("traffic.bot.v1.ai");
  });

  it("never throws into the page", () => {
    state.fail = true;
    expect(() => recordBotTraffic("curl/8")).not.toThrow();
  });
});

describe("botTrafficReportOf", () => {
  it("sums classes, ignores unknown names and keeps humans out of the bot total", () => {
    const report = botTrafficReportOf(
      [
        { metric: "traffic.bot.v1.human", value: 70 },
        { metric: "traffic.bot.v1.ai", value: 20 },
        { metric: "traffic.bot.v1.ai", value: 5 },
        { metric: "traffic.bot.v1.search", value: 5 },
        { metric: "traffic.bot.v1.evil", value: 999 },
      ],
      "2026-12-16",
    );
    expect(report.counts.ai).toBe(25);
    expect(report.total).toBe(100);
    expect(report.bots).toBe(30);
    expect(report.since).toBe("2026-12-16");
  });
});
