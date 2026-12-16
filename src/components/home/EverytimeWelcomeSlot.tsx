import { headers } from "next/headers";

import { getTranslator } from "@/lib/i18n/server";
import { isEverytimeArrival } from "@/lib/metrics/everytimeArrival";
import { EverytimeWelcome } from "./EverytimeWelcome";

// 단계 4 E-3: 에브리타임에서 들어온 요청이면 안내를, 아니면 null. 페이지가
// await해 그대로 넣는다(비동기 자식 컴포넌트가 아니라 일반 요소).
export async function everytimeWelcome(utmSource: string | string[] | undefined) {
  if (!isEverytimeArrival(utmSource, await headers())) return null;
  const t = await getTranslator();
  return (
    <EverytimeWelcome
      text={{
        title: t("arrival.everytime.title"),
        body: t("arrival.everytime.body"),
        search: t("arrival.everytime.search"),
        alert: t("arrival.everytime.alert"),
        close: t("arrival.everytime.close"),
      }}
    />
  );
}
