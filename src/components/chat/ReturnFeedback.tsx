"use client";

import { useState, useTransition } from "react";

import { confirmReturnAction, rateReturnAction } from "@/app/(main)/chat/returnFeedbackActions";
import { useI18n } from "@/lib/i18n/client";
import { RETURN_RATINGS, type ReturnFeedbackView, type ReturnRating } from "@/lib/posts/returnFeedbackCodes";

const RATING_KEY = { good: "return.rating.good", okay: "return.rating.okay", bad: "return.rating.bad" } as const;

// R-5·N-7, inside the 반환 완료 card: the partner confirms the return once;
// each side may pick one optional rating. Neither changes the completion.
export function ReturnFeedback({ feedback }: { feedback: ReturnFeedbackView }) {
  const { t } = useI18n();
  const [confirmed, setConfirmed] = useState(feedback.confirmed);
  const [rating, setRating] = useState<ReturnRating | null>(feedback.myRating);
  const [error, setError] = useState(false);
  const [pending, startTransition] = useTransition();

  const run = (fn: () => Promise<string>, onOk: () => void) =>
    startTransition(async () => {
      setError(false);
      try {
        if ((await fn()) === "ok") onOk();
        else setError(true);
      } catch {
        setError(true);
      }
    });

  return (
    <div className="flex w-full flex-col items-center gap-2 border-t border-success/20 pt-2.5" data-return-feedback>
      {feedback.canConfirm && !confirmed ? (
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => confirmReturnAction(feedback.returnId), () => setConfirmed(true))}
          className="min-h-11 rounded-full border border-success/40 bg-card px-4 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
        >
          {t(feedback.role === "owner" ? "return.confirm.owner" : "return.confirm.finder")}
        </button>
      ) : (
        confirmed && <p className="text-xs text-muted-foreground">{t(feedback.completedByMe ? "return.confirm.partnerDone" : "return.confirm.done")}</p>
      )}
      <div className="flex flex-col items-center gap-1.5">
        <span className="text-xs text-muted-foreground">{t("return.rating.question")}</span>
        <div role="group" aria-label={t("return.rating.question")} className="flex flex-wrap justify-center gap-1.5">
          {RETURN_RATINGS.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={rating === r}
              disabled={pending}
              onClick={() => run(() => rateReturnAction(feedback.returnId, rating === r ? null : r), () => setRating(rating === r ? null : r))}
              className={`min-h-11 rounded-full border px-3.5 text-sm focus-visible:outline-2 focus-visible:outline-primary ${rating === r ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted"}`}
            >
              {t(RATING_KEY[r])}
            </button>
          ))}
        </div>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{t("return.error")}</p>}
    </div>
  );
}
