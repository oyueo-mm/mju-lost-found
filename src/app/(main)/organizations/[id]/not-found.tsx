"use client";

import { StatusScreen } from "@/components/layout/StatusScreen";
import { LinkButton } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/client";

// /organizations/[id] for an organization that doesn't exist or isn't visible
// (page.tsx calls notFound() for a malformed id and for a missing record).
export default function OrganizationNotFound() {
  const { t } = useI18n();
  return (
    <StatusScreen
      title={t("organization.notFound.title")}
      description={t("organization.notFound.body")}
      actions={
        <>
          <LinkButton href="/organizations">{t("organization.notFound.list")}</LinkButton>
          <LinkButton href="/found" variant="secondary">
            {t("nav.foundBoard")}
          </LinkButton>
          <LinkButton href="/search" variant="secondary">
            {t("common.search")}
          </LinkButton>
        </>
      }
    />
  );
}
