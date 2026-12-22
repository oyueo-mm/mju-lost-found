import { redirect } from "next/navigation";
import Link from "next/link";

import { hasRequiredConsents, requireUser, sanitizeCallbackUrl } from "@/lib/auth/session";
import { CURRENT_TERMS_VERSION, isAcceptedPrivacyVersion } from "@/lib/auth/terms";
import { signOut } from "@/lib/auth/auth";
import { LogoMark } from "@/components/layout/Logo";
import { ShieldIcon, ChevronRightIcon } from "@/components/icons";
import { PrivacyConsentButton } from "./PrivacyConsentButton";
import { hasCurrentIdentityConsent } from "@/lib/identity/service";
import { AccountExitOptions } from "@/components/account/AccountExitOptions";
import {
  ACTIVITY_RECORD_RETENTION,
  BACKUP_NOTICE,
  BACKUP_SUMMARY,
  COLLECTED_ITEMS,
  RECONSENT_NOTICE,
  STATISTICS_PURPOSE,
} from "./consentText";

// 개인정보 수집·이용 동의 화면. The items/purposes are the app's real schema and
// features (prisma/schema.prisma); retention is only what the code guarantees.
// A service-level notice, not legal advice. Google public-profile fields
// beyond "openid email" are never listed (auth.ts narrows the scope).
//
// Two layouts (2026-12-23 간결화), the same consent text either way:
//  - first-time member: a short summary of every item, the backup in two
//    sentences (BACKUP_SUMMARY), everything else one tap away;
//  - member asked again for the privacy consent: only what changed
//    (RECONSENT_NOTICE), with the full consent text one tap away.
// The terms consent (User.termsAcceptedAt/termsVersion) stays a separate
// checkbox, shown only while it is still needed -- a member who already
// agreed to the current terms is not shown it again. /policy/terms and
// /policy/community are only linked, never reproduced here.
//
// consentText.ts holds the consent screen text of CURRENT_PRIVACY_VERSION
// (auth/terms.ts) -- change it only together with that version.

export default async function PrivacyConsentPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string }>;
}) {
  const user = await requireUser(); // redirects to /login if not signed in
  const { callbackUrl: rawCallbackUrl } = await searchParams;
  const callbackUrl = sanitizeCallbackUrl(rawCallbackUrl) ?? null;

  // Each consent's "still needed" flag is independent: a consent on file for
  // an older (or no) version is asked again; 이름·소속 are part of the
  // 개인정보 동의, so an older 이름·소속 consent asks for the privacy box again.
  const needsPrivacy =
    user.privacyConsentAt === null ||
    !isAcceptedPrivacyVersion(user.privacyConsentVersion) ||
    !hasCurrentIdentityConsent(user);
  // Someone who agreed before is told what changed instead of the whole notice.
  const isReconsent = user.privacyConsentAt !== null || user.termsAcceptedAt !== null;
  const needsTerms = user.termsAcceptedAt === null || user.termsVersion !== CURRENT_TERMS_VERSION;

  // Already consented to everything currently required (e.g. re-visiting
  // this URL directly, or a race with a second tab) -- send them straight
  // on. Prevents any redirect loop with requireReadyUser/onboarding/login,
  // which only send a user here when hasRequiredConsents() is false.
  if (hasRequiredConsents(user)) {
    redirect(callbackUrl ?? "/");
  }

  const privacyReconsent = isReconsent && needsPrivacy;

  return (
    <div className="flex min-h-full flex-1 flex-col items-center justify-center px-5 py-10">
      {/* [data-fade-in]: the login card's own on-load fade (globals.css). */}
      <div data-fade-in className="flex w-full max-w-md flex-col items-center gap-5">
        <div className="flex flex-col items-center gap-2 text-center">
          <LogoMark size={40} />
          <p className="text-xs font-medium tracking-wide text-muted-foreground">명지대학교 분실물 센터</p>
          {privacyReconsent ? (
            <>
              <h1 className="mt-1 text-xl font-semibold text-foreground">개인정보 동의를 다시 받아요</h1>
              <p className="text-sm text-muted-foreground">{RECONSENT_NOTICE.lead}</p>
            </>
          ) : isReconsent ? (
            <>
              <h1 className="mt-1 text-xl font-semibold text-foreground">이용약관 동의를 다시 받아요</h1>
              <p className="text-sm text-muted-foreground">이용약관이 바뀌어 한 번 더 동의가 필요해요.</p>
            </>
          ) : (
            <>
              <h1 className="mt-1 text-xl font-semibold text-foreground">👋 시작하기 전에 잠깐 확인해주세요</h1>
              <p className="text-sm text-muted-foreground">서비스 이용에 필요한 정보를 간단히 안내해드릴게요.</p>
            </>
          )}
        </div>

        {/* Same base card as the rest of the app (PostCard.tsx: rounded-card
            border bg-card), one card for the whole privacy notice. */}
        {needsPrivacy && (
          <div className="flex w-full flex-col gap-3 rounded-card border border-border bg-card p-4 text-sm text-foreground sm:p-5">
            {privacyReconsent ? (
              <>
                <p className="flex items-center gap-1.5 font-semibold">
                  <ShieldIcon className="size-4.5 text-primary" />
                  달라진 점
                </p>
                <dl className="flex flex-col gap-2">
                  {RECONSENT_NOTICE.rows.map((row) => (
                    <div key={row.label} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
                      <dt className="shrink-0 font-medium sm:w-16">{row.label}</dt>
                      <dd className="text-muted-foreground">{row.text}</dd>
                    </div>
                  ))}
                </dl>
                <p className="border-t border-border pt-3 text-xs text-muted-foreground">{RECONSENT_NOTICE.unchanged}</p>
              </>
            ) : (
              <>
                <p className="flex items-center gap-1.5 font-semibold">
                  <ShieldIcon className="size-4.5 text-primary" />
                  필요한 정보
                </p>
                <p>Google 계정 · 이름·소속 · 닉네임 · 게시글 · 이미지 · 댓글 · 채팅</p>
                <p className="text-muted-foreground">
                  분실물을 등록하고 검색하고 연락하기 위해 사용됩니다. {STATISTICS_PURPOSE}
                </p>
                <p className="text-muted-foreground">{BACKUP_SUMMARY}</p>
              </>
            )}

            {/* Native <details>: the full text is one tap away, never behind
                a forced scroll; the checkbox works whether or not it is opened. */}
            <details className="group border-t border-border pt-3">
              <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-primary">
                {privacyReconsent ? "전체 동의 내용 보기" : "자세한 내용 보기"}
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
              </summary>
              <ConsentDetails showSummary={privacyReconsent} />
            </details>
          </div>
        )}

        <PrivacyConsentButton callbackUrl={callbackUrl} needsPrivacy={needsPrivacy} needsTerms={needsTerms} />

        {/* The way out, stated calmly. <form> can't nest inside <p>. */}
        <div className="flex flex-col items-center gap-2 text-center text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center justify-center gap-x-1">
            <span>동의하지 않으시면 계속 진행할 수 없어요.</span>
            <form
              action={async () => {
                "use server";
                await signOut({ redirectTo: "/" });
              }}
            >
              <button type="submit" className="underline hover:text-foreground">
                동의하지 않고 로그아웃
              </button>
            </form>
          </div>
          {/* Besides signing out, a member may leave from here (/me is not
              reachable before consenting). Same options as /suspended. */}
          <details className="w-full text-sm">
            <summary className="cursor-pointer text-center text-xs text-muted-foreground underline hover:text-foreground">
              동의하지 않고 계정 비활성화 · 회원탈퇴
            </summary>
            <div className="mt-3 text-left">
              <AccountExitOptions />
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}

// The full consent text, folded on both layouts. A member asked again also
// finds the first-time summary here, so nothing they agree to is only on the
// other layout.
function ConsentDetails({ showSummary }: { showSummary: boolean }) {
  return (
    <div className="mt-3 flex flex-col gap-3 text-muted-foreground">
      {showSummary && (
        <section className="flex flex-col gap-1">
          <h3 className="font-medium text-foreground">필요한 정보</h3>
          <p>Google 계정 · 이름·소속 · 닉네임 · 게시글 · 이미지 · 댓글 · 채팅</p>
          <p>분실물을 등록하고 검색하고 연락하기 위해 사용됩니다. {STATISTICS_PURPOSE}</p>
        </section>
      )}

      <section className="flex flex-col gap-1">
        <h3 className="font-medium text-foreground">수집 항목</h3>
        <ul className="flex flex-col gap-1">
          {COLLECTED_ITEMS.map((item) => (
            <li key={item.label}>
              <span className="font-medium text-foreground">{item.label}</span> — {item.detail}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-1">
        <h3 className="font-medium text-foreground">보유 및 이용 기간</h3>
        <p>
          계정 정보는 회원 계정이 유지되는 동안(계정 비활성화 중에도) 보유합니다. 게시글, 댓글·답글, 채팅 메시지
          및 첨부 정보는 이용자가 직접 삭제하거나 서비스 운영상 삭제 사유가 발생할 때까지 보유될 수 있습니다.
          회원탈퇴 시 계정의 직접 식별정보는 서비스에서 즉시 삭제되며(백업 사본에는 아래 &lsquo;복구용 백업&rsquo;
          기간 동안 남을 수 있음), 채팅 메시지 본문은 탈퇴 후 90일, 처리가 끝난 신고·제재·이의신청 기록과 관련
          증거는 처리 완료 후 1년간 보관한 뒤 삭제합니다(처리 중인 신고의 대상 정보는 처리가 끝날 때까지 보관).
          관계 법령에 따라 일정 기간 보존이 필요한 정보가 있는 경우에는 해당 법령에서 정한 기간 동안 보관합니다.{" "}
          {ACTIVITY_RECORD_RETENTION}
        </p>
      </section>

      <section className="flex flex-col gap-1">
        <h3 className="font-medium text-foreground">{BACKUP_NOTICE.title}</h3>
        <p>{BACKUP_NOTICE.purpose}</p>
        <p>{BACKUP_NOTICE.retention}</p>
        <p>{BACKUP_NOTICE.destruction}</p>
      </section>

      <p>
        자세한 내용은{" "}
        <Link href="/policy/privacy" target="_blank" className="font-medium text-primary hover:opacity-80">
          개인정보처리방침
        </Link>
        을 확인해주세요.
      </p>
    </div>
  );
}
