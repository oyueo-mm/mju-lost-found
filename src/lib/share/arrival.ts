// 공유 링크(utm_source=share)로 들어온 요청인지 판정한다. 공유 메뉴가 붙이는
// 값(share/postShare.ts)과 방문 통계의 유입 분류(metrics/visits.ts)를 그대로
// 쓰므로 통계와 화면의 판정이 어긋나지 않는다. 아무것도 저장·전송하지 않는다.
import { channelOf, refSourceOf, sanitizeUtm, siteOf } from "@/lib/metrics/visits";

type HeaderReader = { get(name: string): string | null };

export function isShareArrival(utmSource: string | string[] | undefined, headers: HeaderReader): boolean {
  const utm = sanitizeUtm(Array.isArray(utmSource) ? utmSource[0] : utmSource);
  const ref = refSourceOf(headers.get("referer") ?? "", headers.get("host") ?? "");
  return siteOf(channelOf(ref, utm)) === "share";
}
