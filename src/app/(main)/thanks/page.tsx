import type { Metadata } from "next";

import { getCurrentUser } from "@/lib/auth/session";
import { listThankCollection } from "@/lib/thanks/service";
import { ThankTagList } from "@/components/thanks/ThankTagList";
import { ReportButton } from "@/components/report/ReportButton";
import { publicReturnedCount } from "@/lib/thanks/publicStats";
import { getTranslator } from "@/lib/i18n/server";
import { LOCALE_INTL_TAG } from "@/lib/i18n/config";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: `${t("thanks.collection.title")} | ${t("brand.name")}`, alternates: { canonical: "/thanks" } };
}

// 단계 5 U-5: 감사 쪽지 모음. Only notes that both people agreed to show --
// the writer (thanks.collection.agree in the chat card) and the receiver
// (published on their profile) -- with the text, the tags and the day. Never
// a name, a profile link, the item or the room. Open to anyone, like a
// profile's published notes; a logged-in viewer can report one.
export default async function ThankCollectionPage() {
  const t = await getTranslator();
  const day = (d: Date) => new Intl.DateTimeFormat(LOCALE_INTL_TAG[t.locale], { dateStyle: "medium", timeZone: "Asia/Seoul" }).format(d);
  const [returned, notes, viewer] = await Promise.all([
    publicReturnedCount(),
    listThankCollection().catch((error) => {
      console.error("Failed to load the thank note collection", error);
      return null;
    }),
    getCurrentUser(),
  ]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-foreground">{t("thanks.collection.title")}</h1>
        <p className="text-xs leading-relaxed text-muted-foreground">{t("thanks.collection.intro")}</p>
        {returned !== null && <p className="text-sm font-medium text-foreground">{t("thanks.collection.returned", { count: returned })}</p>}
      </div>
      {notes === null ? (
        <div className="rounded-card border border-destructive/30 bg-destructive-muted p-10 text-center text-sm text-destructive">{t("thanks.page.loadFailed")}</div>
      ) : notes.length === 0 ? (
        <p className="rounded-card border border-border bg-card p-10 text-center text-sm text-muted-foreground">{t("thanks.collection.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {notes.map((n) => (
            <li key={n.id} className="rounded-card border border-border bg-card px-4 py-3 text-sm">
              <ThankTagList tags={n.tags} />
              {n.body && <p className="mt-1 break-words whitespace-pre-line text-foreground">{n.body}</p>}
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <time className="text-xs text-muted-foreground">{day(n.publishedAt)}</time>
                {viewer && (
                  <ReportButton
                    targetType="thank_note"
                    targetId={n.id}
                    buttonLabel={t("thanks.report")}
                    triggerClassName="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
