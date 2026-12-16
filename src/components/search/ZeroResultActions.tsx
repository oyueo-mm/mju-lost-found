"use client";

import Link from "next/link";

import { buttonClassName } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/client";
import { prefillableWords } from "@/lib/keywordAlert/prefill";
import { relaxOptions } from "@/lib/posts/relaxFilters";
import { trackZeroResult } from "@/lib/metrics/zeroResultClient";
import { Lost112Notice } from "./Lost112Notice";

// 0건 화면의 다음 행동 (S-1, docs/SERVICE_IMPROVEMENT_CANDIDATES.md 4-3):
// someone who found nothing gets the next steps in one place -- a keyword
// alert with their words already filled in (they still review and save it
// themselves), writing a 분실물 post (the form keeps the draft through
// sign-in), and the police 유실물 search (Lost112Notice, unchanged).
//
// The search words go only into the link to the user's own 키워드 알림 page;
// nothing is stored until they press 저장 there. A press is counted as a
// fixed event name (lib/metrics/zeroResult.ts), never with the words.

// Only a short search is filled in (prefillableWords); AI search never is.
export function keywordAlertHref(q: string | undefined, type: string | undefined): string {
  const params = new URLSearchParams({ from: "zero" });
  const words = prefillableWords(q);
  if (words) params.set("keyword", words);
  if (type === "lost" || type === "found") params.set("type", type);
  return `/me/keyword-alerts?${params.toString()}`;
}

// `type`: the board the search looked in. 분실물 글 쓰기 is offered when
// it was 습득물 (or both): the person is looking for something they lost.
//
// `basePath` + `params` (the page's own search params) add S-5: one button
// per filter that is set, linking to the same search without it.
export function ZeroResultActions({ q, type, basePath, params }: { q?: string; type?: string; basePath?: string; params?: Record<string, string | undefined> }) {
  const { t } = useI18n();
  const offerLostPost = type !== "lost";
  const relax = basePath ? relaxOptions(basePath, params) : [];
  return (
    <div className="flex flex-col gap-4">
      {relax.length > 0 && (
        <div data-zero-result-relax className="flex flex-col gap-2 rounded-card border border-border bg-card px-5 py-4 text-sm">
          <p className="text-center text-muted-foreground">{t("search.zero.relax.title")}</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-center">
            {relax.map((option) => (
              <Link key={option.kind} href={option.href} prefetch={false} className={buttonClassName("secondary", "md", "min-h-11")}>
                {t(`search.zero.relax.${option.kind}`)}
              </Link>
            ))}
          </div>
        </div>
      )}
      <div data-zero-result-actions className="flex flex-col gap-3 rounded-card border border-border bg-card px-5 py-5 text-sm">
        <div className="flex flex-col gap-1 text-center">
          <p className="font-medium text-foreground">{t("search.zero.title")}</p>
          <p className="text-muted-foreground">{t("search.zero.description")}</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          <Link href={keywordAlertHref(q, type)} prefetch={false} onClick={() => trackZeroResult("alert")} className={buttonClassName("primary", "md", "min-h-11")}>
            {t("search.zero.alert")}
          </Link>
          {offerLostPost && (
            <Link href="/lost/new" prefetch={false} onClick={() => trackZeroResult("lost_post")} className={buttonClassName("secondary", "md", "min-h-11")}>
              {t("search.zero.lostPost")}
            </Link>
          )}
        </div>
      </div>
      <Lost112Notice />
    </div>
  );
}
