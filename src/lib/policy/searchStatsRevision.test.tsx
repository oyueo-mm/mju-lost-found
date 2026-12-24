import { execSync } from "node:child_process";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ACCEPTED_PRIVACY_VERSIONS, CURRENT_PRIVACY_VERSION } from "@/lib/auth/terms";
import { MAX_TERM_WORDS, MIN_TERM_COUNT, searchTermOf } from "@/lib/metrics/searchTerm";
import archive from "@/lib/policy/archives/23498c4.json";
import { PRIVACY_POLICY_REVISIONS } from "@/lib/policy/privacyPolicy";
import { POLICY_REVISION_NOTICE } from "@/lib/policy/revisionNotice";
import { SEARCH_TERM_RETENTION_DAYS } from "@/lib/retention/policy";
import PrivacyPolicyPage from "@/app/(policy)/policy/privacy/page";
import PrivacyPolicyHistoryPage from "@/app/(policy)/policy/privacy/history/page";
import ArchivedPage from "@/app/(policy)/policy/privacy/history/23498c4/page";

// The 2026-12-11 revision; later revisions (운영 주체 안내, 단계 5) sit above it.
const SEARCH_STATS_REVISION = PRIVACY_POLICY_REVISIONS.find((r) => r.summary.startsWith("5항에 검색어 통계"))!; // same Production day as its neighbours, so found by text
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const blob = (commit: string, path: string) => execSync(`git rev-parse ${commit}:"${path}"`, { encoding: "utf8" }).trim();

describe("검색어 통계 개정 (개인정보처리방침)", () => {
  it("is a notice-only revision itself (the consent version moves only with the later 2026-12-23 backup revision)", () => {
    expect(PRIVACY_POLICY_REVISIONS.find((r) => r.consent === "reconsent")?.date).toBe("2026-12-23"); // notice-only ones may sit above it
    expect(SEARCH_STATS_REVISION.consent).toBe("notice");
    expect(SEARCH_STATS_REVISION.summary).toContain("검색어 통계");
    expect(CURRENT_PRIVACY_VERSION).toBe("2026-12-23");
    expect(ACCEPTED_PRIVACY_VERSIONS).toContain(CURRENT_PRIVACY_VERSION);
    // the per-member notification of the 감사 후기 revision keeps its own date
    expect(POLICY_REVISION_NOTICE.effectiveDate).toBe("2026-11-05");
  });

  it("states what is kept, what is never kept, how long, and the display threshold, from the code's own values", () => {
    const s5 = text(renderToStaticMarkup(PrivacyPolicyPage()));
    expect(s5).toContain("검색어 통계: 검색 개선과 찾는 물건의 수요 파악을 위해, 검색 글에서 미리 정한 물품명·브랜드·모델·색상 등의 낱말만 골라");
    expect(s5).toContain("그 밖의 내용(이름·학번·전화번호·이메일·문장 등)은 저장하기 전에 버리고, 정한 낱말이 없는 검색은 글 없이 검색 횟수와 결과 유무만 셉니다");
    expect(s5).toContain("숫자는 브랜드·모델명과 함께 쓴 세 자리 이하 모델 번호 하나만 남기며, 검색 글에 숫자가 다섯 개 이상이면 숫자를 남기지 않습니다");
    expect(s5).toContain("검색한 사람·계정·IP·기기와 연결해 저장하지 않습니다");
    expect(s5).toContain(`낱말별 합계는 ${SEARCH_TERM_RETENTION_DAYS}일간 보관 후 삭제하며`);
    expect(s5).toContain(`${MIN_TERM_COUNT}회 이상 검색된 낱말만 표시합니다`);
    expect(s5).toContain("화면 간 이동(바로 앞 화면 종류)");
    // 2항 no longer says typed search text is only used for results: it
    // says the text is not kept and points to 5항
    expect(s5).not.toContain("검색에 입력한 문장·사진은 결과를 만드는 데만 사용하고 저장하지 않습니다");
    expect(s5).toContain("검색에 입력한 사진은 결과를 만드는 데만 사용하고 저장하지 않습니다");
    expect(s5).toContain("검색 글 자체는 저장하지 않으며 5항의 검색어 통계(미리 정한 물품명·브랜드·모델·색상 등의 낱말만");
  });

  it("matches the policy text to the code: numbers, words kept", () => {
    expect(MAX_TERM_WORDS).toBe(4);
    expect(searchTermOf("아이폰 123 프로")?.term).toBe("아이폰 123 프로"); // three digits with a model
    expect(searchTermOf("아이폰 1234")?.term).toBe("아이폰"); // never four
    expect(searchTermOf("아이폰 15 606")?.term).toBe("아이폰"); // five digits in the search: none
    expect(searchTermOf("홍길동 학생증")?.term).toBe("학생증");
  });

  it("records the 2항 change in the revision summary and history", () => {
    expect(SEARCH_STATS_REVISION.summary).toContain("2항의 검색 글 안내");
    expect(SEARCH_STATS_REVISION.history?.before).toContain("2항: 검색에 입력한 문장·사진은 결과를 만드는 데만 사용하고 저장하지 않음");
    expect(SEARCH_STATS_REVISION.history?.after).toContain("2항:");
  });

  it("keeps the 2026-11-05 text as a sourced archive without the new items, linked from the history page", () => {
    expect(archive.sourceBlob).toBe(blob(archive.sourceCommit, archive.sourcePath));
    expect(archive.effectiveDate).toBe("2026-11-05");
    // the 검색어 통계 revision came right after the archived 2026-11-05 text
    expect(PRIVACY_POLICY_REVISIONS[PRIVACY_POLICY_REVISIONS.indexOf(SEARCH_STATS_REVISION) + 1].date).toBe(archive.effectiveDate);
    const html = renderToStaticMarkup(ArchivedPage());
    expect(html).toContain(archive.sectionsHtml);
    expect([...archive.sectionsHtml.matchAll(/<section\b/g)]).toHaveLength(7);
    expect(archive.sectionsHtml).toContain("감사 후기");
    expect(archive.sectionsHtml).not.toContain("검색어 통계");
    expect(archive.sectionsHtml).not.toContain("화면 간 이동");
    expect(renderToStaticMarkup(PrivacyPolicyHistoryPage())).toContain('href="/policy/privacy/history/23498c4"');
  });
});
