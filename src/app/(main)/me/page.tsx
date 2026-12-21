import Link from "next/link";

import { getCurrentUser, requireReadyUser } from "@/lib/auth/session";
import { revokeAllSessions } from "@/lib/auth/sessionRevocation";
import { signOut } from "@/lib/auth/auth";
import { forgetThisDevicePush } from "@/lib/push/forgetDevice";
import { pushConfig } from "@/lib/push/service";
import { ChatPushSettings } from "@/components/settings/ChatPushSettings";
import { getUnreadNotificationCount } from "@/lib/notification/service";
import { hasAnyAdminPermission } from "@/lib/permissions/check";
import { UserIcon, ChevronRightIcon, BellIcon, ShieldIcon, LogoutIcon, ChatBubbleIcon, SearchIcon } from "@/components/icons";
import { ThemeSettings } from "@/components/settings/ThemeSettings";
import { InstallAppPrompt } from "@/components/settings/InstallAppPrompt";
import { NicknameSettings } from "@/components/settings/NicknameSettings";
import { CopyPublicId } from "@/components/settings/CopyPublicId";
import type { ReactNode } from "react";
import { getTranslator } from "@/lib/i18n/server";
import { getOwnIdentityInfo } from "@/lib/identity/service";
import { LinkButton } from "@/components/ui/Button";

// Phase 17: "내 정보" -- the hub this phase's Navigation redesign
// consolidates every personal-account feature into (내 게시물/알림/
// 관리자/로그아웃), matching the exact structure this phase's own spec
// lays out (section 6-5/7). None of the linked pages were rebuilt or
// moved -- /posts/mine, /notifications, /admin/reports all keep their
// existing routes/behavior unchanged; this page only adds a single front
// door to them plus a profile summary and sign-out, none of which existed
// as a combined page before. Phase J-2 dropped the 매칭 row along with the
// Match domain (/matches no longer exists).
function MenuRow({ href, icon, label, meta }: { href: string; icon: ReactNode; label: string; meta?: ReactNode }) {
  return (
    <Link
      href={href}
      className="flex items-center gap-3 border-b border-border px-4 py-3.5 text-sm transition-colors last:border-b-0 hover:bg-muted"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
        {icon}
      </span>
      <span className="flex-1 font-medium text-foreground">{label}</span>
      {meta}
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

export default async function MePage() {
  // "mypost" is the closest existing LoginReason to this personal-account
  // hub -- no new reason was added just for this page (see
  // src/lib/auth/session.ts's own comment on why that union stays closed).
  const user = await requireReadyUser("mypost", "/me");
  const t = await getTranslator();

  let unreadNotifications = 0;
  try {
    unreadNotifications = await getUnreadNotificationCount(user.id);
  } catch (error) {
    console.error("Failed to load unread notification count", error);
  }

  const admin = hasAnyAdminPermission(user);
  // 실명·학과: the member's own, shown only here (and on its form).
  const identity = await getOwnIdentityInfo(user.id);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold text-foreground">{t("me.title")}</h1>

      <section className="flex items-center gap-4 rounded-card border border-border bg-card p-5">
        <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-primary-muted text-primary">
          <UserIcon className="size-7" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold text-foreground">{user.nickname ?? t("me.noNickname")}</span>
          <span className="text-sm text-muted-foreground">{user.email}</span>
          {/* Phase I section 6: same publicId /profile/[publicId] already
              shows -- User.id itself is never rendered anywhere, here or
              on the public profile (see user/service.ts's own
              PublicProfileDTO comment). */}
          <div className="flex items-center gap-1.5 pt-0.5">
            <span className="truncate text-xs text-muted-foreground">ID: {user.publicId}</span>
            <CopyPublicId publicId={user.publicId} />
          </div>
        </div>
      </section>

      {/* Phase H-7: nickname is set once during onboarding (see
          onboarding/NicknameForm.tsx) but can now be changed any number of
          times from here -- duplicate nicknames are allowed by design (see
          NicknameSettings/actions.ts's own comments), so this never blocks
          on a uniqueness conflict the way onboarding's initial set did.
          Phase I section 7: now also cooldown-gated -- see
          NicknameSettings/me/actions.ts's own comments. */}
      <NicknameSettings currentNickname={user.nickname ?? ""} nicknameChangeAvailableAt={user.nicknameChangeAvailableAt} />

      <section className="flex flex-col gap-3 rounded-card border border-border bg-card p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-foreground">{t("identity.title")}</h2>
          <LinkButton href="/me/identity" variant="secondary" size="sm">
            {identity ? t("identity.view") : t("identity.goToForm")}
          </LinkButton>
        </div>
        {identity ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">{t("identity.realName")}</dt>
            <dd className="min-w-0 break-words text-foreground">{identity.realName}</dd>
            <dt className="text-muted-foreground">{t("identity.department")}</dt>
            <dd className="min-w-0 break-words text-foreground">{identity.department}</dd>
          </dl>
        ) : null}
        {identity ? (
          <p className="text-xs text-muted-foreground">
            {identity.realNameSource === "google_display_name" ? t("identity.source.google") : t("identity.source.self")}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{t("identity.notRegistered")}</p>
        )}
        <p className="text-xs text-muted-foreground">{t("identity.privateNote")}</p>
      </section>

      {/* Phase H-8: "내 활동" -- 내가 쓴 게시글(기존 /posts/mine, 라벨만 통일) +
          내가 쓴 댓글(신규 /me/comments). 두 페이지 모두 세션의 본인 id만 사용,
          기존 권한/데이터는 그대로. */}
      <p className="px-1 text-xs font-medium text-muted-foreground">{t("me.activity")}</p>
      <section className="overflow-hidden rounded-card border border-border bg-card">
        <MenuRow href="/posts/mine" icon={<UserIcon className="size-4.5" />} label={t("me.myPosts")} />
        <MenuRow href="/me/comments" icon={<ChatBubbleIcon className="size-4.5" />} label={t("me.myComments")} />
        <MenuRow href="/me/thanks" icon={<ChatBubbleIcon className="size-4.5" />} label={t("me.thankNotes")} />
        {/* Phase 11-5: "서비스 개선 제안" -- 제출 폼과 "내가 보낸 의견" 목록이
            함께 있는 /feedback으로 연결. Report(신고)와 혼동하지 않도록
            별도 아이콘/문구를 쓴다. */}
        <MenuRow href="/feedback" icon={<ChatBubbleIcon className="size-4.5" />} label={t("me.feedback")} />
        {/* Phase 12-10 §2: 기존 "단체 목록"/"단체 생성 신청"/"내 단체" 3개
            메뉴를 "단체 허브"(/organizations, ?tab=my가 기본으로 열림) 하나로
            통합한다. 각 개별 기능은 삭제되지 않고 허브 안의 탭/버튼으로
            재구조화되었을 뿐이다(hub page.tsx 자체 코멘트 참고). */}
        <MenuRow href="/organizations?tab=my" icon={<ShieldIcon className="size-4.5" />} label={t("me.organizations")} />
      </section>

      <section className="overflow-hidden rounded-card border border-border bg-card">
        <MenuRow
          href="/notifications"
          icon={<BellIcon className="size-4.5" />}
          label={t("me.notifications")}
          meta={
            unreadNotifications > 0 && (
              <span className="rounded-full bg-destructive px-2 py-0.5 text-xs font-semibold text-destructive-foreground">
                {unreadNotifications}
              </span>
            )
          }
        />
        {/* 키워드 알림 Phase: "알림"(도착한 알림 목록) 바로 아래 -- 이
            메뉴는 알림을 "받는 조건"을 설정하는 화면이라, 알림 그 자체와
            같은 섹션에 두는 게 가장 자연스럽다. */}
        <MenuRow href="/me/keyword-alerts" icon={<SearchIcon className="size-4.5" />} label={t("me.keywordAlerts")} />
      </section>

      {admin && (
        <section className="overflow-hidden rounded-card border border-primary/30 bg-card">
          <MenuRow href="/admin" icon={<ShieldIcon className="size-4.5 text-primary" />} label={t("me.adminCenter")} />
        </section>
      )}

      <ChatPushSettings vapidPublicKey={pushConfig()?.publicKey ?? null} />

      <InstallAppPrompt />

      <ThemeSettings />

      <form
        action={async () => {
          "use server";
          // Phase 31: explicit, rather than relying on next-auth's default
          // (redirect back to the current page) -- signOut() from /me
          // would otherwise land back on /me, which requireReadyUser()
          // immediately bounces to /login since there's no session left.
          // Landing on "/" instead shows LandingHero (see Home()'s own
          // !user branch), which is the intended logged-out experience.
          // this device stops receiving the account's chat pushes
          await forgetThisDevicePush(user.id);
          await signOut({ redirectTo: "/" });
        }}
      >
        <button
          type="submit"
          className="flex w-full items-center justify-center gap-2 rounded-card border border-border bg-card px-4 py-3.5 text-sm font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
        >
          <LogoutIcon className="size-4.5" />
          {t("me.logout")}
        </button>
      </form>

      {/* Security audit P-5: ends every session of this account -- a lost
          phone, a shared PC, a stolen cookie -- not only this browser's.
          The member is re-read here, never taken from the rendered page. */}
      <form
        className="-mt-3 flex flex-col items-center gap-1"
        action={async () => {
          "use server";
          const current = await getCurrentUser();
          if (current) await revokeAllSessions(current.id);
          await forgetThisDevicePush(current?.id);
          await signOut({ redirectTo: "/" });
        }}
      >
        <button type="submit" className="text-xs text-muted-foreground underline hover:text-destructive">
          {t("me.logoutEverywhere")}
        </button>
        <p className="text-center text-[11px] text-muted-foreground">{t("me.logoutEverywhereHint")}</p>
      </form>

      {/* Phase 10: small, quiet text link -- not a MenuRow, not styled to
          draw the eye the way the rest of this page's menu sections are.
          The actual confirmation (checkbox + destructive button) lives on
          the page this links to, not here. */}
      <Link
        href="/me/withdraw"
        className="text-center text-xs text-muted-foreground underline hover:text-destructive"
      >
        {t("me.deactivate")}
      </Link>

      {/* Footer가 홈에서만 보이므로, 정책 문서는 여기서도 늘 찾을 수 있게 한다. */}
      <nav aria-label={t("footer.section.guide")} className="flex flex-wrap justify-center gap-x-4 gap-y-1 border-t border-border pt-4 text-xs" data-legal-links>
        <Link href="/policy/terms" prefetch={false} className="inline-flex min-h-6 items-center text-muted-foreground hover:text-foreground">
          {t("footer.link.terms")}
        </Link>
        <Link href="/policy/privacy" prefetch={false} className="inline-flex min-h-6 items-center text-muted-foreground hover:text-foreground">
          {t("footer.link.privacy")}
        </Link>
        <Link href="/policy/community" prefetch={false} className="inline-flex min-h-6 items-center text-muted-foreground hover:text-foreground">
          {t("footer.link.community")}
        </Link>
      </nav>
    </div>
  );
}
