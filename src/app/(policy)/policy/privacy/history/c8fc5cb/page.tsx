import Link from "next/link";

import archive from "@/lib/policy/archives/c8fc5cb.json";

// The policy as released with 검색어 통계 (단계 3), in force until the 7항 운영 주체
// 안내 revision: its seven sections rendered from the Git source of that
// version (c8fc5cb; the page file is byte-identical to the release branch's
// 38b53e8). The 시행일 follows that release's revision entry.
export default function ArchivedPrivacyPolicyStage3Page() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div className="space-y-2 text-sm leading-relaxed">
        <Link href="/policy/privacy/history" className="font-medium text-primary hover:opacity-80">이전 개인정보처리방침 및 변경 내역</Link>
        <h1 className="text-xl font-semibold text-foreground">{archive.effectiveDate} 시행 개인정보처리방침</h1>
        <p className="text-muted-foreground">
          {archive.effectiveDate}부터 7항 운영 주체 안내 개정 전까지 적용된 내용의 보관본입니다(개발 기록 {archive.sourceCommit.slice(0, 7)}). 현재 적용되는 내용은{" "}
          <Link href="/policy/privacy" className="font-medium text-primary hover:opacity-80">현재 개인정보처리방침</Link>에서 확인해주세요.
        </p>
      </div>
      {/* Git 원문에서 생성해 저장한 고정 HTML입니다. 이용자 입력이나 외부 HTML을 받지 않습니다. */}
      <div className="flex flex-col gap-5 rounded-card border border-border bg-card p-5 text-sm leading-relaxed text-foreground" dangerouslySetInnerHTML={{ __html: archive.sectionsHtml }} />
    </div>
  );
}
