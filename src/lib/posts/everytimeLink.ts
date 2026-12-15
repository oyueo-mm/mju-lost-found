// 게시글 본문 속 에브리타임 원본 글 URL을 찾아 버튼용 주소와 URL을 뺀 본문으로
// 나눈다. 렌더 시에만 쓰며 DB의 본문 원문은 바꾸지 않는다.
//
// 허용 기준(모두 충족해야 함):
//  - https 스킴만 (http 불가)
//  - 호스트가 정확히 everytime.kr 또는 www.everytime.kr (하위·유사 도메인 불가)
//  - userinfo(@)·포트·백슬래시·퍼센트 인코딩 없음
//  - 경로가 게시판/글 형태 (/<게시판 id 또는 @이름>/v/<글 번호>)
// 버튼 주소는 검증된 부분(호스트+경로)만으로 다시 만들며, 쿼리·해시는 버린다.

const CANDIDATE = /https:\/\/[^\s<>"'`]+/gi;
const TRAILING = /[.,;:!?)\]}"'”’。、]+$/u;
const EVERYTIME_POST =
  /^https:\/\/(?:www\.)?everytime\.kr\/(@?[A-Za-z0-9_-]{1,40})\/v\/(\d{1,12})\/?(?:\?[A-Za-z0-9_=&.-]{0,200})?(?:#[A-Za-z0-9_-]{0,50})?$/i;

export function everytimePostUrl(candidate: string): string | null {
  if (candidate.includes("%") || candidate.includes("\\")) return null;
  const m = EVERYTIME_POST.exec(candidate);
  if (!m) return null;
  return `https://everytime.kr/${m[1]}/v/${m[2]}`;
}

export type EverytimeSplit = { url: string | null; text: string };

export function splitEverytimeLink(description: string): EverytimeSplit {
  let url: string | null = null;
  const lines: string[] = [];
  for (const line of description.split("\n")) {
    const replaced = line.replace(CANDIDATE, (match) => {
      const core = match.replace(TRAILING, "");
      const tail = match.slice(core.length);
      const valid = everytimePostUrl(core);
      // 버튼이 된 첫 URL만 본문에서 뺀다. 두 번째 이후 에브리타임 링크는 본문에 그대로 남겨 정보를 잃지 않는다.
      if (!valid || url !== null) return match;
      url = valid;
      return tail;
    });
    // URL만 있던 줄은 줄째 없앤다.
    if (replaced !== line && replaced.trim() === "") continue;
    lines.push(replaced);
  }
  if (!url) return { url: null, text: description };
  // 줄 끝 공백·연속 빈 줄을 정리한다.
  const text = lines
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { url, text };
}
