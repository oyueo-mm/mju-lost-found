// 단계 4 O-2: 사진 속 이름·학번·카드번호를 올리기 전에 가리는 도구의 계산부.
// 사진은 브라우저 안에서만 처리하고, 가린 결과만 새 File로 바꿔 기존 업로드
// 파이프라인(lib/images/client.ts: 1920px·WebP 재인코딩, 메타데이터 제거)으로
// 넘긴다. 원본은 올라가지 않는다(선택 단계에서 아직 업로드하지 않음).
//
// 가림은 거친 모자이크다: 가린 영역의 짧은 변이 블록 MASK_BLOCKS_ACROSS개를
// 넘지 않게 해 글자를 읽을 수 없게 한다(모자이크를 되돌려 읽을 만한 해상도가
// 남지 않는다).

// 사진 위 위치는 0~1 비율로 다룬다(화면 크기와 실제 픽셀 크기가 다르므로).
export type MaskRect = { x: number; y: number; w: number; h: number };

export const MASK_MIN_SIZE = 0.02; // 너무 작은(실수로 누른) 영역은 버린다
export const MASK_BLOCKS_ACROSS = 3;
export const MASK_MAX_DIMENSION = 1920; // 업로드 단계와 같은 긴 변 상한
export const MAX_MASKS = 20;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

// 끌기 시작점과 끝점(비율)으로 사각형을 만든다. 너무 작으면 null.
export function rectFromDrag(ax: number, ay: number, bx: number, by: number): MaskRect | null {
  const x1 = clamp01(Math.min(ax, bx));
  const y1 = clamp01(Math.min(ay, by));
  const x2 = clamp01(Math.max(ax, bx));
  const y2 = clamp01(Math.max(ay, by));
  if (x2 - x1 < MASK_MIN_SIZE || y2 - y1 < MASK_MIN_SIZE) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

// 비율 사각형을 실제 픽셀 사각형으로(정수, 그림 안으로 맞춤).
export function toPixels(rect: MaskRect, width: number, height: number) {
  const x = Math.floor(rect.x * width);
  const y = Math.floor(rect.y * height);
  const w = Math.max(1, Math.min(width - x, Math.ceil(rect.w * width)));
  const h = Math.max(1, Math.min(height - y, Math.ceil(rect.h * height)));
  return { x, y, w, h };
}

// 모자이크 블록 수: 짧은 변은 MASK_BLOCKS_ACROSS개, 긴 변은 같은 블록 크기로.
export function mosaicGrid(w: number, h: number): { cols: number; rows: number } {
  const block = Math.max(1, Math.min(w, h) / MASK_BLOCKS_ACROSS);
  return { cols: Math.max(1, Math.round(w / block)), rows: Math.max(1, Math.round(h / block)) };
}

export function scaledSize(width: number, height: number, max = MASK_MAX_DIMENSION) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export class MaskError extends Error {
  constructor() {
    super("Photo could not be masked");
    this.name = "MaskError";
  }
}

// 브라우저 전용: 사진에 모자이크를 그린 새 File(WebP)을 만든다.
export async function applyMasks(file: File, rects: MaskRect[]): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      const { width, height } = scaledSize(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2D canvas context unavailable");
      ctx.drawImage(bitmap, 0, 0, width, height);

      const tiny = document.createElement("canvas");
      const tctx = tiny.getContext("2d");
      if (!tctx) throw new Error("2D canvas context unavailable");
      for (const rect of rects.slice(0, MAX_MASKS)) {
        const p = toPixels(rect, width, height);
        const { cols, rows } = mosaicGrid(p.w, p.h);
        tiny.width = cols;
        tiny.height = rows;
        tctx.imageSmoothingEnabled = true;
        tctx.drawImage(canvas, p.x, p.y, p.w, p.h, 0, 0, cols, rows);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tiny, 0, 0, cols, rows, p.x, p.y, p.w, p.h);
        ctx.imageSmoothingEnabled = true;
      }

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
      if (!blob || !["image/webp", "image/png", "image/jpeg"].includes(blob.type)) throw new Error(`toBlob ${blob?.type ?? "null"}`);
      const ext = blob.type.split("/")[1];
      const base = file.name.replace(/\.[^.]*$/, "") || "photo";
      return new File([blob], `${base}-masked.${ext}`, { type: blob.type, lastModified: Date.now() });
    } finally {
      bitmap.close();
    }
  } catch (error) {
    console.error("Failed to mask photo:", error);
    throw new MaskError();
  }
}
