import { createHash } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ACCEPTED_PRIVACY_VERSIONS, CURRENT_PRIVACY_VERSION } from "@/lib/auth/terms";
import { ACTIVITY_RETENTION_DAYS } from "@/lib/retention/policy";
import PrivacyPolicyPage from "@/app/(policy)/policy/privacy/page";
import {
  ACTIVITY_RECORD_ITEM,
  ACTIVITY_RECORD_RETENTION,
  BACKUP_NOTICE,
  BACKUP_SUMMARY,
  COLLECTED_ITEMS,
  RECONSENT_NOTICE,
  STATISTICS_PURPOSE,
} from "./consentText";

// The consent screen's text belongs to one consent version: a record of
// version V means its member saw V's text. Changing the text therefore
// needs a new CURRENT_PRIVACY_VERSION (auth/terms.ts) -- keep the earlier
// one in ACCEPTED_PRIVACY_VERSIONS unless everyone must consent again --
// and its fingerprint here.
// 2026-10-16 (124b88fcedc572eb, the first three parts) is the Production text;
// 2026-12-23 adds the backup notice and what changed. Its text was shortened
// (BACKUP_SUMMARY, RECONSENT_NOTICE; same facts) before that version ever
// reached Production (Production was on 2026-10-16), so no member's record
// points at the earlier 512d2aa013724944 text and the version is kept.
const SCREEN_FINGERPRINTS: Record<string, string> = {
  "2026-12-23": "e481b454cbd8e9e8",
};

const fingerprint = () =>
  createHash("sha256")
    .update(JSON.stringify([COLLECTED_ITEMS, STATISTICS_PURPOSE, ACTIVITY_RECORD_RETENTION, BACKUP_NOTICE, BACKUP_SUMMARY, RECONSENT_NOTICE]))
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
    expect(RECONSENT_NOTICE.unchanged).toContain("개인정보처리방침의 변경 내역");
    expect(RECONSENT_NOTICE.unchanged).toContain("필수 동의 항목과 목적은 그대로");
    // the policy's 1항 gained optional items the same day: never "all items unchanged"
    for (const text of [RECONSENT_NOTICE.lead, RECONSENT_NOTICE.unchanged, ...RECONSENT_NOTICE.rows.map((r) => r.text)]) {
      expect(text).not.toMatch(/수집 항목(은|이)? (그대로|변경 없|달라지지)/);
      expect(text).not.toContain("이용 목적은 달라지지 않았고");
    }
    expect(BACKUP_NOTICE.destruction).toContain("백업에 남을 수 있습니다");
    expect(BACKUP_NOTICE.destruction).toContain("확인할 수 없으면 복구 시점을 공지해 다시 요청을 받습니다");
    expect(policy).toContain("확인할 수 없으면 복구 시점을 공지해 다시 요청을 받습니다");
  });

  it("summarises the change with the policy's own facts (short notice and 'what changed')", () => {
    const policy = renderToStaticMarkup(PrivacyPolicyPage()).replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    const row = (label: string) => RECONSENT_NOTICE.rows.find((r) => r.label === label)?.text ?? "";
    expect(row("이전 안내")).toContain("주별 최근 4개");
    expect(row("실제 기준")).toContain("최근 7일분·주별 4개·월별 3개");
    expect(row("실제 기준")).toContain("최장 약 3개월");
    expect(row("실제 기준")).toContain("늦어도 6개월");
    expect(row("실제 기준")).toMatch(/수동 백업.*복원 검증 실패본.*예전 주별 사본/);
    expect(row("바뀐 이유")).toContain("2026년 11월 중순");
    expect(row("목적")).toContain("복구와 복원 가능 여부 확인");
    expect(row("파기")).toContain("복원 검증이 성공하면 오래된 사본");
    expect(row("파기")).toContain("보관기간이 지난 정보를 다시 삭제");
    expect(row("탈퇴 정보")).toContain("백업에 남을 수 있음");
    expect(row("탈퇴 정보")).toContain("확인할 수 없으면 복구 시점을 공지해 다시 요청을 받음");
    expect(BACKUP_SUMMARY).toContain("매일 암호화");
    expect(BACKUP_SUMMARY).toContain("최장 약 3개월");
    expect(BACKUP_SUMMARY).toContain("늦어도 6개월");
    expect(BACKUP_SUMMARY).toContain("백업에 남을 수 있습니다");
    // each fact is one the policy states (3항)
    for (const phrase of ["최근 7일분, 주별 최근 4개, 월별 최근 3개", "최장 약 3개월", "늦어도 6개월", "복원 검증에 실패한", "예전 방식의 주별 백업", "새 백업의 복원 검증이 성공하면 오래된 사본을 삭제", "보관기간이 지난 정보를 정리 작업으로 다시 삭제", "사본 삭제 때까지 남을 수"]) {
      expect(policy).toContain(phrase);
    }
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
