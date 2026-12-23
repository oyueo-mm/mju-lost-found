"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";

import { dismissPrivacyNoticeAction } from "@/app/privacyNoticeActions";
import { InfoIcon, XIcon } from "@/components/icons";
import { useI18n } from "@/lib/i18n/client";
import type { TranslationKey } from "@/lib/i18n/translate";
import { isPrivacyNoticeClosed, recordPrivacyNoticeClosed, subscribePrivacyNotice, type PrivacyNotice } from "@/lib/policy/privacyNotice";

// 개인정보처리방침 변경 안내 bar (lib/policy/privacyNotice.ts): never blocks
// anything. Closing records it in this browser at once (localStorage and
// cookie) and asks the server to set the same cookie; the layout then
// leaves the bar out. Every bar on screen keeps watching the closed state,
// so one closed in another tab, or a page restored from history, goes
// away too (the server's first render always shows it: hydration matches,
// then it unmounts -- before first paint the init script already hid it).
export function PrivacyPolicyNotice({ notice }: { notice: NonNullable<PrivacyNotice> }) {
  const closed = useSyncExternalStore(subscribePrivacyNotice, () => isPrivacyNoticeClosed(notice.id), () => false);
  const close = () => {
    recordPrivacyNoticeClosed(notice.id);
    dismissPrivacyNoticeAction(notice.id).catch(() => {}); // the browser record above already holds it
  };
  const { t, locale } = useI18n();
  if (closed) return null;
  // 요약 번역은 시행일별 키: 새 개정에 번역이 없으면 낡은 번역 대신 원문(한국어)을 보인다.
  const summaryKey = `policyBar.summary.${notice.id}` as TranslationKey;
  const translated = t(summaryKey);
  const summary = locale === "ko" || translated === summaryKey ? notice.summary : translated;
  return (
    <div data-privacy-notice-bar role="note" className="border-b border-border bg-primary-muted/60">
      <div className="mx-auto flex w-full max-w-4xl items-start gap-2 px-4 py-2 text-xs leading-relaxed text-foreground wide-board:max-w-6xl md:px-6">
        <InfoIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        <p className="min-w-0 flex-1 break-keep">
          <span className="font-semibold">{locale === "ko" ? notice.text : t("policyBar.text")}</span> <span className="text-foreground/75">{summary}</span>{" "}
          <Link href={notice.href} prefetch={false} className="font-medium whitespace-nowrap text-primary underline-offset-2 hover:underline">
            {t("policyBar.view")}
          </Link>
        </p>
        <button
          type="button"
          onClick={close}
          aria-label={t("policyBar.close")}
          className="-m-1 shrink-0 rounded-md p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <XIcon className="size-4" />
        </button>
      </div>
    </div>
  );
}
