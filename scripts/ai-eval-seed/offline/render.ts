// M-1 1단계: 벤치마크 게시글 중 사진이 있는 글(84개)의 합성 이미지를
// <imageDir>/<board>-<id>.jpg 로 그린다. 그리기만 한다 -- sharp 와
// @huggingface/transformers 를 한 프로세스에 함께 올리면 이미지 임베딩이
// 깨지므로(render-query-images.ts 참고) 임베딩은 embed.ts 가 따로 한다.
// Run with: npx tsx scripts/ai-eval-seed/offline/render.ts <imageDir>
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { renderJpeg } from "../images";
import { loadCorpus } from "./corpus";

async function main() {
  const outDir = process.argv[2];
  if (!outDir) throw new Error("usage: render.ts <imageDir>");
  await mkdir(outDir, { recursive: true });
  let n = 0;
  for (const post of loadCorpus().posts) {
    if (!post.image) continue;
    await writeFile(path.join(outDir, `${post.board}-${post.id}.jpg`), await renderJpeg(post.image));
    n++;
  }
  console.log(`Rendered ${n} images to ${outDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
