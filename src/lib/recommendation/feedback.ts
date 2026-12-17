import { prisma } from "@/lib/db/prisma";

// M-5 추천 피드백: 게시글 작성자가 자기 글의 AI 추천 중 하나를 "이 물건 아니에요"로
// 표시한다. 글 쌍만 남기고 누가 눌렀는지는 저장하지 않는다(작성자만 누를 수 있으니
// 출처 글로 충분하다). 쓰임:
//   - 작성자에게는 다음부터 그 추천을 보이지 않는다.
//   - 실제 오탐 쌍을 모아 추천 최소값·순위를 다시 평가한다(M-1 오프라인 평가).
// 추천 순위 계산·다른 사람의 화면은 바꾸지 않는다.

type Board = "lost" | "found";
const OPPOSITE: Record<Board, Board> = { lost: "found", found: "lost" };

export type FeedbackResult = "ok" | "not_found" | "forbidden";

export async function markNotIt(userId: number, sourceType: Board, sourceId: number, candidateId: number): Promise<FeedbackResult> {
  const source =
    sourceType === "lost"
      ? await prisma.lostPost.findUnique({ where: { id: sourceId }, select: { userId: true, removedAt: true } })
      : await prisma.foundPost.findUnique({ where: { id: sourceId }, select: { userId: true, removedAt: true } });
  if (!source || source.removedAt) return "not_found";
  if (source.userId !== userId) return "forbidden";
  const candidateType = OPPOSITE[sourceType];
  const candidate =
    candidateType === "lost"
      ? await prisma.lostPost.findUnique({ where: { id: candidateId }, select: { id: true } })
      : await prisma.foundPost.findUnique({ where: { id: candidateId }, select: { id: true } });
  if (!candidate) return "not_found";
  await prisma.recommendationFeedback.upsert({
    where: { sourceType_sourceId_candidateType_candidateId: { sourceType, sourceId, candidateType, candidateId } },
    create: { sourceType, sourceId, candidateType, candidateId, verdict: "not_it" },
    update: {},
  });
  return "ok";
}

// 작성자 화면에서 뺄 추천(반대 게시판 글 id).
export async function notItCandidateIds(sourceType: Board, sourceId: number): Promise<Set<number>> {
  const rows = await prisma.recommendationFeedback.findMany({ where: { sourceType, sourceId }, select: { candidateId: true } });
  return new Set(rows.map((r) => r.candidateId));
}
