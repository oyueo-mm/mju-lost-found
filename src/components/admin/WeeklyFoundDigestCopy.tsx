"use client";

import { useState } from "react";
import { qrButton } from "./QrResult";

// E-2: 서버가 만든 주간 습득물 요약 글을 그대로 보여 주고 복사만 한다.
// 글은 캠퍼스·분류별 건수와 고정 UTM 링크뿐이라 편집 기능은 두지 않는다.
export function WeeklyFoundDigestCopy({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <div className="flex flex-col gap-2">
      <textarea
        readOnly
        value={text}
        rows={Math.min(10, text.split("\n").length + 1)}
        aria-label="주간 습득물 요약 글"
        data-weekly-digest
        className="w-full resize-none rounded-lg border border-border bg-muted/40 p-3 text-sm text-foreground"
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={`${qrButton} border-primary bg-primary text-primary-foreground hover:bg-primary/90`}
          onClick={async () => {
            try { await navigator.clipboard.writeText(text); setState("copied"); }
            catch { setState("failed"); }
          }}
        >{state === "copied" ? "복사됨" : "글 복사"}</button>
        {state === "failed" && <p role="alert" className="text-xs text-destructive">복사하지 못했습니다. 글을 직접 선택해 복사해 주세요.</p>}
      </div>
    </div>
  );
}
