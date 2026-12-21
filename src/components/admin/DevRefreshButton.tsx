"use client";

import { useState, useTransition } from "react";

import { refreshDevStatsAction } from "@/app/(main)/admin/stats/devRefreshAction";

// 수동 갱신: marks GitHub / Vercel / Production-version reads stale and
// re-renders the tab. Shows what happened, never claims freshness it did
// not get.
export function DevRefreshButton() {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await refreshDevStatsAction();
            setMessage("error" in r ? r.error : "갱신을 요청했습니다. 아래 데이터 상태의 기준 시각을 확인하세요.");
          })
        }
        className="min-h-9 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-60"
      >
        {pending ? "갱신 중…" : "지금 갱신"}
      </button>
      <span role="status" aria-live="polite" className="text-[11px] text-muted-foreground">
        {message}
      </span>
    </span>
  );
}
