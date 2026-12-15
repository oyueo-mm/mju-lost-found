import { describe, expect, it } from "vitest";

import { MASK_BLOCKS_ACROSS, mosaicGrid, rectFromDrag, scaledSize, toPixels } from "./mask";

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

  it("짧은 변에 블록이 몇 개만 남는 거친 모자이크로 만든다", () => {
    expect(mosaicGrid(600, 90)).toEqual({ cols: 20, rows: MASK_BLOCKS_ACROSS });
    expect(mosaicGrid(30, 300)).toEqual({ cols: MASK_BLOCKS_ACROSS, rows: 30 });
    expect(mosaicGrid(1, 1)).toEqual({ cols: 1, rows: 1 });
  });

  it("업로드와 같은 긴 변 1920px 상한을 쓰고 키우지 않는다", () => {
    expect(scaledSize(4032, 3024)).toEqual({ width: 1920, height: 1440 });
    expect(scaledSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
});
