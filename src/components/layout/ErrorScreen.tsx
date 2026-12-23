"use client";

import { useEffect } from "react";

import { StatusScreen } from "@/components/layout/StatusScreen";
import { Button, LinkButton } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/client";

// The app's error boundary UI (app/error.tsx and (main)/error.tsx). The
// error itself is only logged to the browser console; the user sees a
// plain explanation plus the opaque digest Next.js attaches (it matches
// the server log entry, and carries no internal detail).
export function ErrorScreen({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <StatusScreen
      title={t("errorScreen.title")}
      description={t("errorScreen.body")}
      actions={
        <>
          <Button type="button" onClick={() => retry()}>
            {t("common.retry")}
          </Button>
          <LinkButton href="/" variant="secondary">
            {t("notFound.home")}
          </LinkButton>
        </>
      }
      footnote={error.digest ? t("errorScreen.code", { code: error.digest }) : undefined}
    />
  );
}
