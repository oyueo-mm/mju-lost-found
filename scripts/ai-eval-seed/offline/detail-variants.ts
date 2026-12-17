// N-2 카테고리별 질문지 효과 측정(M-1 오프라인 평가 위에서).
//
// embed.ts 가 만든 기준 임베딩을 받아, *분실 게시판* 글의 설명만 바꾼 변형마다
// 텍스트 임베딩을 다시 계산해 변형별 캐시를 쓴다. 습득 글·이미지는 그대로다.
// 그다음 benchmark.ts 로 변형마다 같은 지표를 낸다(docs/ai-eval-seed/stage5-n2-details.md).
//
//   original        설명 그대로(기준)
//   minimal         설명 없이 제목·분류·장소만 쓴 짧은 분실글
//   minimal+details minimal 에 질문지 줄만 더함: 원래 설명에 있던 표현 중 질문지
//                   칩으로 고를 수 있는 값만(extractDetailSelection) -- "짧게 쓰고
//                   칩만 누른" 글을 흉내 낸다
//   original+details 설명 + 질문지 줄(이미 자세히 쓴 사람이 칩도 누른 경우, 형식이
//                   해가 되지 않는지)
//
// Run with: npx tsx scripts/ai-eval-seed/offline/detail-variants.ts <base-embeddings.json> <outDir>
// DB·유료 API 를 쓰지 않는다(모델은 scripts/downloadModel.mjs 가 받은 로컬 파일).
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { buildEmbeddingText, getEmbeddingProvider } from "@/lib/ai/embedding";
import { planCategoryMigration } from "@/lib/posts/categoryMigration";
import { extractDetailSelection, formatDetailLine } from "@/lib/posts/detailQuestions";
import { loadCorpus, type CorpusPost } from "./corpus";
import type { EmbeddingCache } from "./embed";

export const DETAIL_VARIANTS = ["original", "minimal", "minimal+details", "original+details"] as const;
type DetailVariant = (typeof DETAIL_VARIANTS)[number];

export function detailLineFor(post: CorpusPost): string {
  const plan = planCategoryMigration({ category: post.category, title: post.title, description: post.description });
  const code = plan.autoCategoryCode ?? plan.suggestion?.category ?? null;
  return formatDetailLine(extractDetailSelection(`${post.title} ${post.description}`, code));
}

export function variantDescription(post: CorpusPost, variant: DetailVariant): string {
  if (post.board !== "lost" || variant === "original") return post.description;
  const line = detailLineFor(post);
  if (variant === "minimal") return "";
  if (variant === "minimal+details") return line;
  return line ? `${post.description}\n${line}` : post.description;
}

const round = (v: number[]) => v.map((x) => Math.round(x * 1e6) / 1e6);

async function main() {
  const [baseFile, outDir] = process.argv.slice(2);
  if (!baseFile || !outDir) throw new Error("usage: detail-variants.ts <base-embeddings.json> <outDir>");
  const base = JSON.parse(await readFile(baseFile, "utf8")) as EmbeddingCache;
  const text = getEmbeddingProvider();
  const corpus = loadCorpus();
  const lost = corpus.posts.filter((p) => p.board === "lost");
  const withLine = lost.filter((p) => detailLineFor(p)).length;
  console.log(`분실글 ${lost.length}개 중 질문지 값이 하나라도 나온 글 ${withLine}개`);
  for (const variant of DETAIL_VARIANTS) {
    const vectors: EmbeddingCache["vectors"] = {};
    for (const post of corpus.posts) {
      if (post.board !== "lost" || variant === "original") {
        vectors[post.key] = base.vectors[post.key];
        continue;
      }
      const vector = await text.embed(buildEmbeddingText({ ...post, description: variantDescription(post, variant) }));
      vectors[post.key] = { text: round(vector), image: base.vectors[post.key].image };
    }
    const out = path.join(outDir, `details-${variant.replace("+", "-")}.json`);
    await writeFile(out, JSON.stringify({ ...base, vectors }));
    console.log(`${variant} -> ${out}`);
  }
}

if (process.argv[1]?.endsWith("detail-variants.ts")) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
