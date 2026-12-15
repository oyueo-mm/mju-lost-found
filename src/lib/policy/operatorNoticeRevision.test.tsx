import { execSync } from "node:child_process";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ACCEPTED_PRIVACY_VERSIONS, CURRENT_PRIVACY_VERSION, CURRENT_TERMS_VERSION } from "@/lib/auth/terms";
import termsArchive from "@/lib/policy/archives/terms-23498c4.json";
import privacyArchive from "@/lib/policy/archives/23498c4.json";
import { SUPPORT_EMAIL } from "@/lib/contact";
import { PRIVACY_POLICY_REVISIONS } from "@/lib/policy/privacyPolicy";
import { TERMS_REVISIONS } from "@/lib/policy/termsRevisions";
import TermsPage from "@/app/(policy)/policy/terms/page";
import PrivacyPage from "@/app/(policy)/policy/privacy/page";
import TermsHistory from "@/app/(policy)/policy/terms/history/page";
import ArchivedTermsPage from "@/app/(policy)/policy/terms/history/23498c4/page";

const blob = (commit: string, path: string) => execSync(`git rev-parse ${commit}:"${path}"`, { encoding: "utf8" }).trim();
const NEUTRAL = "명지대학교 분실물 센터 운영팀이 운영하는 교내 분실물·습득물 통합 조회·등록·관리 서비스";
const OLD_WORDING = /비공식|공식 부서|공식 서비스|공식적으로/;

describe("운영 주체 안내 개정 (이용약관 9조·개인정보처리방침 7항)", () => {
  it("is a notice-only revision: no consent version moves", () => {
    expect(TERMS_REVISIONS[0].consent).toBe("notice");
    expect(PRIVACY_POLICY_REVISIONS[0].consent).toBe("notice");
    expect(TERMS_REVISIONS[0].summary).toContain("이용자의 권리·의무 변경 없음");
    expect(CURRENT_TERMS_VERSION).toBe("2026-10-04");
    expect(CURRENT_PRIVACY_VERSION).toBe("2026-10-16");
    expect(ACCEPTED_PRIVACY_VERSIONS).toContain(CURRENT_PRIVACY_VERSION);
  });

  it("both current documents name the operating team and role, and no longer stress unofficial status", () => {
    const terms = renderToStaticMarkup(TermsPage());
    const privacy = renderToStaticMarkup(PrivacyPage());
    expect(terms).toContain(NEUTRAL);
    expect(privacy).toContain(NEUTRAL);
    expect(terms).not.toMatch(OLD_WORDING);
    expect(privacy).not.toMatch(OLD_WORDING);
    expect(privacy).toContain("개인정보처리자는 명지대학교 분실물 센터 운영팀이며, 이 서비스가 명지대학교의 운영이나 보증을 의미하지는 않습니다");
    expect(PRIVACY_POLICY_REVISIONS[0].summary).not.toMatch(/[가-힣]를명지|안내를명지/);
    // the no-endorsement scope is kept, in neutral words
    expect(terms).toContain("이 서비스가 명지대학교의 운영이나 보증을 의미하지는 않습니다");
    // the service-change clause and the privacy contact are untouched
    expect(terms).toContain("서비스 운영상 또는 기술상 필요한 경우 기능이 변경되거나 서비스 제공이 일시적 또는 지속적으로 중단될 수 있습니다");
    expect(privacy).toContain(SUPPORT_EMAIL);
  });

  it("keeps the earlier terms text unchanged as a sourced archive, linked from the history page", () => {
    expect(termsArchive.sourceBlob).toBe(blob(termsArchive.sourceCommit, termsArchive.sourcePath));
    expect(termsArchive.effectiveDate).toBe("2026-11-05");
    expect(TERMS_REVISIONS[1].date).toBe(termsArchive.effectiveDate);
    expect(renderToStaticMarkup(ArchivedTermsPage())).toContain(termsArchive.sectionsHtml);
    expect([...termsArchive.sectionsHtml.matchAll(/<section\b/g)]).toHaveLength(10);
    // the preserved text keeps its original wording
    expect(termsArchive.sectionsHtml).toContain("비공식 프로젝트");
    expect(renderToStaticMarkup(TermsHistory())).toContain('href="/policy/terms/history/23498c4"');
  });

  it("leaves the earlier privacy archive unchanged", () => {
    expect(privacyArchive.sourceBlob).toBe(blob(privacyArchive.sourceCommit, privacyArchive.sourcePath));
    expect(privacyArchive.sectionsHtml).toContain("학교 공식 부서가 아닙니다");
  });
});
