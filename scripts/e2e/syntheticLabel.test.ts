import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterAll, describe, expect, it } from "vitest";
import { SYNTHETIC_LABEL, fontSize, labelSynthetic, stripHeight } from "./syntheticLabel.mjs";

const sharp = createRequire(import.meta.url)("sharp");
const dir = mkdtempSync(join(tmpdir(), "synthetic-label-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("synthetic data strip on screenshots", () => {
  it("keeps the label on one line from 320px (1x) to 1440px (2x)", () => {
    for (const width of [320, 640, 780, 2880]) {
      const size = fontSize(width, SYNTHETIC_LABEL);
      expect(size).toBeGreaterThanOrEqual(10);
      expect(size * SYNTHETIC_LABEL.length).toBeLessThanOrEqual(width);
      expect(size).toBeLessThan(stripHeight(width));
    }
  });

  it("adds the strip above the image without covering it, and only once", async () => {
    const file = join(dir, "shot.png");
    writeFileSync(file, await sharp({ create: { width: 320, height: 100, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toBuffer());
    expect(await labelSynthetic(file)).toBe(true);
    const meta = await sharp(file).metadata();
    expect(meta.width).toBe(320);
    expect(meta.height).toBe(100 + stripHeight(320));
    const bottom = await sharp(file).extract({ left: 0, top: meta.height - 1, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    expect([...bottom]).toEqual([255, 255, 255]);
    expect(await labelSynthetic(file)).toBe(false);
    expect((await sharp(file).metadata()).height).toBe(meta.height);
  });
});
