"use client";

import { WithdrawButton } from "@/app/(main)/me/withdraw/WithdrawButton";
import { AlertIcon } from "@/components/icons";
import { useI18n } from "@/lib/i18n/client";

// 회원탈퇴: the two ways to leave, side by side so the difference is clear.
// Used by /me/withdraw, /suspended (a suspended account can't reach /me, but
// may still leave) and the consent screen. Every line describes what the code
// actually does: auth/user.ts::withdrawUser (deactivation) and
// auth/withdrawal.ts::withdrawAccount (회원탈퇴). The wording lives in the
// dictionaries (exit.*): change every language together.
// 사전 문장의 **...** 부분만 굵게 보여준다(언어마다 강조할 말의 위치가 다르다).
function emphasized(text: string) {
  return text.split("**").map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="font-medium text-foreground">{part}</span>
    ) : (
      part
    ),
  );
}

export function AccountExitOptions() {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-4 rounded-card border border-border bg-card p-5 text-sm text-foreground">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold">{t("exit.deactivate.title")}</h2>
          <p className="text-muted-foreground">{t("exit.deactivate.hint")}</p>
        </div>
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-muted-foreground">
          <li>{t("exit.deactivate.kept")}</li>
          <li>{t("exit.deactivate.notifications")}</li>
          <li>{t("exit.deactivate.reactivate")}</li>
        </ul>
        <WithdrawButton mode="deactivate" />
      </section>

      <section className="flex flex-col gap-4 rounded-card border border-destructive/40 bg-card p-5 text-sm text-foreground">
        <div className="flex items-center gap-1.5 font-semibold">
          <AlertIcon className="size-4.5 text-destructive" />
          {t("exit.delete.title")}
        </div>
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-muted-foreground">
          <li>{emphasized(t("exit.delete.identity"))}</li>
          <li>{t("exit.delete.newAccount")}</li>
          <li>{t("exit.delete.posts")}</li>
          <li>{t("exit.delete.comments")}</li>
          <li>{emphasized(t("exit.delete.chats"))}</li>
          <li>{t("exit.delete.thanks")}</li>
          <li>{t("exit.delete.immediate")}</li>
          <li>{emphasized(t("exit.delete.reports"))}</li>
          <li>{t("exit.delete.backups")}</li>
          <li>{t("exit.delete.sanctioned")}</li>
        </ul>
        <WithdrawButton mode="delete" />
      </section>
    </div>
  );
}
