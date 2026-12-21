"use client";

import { ThankReviewDialog } from "@/components/thanks/ThankReviewDialog";
import { useI18n } from "@/lib/i18n/client";
import type { ReturnFeedbackView } from "@/lib/posts/returnFeedbackCodes";
import { ReturnFeedback } from "./ReturnFeedback";

// 물건 반환이 완료되었습니다 (Phase 3-B): the system card where this room's
// return was recorded, placed in the conversation at that time. 기본 상태는 채팅의
// 시스템 메시지처럼 한 줄 안팎: 완료 문구와 시각, 그리고 작은 버튼(감사 후기 남기기,
// 만족도 평가). 후기·평가는 버튼을 눌러야 열리는 창에서만 하고, 끝나면 창이 닫혀
// 카드는 그대로 간결하다. 어느 쪽도 반환 완료 자체를 바꾸지 않는다.
export function ReturnCompletedCard({
  time,
  thank,
  feedback = null,
}: {
  time: string;
  // (kept for the caller; the 나중에 하기 memory is no longer needed)
  returnId?: number;
  thank: { postType: "lost" | "found"; postId: number; receiverName: string | null; postTitle: string; postImageUrl: string | null } | null;
  // R-5·N-7: the viewer's own confirmation / rating state (null: not a party)
  feedback?: ReturnFeedbackView | null;
}) {
  const { t } = useI18n();

  return (
    <div className="my-2 flex justify-center" data-return-completed>
      <section role="status" className="flex max-w-full flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 rounded-2xl border border-success/30 bg-success-muted px-3.5 py-2 text-center text-xs">
        <p className="font-semibold text-success">
          {t("chat.returned.title")} <span className="font-normal text-muted-foreground">{time}</span>
        </p>
        {thank && <ThankReviewDialog {...thank} triggerLabel={t("thanks.review.open")} triggerStyle="chip" />}
        {feedback && <ReturnFeedback feedback={feedback} />}
      </section>
    </div>
  );
}
