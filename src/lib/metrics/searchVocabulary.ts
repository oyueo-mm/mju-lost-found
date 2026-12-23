// The words 검색어 통계 may keep (lib/metrics/searchTerm.ts): names of things
// people lose, brands, models, colors and a few plain details. Nothing else
// a search contains is ever stored -- a name, a student or phone number, an
// address or a sentence about someone is not in this list, so it is dropped
// before counting. Adding a word here widens what is collected: keep to
// words that name an object or how it looks, never a person, place, time,
// organization or anything a person could be told apart by.
//
// Each entry is "canonical" or "canonical=synonym,synonym": synonyms are
// counted under the canonical word ("핸드폰" and "스마트폰" are both
// "휴대폰"). A canonical word may be two words ("폰케이스" is "휴대폰 케이스").
// Write entries as typed after NFKC and lower-casing (Latin in lower case).
// A one-letter (one-syllable) word only matches a whole word, never inside
// a longer one, so a name can't be pieced together from short entries.

export type VocabularyKind = "item" | "brand" | "model" | "color" | "detail";

const ENTRIES: Record<VocabularyKind, readonly string[]> = {
  item: [
    // wallets and cards
    "지갑", "장지갑", "반지갑", "카드지갑", "명함지갑", "동전지갑", "머니클립", "카드케이스=카드홀더", "카드",
    "학생증", "신분증", "교직원증", "사원증", "주민등록증", "운전면허증=면허증", "외국인등록증", "여권",
    "교통카드", "티머니=tmoney", "신용카드", "체크카드", "은행카드", "회원카드=멤버십카드", "도서관카드", "상품권", "현금", "돈",
    // phones and electronics
    "휴대폰=핸드폰,스마트폰,휴대전화,전화기,폰,phone", "휴대폰 케이스=폰케이스,핸드폰케이스",
    "이어폰", "무선이어폰", "유선이어폰", "이어팁", "헤드폰=headphone,headphones", "헤드셋",
    "충전기=charger", "충전선=충전케이블", "케이블=cable", "어댑터=아답터", "보조배터리", "배터리",
    "노트북=laptop", "태블릿=tablet", "펜슬=pencil", "터치펜=스타일러스", "마우스=mouse", "키보드=keyboard",
    "usb", "외장하드", "ssd", "sd카드", "메모리카드", "스마트워치", "카메라=camera", "계산기", "전자사전",
    "게임기", "스피커", "리모컨", "손선풍기", "고데기", "드라이기",
    // keys
    "열쇠", "키", "차키=자동차키,자동차열쇠", "스마트키", "카드키", "키링=열쇠고리,키홀더",
    // accessories
    "안경", "선글라스", "안경집=안경케이스", "시계=손목시계,watch", "반지", "목걸이", "귀걸이", "팔찌", "피어싱", "브로치",
    "머리끈", "헤어핀=실핀", "집게핀", "머리띠", "곱창밴드", "인형", "뱃지=배지", "그립톡", "스트랩",
    // everyday things
    "우산", "장우산", "양산", "텀블러", "보온병", "물병=물통,보틀", "컵", "도시락", "마스크", "손수건", "담요", "목베개",
    "자물쇠", "도장", "거울=손거울", "향수", "립스틱", "립밤", "틴트", "쿠션", "팩트", "핸드크림", "선크림", "화장품", "파우치",
    // bags
    "가방=bag", "백팩=배낭,backpack", "책가방", "에코백", "토트백", "쇼핑백=종이가방", "크로스백", "숄더백", "힙색", "서류가방", "캐리어",
    // stationery, books, papers
    "필통", "펜", "볼펜", "만년필", "형광펜", "샤프", "연필", "지우개", "수정테이프", "포스트잇", "자",
    "노트", "공책", "수첩", "다이어리", "플래너", "파일", "클리어파일", "서류", "책", "교재", "전공책", "교과서", "문제집", "악보",
    // clothing
    "옷", "모자", "캡모자=볼캡", "비니", "목도리", "머플러", "스카프", "장갑", "신발", "운동화", "슬리퍼", "구두", "샌들", "크록스",
    "바지", "청바지", "치마", "과잠=과점퍼", "학잠", "패딩", "코트", "자켓=재킷", "점퍼", "바람막이", "가디건", "집업",
    "후드티=후드", "맨투맨", "셔츠", "니트", "체육복", "양말", "조끼",
    // sports and hobbies
    "공", "농구공", "축구공", "배구공", "라켓", "글러브", "줄넘기", "요가매트", "악기", "레고", "포토카드",
  ],
  brand: [
    "애플=apple", "삼성=samsung", "엘지=lg", "샤오미=xiaomi", "소니=sony", "보스=bose", "젠하이저", "로지텍=logitech",
    "레노버=lenovo", "에이수스=asus", "hp", "델=dell", "마샬=marshall", "jbl", "닌텐도=nintendo",
    "나이키=nike", "아디다스=adidas", "뉴발란스", "노스페이스", "디스커버리", "내셔널지오그래픽", "컨버스=converse", "반스=vans",
    "푸마=puma", "휠라=fila", "스투시=stussy", "칼하트=carhartt", "폴로", "라코스테", "아크테릭스", "파타고니아", "몽클레어",
    "잔스포츠=jansport", "이스트팩=eastpak", "허쉘=herschel", "구찌=gucci", "프라다=prada", "루이비통", "샤넬=chanel", "코치=coach",
    "마르지엘라", "메종키츠네", "마크제이콥스", "스탠리=stanley", "스타벅스=starbucks", "써모스=thermos", "락앤락",
    "모나미", "제트스트림", "라미=lamy", "스테들러", "카시오=casio", "지샥", "다니엘웰링턴", "티쏘", "산리오", "디즈니", "포켓몬", "카카오",
  ],
  model: [
    "아이폰=iphone", "갤럭시=galaxy", "에어팟=airpods,airpod", "에어팟맥스", "버즈=buds", "맥북=macbook", "아이패드=ipad",
    "갤럭시탭", "갤럭시북", "그램=gram", "애플워치", "갤럭시워치", "애플펜슬", "s펜", "z플립", "z폴드", "플립=flip", "폴드=fold",
    "미밴드", "프로=pro", "맥스=max", "미니=mini", "울트라=ultra", "플러스=plus", "에어=air", "se",
  ],
  color: [
    "검정=검정색,검은,검은색,까만,까만색,블랙,black", "흰색=흰,하얀,하얀색,하양,화이트,white", "빨강=빨간,빨간색,빨강색,레드,red",
    "파랑=파란,파란색,파랑색,블루,blue", "하늘색=스카이블루", "남색=네이비,navy", "초록=초록색,녹색,그린,green", "연두=연두색",
    "노랑=노란,노란색,노랑색,옐로,옐로우,yellow", "주황=주황색,오렌지,orange", "보라=보라색,퍼플,purple", "연보라=라벤더",
    "분홍=분홍색,핑크,pink", "연분홍=연핑크", "회색=그레이,gray,grey", "진회색=차콜", "갈색=브라운,brown", "베이지=beige",
    "아이보리=ivory", "카키=khaki", "민트=mint", "은색=실버,silver", "금색=골드,gold", "로즈골드", "와인=버건디", "크림", "투명",
  ],
  detail: [
    "가죽", "천", "실리콘", "플라스틱", "금속", "털", "체크", "줄무늬=스트라이프", "꽃무늬", "캐릭터", "스티커",
    "케이스=case", "커버", "줄", "끈", "고리", "무선", "유선", "블루투스", "접이식", "자동", "대형", "소형",
  ],
};

export type VocabularyWord = { word: string; kind: VocabularyKind };

function build(): Map<string, VocabularyWord> {
  const map = new Map<string, VocabularyWord>();
  for (const [kind, entries] of Object.entries(ENTRIES) as [VocabularyKind, readonly string[]][]) {
    for (const entry of entries) {
      const [word, synonyms = ""] = entry.split("=");
      for (const surface of [word.replace(/ /g, ""), ...synonyms.split(",").filter(Boolean)]) {
        if (map.has(surface)) throw new Error(`search vocabulary: duplicate ${surface}`);
        map.set(surface, { word, kind });
      }
    }
  }
  return map;
}

// surface form (no spaces) -> canonical word
export const VOCABULARY: ReadonlyMap<string, VocabularyWord> = build();
export const LONGEST_SURFACE = Math.max(...[...VOCABULARY.keys()].map((s) => s.length));

// Endings that may follow a word without changing what it names
// ("지갑을", "에어팟이랑"). Tried longest first.
export const PARTICLES: readonly string[] = [
  "이랑", "에서", "으로", "까지", "하고", "부터", "이나",
  "을", "를", "이", "가", "은", "는", "의", "에", "도", "랑", "로", "와", "과", "만", "나", "요",
];
