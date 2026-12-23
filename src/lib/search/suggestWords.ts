import { VOCABULARY } from "@/lib/metrics/searchVocabulary";

// 검색어 자동 완성 (S-3, docs/SERVICE_IMPROVEMENT_CANDIDATES.md 4-3): while
// someone types, offer the representative words of the allowed vocabulary
// (물건 이름·브랜드 -- the same list 검색어 통계 is limited to) that start with
// the word being typed, or with one of its synonyms ("핸드" -> 휴대폰).
//
// Pure and local: the list ships with the page, nothing typed is sent or
// stored, and no search words are counted. Only item and brand words are
// offered: model, color and detail words are too short or too generic to
// complete usefully ("프로", "맥스", "천").

export const MAX_SUGGESTIONS = 6;

export type Suggestions = {
  // where the word being typed starts in the text
  from: number;
  words: string[];
};

type Candidate = { word: string; key: string; rank: number };

let CANDIDATES: Candidate[] | null = null;

function candidates(): Candidate[] {
  if (CANDIDATES) return CANDIDATES;
  const list: Candidate[] = [];
  for (const [surface, { word, kind }] of VOCABULARY) {
    if (kind !== "item" && kind !== "brand") continue;
    const isCanonical = surface === word.replace(/ /g, "");
    // canonical spellings first, then synonyms; items before brands
    list.push({ word, key: surface, rank: (isCanonical ? 0 : 10) + (kind === "item" ? 0 : 5) });
  }
  CANDIDATES = list;
  return list;
}

export function suggestWords(text: string, limit = MAX_SUGGESTIONS): Suggestions {
  const from = Math.max(text.lastIndexOf(" "), text.lastIndexOf("　")) + 1;
  const typed = text.slice(from).normalize("NFKC").toLowerCase();
  if (!typed) return { from, words: [] };
  const found = new Map<string, number>();
  for (const { word, key, rank } of candidates()) {
    if (!key.startsWith(typed)) continue;
    // already typed in full: nothing left to complete
    if (key === typed && word.replace(/ /g, "") === typed) return { from, words: [] };
    const score = rank * 100 + key.length;
    const best = found.get(word);
    if (best === undefined || score < best) found.set(word, score);
  }
  const words = [...found.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], "ko")).map(([word]) => word);
  return { from, words: words.slice(0, limit) };
}

// The text with the word being typed replaced by the chosen suggestion.
export function applySuggestion(text: string, from: number, word: string): string {
  return `${text.slice(0, from)}${word} `;
}
