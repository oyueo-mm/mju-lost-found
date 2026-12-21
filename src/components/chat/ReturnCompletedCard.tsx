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
  thankSent = false,
  feedback = null,
}: {
  time: string;
  // (kept for the caller; the 나중에 하기 memory is no longer needed)
  returnId?: number;
  thank: { postType: "lost" | "found"; postId: number; receiverName: string | null; postTitle: string; postImageUrl: string | null } | null;
  // the viewer already sent a 감사 후기: the button gives way to a quiet mark
  thankSent?: boolean;
  // R-5·N-7: the viewer's own confirmation / rating state (null: not a party)
  feedback?: ReturnFeedbackView | null;
}) {
  const { t } = useI18n();
  const thankPart = thank ? (
    <ThankReviewDialog {...thank} triggerLabel={t("thanks.review.open")} triggerStyle="chip" />
  ) : thankSent ? (
    <span className="inline-flex min-h-8 items-center px-1.5 text-xs font-medium text-success">✓ {t("thanks.review.sentTitle")}</span>
  ) : null;

  // 배경·테두리 없이 가운데 정렬한 채팅 시스템 메시지: 문구, 시각, 그 아래 버튼
  return (
    <div className="my-3 flex justify-center px-2" data-return-completed>
      <section role="status" className="flex max-w-full flex-col items-center gap-1.5 text-center">
        <div className="flex flex-col items-center">
          <p className="text-xs font-medium break-keep text-muted-foreground">{t("chat.returned.title")}</p>
          <p className="text-[11px] text-muted-foreground/80">{time}</p>
        </div>
        {feedback ? <ReturnFeedback feedback={feedback} leading={thankPart} /> : thankPart && <div className="flex flex-wrap justify-center gap-1.5">{thankPart}</div>}
      </section>
    </div>
  );
}
