import { execSync } from "node:child_process";
import { unlinkSync, writeFileSync } from "node:fs";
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
import stage3Archive from "@/lib/policy/archives/c8fc5cb.json";
import PrivacyHistory from "@/app/(policy)/policy/privacy/history/page";
import ArchivedStage3Page from "@/app/(policy)/policy/privacy/history/c8fc5cb/page";

const blob = (commit: string, path: string) => execSync(`git rev-parse ${commit}:"${path}"`, { encoding: "utf8" }).trim();
const NEUTRAL = "명지대학교 분실물 센터 운영팀이 운영하는 교내 분실물·습득물 통합 조회·등록·관리 서비스";
const OLD_WORDING = /비공식|공식 부서|공식 서비스|공식적으로/;

// The 2026-12-15 운영 주체 안내 revision and the 2026-12-11 검색어 통계 one before
// it (later revisions sit above them).
const OPERATOR_REVISION = PRIVACY_POLICY_REVISIONS.find((r) => r.summary.startsWith("7항의 서비스 운영 주체"))!; // same Production day as its neighbours, so found by text
const STAGE3_REVISION = PRIVACY_POLICY_REVISIONS[PRIVACY_POLICY_REVISIONS.indexOf(OPERATOR_REVISION) + 1];

describe("운영 주체 안내 개정 (이용약관 9조·개인정보처리방침 7항)", () => {
  it("is a notice-only revision itself (the consent version moves only with the later 2026-12-23 backup revision)", () => {
    expect(TERMS_REVISIONS[0].consent).toBe("notice");
    expect(OPERATOR_REVISION.consent).toBe("notice");
    expect(OPERATOR_REVISION.summary).toContain("운영 주체 안내");
    expect(TERMS_REVISIONS[0].summary).toContain("이용자의 권리·의무 변경 없음");
    expect(CURRENT_TERMS_VERSION).toBe("2026-10-04");
    expect(PRIVACY_POLICY_REVISIONS.indexOf(OPERATOR_REVISION)).toBeGreaterThan(0); // a later revision sits above it
    expect(PRIVACY_POLICY_REVISIONS.find((r) => r.consent === "reconsent")?.date).toBe("2026-12-23"); // notice-only ones may sit above it
    expect(CURRENT_PRIVACY_VERSION).toBe("2026-12-23");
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
    expect(OPERATOR_REVISION.summary).not.toMatch(/[가-힣]를명지|안내를명지/);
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

  it("keeps the 단계 3 (검색어 통계) privacy text as a sourced archive, dated like its revision entry, linked from the history page", () => {
    expect(stage3Archive.sourceBlob).toBe(blob(stage3Archive.sourceCommit, stage3Archive.sourcePath));
    // the release branch's page file (38b53e8) has this same blob
    expect(stage3Archive.sourceBlob).toBe("c5b35ee197acb109033d3d6d24346aa62636caf9");
    expect(STAGE3_REVISION.summary).toContain("검색어 통계");
    expect(stage3Archive.effectiveDate).toBe(STAGE3_REVISION.date);
    expect(renderToStaticMarkup(ArchivedStage3Page())).toContain(stage3Archive.sectionsHtml);
    expect([...stage3Archive.sectionsHtml.matchAll(/<section\b/g)]).toHaveLength(7);
    expect(stage3Archive.sectionsHtml).toContain("검색어 통계");
    expect(stage3Archive.sectionsHtml).toContain("학교 공식 부서가 아닙니다");
    expect(renderToStaticMarkup(PrivacyHistory())).toContain('href="/policy/privacy/history/c8fc5cb"');
  });

  it("matches the archive to its Git source: re-rendering that commit's page reproduces the stored HTML exactly", async () => {
    const tmp = "src/app/(policy)/policy/privacy/zzArchiveCheck.tsx";
    const source = execSync(`git show ${stage3Archive.sourceCommit}:"${stage3Archive.sourcePath}"`, { encoding: "utf8", maxBuffer: 16 << 20 });
    writeFileSync(tmp, source);
    try {
      // the file exists only while this test runs
      // @ts-expect-error -- temporary module written above
      const mod = await import("@/app/(policy)/policy/privacy/zzArchiveCheck");
      const html = renderToStaticMarkup(mod.default());
      const open = '<div class="flex flex-col gap-5 rounded-card border border-border bg-card p-5 text-sm leading-relaxed text-foreground">';
      const from = html.indexOf(open) + open.length;
      const to = html.indexOf("</section></div>", from) + "</section>".length;
      expect(from).toBeGreaterThan(open.length - 1);
      expect(html.slice(from, to)).toBe(stage3Archive.sectionsHtml);
    } finally {
      unlinkSync(tmp);
    }
    // the only e-mail addresses in the archive are the three published in the policy: the commit harness allows exactly
    // these, in this file only (scripts/cloud/managed/mju-run.mjs ARCHIVE_EMAIL_EXEMPT)
    const emails = stage3Archive.sectionsHtml.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
    expect(new Set(emails)).toEqual(new Set([SUPPORT_EMAIL, ["privacy", "supabase.io"].join("@"), ["privacy", "vercel.com"].join("@")]));
  });

  it("leaves the earlier privacy archive unchanged", () => {
    expect(privacyArchive.sourceBlob).toBe(blob(privacyArchive.sourceCommit, privacyArchive.sourcePath));
    expect(privacyArchive.sectionsHtml).toContain("학교 공식 부서가 아닙니다");
  });
});
