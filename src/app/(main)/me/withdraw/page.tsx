import { requireReadyUser } from "@/lib/auth/session";
import { AccountExitOptions } from "@/components/account/AccountExitOptions";
import { LinkButton } from "@/components/ui/Button";
import { getTranslator } from "@/lib/i18n/server";

// Phase 비활성화 + 회원탈퇴: both ways to leave, with the difference spelled
// out (see AccountExitOptions -- every line there matches what the code
// actually does). No forced-scroll gate (same principle as P-8's consent
// screen) -- a clear list, a checkbox and a destructive-styled button each.
export default async function WithdrawPage() {
  // Same gate /me itself uses -- consent + nickname aren't actually
  // required to leave, but there's no reason to build a second path for a
  // user who hasn't finished onboarding; requireReadyUser already routes
  // them through /privacy-consent or /onboarding first, same as visiting
  // /me directly would.
  await requireReadyUser("mypost", "/me/withdraw");

  const t = await getTranslator();

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <p className="text-xs font-medium tracking-wide text-muted-foreground">{t("me.title")}</p>
        <h1 className="text-xl font-semibold text-foreground">{t("withdraw.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("withdraw.body")}</p>
      </div>

      <AccountExitOptions />

      <LinkButton href="/me" variant="secondary" className="w-full">
        {t("withdraw.back")}
      </LinkButton>
    </div>
  );
}
