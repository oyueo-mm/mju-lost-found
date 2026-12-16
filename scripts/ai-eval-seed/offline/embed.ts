// M-1 2단계: 벤치마크 게시글의 텍스트·이미지 임베딩을 앱과 같은 모델과 같은
// 입력(buildEmbeddingText, 이미지 바이트)으로 계산해 JSON 캐시에 쓴다. DB·
// 네트워크·유료 API 를 쓰지 않는다(모델은 scripts/downloadModel.mjs 가 받은
// models/ 아래 로컬 파일).
// Run with: npx tsx scripts/ai-eval-seed/offline/embed.ts <imageDir> <embeddings.json>
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { buildEmbeddingText, getEmbeddingProvider } from "@/lib/ai/embedding";
import { getImageEmbeddingProvider } from "@/lib/ai/imageEmbedding";
import { loadCorpus } from "./corpus";

export type EmbeddingCache = {
  textModel: string;
  imageModel: string;
  vectors: Record<string, { text: number[]; image: number[] | null }>;
};

const round = (v: number[]) => v.map((x) => Math.round(x * 1e6) / 1e6);

async function main() {
  const [imageDir, out] = process.argv.slice(2);
  if (!imageDir || !out) throw new Error("usage: embed.ts <imageDir> <embeddings.json>");
  const text = getEmbeddingProvider();
  const image = getImageEmbeddingProvider();
  const vectors: EmbeddingCache["vectors"] = {};
  const corpus = loadCorpus();
  for (const post of corpus.posts) {
    const textVector = await text.embed(buildEmbeddingText(post));
    let imageVector: number[] | null = null;
    if (post.image) {
      const bytes = await readFile(path.join(imageDir, `${post.board}-${post.id}.jpg`));
      imageVector = await image.embed(new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }));
    }
    vectors[post.key] = { text: round(textVector), image: imageVector && round(imageVector) };
  }
  const cache: EmbeddingCache = { textModel: text.name, imageModel: image.name, vectors };
  await writeFile(out, JSON.stringify(cache));
  console.log(`Embedded ${corpus.posts.length} posts (${Object.values(vectors).filter((v) => v.image).length} with image) -> ${out}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
