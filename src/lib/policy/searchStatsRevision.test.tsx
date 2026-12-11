import { execSync } from "node:child_process";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ACCEPTED_PRIVACY_VERSIONS, CURRENT_PRIVACY_VERSION } from "@/lib/auth/terms";
import { MIN_TERM_COUNT } from "@/lib/metrics/searchTerm";
import archive from "@/lib/policy/archives/23498c4.json";
import { LATEST_PRIVACY_POLICY_REVISION, PRIVACY_POLICY_REVISIONS } from "@/lib/policy/privacyPolicy";
import { POLICY_REVISION_NOTICE } from "@/lib/policy/revisionNotice";
import { SEARCH_TERM_RETENTION_DAYS } from "@/lib/retention/policy";
import PrivacyPolicyPage from "@/app/(policy)/policy/privacy/page";
import PrivacyPolicyHistoryPage from "@/app/(policy)/policy/privacy/history/page";
import ArchivedPage from "@/app/(policy)/policy/privacy/history/23498c4/page";

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const blob = (commit: string, path: string) => execSync(`git rev-parse ${commit}:"${path}"`, { encoding: "utf8" }).trim();

describe("검색어 통계 개정 (개인정보처리방침)", () => {
  it("is a notice-only revision: no consent version moves", () => {
    expect(LATEST_PRIVACY_POLICY_REVISION.consent).toBe("notice");
    expect(LATEST_PRIVACY_POLICY_REVISION.summary).toContain("검색어 통계");
    expect(CURRENT_PRIVACY_VERSION).toBe("2026-10-16");
    expect(ACCEPTED_PRIVACY_VERSIONS).toContain(CURRENT_PRIVACY_VERSION);
    // the per-member notification of the 감사 후기 revision keeps its own date
    expect(POLICY_REVISION_NOTICE.effectiveDate).toBe("2026-11-05");
  });

  it("states what is kept, what is never kept, how long, and the display threshold, from the code's own values", () => {
    const s5 = text(renderToStaticMarkup(PrivacyPolicyPage()));
    expect(s5).toContain("검색어 통계: 검색 개선과 찾는 물건의 수요 파악을 위해");
    expect(s5).toContain("검색한 사람·계정·IP·기기와 연결해 저장하지 않으며");
    expect(s5).toContain("다섯 자리 이상 숫자(학번·전화번호 등)·이메일·웹 주소가 들어 있거나 긴 문장인 검색어는 저장하지 않습니다");
    expect(s5).toContain(`검색어별 합계는 ${SEARCH_TERM_RETENTION_DAYS}일간 보관 후 삭제하며`);
    expect(s5).toContain(`${MIN_TERM_COUNT}회 이상 검색된 검색어만 표시합니다`);
    expect(s5).toContain("화면 간 이동(바로 앞 화면 종류)");
    // 2항 no longer says typed search text is never kept: it points to 5항
    expect(s5).not.toContain("검색에 입력한 문장·사진은 결과를 만드는 데만 사용하고 저장하지 않습니다");
    expect(s5).toContain("검색에 입력한 사진은 결과를 만드는 데만 사용하고 저장하지 않습니다");
    expect(s5).toContain("5항의 검색어 통계(검색한 사람과 연결하지 않는 검색어별 횟수");
  });

  it("keeps the 2026-11-05 text as a sourced archive without the new items, linked from the history page", () => {
    expect(archive.sourceBlob).toBe(blob(archive.sourceCommit, archive.sourcePath));
    expect(archive.effectiveDate).toBe("2026-11-05");
    expect(PRIVACY_POLICY_REVISIONS[1].date).toBe(archive.effectiveDate);
    const html = renderToStaticMarkup(ArchivedPage());
    expect(html).toContain(archive.sectionsHtml);
    expect([...archive.sectionsHtml.matchAll(/<section\b/g)]).toHaveLength(7);
    expect(archive.sectionsHtml).toContain("감사 후기");
    expect(archive.sectionsHtml).not.toContain("검색어 통계");
    expect(archive.sectionsHtml).not.toContain("화면 간 이동");
    expect(renderToStaticMarkup(PrivacyPolicyHistoryPage())).toContain('href="/policy/privacy/history/23498c4"');
  });
});
