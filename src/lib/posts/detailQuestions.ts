import type { CategoryCode } from "./categoryTaxonomy";
import type { Locale } from "@/lib/i18n/config";

// N-2 카테고리별 분실글 질문지.
//
// 분실글은 짧게 쓰이는 일이 많고, 매칭(임베딩)은 제목·설명·분류·장소 글자만
// 본다(lib/ai/embedding.ts buildEmbeddingText). 그래서 새 DB 열을 만들지 않고
// 고른 값을 *설명 끝의 한 줄*로 넣는다: `색상: 검정 · 브랜드: 애플 · 특징: 케이스 있음`.
//   - 기존 입력 필드(설명)를 그대로 쓰므로 수집 항목·저장 형식·검색·알림·임베딩이
//     바뀌지 않는다(새 개인정보 없음).
//   - 선택 상태는 설명 글에서 다시 읽는다(parseDetailLine). 임시 저장·수정 화면·
//     손으로 고친 값이 따로 놀지 않는다.
//   - 넣는 값은 항상 한국어 표준 값이다(장소 추천 campusLocations.ts 와 같은 원칙):
//     임베딩 모델이 한국어 모델이고, 찾는 사람·습득자 글도 대부분 한국어다.
//     칩 *이름*만 언어별로 보여 준다.
//
// 주인만 아는 특징(각인 내용, 안에 든 물건)은 질문지에 넣지 않는다. 공개 글에
// 쓰면 소유 확인에 쓸 수 없게 되기 때문이다(N-1 소유 확인 질문과 같은 원칙).

export type DetailGroup = "color" | "brand" | "feature";
export const DETAIL_GROUPS: readonly DetailGroup[] = ["color", "brand", "feature"];

// 설명 줄에 쓰는 머리말(한국어 고정). 화면 제목은 i18n 사전(form.details.*)에 있다.
export const DETAIL_GROUP_PREFIX: Record<DetailGroup, string> = { color: "색상", brand: "브랜드", feature: "특징" };

type DetailOption = { value: string; aliases?: readonly string[] };

// 색은 모든 분류에 보인다. aliases 는 오프라인 평가(이미 쓴 설명에서 값 찾기)와
// 이미 설명에 같은 뜻이 있는지 확인할 때만 쓴다.
export const DETAIL_COLORS: readonly DetailOption[] = [
  { value: "검정", aliases: ["검은색", "검정색", "검은", "까만", "블랙"] },
  { value: "흰색", aliases: ["하얀", "흰", "화이트", "하양"] },
  { value: "회색", aliases: ["그레이", "회색빛"] },
  { value: "은색", aliases: ["실버"] },
  { value: "남색", aliases: ["네이비"] },
  { value: "파랑", aliases: ["파란", "파란색", "블루", "하늘색"] },
  { value: "빨강", aliases: ["빨간", "빨간색", "레드"] },
  { value: "분홍", aliases: ["분홍색", "핑크"] },
  { value: "노랑", aliases: ["노란", "노란색", "옐로"] },
  { value: "초록", aliases: ["초록색", "녹색", "그린", "카키"] },
  { value: "보라", aliases: ["보라색", "퍼플"] },
  { value: "갈색", aliases: ["브라운", "밤색"] },
  { value: "베이지", aliases: ["아이보리", "크림색"] },
  { value: "금색", aliases: ["골드"] },
  { value: "투명", aliases: ["투명한", "비닐"] },
];

const BRANDS: Partial<Record<CategoryCode, readonly DetailOption[]>> = {
  phone: [
    { value: "삼성 갤럭시", aliases: ["갤럭시", "삼성"] },
    { value: "애플 아이폰", aliases: ["아이폰"] },
    { value: "LG", aliases: ["엘지"] },
    { value: "샤오미" },
  ],
  earphones: [
    { value: "애플 에어팟", aliases: ["에어팟"] },
    { value: "삼성 버즈", aliases: ["버즈", "갤럭시 버즈"] },
    { value: "소니" },
    { value: "QCY" },
    { value: "보스" },
  ],
  watch: [
    { value: "애플워치", aliases: ["애플 워치"] },
    { value: "갤럭시워치", aliases: ["갤럭시 워치"] },
    { value: "카시오" },
    { value: "가민" },
  ],
  electronics: [
    { value: "애플", aliases: ["맥북", "아이패드"] },
    { value: "삼성", aliases: ["갤럭시북", "갤럭시탭"] },
    { value: "LG", aliases: ["엘지", "그램"] },
    { value: "레노버" },
    { value: "에이수스" },
    { value: "앤커" },
    { value: "소니" },
  ],
  bag: [
    { value: "노스페이스" },
    { value: "잔스포츠" },
    { value: "나이키" },
    { value: "아디다스" },
    { value: "디스커버리" },
  ],
  clothing: [
    { value: "노스페이스" },
    { value: "나이키" },
    { value: "아디다스" },
    { value: "유니클로" },
  ],
};

const FEATURES: Partial<Record<CategoryCode, readonly DetailOption[]>> = {
  card_id: [{ value: "카드지갑에 들어 있음" }, { value: "목걸이 케이스" }, { value: "스티커 붙음", aliases: ["스티커"] }],
  wallet: [{ value: "가죽" }, { value: "반지갑" }, { value: "장지갑" }, { value: "지퍼 있음", aliases: ["지퍼"] }, { value: "키링 달림", aliases: ["키링"] }],
  living: [{ value: "장우산" }, { value: "접이식", aliases: ["3단", "접는"] }, { value: "열쇠고리 달림", aliases: ["열쇠고리"] }, { value: "스티커 붙음", aliases: ["스티커"] }],
  electronics: [{ value: "케이스 있음" }, { value: "스티커 붙음", aliases: ["스티커"] }, { value: "흠집 있음", aliases: ["흠집", "긁힌"] }],
  watch: [{ value: "가죽 줄" }, { value: "금속 줄", aliases: ["메탈"] }, { value: "실리콘 줄" }],
  earphones: [{ value: "케이스 있음" }, { value: "케이스만", aliases: ["케이스만"] }, { value: "한쪽만", aliases: ["한쪽"] }, { value: "스티커 붙음", aliases: ["스티커"] }],
  phone: [{ value: "케이스 있음" }, { value: "케이스 없음" }, { value: "그립톡 달림", aliases: ["그립톡"] }, { value: "액정 깨짐", aliases: ["액정"] }],
  stationery: [{ value: "이름 스티커 없음" }, { value: "캐릭터 그림", aliases: ["캐릭터"] }],
  clothing: [{ value: "후드 있음", aliases: ["후드"] }, { value: "지퍼 있음", aliases: ["지퍼"] }, { value: "학과 이름 새김" }],
  bag: [{ value: "키링 달림", aliases: ["키링"] }, { value: "로고 있음", aliases: ["로고"] }, { value: "노트북 칸 있음" }],
  accessory: [{ value: "케이스에 들어 있음" }, { value: "금속", aliases: ["메탈"] }],
  book_document: [{ value: "필기 있음", aliases: ["필기"] }, { value: "표지 커버 있음" }],
  cosmetics: [{ value: "파우치에 들어 있음" }],
};

export type DetailOptions = Record<DetailGroup, readonly string[]>;

// 분류에 맞는 칩 목록. 분류를 아직 고르지 않았으면 색만 보인다.
export function detailOptions(categoryCode: CategoryCode | null): DetailOptions {
  return {
    color: DETAIL_COLORS.map((option) => option.value),
    brand: (categoryCode ? BRANDS[categoryCode] ?? [] : []).map((option) => option.value),
    feature: (categoryCode ? FEATURES[categoryCode] ?? [] : []).map((option) => option.value),
  };
}

export type DetailSelection = Record<DetailGroup, string[]>;

const emptySelection = (): DetailSelection => ({ color: [], brand: [], feature: [] });
const SEGMENT_SEPARATOR = " · ";
const VALUE_SEPARATOR = ", ";
const PREFIX_TO_GROUP = new Map(DETAIL_GROUPS.map((group) => [DETAIL_GROUP_PREFIX[group], group] as const));

function parseLine(line: string): DetailSelection | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const selection = emptySelection();
  for (const segment of trimmed.split(/\s*·\s*/u)) {
    const match = /^([^:]+):\s*(.+)$/u.exec(segment);
    const group = match ? PREFIX_TO_GROUP.get(match[1].trim()) : undefined;
    if (!match || !group || selection[group].length) return null;
    const values = match[2].split(/\s*,\s*/u).filter(Boolean);
    if (!values.length) return null;
    selection[group] = values;
  }
  return selection;
}

// 설명의 *마지막* 줄 중 질문지 줄(머리말: 값 형식만으로 된 줄)을 찾는다. 사용자가
// 본문 중간에 "색상: 검정"이라고 쓴 문장은 건드리지 않는다.
export function parseDetailLine(description: string): { selection: DetailSelection; body: string } {
  const lines = description.replace(/\s+$/u, "").split("\n");
  const last = lines.length ? parseLine(lines[lines.length - 1]) : null;
  if (!last) return { selection: emptySelection(), body: description };
  return { selection: last, body: lines.slice(0, -1).join("\n").replace(/\s+$/u, "") };
}

export function formatDetailLine(selection: DetailSelection): string {
  return DETAIL_GROUPS.filter((group) => selection[group].length)
    .map((group) => `${DETAIL_GROUP_PREFIX[group]}: ${selection[group].join(VALUE_SEPARATOR)}`)
    .join(SEGMENT_SEPARATOR);
}

export function applyDetailSelection(description: string, selection: DetailSelection): string {
  const { body } = parseDetailLine(description);
  const line = formatDetailLine(selection);
  if (!line) return body;
  return body ? `${body}\n${line}` : line;
}

// 칩 하나를 켜고 끈다. 색·특징은 여러 개, 브랜드는 하나만 고른다(서로 다른
// 브랜드 둘은 거의 틀린 입력이다). 최대 길이를 넘기면 바꾸지 않는다.
export function toggleDetail(description: string, group: DetailGroup, value: string, maxLength: number): string {
  const { selection } = parseDetailLine(description);
  const current = selection[group];
  const next = { ...selection };
  if (current.includes(value)) next[group] = current.filter((v) => v !== value);
  else next[group] = group === "brand" ? [value] : [...current, value];
  const updated = applyDetailSelection(description, next);
  return updated.length > maxLength ? description : updated;
}

// 분류를 바꾸면 이전 분류에만 있던 브랜드·특징 칩 값을 줄에서 뺀다(예: 이어폰 →
// 지갑이면 "애플 에어팟"). 색, 새 분류에도 있는 값, 어느 목록에도 없는 사용자
// 입력 값은 그대로 둔다.
export function pruneDetailsForCategory(description: string, categoryCode: CategoryCode | null): string {
  const { selection } = parseDetailLine(description);
  const allowed = detailOptions(categoryCode);
  const known = (group: "brand" | "feature") =>
    new Set(Object.values(group === "brand" ? BRANDS : FEATURES).flatMap((options) => (options ?? []).map((o) => o.value)));
  const next = { ...selection };
  let changed = false;
  for (const group of ["brand", "feature"] as const) {
    const all = known(group);
    next[group] = selection[group].filter((v) => allowed[group].includes(v) || !all.has(v));
    if (next[group].length !== selection[group].length) changed = true;
  }
  return changed ? applyDetailSelection(description, next) : description;
}

// 오프라인 평가용: 이미 쓴 글에서 질문지 값에 해당하는 표현을 찾는다. "짧게 쓰고
// 칩만 누른" 글을 흉내 낼 때 쓴다(scripts/ai-eval-seed/offline/embed.ts --variant).
export function extractDetailSelection(text: string, categoryCode: CategoryCode | null): DetailSelection {
  const found = emptySelection();
  const pick = (group: DetailGroup, options: readonly DetailOption[]) => {
    for (const option of options) {
      if ([option.value, ...(option.aliases ?? [])].some((word) => text.includes(word))) {
        if (group === "brand" && found.brand.length) continue;
        found[group].push(option.value);
      }
    }
  };
  pick("color", DETAIL_COLORS);
  if (categoryCode) {
    pick("brand", BRANDS[categoryCode] ?? []);
    pick("feature", FEATURES[categoryCode] ?? []);
  }
  return found;
}

// 칩 이름(표시용). 값은 한국어 표준 값 그대로 저장한다. 없는 언어·값은 한국어.
const LABELS: Partial<Record<Locale, Record<string, string>>> = {
  en: {
    검정: "Black", 흰색: "White", 회색: "Gray", 은색: "Silver", 남색: "Navy", 파랑: "Blue", 빨강: "Red", 분홍: "Pink", 노랑: "Yellow", 초록: "Green", 보라: "Purple", 갈색: "Brown", 베이지: "Beige", 금색: "Gold", 투명: "Clear",
    "삼성 갤럭시": "Samsung Galaxy", "애플 아이폰": "Apple iPhone", 샤오미: "Xiaomi", "애플 에어팟": "Apple AirPods", "삼성 버즈": "Samsung Buds", 소니: "Sony", 보스: "Bose", 애플워치: "Apple Watch", 갤럭시워치: "Galaxy Watch", 카시오: "Casio", 가민: "Garmin", 애플: "Apple", 삼성: "Samsung", 레노버: "Lenovo", 에이수스: "ASUS", 앤커: "Anker", 노스페이스: "The North Face", 잔스포츠: "JanSport", 나이키: "Nike", 아디다스: "Adidas", 디스커버리: "Discovery", 유니클로: "Uniqlo", 가죽: "Leather",
    "카드지갑에 들어 있음": "In a card holder", "목걸이 케이스": "Lanyard case", "스티커 붙음": "Has stickers", 반지갑: "Bifold", 장지갑: "Long wallet", "지퍼 있음": "Zipper", "키링 달림": "Keyring attached", 장우산: "Long umbrella", 접이식: "Folding", "열쇠고리 달림": "Key ring attached", "케이스 있음": "With case", "흠집 있음": "Scratched", "가죽 줄": "Leather strap", "금속 줄": "Metal strap", "실리콘 줄": "Silicone strap", 케이스만: "Case only", 한쪽만: "One side only", "케이스 없음": "No case", "그립톡 달림": "Phone grip", "액정 깨짐": "Cracked screen", "이름 스티커 없음": "No name sticker", "캐릭터 그림": "Character design", "후드 있음": "Hooded", "학과 이름 새김": "Department name printed", "로고 있음": "Logo", "노트북 칸 있음": "Laptop sleeve", "케이스에 들어 있음": "In a case", 금속: "Metal", "필기 있음": "Has notes", "표지 커버 있음": "Book cover", "파우치에 들어 있음": "In a pouch",
  },
  zh: { 검정: "黑色", 흰색: "白色", 회색: "灰色", 은색: "银色", 남색: "藏青色", 파랑: "蓝色", 빨강: "红色", 분홍: "粉色", 노랑: "黄色", 초록: "绿色", 보라: "紫色", 갈색: "棕色", 베이지: "米色", 금색: "金色", 투명: "透明" },
  ja: { 검정: "黒", 흰색: "白", 회색: "グレー", 은색: "シルバー", 남색: "紺", 파랑: "青", 빨강: "赤", 분홍: "ピンク", 노랑: "黄", 초록: "緑", 보라: "紫", 갈색: "茶色", 베이지: "ベージュ", 금색: "ゴールド", 투명: "透明" },
  vi: { 검정: "Đen", 흰색: "Trắng", 회색: "Xám", 은색: "Bạc", 남색: "Xanh navy", 파랑: "Xanh dương", 빨강: "Đỏ", 분홍: "Hồng", 노랑: "Vàng", 초록: "Xanh lá", 보라: "Tím", 갈색: "Nâu", 베이지: "Be", 금색: "Vàng kim", 투명: "Trong suốt" },
  mn: { 검정: "Хар", 흰색: "Цагаан", 회색: "Саарал", 은색: "Мөнгөлөг", 남색: "Хар хөх", 파랑: "Цэнхэр", 빨강: "Улаан", 분홍: "Ягаан", 노랑: "Шар", 초록: "Ногоон", 보라: "Нил ягаан", 갈색: "Бор", 베이지: "Шаргал", 금색: "Алтлаг", 투명: "Тунгалаг" },
  fr: { 검정: "Noir", 흰색: "Blanc", 회색: "Gris", 은색: "Argent", 남색: "Bleu marine", 파랑: "Bleu", 빨강: "Rouge", 분홍: "Rose", 노랑: "Jaune", 초록: "Vert", 보라: "Violet", 갈색: "Marron", 베이지: "Beige", 금색: "Or", 투명: "Transparent" },
};

// 영어 외 언어에 없는 브랜드·특징 이름은 영어로, 영어에도 없으면 한국어로 보인다.
export function detailLabel(value: string, locale: Locale): string {
  if (locale === "ko") return value;
  return LABELS[locale]?.[value] ?? LABELS.en?.[value] ?? value;
}
