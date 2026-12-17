import { prisma } from "@/lib/db/prisma";

// R-5 양측 반환 확인 · N-7 반환 뒤 만족도.
//
// 찾음 완료는 글 작성자가 채팅방에서 누른다(lib/posts/returns.ts). 그 반환의
// 상대(완료를 누르지 않은 사람)가 "반환됐어요"를 한 번 확인하면 confirmedAt 이
// 남는다 -- 한쪽 기록만으로 생기는 허위 반환 통계·감사 기여를 가려낼 근거다.
// 만족도는 양쪽이 각자 고정 선택지(좋았어요/보통/아쉬웠어요) 하나를 고를 수
// 있다(선택 사항, 언제든 바꿀 수 있음). 글 단위로만 쓰고, 개인 평점·공개 표시는
// 없다. 확인·만족도는 반환을 막거나 되돌리지 않는다.

import { isReturnRating, type ReturnFeedbackView } from "./returnFeedbackCodes";

export { RETURN_RATINGS, isReturnRating, type ReturnRating, type ReturnFeedbackView } from "./returnFeedbackCodes";

type ReturnRow = { id: number; completedByUserId: number; ownerUserId: number; finderUserId: number; confirmedAt: Date | null; ownerRating: string | null; finderRating: string | null; revokedAt: Date | null };

const SELECT = { id: true, completedByUserId: true, ownerUserId: true, finderUserId: true, confirmedAt: true, ownerRating: true, finderRating: true, revokedAt: true } as const;

export function feedbackView(row: ReturnRow, viewerId: number): ReturnFeedbackView | null {
  if (row.revokedAt) return null;
  const role = row.ownerUserId === viewerId ? "owner" : row.finderUserId === viewerId ? "finder" : null;
  if (!role) return null;
  const rating = role === "owner" ? row.ownerRating : row.finderRating;
  return {
    returnId: row.id,
    role,
    canConfirm: row.completedByUserId !== viewerId && row.confirmedAt === null,
    confirmed: row.confirmedAt !== null,
    completedByMe: row.completedByUserId === viewerId,
    myRating: isReturnRating(rating) ? rating : null,
  };
}

export async function returnFeedbackFor(returnId: number, viewerId: number): Promise<ReturnFeedbackView | null> {
  const row = await prisma.postReturn.findUnique({ where: { id: returnId }, select: SELECT });
  return row ? feedbackView(row, viewerId) : null;
}

export type ReturnFeedbackResult = "ok" | "not_found" | "not_allowed";

// 상대만, 활성 반환에 한 번. 이미 확인됐으면 그대로 ok.
export async function confirmReturn(viewerId: number, returnId: number): Promise<ReturnFeedbackResult> {
  const row = await prisma.postReturn.findUnique({ where: { id: returnId }, select: SELECT });
  const view = row && feedbackView(row, viewerId);
  if (!view) return "not_found";
  if (view.confirmed) return "ok";
  if (!view.canConfirm) return "not_allowed";
  await prisma.postReturn.updateMany({ where: { id: returnId, revokedAt: null, confirmedAt: null, completedByUserId: { not: viewerId } }, data: { confirmedAt: new Date() } });
  return "ok";
}

// 반환의 두 당사자만 자기 쪽 만족도를 고르거나(null = 지우기) 바꾼다.
export async function rateReturn(viewerId: number, returnId: number, rating: unknown): Promise<ReturnFeedbackResult> {
  if (rating !== null && !isReturnRating(rating)) return "not_allowed";
  const row = await prisma.postReturn.findUnique({ where: { id: returnId }, select: SELECT });
  const view = row && feedbackView(row, viewerId);
  if (!view) return "not_found";
  const data = view.role === "owner" ? { ownerRating: rating } : { finderRating: rating };
  const where = view.role === "owner" ? { id: returnId, revokedAt: null, ownerUserId: viewerId } : { id: returnId, revokedAt: null, finderUserId: viewerId };
  await prisma.postReturn.updateMany({ where, data });
  return "ok";
}
