import { createHash } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ACCEPTED_PRIVACY_VERSIONS, CURRENT_PRIVACY_VERSION } from "@/lib/auth/terms";
import { ACTIVITY_RETENTION_DAYS } from "@/lib/retention/policy";
import PrivacyPolicyPage from "@/app/(policy)/policy/privacy/page";
import {
  ACTIVITY_RECORD_ITEM,
  ACTIVITY_RECORD_RETENTION,
  BACKUP_CHANGE_NOTICE,
  BACKUP_NOTICE,
  COLLECTED_ITEMS,
  STATISTICS_PURPOSE,
} from "./consentText";

// The consent screen's text belongs to one consent version: a record of
// version V means its member saw V's text. Changing the text therefore
// needs a new CURRENT_PRIVACY_VERSION (auth/terms.ts) -- keep the earlier
// one in ACCEPTED_PRIVACY_VERSIONS unless everyone must consent again --
// and its fingerprint here.
// 2026-10-16 (124b88fcedc572eb, the first three parts) is the Production text;
// 2026-12-23 adds the backup notice and what changed.
const SCREEN_FINGERPRINTS: Record<string, string> = {
  "2026-12-23": "512d2aa013724944",
};

const fingerprint = () =>
  createHash("sha256")
    .update(JSON.stringify([COLLECTED_ITEMS, STATISTICS_PURPOSE, ACTIVITY_RECORD_RETENTION, BACKUP_NOTICE, BACKUP_CHANGE_NOTICE]))
    .digest("hex")
    .slice(0, 16);

describe("동의 화면 문구와 동의 버전", () => {
  it("asks every member again for 2026-12-23 (earlier versions are not accepted)", () => {
    expect(CURRENT_PRIVACY_VERSION).toBe("2026-12-23");
    expect([...ACCEPTED_PRIVACY_VERSIONS]).toEqual(["2026-12-23"]);
  });

  it("states the backup purpose, retention and destruction as the policy does", () => {
    const policy = renderToStaticMarkup(PrivacyPolicyPage()).replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    for (const phrase of ["매일 암호화", "최근 7일분, 주별 최근 4개, 월별 최근 3개", "최장 약 3개월", "늦어도 6개월", "복구와 복원 가능 여부 확인"]) {
      expect(policy).toContain(phrase);
    }
    expect(BACKUP_NOTICE.purpose).toContain("매일 암호화해 백업");
    expect(BACKUP_NOTICE.purpose).toContain("복구와 복원 가능 여부 확인");
    expect(BACKUP_NOTICE.retention).toContain("최근 7일분, 주별 최근 4개, 월별 최근 3개");
    expect(BACKUP_NOTICE.retention).toContain("최장 약 3개월");
    expect(BACKUP_NOTICE.retention).toContain("늦어도 6개월 안에는 삭제합니다");
    expect(BACKUP_NOTICE.retention).toContain("늦어도 6개월 안에 삭제합니다");
    expect(BACKUP_CHANGE_NOTICE.after).toContain("개인정보처리방침의 변경 내역");
    expect(BACKUP_CHANGE_NOTICE.after).not.toContain("이용 목적은 달라지지 않았고");
    expect(BACKUP_NOTICE.destruction).toContain("백업에 남을 수 있습니다");
    expect(BACKUP_NOTICE.destruction).toContain("확인할 수 없으면 복구 시점을 공지해 다시 요청을 받습니다");
    expect(policy).toContain("확인할 수 없으면 복구 시점을 공지해 다시 요청을 받습니다");
    expect(BACKUP_CHANGE_NOTICE.before).toContain("주별 최근 4개");
  });

  it("is the text of the current consent version (changed text -> new version)", () => {
    expect(SCREEN_FINGERPRINTS[CURRENT_PRIVACY_VERSION], "consent screen text changed: bump CURRENT_PRIVACY_VERSION and record the new fingerprint").toBe(fingerprint());
    expect(ACCEPTED_PRIVACY_VERSIONS).toContain(CURRENT_PRIVACY_VERSION);
  });

  it("states the 이용 통계 purpose, the record and its keeping / deletion, as the policy does", () => {
    expect(STATISTICS_PURPOSE).toContain("서비스 이용 통계");
    expect(COLLECTED_ITEMS).toContain(ACTIVITY_RECORD_ITEM);
    expect(ACTIVITY_RECORD_RETENTION).toContain(`${ACTIVITY_RETENTION_DAYS}일 동안 보관`);
    expect(ACTIVITY_RECORD_RETENTION).toContain("회원탈퇴 시에는 즉시 삭제");
    const policy = renderToStaticMarkup(PrivacyPolicyPage()).replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(policy).toContain(`이용한 날로부터 ${ACTIVITY_RETENTION_DAYS}일간 보관합니다`);
    expect(policy).toContain("보관기간이 지난 정보는 매일 자동 정리");
    expect(policy).toMatch(/회원탈퇴 시[^。]*이용 일자 기록[^。]*즉시 삭제합니다/);
    // every item the screen lists is one the policy names too
    for (const label of ["Google 계정", "이메일", "닉네임", "이름·소속", "게시글", "댓글", "채팅 메시지", "이용 일자 기록"]) {
      expect(policy).toContain(label);
    }
  });
});
