#!/usr/bin/env node
// Puts a visible "합성 데이터" strip on top of a screenshot, so a capture taken against the
// throw-away local database (synthetic counters) is never mistaken for real usage figures
// once it is shared on its own (2026-12-15 owner request).
//
//   node scripts/e2e/syntheticLabel.mjs <file.png|.jpg> [...]
//
// admin-stats-shots.mjs labels its own output. The strip is added above the image (nothing
// is covered) and a file whose first row is already the strip colour is left alone, so
// running it twice does not stack strips. Real-data captures (Preview) must NOT be labelled.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SYNTHETIC_LABEL = "합성 데이터 · 실제 이용 수치 아님";
const STRIP = { r: 180, g: 83, b: 9 }; // amber-700: white text passes 4.5:1
const HEX = "#b45309";

/** Strip height for an image `width` px wide (scales with the device pixel ratio). @param {number} width */
export function stripHeight(width) {
  return Math.min(72, Math.max(28, Math.round(width / 40)));
}

/** Font size that keeps `text` on one line within `width` (Hangul ≈ 1em wide). @param {number} width @param {string} text */
export function fontSize(width, text) {
  return Math.max(10, Math.floor(Math.min(stripHeight(width) * 0.55, (width * 0.9) / text.length)));
}

/** @param {string} s */
const xml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

/** Adds the strip to `file` in place. Returns false when the file already has it. @param {string} file @param {{ text?: string }} [opts] */
export async function labelSynthetic(file, { text = SYNTHETIC_LABEL } = {}) {
  const sharp = createRequire(join(ROOT, "package.json"))("sharp");
  const input = readFileSync(file);
  const { width, height } = await sharp(input).metadata();
  if (!width || !height) throw new Error(`${file}: not an image`);
  const firstRow = await sharp(input).extract({ left: 0, top: 0, width, height: 1 }).removeAlpha().raw().toBuffer();
  let labelled = true;
  for (let i = 0; i < firstRow.length; i += 3) {
    if (Math.abs(firstRow[i] - STRIP.r) > 3 || Math.abs(firstRow[i + 1] - STRIP.g) > 3 || Math.abs(firstRow[i + 2] - STRIP.b) > 3) { labelled = false; break; }
  }
  if (labelled) return false;
  const h = stripHeight(width);
  const size = fontSize(width, text);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}"><rect width="100%" height="100%" fill="${HEX}"/>`
    + `<text x="${Math.round(h / 2)}" y="${Math.round(h / 2 + size * 0.36)}" font-family="Noto Sans KR, Malgun Gothic, Apple SD Gothic Neo, WenQuanYi Zen Hei, sans-serif" font-size="${size}" font-weight="700" fill="#ffffff">${xml(text)}</text></svg>`;
  const out = sharp({ create: { width, height: height + h, channels: 3, background: STRIP } })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }, { input, top: h, left: 0 }]);
  const ext = extname(file).toLowerCase();
  writeFileSync(file, await (ext === ".jpg" || ext === ".jpeg" ? out.jpeg({ quality: 85 }) : out.png()).toBuffer());
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error("usage: syntheticLabel.mjs <file.png|.jpg> [...]"); process.exit(2); }
  let added = 0;
  for (const f of files) {
    if (!/\.(png|jpe?g)$/i.test(f)) { console.error(`skip (not png/jpg): ${f}`); continue; }
    if (await labelSynthetic(f)) added += 1; else console.log(`already labelled: ${f}`);
  }
  console.log(`labelled ${added} of ${files.length}`);
}
