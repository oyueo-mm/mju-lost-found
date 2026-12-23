"use client";

import { StatusScreen } from "@/components/layout/StatusScreen";
import { LinkButton } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/client";

// /profile/[publicId] for a profile that doesn't exist (page.tsx calls
// notFound() when getPublicProfile finds no user).
export default function ProfileNotFound() {
  const { t } = useI18n();
  return (
    <StatusScreen
      title={t("profileNotFound.title")}
      description={t("profileNotFound.body")}
      actions={
        <>
          <LinkButton href="/">{t("notFound.home")}</LinkButton>
          <LinkButton href="/lost" variant="secondary">
            {t("nav.lostBoard")}
          </LinkButton>
          <LinkButton href="/found" variant="secondary">
            {t("nav.foundBoard")}
          </LinkButton>
        </>
      }
    />
  );
}
