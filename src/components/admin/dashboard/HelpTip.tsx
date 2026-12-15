"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { InfoIcon } from "@/components/icons";

// A metric's longer definition behind one small (i) button, so the dashboard
// shows the meaning first and the counting rules only on request. A native
// <details>: it works without JavaScript and announces its state; with it,
// Escape and a tap outside close it. Wide screens get a popover under the
// button, phones a sheet along the bottom edge.
export function HelpTip({ label, children, align = "end" }: { label: string; children: ReactNode; align?: "start" | "end" }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const details = ref.current;
    if (!details) return;
    const close = (focus: boolean) => {
      if (!details.open) return;
      details.open = false;
      if (focus) details.querySelector("summary")?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!details.contains(event.target as Node)) close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(details.contains(document.activeElement));
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return (
    <details ref={ref} className="relative inline-flex shrink-0 align-middle" data-help>
      <summary
        aria-label={`${label} 도움말`}
        title={`${label} 도움말`}
        className="inline-flex size-7 cursor-pointer list-none items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-details-marker]:hidden"
      >
        <InfoIcon className="size-4" aria-hidden />
      </summary>
      <div
        role="note"
        aria-label={`${label} 도움말`}
        className={`z-40 max-h-[60dvh] overflow-y-auto rounded-card border border-border bg-card p-4 text-left text-xs font-normal leading-relaxed text-muted-foreground shadow-lg [&_b]:font-semibold [&_b]:text-foreground [&_li]:mt-1 [&_ul]:list-disc [&_ul]:pl-4 max-md:fixed max-md:inset-x-3 max-md:bottom-3 md:absolute md:top-full md:mt-1 md:w-96 ${align === "end" ? "md:right-0" : "md:left-0"}`}
      >
        <p className="mb-1.5 text-sm font-semibold text-foreground">{label}</p>
        {children}
      </div>
    </details>
  );
}
