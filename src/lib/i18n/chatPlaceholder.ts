// 채팅에서 서버가 한국어 본문 대신 넣는 안내(삭제·숨김·보관 만료·탈퇴)를
// 화면 언어로 바꾼다. 저장값은 그대로이고, 안내와 정확히 같은 본문만 바꾼다.
import { ko } from "./messages/ko";
import type { Translator } from "./translate";

export const CHAT_PLACEHOLDER_KEYS = [
  "chatPlaceholder.selfDeleted",
  "chatPlaceholder.hidden",
  "chatPlaceholder.expired",
  "chatPlaceholder.withdrawnImage",
] as const;

export function chatText(t: Translator, content: string): string {
  const key = CHAT_PLACEHOLDER_KEYS.find((k) => ko[k] === content);
  return key ? t(key) : content;
}
