"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/client";

type PrivacyConsentButtonProps = {
  // Already sanitized server-side (see page.tsx's own sanitizeCallbackUrl
  // call) -- this component just uses it as-is.
  callbackUrl: string | null;
  // 이용약관 동의 Phase: whether each consent is still outstanding for
  // this user, computed server-side (page.tsx). A consent that's already
  // on file is not shown at all, never a checkbox this user has to tick
  // again.
  needsPrivacy: boolean;
  needsTerms: boolean;
};

// Phase 8 (checkbox revision): each checkbox is purely a client-side gate
// on the one button -- it does not change what's sent to the server, and
// it isn't "scroll to the bottom to unlock" (this phase's spec explicitly
// rules that pattern out).
//
// 이용약관 동의 Phase: privacy and terms are two *independent* checkboxes
// (never merged into one -- see page.tsx's own comment on why), but they
// share one button and one request: POST /api/me/consent, never two
// sequential fetch() calls for the two consents. That single request
// goes through auth/user.ts's recordRequiredConsents(), which writes both
// fields inside one DB transaction -- so there is no client-visible
// window where one consent could be recorded and the other not: either
// the whole thing lands, or (network/server error) nothing does, and this
// component just shows the error and lets the user retry the same single
// click. The server never sees or trusts whether/when either checkbox was
// checked -- only that the request happened, from an authenticated
// session, and which of the two fields were still unset/stale at that
// moment (recordRequiredConsents' own idempotent guards decide that).
export function PrivacyConsentButton({ callbackUrl, needsPrivacy, needsTerms }: PrivacyConsentButtonProps) {
  const { t } = useI18n();
  const router = useRouter();
  const privacyCheckboxId = useId();
  const termsCheckboxId = useId();
  // Already-satisfied consents count as "checked" (nothing left for this
  // user to tick, and no row is rendered for them); a needed one always
  // starts unchecked.
  const [privacyChecked, setPrivacyChecked] = useState(!needsPrivacy);
  const [termsChecked, setTermsChecked] = useState(!needsTerms);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = privacyChecked && termsChecked;

  async function handleAgree() {
    if (submitting || !canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/me/consent", { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? "동의를 처리하지 못했습니다. 다시 시도해주세요.");
        return;
      }
      // router.refresh() so the next server render picks up the just-set
      // consent fields (getCurrentUser() re-reads the DB, see session.ts)
      // -- push alone would navigate but could still hit a stale RSC
      // cache of this same route's own layout/page tree. Only reached
      // after the single request above succeeded, so this page never
      // leaves the client in a "half agreed" state either.
      router.push(callbackUrl ?? "/");
      router.refresh();
    } catch {
      setError(t("common.networkError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex w-full flex-col gap-3">
      {error && (
        <p className="rounded-card border border-destructive/30 bg-destructive-muted px-3.5 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {needsPrivacy ? (
        <label htmlFor={privacyCheckboxId} className="flex cursor-pointer items-start gap-2.5 text-sm text-foreground">
          <input
            id={privacyCheckboxId}
            type="checkbox"
            checked={privacyChecked}
            onChange={(e) => setPrivacyChecked(e.target.checked)}
            disabled={submitting}
            // size-5 (not the browser default ~13px) so the tap target is
            // comfortable at 375/390px -- this phase's own mobile
            // checklist explicitly calls out "checkbox 터치 영역 충분".
            className="mt-0.5 size-5 shrink-0 cursor-pointer rounded border-border text-primary accent-primary disabled:cursor-not-allowed disabled:opacity-60"
          />
          <span>[필수] 개인정보 수집·이용 동의</span>
        </label>
      ) : null}

      {/* A consent already on file is not shown again (no done-state row):
          the member is asked only for what is still needed. */}
      {needsTerms ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={termsCheckboxId} className="flex cursor-pointer items-start gap-2.5 text-sm text-foreground">
            <input
              id={termsCheckboxId}
              type="checkbox"
              checked={termsChecked}
              onChange={(e) => setTermsChecked(e.target.checked)}
              disabled={submitting}
              className="mt-0.5 size-5 shrink-0 cursor-pointer rounded border-border text-primary accent-primary disabled:cursor-not-allowed disabled:opacity-60"
            />
            <span>[필수] 이용약관 동의</span>
          </label>
          {/* The terms are only linked, never reproduced here. */}
          <p className="pl-7.5 text-xs text-muted-foreground">
            이용 조건·이용자 의무·이용 제한과 이의신청 절차를 담고 있어요.{" "}
            <Link href="/policy/terms" target="_blank" className="font-medium text-primary hover:opacity-80">
              이용약관
            </Link>
            {" · "}
            <Link href="/policy/community" target="_blank" className="font-medium text-primary hover:opacity-80">
              운영정책
            </Link>
          </p>
        </div>
      ) : null}

      {/* 이용약관 동의 Phase: "동의하고 계속하기" -- unambiguous about
          what clicking it does now that it covers two independent
          consents, replacing this button's old "시작하기" label. */}
      <Button type="button" onClick={handleAgree} disabled={submitting || !canSubmit} className="w-full">
        {submitting ? "처리 중..." : "동의하고 계속하기"}
      </Button>
    </div>
  );
}
