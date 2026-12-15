import { KEYWORD_MAX_LENGTH, KEYWORD_MIN_LENGTH } from "./config";
import type { KeywordAlertPostTypeValue } from "./schema";

// 0건 화면의 "새 글 알림 받기" (S-1): what /me/keyword-alerts may take from its
// URL to fill the new-alert form. Only a keyword the form itself would
// accept (length), one of the three boards, and the fixed source marker --
// anything else is dropped, so the sign-in round trip carries nothing more.

export type KeywordAlertPrefill = { keyword: string; postType: KeywordAlertPostTypeValue; fromZero: boolean } | null;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function keywordAlertPrefillOf(params: Record<string, string | string[] | undefined>): KeywordAlertPrefill {
  const fromZero = first(params.from) === "zero";
  const raw = (first(params.keyword) ?? "").trim().replace(/\s+/g, " ");
  const keyword = raw.length >= KEYWORD_MIN_LENGTH && raw.length <= KEYWORD_MAX_LENGTH ? raw : "";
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
