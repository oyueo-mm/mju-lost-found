// 단계 4 E-3: 에브리타임에서 들어온 첫 화면에 "검색 → 키워드 알림" 안내를
// 강조한다. 판정은 방문 통계와 같은 규칙(utm_source가 이기고, 없으면 리퍼러)을
// 그대로 쓴다: utm_source=everytime·et, 또는 everytime.kr에서 온 요청.
// 아무것도 저장·전송하지 않는다(유입 집계는 기존 VisitBeacon이 한다).
import { channelOf, refSourceOf, sanitizeUtm, siteOf } from "./visits";

type HeaderReader = { get(name: string): string | null };

export function isEverytimeArrival(utmSource: string | string[] | undefined, headers: HeaderReader): boolean {
  const utm = sanitizeUtm(Array.isArray(utmSource) ? utmSource[0] : utmSource);
  const ref = refSourceOf(headers.get("referer") ?? "", headers.get("host") ?? "");
  return siteOf(channelOf(ref, utm)) === "everytime";
}
