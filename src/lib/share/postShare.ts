import type { PostType } from "@/lib/posts/schema";

// 게시글 공유: 공유 링크는 게시글 경로 + 유입 출처 UTM만 담는다. 개인정보나
// 게시글 내용은 URL에 넣지 않는다. 에브리타임 판별은 기존 유입 집계
// (src/lib/metrics/visits.ts 의 utm_source=everytime)를 그대로 쓴다.
export type ShareSource = "everytime" | "share";

export function postSharePath(type: PostType, id: number, source: ShareSource = "share"): string {
  const params = new URLSearchParams({ type });
  params.set("utm_source", source);
  params.set("utm_medium", "share");
  return `/post/${id}?${params.toString()}`;
}

// 링크 미리보기(OG)에 쓸 최소 정보. 본문·작성자·사진·연락 정보는 넣지 않는다.
export function postShareDescription(parts: Array<string | null | undefined>): string {
  return parts
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p))
    .join(" · ");
}
