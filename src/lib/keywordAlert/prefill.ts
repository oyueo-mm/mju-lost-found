import { KEYWORD_MAX_LENGTH, KEYWORD_MIN_LENGTH } from "./config";
import type { KeywordAlertPostTypeValue } from "./schema";

// 0건 화면의 "새 글 알림 받기" (S-1): what /me/keyword-alerts may take from its
// URL to fill the new-alert form. Only a keyword the form itself would
// accept (length), one of the three boards, and the fixed source marker --
// anything else is dropped, so the sign-in round trip carries nothing more.

export type KeywordAlertPrefill = { keyword: string; postType: KeywordAlertPostTypeValue; fromZero: boolean } | null;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

// An alert matches its keyword as one phrase inside a post (matcher.ts), so
// a sentence typed into AI search ("어제 도서관에서 잃어버린 검정 지갑")
// would almost never match and would keep places and times as the user's
// own alert words. Only short searches -- up to this many words -- are
// carried over; anything longer leaves the field empty with a hint.
export const KEYWORD_PREFILL_MAX_WORDS = 3;

export function prefillableWords(q: string | undefined): string {
  const words = (q ?? "").trim().replace(/\s+/g, " ");
  if (words.length < KEYWORD_MIN_LENGTH || words.length > KEYWORD_MAX_LENGTH) return "";
  return words.split(" ").length <= KEYWORD_PREFILL_MAX_WORDS ? words : "";
}

export function keywordAlertPrefillOf(params: Record<string, string | string[] | undefined>): KeywordAlertPrefill {
  const fromZero = first(params.from) === "zero";
  const keyword = prefillableWords(first(params.keyword));
  const type = first(params.type);
  const postType: KeywordAlertPostTypeValue = type === "lost" || type === "found" ? type : "all";
  if (!fromZero && !keyword) return null;
  return { keyword, postType, fromZero };
}

export function keywordAlertPrefillPath(prefill: KeywordAlertPrefill): string {
  if (!prefill) return "/me/keyword-alerts";
  const params = new URLSearchParams();
  if (prefill.fromZero) params.set("from", "zero");
  if (prefill.keyword) params.set("keyword", prefill.keyword);
  if (prefill.postType !== "all") params.set("type", prefill.postType);
  const query = params.toString();
  return query ? `/me/keyword-alerts?${query}` : "/me/keyword-alerts";
}
