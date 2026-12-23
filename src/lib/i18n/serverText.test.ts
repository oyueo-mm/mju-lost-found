import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { LOCALES } from "./config";
import { requestLocale, translateNotification, translateNotificationText, translateServerText } from "./serverText";
import { NOTIFICATION_TEXT, SERVER_TEXT } from "./serverText.table";
import { NOTIFICATION_TYPE_LABELS } from "@/lib/notification/service";

const HANGUL = /\p{Script=Hangul}/u;
const foreign = LOCALES.filter((locale) => locale !== "ko");
const SRC = path.resolve(__dirname, "../..");

// 이용자에게 돌려주는 오류 문장이 적힌 파일들. 운영자 전용(admin)은 뺀다.
function messageFiles(): string[] {
  const routes = (readdirSync(path.join(SRC, "app"), { recursive: true }) as string[])
    .filter((file) => /(^|\/)(route|actions)\.ts$/.test(file) && !file.includes("admin/"))
    .map((file) => `app/${file}`);
  return [
    ...routes,
    "lib/posts/response.ts",
    "lib/chat/response.ts",
    "lib/report/response.ts",
    "lib/posts/http.ts",
    "lib/posts/schema.ts",
    "lib/chat/schema.ts",
    "lib/comment/schema.ts",
    "lib/images/schema.ts",
    "lib/feedback/schema.ts",
    "lib/organization/schema.ts",
    "lib/report/schema.ts",
    "lib/auth/nickname.ts",
    "lib/auth/rejoin.ts",
    "lib/rateLimit/index.ts",
    "lib/rateLimit/aiSearch.ts",
    "lib/security/readGuard.ts",
    "lib/security/sameOrigin.ts",
  ];
}

// 오류 문장이 아닌 한글 값(저장값·라벨·관리자 화면 전용).
const NOT_A_MESSAGE = new Set([
  // 게시글 상태·캠퍼스·카테고리 저장값(화면은 labels.ts가 번역)
  "찾는 중", "찾음", "보관 중", "완료", "전자기기", "필기구", "책", "지갑", "카드", "의류", "가방", "액세서리", "기타",
  "인문캠퍼스", "자연캠퍼스",
  // 라벨(사전·알림 표가 따로 번역)
  "접수", "검토 중", "반영 예정", "반영 완료", "반영하지 않음", "활성", "비활성", "대기 중", "승인됨", "거절됨", "취소됨",
  "처리 대기", "반려", "조치 완료", "사용자",
  "기능 제안", "불편사항", "오류/버그", "게시물", "메시지", "댓글", "감사 쪽지",
  "불법 성적 콘텐츠(불법촬영물·성착취물 등)", "사기/허위 정보", "부적절한 내용", "욕설/비방", "개인정보 노출", "사생활 침해", "명예훼손", "도배/스팸",
  // 운영자 화면 전용
  "상태를 선택해주세요.",
  // 재가입 검토 사유(관리자 화면), 정정 요청 제목(저장값)
  "탈퇴 당시 이용 정지 중", "탈퇴 당시 미처리 신고", "탈퇴 당시 진행 중인 제재 절차", "탈퇴 당시 검토 전 이의신청",
  "[이름·소속 정정 요청]",
  // 탈퇴·비활성화 문장에 끼워 넣는 조각(완성된 문장을 표에 둔다)
  "탈퇴", "비활성화",
]);

function koreanLiterals(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(path.join(SRC, file), "utf8"), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (HANGUL.test(node.text)) found.push(node.text);
    } else if (ts.isTemplateExpression(node) && HANGUL.test(node.getText())) {
      // 자리표시자에는 숫자 1을 넣는다. 탈퇴 안내는 두 문장 모두 확인한다.
      const render = (mode: string) =>
        node.head.text +
        node.templateSpans
          .map((span) => (span.expression.getText().includes("탈퇴") ? mode : "1") + span.literal.text)
          .join("");
      found.push(render("탈퇴"), render("비활성화"));
    } else {
      ts.forEachChild(node, visit);
    }
  };
  visit(source);
  return found;
}

describe("server text translation", () => {
  it("has a translation for every user-facing server error", () => {
    const missing = messageFiles().flatMap((file) =>
      koreanLiterals(file)
        // 시간 단위 조각("1초", "1분")은 {$wait}로만 쓰인다
        .filter((text) => !NOT_A_MESSAGE.has(text) && translateServerText("en", text) === text)
        .map((text) => `${file}: ${text}`),
    );
    expect(missing).toEqual([]);
  });

  it("has no Korean left in any translation", () => {
    const columns = [...SERVER_TEXT, ...NOTIFICATION_TEXT].flatMap((row) => row.slice(1).filter((value) => HANGUL.test(value)));
    expect(columns).toEqual([]);
  });

  it("keeps placeholders in every language", () => {
    const names = (value: string) => [...value.matchAll(/\{\$?(\w+)\}/g)].map((m) => m[1]).sort();
    for (const row of [...SERVER_TEXT, ...NOTIFICATION_TEXT]) {
      for (const value of row.slice(1)) expect(names(value)).toEqual(names(row[0]));
    }
  });

  it("translates nested values and leaves unknown or Korean-locale text alone", () => {
    expect(translateServerText("en", "요청이 너무 많습니다. 2분 5초 후에 다시 시도해주세요.")).toBe(
      "Too many requests. Please try again in 2 min 5 sec.",
    );
    expect(translateServerText("en", "분실 날짜 없이 시간만 입력할 수 없습니다.")).toBe("Lost: you cannot enter a time without a date.");
    expect(translateServerText("en", "모르는 문장입니다.")).toBe("모르는 문장입니다.");
    expect(translateServerText("ko", "로그인이 필요합니다.")).toBe("로그인이 필요합니다.");
  });

  it("translates every notification type label", () => {
    for (const label of Object.values(NOTIFICATION_TYPE_LABELS)) {
      for (const locale of foreign) expect(translateNotificationText(locale, label)).not.toBe(label);
    }
  });

  it("translates a stored notification without touching what people wrote", () => {
    expect(
      translateNotification("en", {
        type: "keyword_alert_match",
        relatedType: "keyword_alert_match",
        title: "키워드 알림",
        content: "'지갑' 키워드 알림과 일치하는 새 글이 등록되었습니다: 카드",
      }),
    ).toEqual({ title: "Keyword alert", content: "A new post matches your keyword alert '지갑': 카드" });
    expect(translateNotificationText("en", "누군가님이 회원님의 댓글에 답글을 남겼습니다.")).toBe("Someone replied to your comment.");
    expect(translateNotificationText("en", "기타님이 메시지를 보냈습니다.")).toBe("기타 sent you a message.");
    expect(
      translateNotification("en", { type: "post_managed", relatedType: "post_status_change", title: "등록하신 물품의 처리 상태가 변경되었습니다.", content: "학생지원팀: 접수 확인" }).content,
    ).toBe("학생지원팀: Receipt confirmed");
    const announcement = { type: "announcement", relatedType: "announcement", title: "공지사항", content: "새 메시지" };
    expect(translateNotification("en", announcement)).toEqual({ title: "공지사항", content: "새 메시지" });
  });

  it("reads the locale of a request like server components do", () => {
    expect(requestLocale(new Headers({ cookie: "a=1; locale=ja", "accept-language": "en" }))).toBe("ja");
    expect(requestLocale(new Headers({ "accept-language": "fr-FR,fr;q=0.9" }))).toBe("fr");
    expect(requestLocale(undefined)).toBe("ko");
  });
});
