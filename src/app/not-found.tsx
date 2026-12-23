import type { Metadata } from "next";

import { StatusScreen } from "@/components/layout/StatusScreen";
import { LinkButton } from "@/components/ui/Button";
import { getTranslator } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator())("notFound.title") };
}

// Any URL the app doesn't have, and every notFound() without a closer
// not-found.tsx.
export default async function NotFound() {
  const t = await getTranslator();
  return (
    <StatusScreen
      title={t("notFound.title")}
      description={t("notFound.body")}
      actions={
        <>
          <LinkButton href="/">{t("notFound.home")}</LinkButton>
          <LinkButton href="/search" variant="secondary">
            {t("notFound.searchItems")}
          </LinkButton>
        </>
      }
    />
  );
}
