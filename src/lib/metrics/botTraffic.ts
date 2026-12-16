import { addDailyCount } from "./record";

// 봇 트래픽 분류 합계 (단계 4 C-3): 공개 페이지(분실물·습득물 목록, 검색, 글 상세)를
// 서버가 그리는 요청이 어떤 종류의 클라이언트에서 왔는지를 고정 분류의 하루 합계로만
// 센다. 사용자 에이전트 원문·IP·경로·글 번호는 저장하지 않는다(분류 이름만).
// 방문 통계(VisitBeacon)는 브라우저에서만 실행돼 봇을 못 보므로, 서버 비용(Active CPU)을
// 쓰는 요청 중 사람이 아닌 비율은 이 합계로만 알 수 있다.
//
// 한계(화면에도 적는다):
// - 사용자 에이전트는 스스로 밝히는 값이라, 신분을 숨긴 봇은 "사람"으로 센다.
// - 사람 분류에는 링크 미리 읽기(prefetch)와 앱 안 브라우저 요청도 들어간다.
// - 일부 서버 인스턴스의 메모리 합계가 종료 직전에 빠질 수 있어 대략적인 값이다.

export const BOT_TRAFFIC_PREFIX = "traffic.bot.v1.";

export const BOT_CLASSES = ["ai", "search", "social", "tool", "other_bot", "unknown", "human"] as const;
export type BotClass = (typeof BOT_CLASSES)[number];

export const BOT_CLASS_LABELS: Record<BotClass, string> = {
  ai: "AI 서비스 크롤러·에이전트",
  search: "검색엔진 크롤러",
  social: "링크 미리보기(메신저·SNS)",
  tool: "스크립트·점검 도구",
  other_bot: "기타 자동 접속(봇 표시)",
  unknown: "사용자 에이전트 없음",
  human: "일반 브라우저(사람으로 추정)",
};

// 위에서 아래로 처음 맞는 분류. AI 크롤러를 검색엔진보다 먼저 본다.
const RULES: [BotClass, RegExp][] = [
  ["ai", /gptbot|chatgpt-user|oai-searchbot|claudebot|claude-user|claude-web|anthropic-ai|perplexity|ccbot|bytespider|amazonbot|meta-externalagent|cohere|diffbot|youbot|applebot-extended|petalbot/i],
  ["social", /facebookexternalhit|facebot|twitterbot|slackbot|slack-imgproxy|kakaotalk-scrap|linkedinbot|discordbot|telegrambot|whatsapp|line-poker|skypeuripreview|embedly|iframely/i],
  ["search", /googlebot|google-inspectiontool|storebot|adsbot|bingbot|bingpreview|msnbot|yeti|naverbot|daumoa|duckduckbot|slurp|baiduspider|yandex|applebot|seznambot|sogou/i],
  ["tool", /curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|java\/|okhttp-bot|node-fetch|axios|libwww|headless|lighthouse|pagespeed|phantomjs|postman|httpclient|scrapy/i],
  ["other_bot", /bot|crawl|spider/i],
];

export function botClassOf(userAgent: string | null | undefined): BotClass {
  const ua = (userAgent ?? "").trim();
  if (!ua) return "unknown";
  for (const [cls, pattern] of RULES) if (pattern.test(ua)) return cls;
  return "human";
}

export function isBotClass(value: unknown): value is BotClass {
  return typeof value === "string" && (BOT_CLASSES as readonly string[]).includes(value);
}

// 요청마다 불리는 곳(공개 페이지 관문)에서 쓴다. 메모리 합계에 더할 뿐이라 DB를
// 직접 건드리지 않고, 실패해도 페이지를 막지 않는다.
export function recordBotTraffic(userAgent: string | null | undefined): void {
  try {
    addDailyCount(`${BOT_TRAFFIC_PREFIX}${botClassOf(userAgent)}`);
  } catch {
    // 통계는 요청을 실패시키지 않는다.
  }
}
