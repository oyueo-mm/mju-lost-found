import { searchPosts, type ListParams, type PagedResult, type PostDTO } from "@/lib/posts/service";

// 단계 4 C-2: 공개 게시판(/lost, /found) 목록의 짧은 메모리 캐시.
//
// 목적: 봇·새로고침이 몰릴 때 같은 목록 조회를 함수 인스턴스 안에서 한 번만 하게 한다
// (같은 순간의 같은 요청은 진행 중인 조회 하나를 함께 기다린다).
//
// 안전 기준 (이 모듈이 지키는 것):
// - 목록 데이터는 보는 사람과 무관하다(listLostPosts/listFoundPosts는 PUBLIC_POST_WHERE와
//   작성자 공개 필드만 읽는다). 개인화 화면(내 글, 홈 로그인 화면, 알림, 채팅)은 쓰지 않는다.
// - 검색어(q)·작성자 검색·기간 필터가 있는 요청은 캐시하지 않는다(키가 무한히 늘고,
//   검색어를 메모리에 남기지 않기 위함). 그래서 캐시 키는 고정 필터(상태·분류·캠퍼스·
//   정렬·쪽)의 조합뿐이다.
// - 오류는 캐시하지 않는다. 항목은 TTL_MS 뒤 만료되고, 최대 MAX_ENTRIES개만 둔다.
// - 서버 인스턴스마다 따로 가지는 메모리 캐시라 인스턴스 사이에는 공유되지 않고,
//   글을 올리거나 상태를 바꾼 직후 목록에 TTL_MS까지 이전 값이 보일 수 있다.
//
// 효과(함수 실행·CPU 감소)는 C-1 기준선(단계 3 출시 뒤 7일) 전에는 측정할 수 없다.

export const LIST_CACHE_TTL_MS = 20_000;
export const LIST_CACHE_MAX_ENTRIES = 100;
export const LIST_CACHE_MAX_PAGE = 20;

type Params = ListParams & { type: "lost" | "found" | "all" };
type Entry = { at: number; result: Promise<PagedResult<PostDTO>> };

const entries = new Map<string, Entry>();

// 캐시할 수 있는 요청이면 키를, 아니면 null.
export function listCacheKey(params: Params): string | null {
  if (params.type !== "lost" && params.type !== "found") return null;
  if (params.q?.trim() || params.authorQuery) return null;
  if (params.eventFrom || params.eventTo || params.includeUnknownEventTime) return null;
  if (!Number.isInteger(params.page) || params.page < 1 || params.page > LIST_CACHE_MAX_PAGE) return null;
  return JSON.stringify([params.type, params.page, params.limit, params.status ?? null, params.category ?? null, params.categoryCode ?? null, params.subcategory ?? null, params.campus ?? null, params.sort ?? null]);
}

export function clearListCache(): void {
  entries.clear();
}

export async function searchPostsCached(
  params: Params,
  load: (p: Params) => Promise<PagedResult<PostDTO>> = searchPosts,
  now: number = Date.now(),
): Promise<PagedResult<PostDTO>> {
  const key = listCacheKey(params);
  if (!key) return load(params);

  const hit = entries.get(key);
  if (hit && now - hit.at < LIST_CACHE_TTL_MS) return hit.result;

  const result = load(params);
  // 만료된 항목을 먼저 치우고, 그래도 가득 차면 가장 오래된 것을 뺀다.
  for (const [k, v] of entries) if (now - v.at >= LIST_CACHE_TTL_MS) entries.delete(k);
  if (entries.size >= LIST_CACHE_MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
  const entry: Entry = { at: now, result };
  entries.set(key, entry);
  // 실패한 조회는 남기지 않는다(다음 요청이 다시 시도).
  result.catch(() => {
    if (entries.get(key) === entry) entries.delete(key);
  });
  return result;
}
