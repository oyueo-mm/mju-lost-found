"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { previewSyntheticAction } from "@/app/(main)/admin/stats/previewSyntheticAction";

export type SyntheticItem = { key: string; label: string; description: string; from: string; to: string; applied: number };

// Preview 가상 통계 controls: load / remove one scenario, and jump to its
// period. Rendered only where a Preview (or local test) database is the
// target; every action is re-checked on the server.
export function PreviewSyntheticControls({ items }: { items: SyntheticItem[] }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const run = (action: "apply" | "clear", scenario: string) =>
    start(async () => {
      const r = await previewSyntheticAction(action, scenario);
      setMessage("error" in r ? r.error : r.ok);
    });
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {items.map((it) => (
          <li key={it.key} className="flex flex-col gap-1.5 rounded-card border border-border p-3 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 flex-1">
              <span className="font-medium text-foreground">{it.label}</span>{" "}
              <span className="text-muted-foreground">
                {it.from} ~ {it.to} · {it.applied ? `넣어 둠(${it.applied.toLocaleString("ko-KR")}개)` : "아직 없음"}
              </span>
              <span className="block text-muted-foreground">{it.description}</span>
            </span>
            <span className="flex shrink-0 flex-wrap gap-2">
              <button type="button" disabled={pending} onClick={() => run("apply", it.key)} className="min-h-9 rounded-md border border-border px-3 font-medium hover:bg-muted disabled:opacity-60">
                {it.applied ? "다시 넣기" : "넣기"}
              </button>
              {it.applied > 0 && (
                <>
                  <Link href={`/admin/stats?period=custom&from=${it.from}&to=${it.to}`} className="inline-flex min-h-9 items-center rounded-md border border-border px-3 font-medium text-primary hover:bg-muted">
                    이 기간 보기
                  </Link>
                  <button type="button" disabled={pending} onClick={() => run("clear", it.key)} className="min-h-9 rounded-md border border-border px-3 hover:bg-muted disabled:opacity-60">
                    지우기
                  </button>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      <button type="button" disabled={pending} onClick={() => run("clear", "all")} className="min-h-9 self-start rounded-md border border-border px-3 text-xs font-medium hover:bg-muted disabled:opacity-60">
        가상 통계 모두 지우기
      </button>
      <p role="status" aria-live="polite" className="text-[11px] text-muted-foreground">
        {pending ? "처리 중…" : message}
      </p>
    </div>
  );
}
