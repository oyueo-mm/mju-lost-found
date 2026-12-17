import { CAMPUS_LOCATIONS } from "./campusLocations";
import { CAMPUSES } from "./schema";

// N-3 건물 기반 분실·습득 정보.
//
// 장소 입력은 지금처럼 자유 글자다(정밀 위치·좌표·층·호실을 따로 받지 않는다).
// 여기서는 그 글자를 캠퍼스 공식 장소 목록(campusLocations.ts)의 *건물 하나*로
// 읽기만 한다: 관리자 건물별 통계, 장소 입력 중 건물 추천에 쓴다. DB 에 새 열을
// 만들지 않으므로 옛 글에도 그대로 적용되고, 목록이 바뀌면 다시 계산될 뿐이다.

export type Campus = (typeof CAMPUSES)[number];

// 목록 이름만으로는 못 찾는 흔한 부름말. 값은 CAMPUS_LOCATIONS 의 이름 그대로.
const EXTRA_ALIASES: Record<Campus, Record<string, readonly string[]>> = {
  인문캠퍼스: {
    "방목학술정보관(도서관, S9)": ["학술정보관", "중앙도서관"],
    "종합관 대강당(채플관, S11001)": ["대강당"],
    "후문·기타 출입구": ["후문"],
  },
  자연캠퍼스: {
    자연도서관: ["도서관"],
    "제1공학관(Y_)": ["1공학관", "1공"],
    "제2공학관(Y8)": ["2공학관", "2공"],
    "제3공학관(Y19)": ["3공학관", "3공"],
    "제4공학관(Y13)": ["4공학관", "4공"],
    "제5공학관(Y5)": ["5공학관", "5공"],
    "60주년 채플관(Y22)": ["채플관", "채플"],
    "생활관(Y30~35)": ["기숙사", "명지생활관"],
    "야외/실내테니스장": ["테니스장"],
  },
};

type Key = { key: string; building: string; code: boolean };

// "종합관(S1)" -> 종합관, S1. "방목학술정보관(도서관, S9)" -> 방목학술정보관, 도서관, S9.
// 범위·자리표시 코드(Y30~35, Y_)는 쓰지 않는다.
function keysOf(campus: Campus): Key[] {
  const keys: Key[] = [];
  for (const building of CAMPUS_LOCATIONS[campus]) {
    const match = /^(.*?)\s*\((.*)\)\s*$/u.exec(building);
    const base = match ? match[1] : building;
    keys.push({ key: building, building, code: false }, { key: base, building, code: false });
    for (const part of match ? match[2].split(/\s*,\s*/u) : []) {
      if (!part || /[~_]/u.test(part)) continue;
      keys.push({ key: part, building, code: /^[A-Z]\d+$/u.test(part) });
    }
    for (const alias of EXTRA_ALIASES[campus][building] ?? []) keys.push({ key: alias, building, code: false });
  }
  // 긴 이름이 먼저: "종합관 대강당"이 "종합관"보다, "대운동장"이 "운동장"보다 먼저 맞는다.
  return keys.sort((a, b) => b.key.length - a.key.length);
}

const KEYS: Record<Campus, Key[]> = { 인문캠퍼스: keysOf("인문캠퍼스"), 자연캠퍼스: keysOf("자연캠퍼스") };

const isCampus = (campus: string): campus is Campus => (CAMPUSES as readonly string[]).includes(campus);

function contains(text: string, key: Key): boolean {
  if (!key.code) return text.includes(key.key);
  // 건물 코드는 앞뒤가 글자·숫자가 아닐 때만: S1 은 S10·S11001 안에서 맞지 않는다.
  return codePattern(key.key).test(text);
}

// 장소 글자를 그 캠퍼스의 건물 하나로 읽는다. 못 읽으면 null(직접 입력한 장소).
export function matchBuilding(campus: string, location: string | null | undefined): string | null {
  if (!location || !isCampus(campus)) return null;
  const text = location.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (!text) return null;
  // 띄어쓰기를 지운 비교("종합관대강당")는 이름에만 쓴다. 코드에 쓰면 "Y1 3층"이
  // "Y13층"이 되어 다른 건물(Y13)로 읽힌다.
  const compact = text.replace(/\s/gu, "");
  for (const key of KEYS[campus]) if (contains(text, key) || (!key.code && compact.includes(key.key.replace(/\s/gu, "")))) return key.building;
  return null;
}

const codePattern = (code: string) => new RegExp(`(^|[^A-Za-z0-9])${code}(?![0-9])`, "u");

// 추천 건물을 눌렀을 때의 장소 글자. 입력 안에 그 건물의 이름·부름말이 있으면
// 그 부분만 공식 이름으로 바꾸고 나머지(층·호실)는 둔다. 없으면(입력 중인 조각
// "도서") 공식 이름으로 바꾼다.
export function withBuilding(typed: string, building: string): string {
  const text = typed.normalize("NFC").trim();
  for (const campus of CAMPUSES) {
    const key = KEYS[campus].find((k) => k.building === building && contains(text, k));
    if (!key) continue;
    // 코드("S1 3층")도 그 자리만 바꾼다. 앞 글자(공백 등)는 그대로 둔다.
    const replaced = key.code ? text.replace(codePattern(key.key), (_m, before: string) => `${before}${building}`) : text.replace(key.key, building);
    return replaced.replace(/\s+/gu, " ").trim();
  }
  return building;
}

// 장소를 입력하는 중에 보여 줄 건물 추천(최대 limit 개). 이미 목록 이름 그대로면 없음.
export function suggestBuildings(campus: string, typed: string, limit = 4): string[] {
  if (!isCampus(campus)) return [];
  const text = typed.normalize("NFC").trim();
  if (!text || (CAMPUS_LOCATIONS[campus] as readonly string[]).includes(text)) return [];
  const out: string[] = [];
  const add = (building: string) => {
    // 공식 이름이 이미 들어 있으면 추천하지 않는다("종합관(S1) 3층").
    if (!out.includes(building) && out.length < limit && !text.includes(building)) out.push(building);
  };
  // 1) 입력 안에 건물 이름이 있음("종합관 3층") 2) 건물 이름이 입력으로 시작하거나 입력을 포함("도서")
  const whole = matchBuilding(campus, text);
  if (whole) add(whole);
  const compact = text.replace(/\s/gu, "");
  // 목록 순서대로(캠퍼스가 정한 순서)
  for (const building of CAMPUS_LOCATIONS[campus])
    if (KEYS[campus].some((key) => key.building === building && !key.code && key.key.replace(/\s/gu, "").includes(compact))) add(building);
  return out;
}
