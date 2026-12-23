// 서버가 한국어로 만든 문장(오류 메시지·저장된 알림)을 보는 사람의 언어로
// 바꾼다. 저장값과 서비스 계층은 그대로 한국어이고, 내보내기 직전에만 바꾼다.
// 표에 없는 문장은 원문 그대로 돌려준다.
import { resolveLocale, LOCALE_COOKIE, type Locale } from "./config";
import { NOTIFICATION_TEXT, SERVER_TEXT, type ServerTextRow } from "./serverText.table";

const COLUMN: Record<Exclude<Locale, "ko">, number> = { en: 1, zh: 2, vi: 3, mn: 4, ja: 5, fr: 6 };

// 이름 없는 작성자 대신 저장되는 말. 그 밖의 {$who} 값은 닉네임이므로 그대로 둔다.
const NAMELESS = new Set(["상대방", "누군가", "사용자", "탈퇴한 사용자"]);
const NUMERIC = new Set(["n", "h", "m", "s", "min", "max", "days"]);

type Pattern = { regex: RegExp; names: string[]; row: ServerTextRow };
type Index = { exact: Map<string, ServerTextRow>; patterns: Pattern[] };

function buildIndex(rows: readonly ServerTextRow[]): Index {
  const exact = new Map<string, ServerTextRow>();
  const patterns: Pattern[] = [];
  for (const row of rows) {
    const parts = row[0].split(/\{(\$?\w+)\}/);
    if (parts.length === 1) {
      exact.set(row[0], row);
      continue;
    }
    const names = parts.filter((_, i) => i % 2 === 1);
    const source = parts
      .map((part, i) =>
        i % 2 === 0
          ? part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          : NUMERIC.has(part)
            ? "(\\d+)"
            : "([\\s\\S]+?)",
      )
      .join("");
    patterns.push({ regex: new RegExp(`^${source}$`), names, row });
  }
  return { exact, patterns };
}

const ERRORS = buildIndex(SERVER_TEXT);
const NOTIFICATIONS = buildIndex(NOTIFICATION_TEXT);

function lookup(index: Index, column: number, text: string): string | null {
  const row = index.exact.get(text);
  if (row) return row[column];
  for (const { regex, names, row: template } of index.patterns) {
    const match = regex.exec(text);
    if (!match) continue;
    const values: Record<string, string> = {};
    names.forEach((name, i) => {
      const value = match[i + 1];
      if (!name.startsWith("$")) values[name] = value;
      else if (name === "$who") values.who = NAMELESS.has(value) ? (lookup(NOTIFICATIONS, column, value) ?? value) : value;
      else values[name.slice(1)] = lookup(index, column, value) ?? value;
    });
    return template[column].replace(/\{(\w+)\}/g, (placeholder, name: string) => values[name] ?? placeholder);
  }
  return null;
}

export function translateServerText(locale: Locale, text: string): string {
  if (locale === "ko") return text;
  return lookup(ERRORS, COLUMN[locale], text) ?? text;
}

export function translateNotificationText(locale: Locale, text: string): string {
  if (locale === "ko") return text;
  return lookup(NOTIFICATIONS, COLUMN[locale], text) ?? text;
}

// 알림 한 건의 제목·내용. 공지(announcement)는 운영자가 쓴 글이라 번역하지 않는다.
export function translateNotification(
  locale: Locale,
  notification: { type: string; relatedType: string | null; title: string; content: string },
): { title: string; content: string } {
  const { type, relatedType, title, content } = notification;
  if (locale === "ko" || type === "announcement") return { title, content };
  // "{담당 기관}: {처리}" -- 기관 이름은 그대로, 처리 이름만 바꾼다.
  if (relatedType === "post_status_change") {
    const at = content.lastIndexOf(": ");
    return {
      title: translateNotificationText(locale, title),
      content: at < 0 ? content : `${content.slice(0, at)}: ${translateNotificationText(locale, content.slice(at + 2))}`,
    };
  }
  return {
    title: translateNotificationText(locale, title),
    content: translateNotificationText(locale, content),
  };
}

// Route Handler용: 요청의 언어 쿠키 → Accept-Language 순서 (server.ts와 같은 규칙).
export function requestLocale(headers: Headers | undefined): Locale {
  const cookie = headers
    ?.get("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${LOCALE_COOKIE}=`))
    ?.slice(LOCALE_COOKIE.length + 1);
  return resolveLocale(cookie, headers?.get("accept-language") ?? null);
}
