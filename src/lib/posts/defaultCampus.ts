import { prisma } from "@/lib/db/prisma";

// 새 글의 캠퍼스 기본값: 이 회원이 마지막으로 쓴 분실글·습득글의 캠퍼스.
// 비로그인이거나 쓴 글이 없으면 null -- 폼이 DEFAULT_CAMPUS 를 쓴다.
// 게시글 정보를 게시에 다시 쓰는 것뿐이며, 소속(UserIdentityInfo)은 읽지 않는다.
export async function loadLastPostCampus(userId: number | null): Promise<string | null> {
  if (userId === null) return null;
  const query = { where: { userId }, orderBy: { createdAt: "desc" as const }, select: { campus: true, createdAt: true } };
  const [lost, found] = await Promise.all([prisma.lostPost.findFirst(query), prisma.foundPost.findFirst(query)]);
  const latest = lost && found ? (lost.createdAt > found.createdAt ? lost : found) : (lost ?? found);
  return latest?.campus ?? null;
}
