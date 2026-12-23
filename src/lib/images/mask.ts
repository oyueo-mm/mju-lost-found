// 단계 4 O-2: 사진 속 이름·학번·카드번호를 올리기 전에 가리는 도구의 계산부.
// 사진은 브라우저 안에서만 처리하고, 가린 결과만 새 File로 바꿔 기존 업로드
// 파이프라인(lib/images/client.ts: 1920px·WebP 재인코딩, 메타데이터 제거)으로
// 넘긴다. 원본은 올라가지 않는다(선택 단계에서 아직 업로드하지 않음).
//
// 가림은 단색 채우기다(MASK_FILL). 모자이크는 정해진 글꼴의 숫자(학번 등)를
// 블록 평균값으로 다시 맞힐 수 있어(독립 검증, PR #75) 쓰지 않는다. 편집 화면에
// 보이는 검은 상자와 결과물이 같다.

// 사진 위 위치는 0~1 비율로 다룬다(화면 크기와 실제 픽셀 크기가 다르므로).
export type MaskRect = { x: number; y: number; w: number; h: number };

export const MASK_MIN_SIZE = 0.02; // 너무 작은(실수로 누른) 영역은 버린다
export const MASK_FILL = "#000000";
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
  // Round the start down and the end up, so the filled pixels always cover
  // the whole box (rounding the size alone could leave a one-pixel strip).
  const x = Math.floor(rect.x * width);
  const y = Math.floor(rect.y * height);
  const x2 = Math.min(width, Math.ceil((rect.x + rect.w) * width));
  const y2 = Math.min(height, Math.ceil((rect.y + rect.h) * height));
  return { x, y, w: Math.max(1, x2 - x), h: Math.max(1, y2 - y) };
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

// 브라우저 전용: 가린 곳을 단색으로 채운 새 File(WebP)을 만든다.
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

      // Opaque fill: nothing of the covered pixels survives (no blur or mosaic
      // average left to read digits back from).
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = MASK_FILL;
      for (const rect of rects.slice(0, MAX_MASKS)) {
        const p = toPixels(rect, width, height);
        ctx.fillRect(p.x, p.y, p.w, p.h);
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
