import { headers } from "next/headers";

import { BellIcon, SearchIcon } from "@/components/icons";
import { LinkButton } from "@/components/ui/Button";
import { getTranslator } from "@/lib/i18n/server";
import { isShareArrival } from "@/lib/share/arrival";
import { publicReturnedCount } from "@/lib/thanks/publicStats";

// 입소문 구조: 친구가 보낸 공유 링크로 처음 들어온 사람에게 "이 글 하나"가 아니라
// 서비스가 무엇을 해 주는지(검색·키워드 알림)와 실제 반환 실적을 한 번 보여 준다.
// 서버가 판정해 처음부터 그려 두므로 화면이 밀리지 않고, 아무것도 저장하지 않는다.
// 실적은 10건 미만이면 숨긴다(lib/thanks/publicStats.ts).
export async function shareArrivalNotice(utmSource: string | string[] | undefined) {
  if (!isShareArrival(utmSource, await headers())) return null;
  const [t, returned] = await Promise.all([getTranslator(), publicReturnedCount()]);
  return (
    <section
      aria-labelledby="share-arrival-title"
      data-share-arrival
      className="flex flex-col gap-3 rounded-card border border-primary/30 bg-primary-muted px-4 py-3"
    >
      <div className="min-w-0">
        <h2 id="share-arrival-title" className="text-sm font-semibold text-foreground">{t("arrival.share.title")}</h2>
        <p className="mt-1 text-sm break-keep text-muted-foreground">{t("arrival.share.body")}</p>
        {returned !== null && <p className="mt-1 text-sm font-medium break-keep text-foreground">{t("arrival.share.proof", { count: returned })}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <LinkButton href="/search" size="sm" className="min-h-11">
          <SearchIcon className="size-4" aria-hidden />
          {t("arrival.share.search")}
        </LinkButton>
        <LinkButton href="/me/keyword-alerts" size="sm" variant="secondary" className="min-h-11">
          <BellIcon className="size-4" aria-hidden />
          {t("arrival.share.alert")}
        </LinkButton>
      </div>
    </section>
  );
}
