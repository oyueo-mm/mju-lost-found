"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { clearLegacySyntheticAction, setSyntheticScenarioAction } from "@/app/(main)/admin/stats/syntheticModeAction";

export type SyntheticChoice = { value: string; label: string; description: string };

// A small menu above the statistics: 실제 통계 or one 가상 통계 scenario. The
// choice is a cookie only -- the dashboard below is then drawn from generated
// numbers, with its own period and filters, and nothing is stored.
export function SyntheticModeMenu({ current, choices, legacy }: { current: string | null; choices: SyntheticChoice[]; legacy: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const picked = choices.find((c) => c.value === current);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <label className="flex items-center gap-2 text-muted-foreground">
        통계 모드
        <select
          value={current ?? ""}
          disabled={pending}
          onChange={(e) =>
            start(async () => {
              await setSyntheticScenarioAction(e.target.value);
              router.refresh();
            })
          }
          className="min-h-9 rounded-md border border-border bg-background px-2 text-xs text-foreground"
        >
          <option value="">실제 통계</option>
          {choices.map((c) => (
            <option key={c.value} value={c.value}>
              가상 · {c.label}
            </option>
          ))}
        </select>
      </label>
      {picked && <span className="text-muted-foreground">{picked.description}</span>}
      {legacy > 0 && (
        <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
          이전 방식으로 DB에 넣은 가상 집계 {legacy.toLocaleString("ko-KR")}개가 남아 있습니다.
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await clearLegacySyntheticAction();
                setMessage("error" in r ? r.error : r.ok);
                router.refresh();
              })
            }
            className="min-h-9 rounded-md border border-border px-3 font-medium text-foreground hover:bg-muted disabled:opacity-60"
          >
            정리
          </button>
        </span>
      )}
      <span role="status" aria-live="polite" className="text-muted-foreground">
        {message}
      </span>
    </div>
  );
}
