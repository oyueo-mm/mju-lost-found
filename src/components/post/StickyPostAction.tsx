"use client";

import { useEffect, useState, type ReactNode } from "react";

// 상세 하단 고정 행동 버튼 (X-4, docs/SERVICE_IMPROVEMENT_CANDIDATES.md 4-7):
// on a phone, once the page's main action (채팅하기 / 단체에 문의하기, the
// element with `watchId`) has scrolled out of view, the same action stays
// reachable in a bar just above the bottom tab bar. It shows nothing while
// the main action is on screen, so the two are never both visible, and
// never from md up (no bottom tab bar there; the column's button stays put).
//
// z-30 keeps it under the share sheet (z-60), its backdrop (z-50) and the
// tab bar (z-40); the bar sits above the tab bar's 3.75rem like BoardFab.
export function StickyPostAction({ watchId, children }: { watchId: string; children: ReactNode }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const target = document.getElementById(watchId);
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!entry.isIntersecting), { threshold: 0 });
    observer.observe(target);
    return () => observer.disconnect();
  }, [watchId]);

  if (!visible) return null;
  return (
    <div
      data-post-sticky-action
      className="fixed inset-x-0 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-30 border-t border-border bg-card/95 px-4 py-2 backdrop-blur-sm md:hidden"
    >
      <div className="mx-auto max-w-4xl [&>*]:w-full [&_button]:w-full [&_a]:w-full">{children}</div>
    </div>
  );
}
