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

// 5. (후속 보완) 학생증·신분증·카드류 글은 사진이 없어도 색인하지 않는다. 제목·본문에
//    이름이나 학번이 적힐 수 있어 30일 동안 검색에 남는 위험을 막는다. 대분류 card_id,
//    예전 분류 "카드"가 대상이다. 지갑·기타 분류는 제목만으로 신원이 드러날 가능성이
//    낮아 이번에는 막지 않는다.
// 6. 색인되는 목록 페이지(/lost, /found)와 글 상세는 noimageindex를 붙여 이미지 검색에
//    사진이 노출되지 않게 한다(NO_IMAGE_INDEX_ROBOTS).
const IDENTITY_CATEGORY_CODES = new Set(["card_id"]);
const IDENTITY_LEGACY_CATEGORIES = new Set(["카드"]);

export const NO_IMAGE_INDEX_ROBOTS = { index: true, follow: true, noimageindex: true } as const;

export function isPostIndexable(
  post: {
    status: string;
    createdAt: Date;
    imageUrl: string | null;
    images?: unknown[];
    categoryCode?: string | null;
    category?: string;
  },
  now: Date = new Date(),
): boolean {
  if (CLOSED_STATUSES.has(post.status)) return false;
  if (post.categoryCode && IDENTITY_CATEGORY_CODES.has(post.categoryCode)) return false;
  if (post.category && IDENTITY_LEGACY_CATEGORIES.has(post.category)) return false;
  if (post.imageUrl || (post.images && post.images.length > 0)) return false;
  const ageMs = now.getTime() - post.createdAt.getTime();
  return ageMs <= INDEXABLE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
}
