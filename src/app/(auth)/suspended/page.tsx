import { redirect } from "next/navigation";

import { requireReadyUser } from "@/lib/auth/session";
import { isCurrentlySuspended } from "@/lib/auth/suspension";
import { getLatestSuspensionRecord } from "@/lib/moderation/service";
import { getLatestAppealForUser } from "@/lib/moderation/appeals";
import { AppealForm } from "@/components/moderation/AppealForm";
import { AccountExitOptions } from "@/components/account/AccountExitOptions";
import { AlertIcon, ClockIcon } from "@/components/icons";
import { getLocale, getTranslator } from "@/lib/i18n/server";
import type { Translator } from "@/lib/i18n/translate";
import { LOCALE_INTL_TAG, type Locale } from "@/lib/i18n/config";

function formatDateTime(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_INTL_TAG[locale], { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Seoul" }).format(
    date,
  );
}

// Coarse remaining-time text, same bucket style CommentSection's own
// formatRelativeTime uses -- this is "남은 정지 시간" (a rough sense of how
// much longer), not a live countdown.
function formatRemaining(until: Date, t: Translator): string {
  const diffMs = until.getTime() - Date.now();
  if (diffMs <= 0) return t("suspended.endingSoon");
  const minutes = Math.ceil(diffMs / 60000);
  if (minutes < 60) return t("suspended.minutesLeft", { count: minutes });
  const hours = Math.ceil(minutes / 60);
  if (hours < 24) return t("suspended.hoursLeft", { count: hours });
  const days = Math.ceil(hours / 24);
  return t("suspended.daysLeft", { count: days });
}

// Phase I: this phase's own spec section 1 -- previously unreachable
// (requireActiveUser(), the only thing that ever redirected here, was
// never actually called by any page -- see (main)/layout.tsx's own new
// suspension gate, added this phase, which is what makes this page
// reachable in normal use for the first time). Landing page for a
// suspended user: clear status, reason, remaining time, suspension start
// time, permanent-or-not, and an appeal entry point -- restyled onto this
// app's real design-system tokens (bg-background/text-foreground/etc)
// instead of the old hardcoded zinc/black classes this page had before.
export default async function SuspendedPage() {
  const [locale, t] = await Promise.all([getLocale(), getTranslator()]);
  const user = await requireReadyUser(); // redirects to /login or /onboarding as needed

  if (!isCurrentlySuspended(user)) {
    redirect("/");
  }

  const [record, latestAppeal] = await Promise.all([
    getLatestSuspensionRecord(user.id),
    getLatestAppealForUser(user.id),
  ]);

  const isPermanent = user.suspendedUntil === null;

  return (
    <div className="flex min-h-full flex-1 flex-col items-center justify-center gap-6 px-6 py-12">
      <div className="flex w-full max-w-md flex-col gap-5">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="flex size-14 items-center justify-center rounded-full bg-destructive-muted text-destructive">
            <AlertIcon className="size-7" />
          </span>
          <h1 className="text-xl font-semibold text-foreground">{t("suspended.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("suspended.body")}</p>
        </div>

        <div className="flex flex-col gap-3 rounded-card border border-destructive/30 bg-destructive-muted p-5 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t("suspended.type")}</span>
            <span className="font-semibold text-destructive">{t(isPermanent ? "suspended.permanent" : "suspended.temporary")}</span>
          </div>
          {!isPermanent && user.suspendedUntil && (
            <>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">{t("suspended.endsAt")}</span>
                <span className="font-medium text-foreground">{formatDateTime(user.suspendedUntil, locale)}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1 text-muted-foreground">
                  <ClockIcon className="size-3.5" />
                  {t("suspended.remaining")}
                </span>
                <span className="font-medium text-foreground">{formatRemaining(user.suspendedUntil, t)}</span>
              </div>
            </>
          )}
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t("suspended.startedAt")}</span>
            <span className="font-medium text-foreground">
              {record?.startedAt ? formatDateTime(record.startedAt, locale) : t("suspended.unavailable")}
            </span>
          </div>
          <div className="flex flex-col gap-1 border-t border-destructive/20 pt-3">
            <span className="text-muted-foreground">{t("suspended.reason")}</span>
            {record ? (
              <>
                <span className="w-fit rounded-full bg-card px-2.5 py-0.5 text-xs font-medium text-foreground">
                  {record.reasonCategory ?? t("suspended.uncategorized")}
                </span>
                <p className="whitespace-pre-wrap text-foreground">{record.reason ?? t("suspended.noDetail")}</p>
              </>
            ) : (
              <p className="text-foreground">{t("suspended.noRecord")}</p>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3 rounded-card border border-border bg-card p-5">
          <div className="flex flex-col gap-1">
            <h2 className="text-sm font-semibold text-foreground">{t("suspended.appeal")}</h2>
            <p className="text-xs text-muted-foreground">{t("suspended.appealHint")}</p>
          </div>
          {latestAppeal ? (
            <p
              className={`rounded-card border px-4 py-3 text-sm ${
                latestAppeal.reviewedAt
                  ? "border-border bg-muted text-muted-foreground"
                  : "border-primary/30 bg-primary-muted text-primary"
              }`}
            >
              {t(latestAppeal.reviewedAt ? "suspended.appealReviewed" : "suspended.appealPending", {
                date: formatDateTime(latestAppeal.createdAt, locale),
              })}
            </p>
          ) : (
            <AppealForm />
          )}
        </div>

        {/* 회원탈퇴: a suspended account can't reach /me, but may still leave. */}
        <details className="group flex flex-col gap-3">
          <summary className="cursor-pointer text-center text-sm text-muted-foreground underline hover:text-foreground">
            {t("withdraw.title")}
          </summary>
          <div className="mt-3">
            <AccountExitOptions />
          </div>
        </details>
      </div>
    </div>
  );
}
