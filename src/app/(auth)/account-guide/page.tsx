import { LinkButton } from "@/components/ui/Button";
import { getTranslator } from "@/lib/i18n/server";

// Phase 14: linked from /login ("명지대 계정이 없으신가요?"). A plain
// route, not a modal -- this project has no modal/dialog pattern anywhere
// (checked before writing this), and every other distinct concern here
// (login, onboarding, suspended) is already its own page under the (auth)
// route group, which has no shared layout (no Header) -- same bare,
// centered treatment as those.
//
// The steps (accountGuide.* in the dictionaries) are transcribed from
// Myongji University's own official notice (전산정보원, "명지대학교
// 이메일(Gmail) 및 MS Office 프로그램 사용 안내"), not guessed -- see the
// "자세히 보기" link at the bottom for the source. Only what that notice
// actually states is included; nothing here is invented. If the university
// changes this procedure, this page will drift out of date the same way any
// static copy of an external process would -- that link exists specifically
// so a reader can always cross-check the current official version. Menu
// names on the university's own Korean sites stay Korean in every language,
// with a translation beside them.
const EXTERNAL_LINK_CLASS = "font-medium text-primary hover:opacity-80";

function ExternalLink({ href, newWindow, children }: { href: string; newWindow: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={EXTERNAL_LINK_CLASS}>
      {children} <span aria-hidden="true">↗</span>
      <span className="sr-only">{newWindow}</span>
    </a>
  );
}

function Step({ number, children }: { number: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary-muted text-xs font-semibold text-primary">
        {number}
      </span>
      <span>{children}</span>
    </li>
  );
}

export default async function AccountGuidePage() {
  const t = await getTranslator();
  const newWindow = t("common.openInNewWindow");
  return (
    <div className="flex min-h-full flex-1 flex-col items-center justify-center px-6 py-12">
      <div className="flex w-full max-w-md flex-col gap-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <h1 className="text-xl font-semibold text-foreground">{t("accountGuide.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("accountGuide.subtitle")}</p>
        </div>

        <div className="flex flex-col gap-3 rounded-card border border-border bg-card p-5">
          <h2 className="text-sm font-semibold text-foreground">{t("accountGuide.howTo")}</h2>
          <ol className="flex flex-col gap-3 text-sm text-muted-foreground">
            <Step number={1}>
              <ExternalLink href="https://msi.mju.ac.kr" newWindow={newWindow}>{t("accountGuide.step1.link")}</ExternalLink>
              {t("accountGuide.step1.after")}
            </Step>
            <Step number={2}>
              {t("accountGuide.step2.before")}{" "}
              <ExternalLink href="https://portal.mju.ac.kr" newWindow={newWindow}>{t("accountGuide.step2.link")}</ExternalLink>
              {t("accountGuide.step2.after")}
            </Step>
            <Step number={3}>{t("accountGuide.step3")}</Step>
            <Step number={4}>{t("accountGuide.step4", { service: t("brand.name"), button: t("auth.login.google") })}</Step>
          </ol>
          <p className="text-xs text-muted-foreground">
            {t("accountGuide.password.before")}{" "}
            <ExternalLink href="https://mcloud.mju.ac.kr" newWindow={newWindow}>{t("accountGuide.password.link")}</ExternalLink>
            {t("accountGuide.password.after")}
          </p>
        </div>

        <p className="text-xs text-muted-foreground">
          {t("accountGuide.source.before")}{" "}
          <ExternalLink href="https://record.mju.ac.kr/bbs/mjukr/522/190907/artclView.do" newWindow={newWindow}>
            {t("accountGuide.source.link")}
          </ExternalLink>
          {t("accountGuide.source.after")}
        </p>

        <div className="flex flex-col items-center gap-3 border-t border-border pt-6">
          <ExternalLink href="https://www.mju.ac.kr" newWindow={newWindow}>{t("accountGuide.homepage")}</ExternalLink>
          <LinkButton href="/login" variant="secondary" size="sm">
            {t("accountGuide.backToLogin")}
          </LinkButton>
        </div>
      </div>
    </div>
  );
}
