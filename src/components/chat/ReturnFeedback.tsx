"use client";

import { useId, useRef, useState, useTransition, type ReactNode } from "react";

import { confirmReturnAction, rateReturnAction } from "@/app/(main)/chat/returnFeedbackActions";
import { useI18n } from "@/lib/i18n/client";
import { RETURN_RATINGS, type ReturnFeedbackView, type ReturnRating } from "@/lib/posts/returnFeedbackCodes";

const RATING_KEY = { good: "return.rating.good", okay: "return.rating.okay", bad: "return.rating.bad" } as const;

const CHIP =
  "inline-flex min-h-8 items-center rounded-full border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50";

// R-5·N-7, inside the 반환 완료 card: the partner confirms the return once;
// each side may pick one optional rating. Neither changes the completion.
// 카드는 기본 상태에서 작은 버튼만 둔다: 만족도 평가는 버튼을 눌러야 열리는
// 창(dialog)에서만 보이고, 긴 동의 문구도 그 창 안에 있다. A rating is saved
// only after the separate, optional consent to link it with the return record
// for analysis (unchecked by default); picking the chosen rating again
// removes it, and the consent with it. 평가를 고르면 창이 닫히고 카드는 다시
// 간결한 상태로 돌아간다.
export function ReturnFeedback({ feedback, leading }: { feedback: ReturnFeedbackView; leading?: ReactNode }) {
  const { t } = useI18n();
  const consentId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [confirmed, setConfirmed] = useState(feedback.confirmed);
  const [rating, setRating] = useState<ReturnRating | null>(feedback.myRating);
  const [consent, setConsent] = useState(feedback.myRating !== null);
  const [error, setError] = useState(false);
  const [confirmError, setConfirmError] = useState(false);
  const [pending, startTransition] = useTransition();

  const run = (fn: () => Promise<string>, onOk: () => void, fail: (v: boolean) => void = setError) =>
    startTransition(async () => {
      fail(false);
      try {
        if ((await fn()) === "ok") onOk();
        else fail(true);
      } catch {
        fail(true);
      }
    });

  const pick = (r: ReturnRating) => {
    const next = rating === r ? null : r;
    run(() => rateReturnAction(feedback.returnId, next, next !== null && consent), () => {
      setRating(next);
      if (next === null) setConsent(false);
      dialogRef.current?.close();
    });
  };

  const openRating = () => {
    setError(false);
    const d = dialogRef.current;
    if (d && typeof d.showModal === "function") d.showModal();
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        {leading}
        {feedback.canConfirm && !confirmed && (
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              run(() => confirmReturnAction(feedback.returnId), () => setConfirmed(true), setConfirmError);
            }}
            className={CHIP}
          >
            {t(feedback.role === "owner" ? "return.confirm.owner" : "return.confirm.finder")}
          </button>
        )}
        {/* 평가를 마치면 버튼 모양을 없애고 완료 표시만 남긴다(눌러서 다시 고치거나 철회할 수 있다). */}
        <button
          type="button"
          onClick={openRating}
          className={rating !== null ? "inline-flex min-h-8 items-center px-1.5 text-xs font-medium text-success underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-primary" : CHIP}
          data-rating-open
        >
          {rating !== null && <span aria-hidden="true">✓&nbsp;</span>}
          {t("return.rating.open")}
        </button>
      </div>
      {confirmed && <p className="text-[11px] text-muted-foreground">{t(feedback.completedByMe ? "return.confirm.partnerDone" : "return.confirm.done")}</p>}
      {confirmError && <p role="alert" className="text-xs text-destructive">{t("return.error")}</p>}

      <dialog
        ref={dialogRef}
        aria-labelledby={`${consentId}-title`}
        className="m-auto w-[min(24rem,calc(100vw-1.5rem))] rounded-card border border-border bg-card p-0 text-left text-foreground shadow-lg backdrop:bg-black/40"
      >
        <div className="flex flex-col gap-3 p-5" data-return-feedback>
          <div className="flex items-start justify-between gap-3">
            <h2 id={`${consentId}-title`} className="text-sm font-semibold">{t("return.rating.question")}</h2>
            <button type="button" onClick={() => dialogRef.current?.close()} className="-mt-1 -mr-1 min-h-9 rounded-md px-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary">
              {t("thanks.review.close")}
            </button>
          </div>
          <label htmlFor={consentId} className="flex min-h-11 items-start gap-2 text-xs text-muted-foreground">
            <input
              id={consentId}
              type="checkbox"
              checked={consent}
              disabled={pending || rating !== null}
              onChange={(e) => setConsent(e.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-primary"
              data-rating-consent
            />
            <span>{t("return.rating.consent")}</span>
          </label>
          <div role="group" aria-label={t("return.rating.question")} className="flex flex-wrap gap-1.5">
            {RETURN_RATINGS.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={rating === r}
                disabled={pending || (!consent && rating === null)}
                onClick={() => pick(r)}
                className={`min-h-11 rounded-full border px-3.5 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50 ${rating === r ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted"}`}
              >
                {t(RATING_KEY[r])}
              </button>
            ))}
          </div>
          {rating !== null && <p className="text-xs text-muted-foreground">{t("return.rating.withdrawHint")}</p>}
          {error && <p role="alert" className="text-xs text-destructive">{t("return.error")}</p>}
        </div>
      </dialog>
    </>
  );
}
