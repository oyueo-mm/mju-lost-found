import { cache } from "react";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth/auth";
import { hasOngoingExternalAccess } from "@/lib/auth/access";
import { isCurrentlySuspended } from "@/lib/auth/suspension";
import { isSessionIdRevoked, signedInBeforeCutoff } from "@/lib/auth/sessionRevocation";
import { CURRENT_TERMS_VERSION, isAcceptedIdentityConsentVersion, isAcceptedPrivacyVersion } from "@/lib/auth/terms";
import { prisma } from "@/lib/db/prisma";
import type { User } from "@/generated/prisma/client";
import { can, hasAnyAdminPermission, isActiveFullAdmin } from "@/lib/permissions/check";
import type { PermissionKey } from "@/lib/permissions/definitions";

// The User row plus the admin permissions granted to it, both read from the DB
// on this request (never from the JWT), so a revoked permission is gone on the
// very next request even with an old session cookie.
export type CurrentUser = User & { adminPermissions: string[] };

// Always re-reads the User row from the DB instead of trusting the JWT's
// cached id/nickname for anything beyond routing -- same rule the legacy
// ui/auth.py::current_user() follows (is_admin/is_suspended must never be
// read from client-controlled state). Returns null for both "not logged
// in" and "session points at a User that no longer exists".
//
// Phase 10: also returns null for a withdrawn account (User.deletedAt
// set) -- withdrawal never deletes the row itself (see auth/user.ts's
// withdrawUser for why), so a still-valid session cookie from before
// withdrawal would otherwise keep resolving to a real row here. This one
// check is what makes withdrawal actually take effect everywhere in the
// app: every existing call site (requireUser, requireReadyUser,
// requireUserForApi, (main)/layout.tsx, ...) already treats a null return
// as "not signed in" with zero changes needed on their part -- a withdrawn
// account is now indistinguishable from a logged-out visitor anywhere in
// the app, without a new "withdrawn" state to thread through each of them
// individually.
//
// Phase 24-2-1: wrapped in React's cache() purely as a request-scoped
// memoization -- this function was being called independently from
// (main)/layout.tsx, Header.tsx, and the page itself (post/[id]/page.tsx
// among others), each one a separate prisma.user.findUnique() round trip
// to the same row for the same request (see this phase's own performance
// report). cache() dedupes repeated calls with the same arguments within
// one request's render, and is a no-op outside of that (e.g. this file's
// own unit tests, or any plain Node call) -- so no test needed to change,
// and every call site's auth/permission behavior is byte-for-byte
// unchanged, it just doesn't re-fetch the same row twice in one request.
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return null;
  const user = await prisma.user.findUnique({ where: { id: Number(userId) } });
  // Truthy check (not `!== null`) so a mocked/partial User object that
  // simply omits this field (every pre-Phase-10 caller/test) is treated
  // as active, same as a real row's actual `null` -- only an *actual*
  // Date value blocks.
  if (user?.deletedAt) return null;
  // External access Phase: a non-university account is re-checked against
  // its approval on every request, so a revoked approval cuts off an
  // existing session right away (see auth/access.ts).
  if (user && (user.userType === "EXTERNAL_VERIFIED" || user.userType === "EXTERNAL_TEST")) {
    if (!(await hasOngoingExternalAccess(user))) return null;
  }
  if (!user) return null;
  // Security audit P-5: a signed-out session (this device) or one older than
  // the user's "logout everywhere" cut-off is treated as not signed in.
  if (signedInBeforeCutoff(user, session)) return null;
  const [revoked, grants] = await Promise.all([
    isSessionIdRevoked(user.id, session?.realtimeSessionId),
    prisma.adminPermissionGrant.findMany({ where: { userId: user.id }, select: { permission: true } }),
  ]);
  if (revoked) return null;
  return { ...user, adminPermissions: grants.map((g) => g.permission) };
});

// Phase 14: which one-line explanation /login shows above the Google
// button when a protected page bounces a logged-out visitor there --
// purely a UX label, never itself a permission (every actual check still
// happens below and, redundantly, in the API layer -- see
// requireUserForApi()). Kept as a closed set rather than a free-form
// string so a typo'd reason at a call site is a compile error, not a
// silently-blank message on /login.
// 회원탈퇴: the held withdrawn identity behind this session, if the last
// Google sign-in was refused a new account pending a rejoin request.
export async function getRejoinIdentityId(): Promise<number | null> {
  const session = await auth();
  return session?.rejoinIdentityId ?? null;
}

export type LoginReason = "write" | "chat" | "match" | "mypost" | "notification";

// Built from this module's own string literals (the `reason` union above)
// and each call site's own path. Most paths are hardcoded; /me/keyword-alerts
// adds query values it re-validated itself (lib/keywordAlert/prefill.ts:
// a fixed marker, one of three boards, and a short keyword the form accepts),
// always under its own fixed path, so no sanitization is needed on the way out.
// sanitizeCallbackUrl() below is what guards the *return* trip (reading
// this same param back out of the URL on /login), which is the side that
// actually matters for open-redirect safety.
function loginRedirectUrl(reason?: LoginReason, callbackUrl?: string): string {
  const params = new URLSearchParams();
  if (reason) params.set("reason", reason);
  if (callbackUrl) params.set("callbackUrl", callbackUrl);
  const query = params.toString();
  return query ? `/login?${query}` : "/login";
}

// Phase 8: /privacy-consent has no `reason` variants (unlike /login's
// REASON_MESSAGES) -- its content is the same fixed consent notice
// regardless of which page sent the user there, so only callbackUrl is
// ever threaded through.
function privacyConsentRedirectUrl(callbackUrl?: string): string {
  const params = new URLSearchParams();
  if (callbackUrl) params.set("callbackUrl", callbackUrl);
  const query = params.toString();
  return query ? `/privacy-consent?${query}` : "/privacy-consent";
}

// Open-redirect-safe callback paths -- see callbackUrl.ts.
export { sanitizeCallbackUrl } from "./callbackUrl";
import { sanitizeCallbackUrl } from "./callbackUrl";
import { onboardingUrl } from "./onboardingUrl";

// For Server Components/Server Actions that require a signed-in user --
// redirects to /login instead of returning null so callers don't each
// have to remember the redirect themselves. Route Handlers need a variant
// that returns a 401 instead of redirecting -- see src/lib/posts/http.ts's
// requireUserForApi(), which wraps getCurrentUser() the same way for that
// case, rather than overloading this function's return type.
//
// `reason`/`callbackUrl` (Phase 14) are UX-only: they decide what /login
// says and where it sends the user back to after signing in. Omitting
// them still redirects to a plain /login exactly as before -- every
// existing call site that doesn't pass them keeps working unchanged.
export async function requireUser(reason?: LoginReason, callbackUrl?: string): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect(loginRedirectUrl(reason, callbackUrl));
  return user;
}

// The full page-level gate used before a write action, matching the
// legacy ui/auth.py::require_ready_user(): not logged in -> /login;
// logged in but hasn't agreed to the privacy notice and/or the current
// terms yet -> /privacy-consent; both agreed but nickname not set yet ->
// /onboarding; all satisfied -> the User row. Used by /lost/new,
// /found/new, and the edit page.
//
// Phase 8: privacyConsentAt is checked *before* nickname, matching this
// phase's own spec diagram (Google OAuth -> 로그인 성공 -> privacyConsentAt
// 확인 -> ... -> 서비스 진입, with nickname onboarding coming after) --
// setting a nickname is itself a personal-data-entering action, so it
// shouldn't be reachable before the user has agreed to the privacy
// notice either. callbackUrl is forwarded to /privacy-consent so
// consenting lands the user back on the page they were trying to reach,
// not just "/".
//
// 이용약관 동의 Phase: hasRequiredConsents() below folds the terms check
// into the exact same gate/redirect this function already had for
// privacy consent -- required consent (both documents) -> nickname,
// never the other order, and no new redirect target: a user missing
// either consent (or on file for a stale termsVersion) is sent to the
// same /privacy-consent screen, which now asks for whichever of the two
// is still outstanding (see that page's own comment). A reactivated user
// keeps whatever they'd already agreed to (withdrawUser/
// resolveOrCreateUser never touch either column -- see schema.prisma's
// own comments), so this same check is *also* what makes a reactivated
// account on a now-superseded terms version get re-routed here exactly
// like any other outstanding-consent case, with no separate
// reactivation-specific branch needed anywhere.
//
// 개인정보 동의 버전: the privacy consent is versioned too -- an account
// whose privacyConsentVersion isn't the current one (including every
// pre-versioning account, NULL) is re-routed exactly like a stale terms
// version.
// 이름·소속 필수 수집: the 이름·소속 consent is part of the required one, so
// a member without it on the current version (never given, or the earlier
// optional consent) goes through the consent screen again.
export function hasRequiredConsents(
  user: Pick<
    User,
    "privacyConsentAt" | "privacyConsentVersion" | "termsAcceptedAt" | "termsVersion" | "identityConsentVersion"
  >,
): boolean {
  return (
    user.privacyConsentAt !== null &&
    isAcceptedPrivacyVersion(user.privacyConsentVersion) &&
    user.termsAcceptedAt !== null &&
    user.termsVersion === CURRENT_TERMS_VERSION &&
    isAcceptedIdentityConsentVersion(user.identityConsentVersion)
  );
}

export async function requireReadyUser(reason?: LoginReason, callbackUrl?: string): Promise<CurrentUser> {
  const user = await requireUser(reason, callbackUrl);
  if (!hasRequiredConsents(user)) redirect(privacyConsentRedirectUrl(callbackUrl));
  if (user.nickname === null) redirect(onboardingUrl(callbackUrl));
  return user;
}

// Central gate for a future Server Action/page that wants "logged in,
// nickname set, AND not currently suspended" in one call, instead of
// repeating requireReadyUser() + isCurrentlySuspended() at every call site.
// This does NOT replace the existing per-mutation checks in
// posts/chat's service functions (createLostPost,
// getOrCreateDirectChatRoom, sendMessage, ...) -- those intentionally
// return a typed "forbidden"
// result so their callers (API routes) can respond with a 403 JSON error
// the same way the legacy app's PermissionDeniedError does, which a
// redirect-based gate can't express for a fetch() caller. Use this only
// for a Server Component/Server Action that should never even render for a
// suspended user; redirects to /suspended (which itself re-checks and
// bounces home if the suspension has since expired).
export async function requireActiveUser(): Promise<CurrentUser> {
  const user = await requireReadyUser();
  if (isCurrentlySuspended(user)) redirect("/suspended");
  return user;
}

// Page-level gate for admin-only pages, matching legacy
// ui/auth.py::require_admin(): reuses requireReadyUser()'s login/nickname
// checks, then re-verifies isAdmin against the just-fetched DB row --
// never trusts anything client-side. Every admin-only service function
// (see src/lib/moderation/service.ts's isAdmin/requireAdminForApi) also
// re-checks this itself, so this page gate is a UX convenience and first
// line of defense, never the only thing enforcing it. Redirects to /login
// or /onboarding via requireReadyUser, or to / if logged in but not an
// admin (there's no dedicated "access denied" page in this app).
export async function requireAdmin(): Promise<CurrentUser> {
  const user = await requireReadyUser();
  // A suspended administrator is not an administrator for this purpose.
  if (!isActiveFullAdmin(user)) redirect("/");
  return user;
}

// Page/Server Action gate for one admin permission (a full administrator holds
// all of them). Same redirect behaviour as requireAdmin(); the service layer
// re-checks the same permission itself.
export async function requirePermission(permission: PermissionKey): Promise<CurrentUser> {
  const user = await requireReadyUser();
  if (!can(user, permission)) redirect("/");
  return user;
}

// For pages several permissions open (the page then narrows what it shows).
export async function requireAnyPermission(permissions: readonly PermissionKey[]): Promise<CurrentUser> {
  const user = await requireReadyUser();
  if (!permissions.some((p) => can(user, p))) redirect("/");
  return user;
}

export async function requireAnyAdminPermission(): Promise<CurrentUser> {
  const user = await requireReadyUser();
  if (!hasAnyAdminPermission(user)) redirect("/");
  return user;
}

// 실명·학과: pages where members get in touch (writing a post) send a
// member without them to the form first, then back. Browsing never does.
export function identityFormUrl(callbackUrl?: string): string {
  const safe = sanitizeCallbackUrl(callbackUrl);
  return safe ? `/me/identity?callbackUrl=${encodeURIComponent(safe)}` : "/me/identity";
}

export async function requireIdentityReadyUser(reason: LoginReason, callbackUrl: string): Promise<User> {
  const user = await requireReadyUser(reason, callbackUrl);
  const { hasIdentityInfo } = await import("@/lib/identity/service");
  if (!(await hasIdentityInfo(user.id))) redirect(identityFormUrl(callbackUrl));
  return user;
}
