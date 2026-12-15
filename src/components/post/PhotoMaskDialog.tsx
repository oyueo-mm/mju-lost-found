"use client";

import { useEffect, useId, useRef, useState } from "react";

import { applyMasks, MAX_MASKS, rectFromDrag, type MaskRect } from "@/lib/images/mask";
import { useI18n } from "@/lib/i18n/client";

// 단계 4 O-2: 올리기 전 사진에서 이름·학번·카드번호를 끌어서 가리는 창.
// 사진은 브라우저 밖으로 나가지 않고, "가리기 적용"을 누르면 네모를 검은색으로
// 채운 새 파일로 갤러리의 그 사진을 바꾼다(lib/images/mask.ts). 화면의 네모도
// 결과와 같은 불투명 검정이다. 이미 올린 사진은
// 여기서 고치지 않는다(지우고 다시 추가).
//
// 화면: 네이티브 <dialog>(showModal: 포커스 가두기·Esc 닫기). 사진 위에서
// 손가락·마우스로 끌면 사각형이 생기고(touch-action: none으로 스크롤과
// 분리), 되돌리기·취소·적용 버튼은 44px 이상.
export function PhotoMaskDialog({
  file,
  previewUrl,
  onApply,
  onClose,
}: {
  file: File;
  previewUrl: string;
  onApply: (masked: File) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [rects, setRects] = useState<MaskRect[]>([]);
  const [draft, setDraft] = useState<MaskRect | null>(null);
  const start = useRef<{ x: number; y: number; pointer: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const d = dialogRef.current;
    if (d && typeof d.showModal === "function" && !d.open) d.showModal();
  }, []);

  const point = (event: React.PointerEvent) => {
    const box = surfaceRef.current!.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (busy || rects.length >= MAX_MASKS || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const p = point(event);
    start.current = { ...p, pointer: event.pointerId };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s || s.pointer !== event.pointerId) return;
    const p = point(event);
    setDraft(rectFromDrag(s.x, s.y, p.x, p.y));
  };
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s || s.pointer !== event.pointerId) return;
    start.current = null;
    const p = point(event);
    const rect = rectFromDrag(s.x, s.y, p.x, p.y);
    setDraft(null);
    if (rect) setRects((all) => [...all, rect]);
  };

  const apply = async () => {
    if (rects.length === 0) return;
    setBusy(true);
    setFailed(false);
    try {
      const masked = await applyMasks(file, rects);
      onApply(masked);
      dialogRef.current?.close();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const box = (r: MaskRect) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
  const BUTTON =
    "min-h-11 rounded-full px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-40";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      data-photo-mask-dialog
      className="m-auto max-h-[100dvh] w-[min(40rem,100vw)] rounded-none border-0 bg-card p-0 text-foreground shadow-lg backdrop:bg-black/70 sm:w-[min(40rem,calc(100vw-1.5rem))] sm:rounded-card sm:border sm:border-border"
    >
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-col gap-1">
          <h2 id={`${id}-title`} className="text-base font-semibold">
            {t("imageManager.maskTitle")}
          </h2>
          <p className="text-sm leading-relaxed break-keep text-muted-foreground">{t("imageManager.maskHelp")}</p>
        </div>
        <div className="flex justify-center rounded-card bg-muted">
          <div
            ref={surfaceRef}
            className="relative w-fit cursor-crosshair touch-none select-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              start.current = null;
              setDraft(null);
            }}
            data-photo-mask-surface
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- local blob: object URL being edited. */}
            <img src={previewUrl} alt={t("imageManager.selectedPreview")} draggable={false} className="block max-h-[min(60dvh,36rem)] max-w-full object-contain" />
            {rects.map((r, i) => (
              <span key={i} aria-hidden className="absolute bg-black ring-2 ring-white" style={box(r)} data-photo-mask-rect />
            ))}
            {draft && <span aria-hidden className="absolute border-2 border-dashed border-white bg-black/40" style={box(draft)} />}
          </div>
        </div>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {failed ? <span className="text-destructive">{t("imageManager.maskFailed")}</span> : t("imageManager.maskCount", { count: rects.length })}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={() => setRects((all) => all.slice(0, -1))} disabled={busy || rects.length === 0} className={`${BUTTON} mr-auto text-foreground hover:bg-muted`}>
            {t("imageManager.maskUndo")}
          </button>
          <button type="button" onClick={() => dialogRef.current?.close()} disabled={busy} className={`${BUTTON} border border-border text-foreground hover:bg-muted`}>
            {t("imageManager.maskCancel")}
          </button>
          <button type="button" onClick={apply} disabled={busy || rects.length === 0} className={`${BUTTON} bg-primary text-primary-foreground hover:opacity-90`} data-photo-mask-apply>
            {t("imageManager.maskApply")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
