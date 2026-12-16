// 단계 4 G-3 결정 기록: 게시글 검색엔진 색인 기준.
//
// 결정(2026-12-16):
// 1. sitemap에는 개별 게시글을 넣지 않는다(기존 유지). 크롤러가 글을 찾아다니게
//    만들지 않아 함수 호출(A-5 제동 대상)과 노출 면적을 늘리지 않는다.
// 2. 개별 글 페이지는 "진행 중이고 최근인 글"만 색인을 허용한다. 완료·찾음 상태이거나
//    등록 후 INDEXABLE_MAX_AGE_DAYS일이 지난 글, 사진이 있는 글은 noindex로 낸다.
//    이미 해결된 글이 검색에 오래 남아 헛걸음을 부르는 것과, 사진 속 개인정보
//    (O-2 가림이 적용되기 전·후 모두)가 검색 캐시에 남는 위험을 함께 줄인다.
// 3. noindex여도 follow는 막는다(링크 따라가기 억제). 숨김·삭제·없는 글은 기존대로
//    일반 메타데이터(noindex)로 돌려 존재 여부를 드러내지 않는다.
// 4. 사진 유무로 색인하지 않는 것은 보수적 선택이다. Production 색인 결과와
//    개인정보 신고를 본 뒤 완화할지 따로 판단한다(실사용 결과 의존).
export const INDEXABLE_MAX_AGE_DAYS = 30;

const CLOSED_STATUSES = new Set(["찾음", "완료", "FOUND", "COMPLETED"]);

export function isPostIndexable(
  post: { status: string; createdAt: Date; imageUrl: string | null; images?: unknown[] },
  now: Date = new Date(),
): boolean {
  if (CLOSED_STATUSES.has(post.status)) return false;
  if (post.imageUrl || (post.images && post.images.length > 0)) return false;
  const ageMs = now.getTime() - post.createdAt.getTime();
  return ageMs <= INDEXABLE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
}
