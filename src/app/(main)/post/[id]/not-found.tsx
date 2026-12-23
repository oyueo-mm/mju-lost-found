"use client";

import { StatusScreen } from "@/components/layout/StatusScreen";
import { LinkButton } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/client";

// /post/[id] for a post that was deleted or never existed (page.tsx calls
// notFound() for both, and for a malformed id/type).
export default function PostNotFound() {
  const { t } = useI18n();
  return (
    <StatusScreen
      title={t("postNotFound.title")}
      description={t("postNotFound.body")}
      footnote={t("postNotFound.footnote")}
      actions={
        <>
          <LinkButton href="/posts/mine">{t("myPosts.title")}</LinkButton>
          <LinkButton href="/lost" variant="secondary">
            {t("nav.lostBoard")}
          </LinkButton>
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
