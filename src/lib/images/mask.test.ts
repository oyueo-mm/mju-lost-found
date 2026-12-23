import { describe, expect, it } from "vitest";

import { MASK_FILL, rectFromDrag, scaledSize, toPixels } from "./mask";

describe("사진 가림 계산 (O-2)", () => {
  it("끈 방향과 관계없이 사각형을 만들고, 사진 밖은 잘라 낸다", () => {
    const close = (r: ReturnType<typeof rectFromDrag>, e: [number, number, number, number]) => {
      expect(r).not.toBeNull();
      [r!.x, r!.y, r!.w, r!.h].forEach((v, i) => expect(v).toBeCloseTo(e[i], 9));
    };
    close(rectFromDrag(0.6, 0.5, 0.2, 0.1), [0.2, 0.1, 0.4, 0.4]);
    close(rectFromDrag(-0.2, 0.9, 0.3, 1.4), [0, 0.9, 0.3, 0.1]);
  });

  it("실수로 누른 작은 영역은 버린다", () => {
    expect(rectFromDrag(0.5, 0.5, 0.505, 0.7)).toBeNull();
    expect(rectFromDrag(0.5, 0.5, 0.5, 0.5)).toBeNull();
  });

  it("비율을 그림 안의 픽셀로 바꾼다", () => {
    expect(toPixels({ x: 0.9, y: 0.5, w: 0.2, h: 0.5 }, 1000, 800)).toEqual({ x: 900, y: 400, w: 100, h: 400 });
  });

  it("가린 곳은 불투명 단색(검정)으로 채운다: 모자이크는 숫자를 되살릴 수 있다", () => {
    expect(MASK_FILL).toBe("#000000");
    // 채우는 픽셀 사각형이 비율 사각형을 빠짐없이 덮는다(시작은 내림, 크기는 올림).
    const p = toPixels({ x: 0.3333, y: 0.25, w: 0.3333, h: 0.5 }, 1001, 801);
    expect(p.x).toBeLessThanOrEqual(0.3333 * 1001);
    expect(p.x + p.w).toBeGreaterThanOrEqual((0.3333 + 0.3333) * 1001);
    expect(p.y + p.h).toBeGreaterThanOrEqual(0.75 * 801);
  });

  it("업로드와 같은 긴 변 1920px 상한을 쓰고 키우지 않는다", () => {
    expect(scaledSize(4032, 3024)).toEqual({ width: 1920, height: 1440 });
    expect(scaledSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
});
