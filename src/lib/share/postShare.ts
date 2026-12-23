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

// 단계 4 E-1: 에브리타임에 그대로 붙여 넣을 짧은 글. 게시글 상세에 이미 공개된
// 값(구분·제목·카테고리·캠퍼스·장소, 기관에 맡긴 경우의 맡긴 곳)만 쓰고 본문·
// 작성자·연락처·사진은 넣지 않는다. 에브리타임은 한국어 커뮤니티라 화면 언어와
// 관계없이 한국어로 만든다. 링크는 복사하는 순간의 주소(utm_source=everytime)를 붙인다.
export type EverytimeShareFields = {
  type: PostType;
  title: string;
  category: string;
  campus: string;
  place: string | null;
  // 기관에 맡긴 습득물만: 담당자 확인(confirmed) 또는 작성자 입력(reported).
  custody: { kind: "confirmed" | "reported"; place: string } | null;
};

const EVERYTIME_TITLE_MAX = 60;
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

export function everytimeShareText(fields: EverytimeShareFields, url: string): string {
  const title = oneLine(fields.title);
  const head = `[${fields.type === "found" ? "습득" : "분실"}] ${title.length > EVERYTIME_TITLE_MAX ? `${title.slice(0, EVERYTIME_TITLE_MAX - 1)}…` : title}`;
  const where = [fields.campus, fields.place ? oneLine(fields.place) : null].filter(Boolean).join(" ");
  const lines = [head, postShareDescription([oneLine(fields.category), where])];
  if (fields.custody) {
    lines.push(`${fields.custody.kind === "confirmed" ? "보관 장소" : "맡긴 곳"}: ${oneLine(fields.custody.place)}`);
  }
  lines.push(url);
  return lines.join("\n");
}

// 링크 미리보기(OG)에 쓸 최소 정보. 본문·작성자·사진·연락 정보는 넣지 않는다.
export function postShareDescription(parts: Array<string | null | undefined>): string {
  return parts
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p))
    .join(" · ");
}
