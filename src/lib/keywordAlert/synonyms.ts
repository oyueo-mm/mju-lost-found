import { VOCABULARY } from "@/lib/metrics/searchVocabulary";

// 키워드 알림 동의어 (단계 4 전환 M-2): when an alert's keyword is, as a
// whole, one of the 검색 허용 어휘 words or their listed variants
// (lib/metrics/searchVocabulary.ts: "에어팟=airpods,airpod",
// "휴대폰=핸드폰,스마트폰,..."), a new post naming the same thing another way
// also matches. Nothing new is stored: the alert keeps the words the user
// typed, and the variants are worked out when a post is checked.
//
// Kept narrow on purpose:
// - Only a keyword that is a whole vocabulary word expands; "검정 지갑" or a
//   brand-plus-model phrase still matches as typed.
// - A one-character variant is never looked for ("폰" would match "이어폰"),
//   and a Latin-only variant matches only as a whole word ("blue" not inside
//   "bluetooth", "air" not inside "chair"). The user's own keyword is always
//   looked for as typed, exactly as before.
// - Exclusion keywords are not expanded: they exclude exactly what was typed.
// - Plain details ("케이스=case", "줄무늬=스트라이프") and model suffixes that are
//   ordinary words on their own ("프로=pro", "에어=air", "미니=mini") do not
//   expand: "프로" would match "프로젝트".
// - Colors do not expand: their loanword forms sit inside other words
//   ("블루" in "블루투스", "화이트" in "화이트보드", "블랙" in "블랙박스").
// - A Hangul variant must start a word (not follow another Hangul syllable or
//   a Latin letter or digit): "gram" looks for "그램" but not inside "프로그램".
//   Korean particles follow a word directly, so the end is left open, as it is
//   for the keyword as typed.

const LATIN_ONLY = /^[a-z0-9]+$/;
const WORD_CHAR = /[a-z0-9가-힣]/;
const longEnough = (surface: string) => surface.length >= 2;
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
const GENERIC_MODEL_WORDS = new Set(["프로", "맥스", "미니", "울트라", "플러스", "에어", "플립", "폴드", "se"]);
const expands = (word: string, kind: string) =>
  kind !== "detail" && kind !== "color" && !(kind === "model" && GENERIC_MODEL_WORDS.has(word));

// canonical word -> its forms safe to look for inside a post
const FORMS = new Map<string, string[]>();
for (const [surface, { word }] of VOCABULARY) {
  const forms = FORMS.get(word) ?? [];
  if (longEnough(surface)) forms.push(surface);
  // a two-word canonical ("휴대폰 케이스") is also looked for as written
  if (word.includes(" ") && !forms.includes(word)) forms.push(word);
  FORMS.set(word, forms);
}

// The other forms of the same word for this alert keyword (empty when the
// keyword is not a whole vocabulary word).
export function alertKeywordVariants(keyword: string): string[] {
  const typed = keyword.toLowerCase();
  const entry = VOCABULARY.get(normalize(keyword).replace(/\s+/g, ""));
  if (!entry || !expands(entry.word, entry.kind)) return [];
  return (FORMS.get(entry.word) ?? []).filter((f) => f !== typed);
}

const containsWord = (haystack: string, word: string) => {
  for (let i = haystack.indexOf(word); i !== -1; i = haystack.indexOf(word, i + 1)) {
    const before = haystack[i - 1] ?? " ";
    const after = haystack[i + word.length] ?? " ";
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
  }
  return false;
};

const startsWord = (haystack: string, word: string) => {
  for (let i = haystack.indexOf(word); i !== -1; i = haystack.indexOf(word, i + 1)) {
    if (!WORD_CHAR.test(haystack[i - 1] ?? " ")) return true;
  }
  return false;
};

// Does a post (title and body, lower-cased) match this alert keyword? The
// keyword as typed (case-insensitive substring, as before), or one of its
// variants.
export function matchesAlertKeyword(haystackLower: string, keyword: string): boolean {
  if (haystackLower.includes(keyword.toLowerCase())) return true;
  return alertKeywordVariants(keyword).some((v) => (LATIN_ONLY.test(v) ? containsWord(haystackLower, v) : startsWord(haystackLower, v)));
}
