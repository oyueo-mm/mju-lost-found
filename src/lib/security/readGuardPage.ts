import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { recordBotTraffic } from "@/lib/metrics/botTraffic";
import { admitPublicRead } from "./readGuard";

// One admission per request: a page's generateMetadata and its body run in the
// same request, and both read the database, so both must sit behind the brake
// -- but counting the request twice would halve every budget. React's cache()
// is request-scoped on the server, so the second call reuses the first answer.
// 단계 4 C-3: 이 한 번의 관문에서 요청을 고정 분류(사람·검색엔진·AI 등)의 하루
// 합계로만 센다(lib/metrics/botTraffic.ts). 제한에 걸린 요청도 센다.
const admitPublicPageRequest = cache(async (): Promise<boolean> => {
  const requestHeaders = await headers();
  recordBotTraffic(requestHeaders.get("user-agent"));
  return (await admitPublicRead(requestHeaders)).ok;
});

// Security audit A-5: the page form of guardPublicReadApi(). Called first
// thing in a public page, before any query; an over-limit request is sent
// to /busy, a page with no database work at all.
export async function guardPublicPage(): Promise<void> {
  if (!(await admitPublicPageRequest())) redirect("/busy");
}

/** For generateMetadata: false means "over the limit -- do no database work".
 * Shares the request's single admission with guardPublicPage(). */
export async function publicPageAdmitted(): Promise<boolean> {
  return admitPublicPageRequest();
}
