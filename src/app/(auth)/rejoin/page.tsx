import { redirect } from "next/navigation";

import { getCurrentUser, getRejoinIdentityId } from "@/lib/auth/session";
import { getRejoinState } from "@/lib/auth/rejoin";
import { RejoinForm } from "@/components/auth/RejoinForm";
import { AlertIcon } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { getTranslator } from "@/lib/i18n/server";
import { leaveRejoinAction, startNewAccountAction } from "./actions";

// 회원탈퇴: shown instead of creating an account when a Google account that
// was withdrawn with a sanction matter still open signs in again (see
// auth/user.ts::resolveSignIn). The old account is never restored: an
// approved request only lets the next sign-in create a brand-new account.
export default async function RejoinPage() {
  if (await getCurrentUser()) redirect("/");
  const identityId = await getRejoinIdentityId();
  if (!identityId) redirect("/login");
  const state = await getRejoinState(identityId);
  const t = await getTranslator();

  return (
    <div className="flex min-h-full flex-1 flex-col items-center justify-center gap-6 px-6 py-12">
      <div className="flex w-full max-w-md flex-col gap-5">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="flex size-14 items-center justify-center rounded-full bg-muted text-foreground">
            <AlertIcon className="size-7" />
          </span>
          <h1 className="text-xl font-semibold text-foreground">{t("rejoin.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("rejoin.body")}</p>
        </div>

        <div className="flex flex-col gap-3 rounded-card border border-border bg-card p-5 text-sm">
          {state === null || state.kind === "approved" ? (
            state === null ? (
              <p className="text-muted-foreground">{t("rejoin.unknown")}</p>
            ) : (
              <>
                <p className="rounded-card border border-primary/30 bg-primary-muted px-4 py-3 text-primary">
                  {t("rejoin.approved")}
                </p>
                <form action={startNewAccountAction}>
                  <Button type="submit" className="w-full">
                    {t("rejoin.createNew")}
                  </Button>
                </form>
              </>
            )
          ) : state.kind === "none" ? (
            <RejoinForm />
          ) : state.kind === "pending" ? (
            <p className="rounded-card border border-primary/30 bg-primary-muted px-4 py-3 text-primary">
              {t("rejoin.pending")}
            </p>
          ) : (
            <p className="rounded-card border border-destructive/30 bg-destructive-muted px-4 py-3 text-destructive">
              {t("rejoin.rejected")}
            </p>
          )}
        </div>

        <form action={leaveRejoinAction} className="self-center">
          <button type="submit" className="text-sm text-muted-foreground underline hover:text-foreground">
            {t("me.logout")}
          </button>
        </form>
      </div>
    </div>
  );
}
