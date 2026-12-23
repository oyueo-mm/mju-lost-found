import Link from "next/link";

import { getTranslator } from "@/lib/i18n/server";

// Security audit A-5: where an over-limit public page request lands
// (lib/security/readGuardPage.ts). No session, no database: it must stay
// cheap exactly when the service is under load (the translator only reads
// the request's cookie and Accept-Language header).
export async function generateMetadata() {
  return { title: (await getTranslator())("busy.title"), robots: { index: false } };
}

export default async function BusyPage() {
  const t = await getTranslator();
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="text-lg font-semibold text-foreground">{t("busy.heading")}</h1>
      <p className="text-sm text-muted-foreground">{t("busy.body")}</p>
      <Link href="/" className="text-sm text-primary underline">
        {t("notFound.home")}
      </Link>
    </main>
  );
}
