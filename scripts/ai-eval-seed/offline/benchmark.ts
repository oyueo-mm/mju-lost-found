// M-1 3단계: embed.ts 가 만든 임베딩으로 추천 순위를 다시 계산해 지표를 낸다.
// DB·네트워크·모델 없이 수 초 안에 끝나므로 매칭 변경마다 전후 비교에 쓴다.
//
// Run with:
//   npx tsx scripts/ai-eval-seed/offline/benchmark.ts <embeddings.json> [--grid] [--out result.json]
//
// 기본: 현재 앱 설정(근접도 없음)과 채택 후보(ADOPTED, 없으면 생략)를 비교한다.
// --grid: M-6 근접도 가중치 후보 전체를 돌려 표로 보여 준다(채택 판단용).
import { readFile, writeFile } from "node:fs/promises";

import { RECOMMENDATION_PROXIMITY_WEIGHTS, RECOMMENDATION_POOL_K } from "@/lib/recommendation/ranking";
import type { ProximityWeights } from "@/lib/recommendation/ranking";
import { loadCorpus } from "./corpus";
import { evaluateVariant, rankChanges, type Variant, type VariantResult } from "./evaluate-core";

const BASELINE: Variant = { name: "baseline(D3)", poolK: 5, weights: null };
const CURRENT: Variant = { name: "current-app", poolK: RECOMMENDATION_POOL_K, weights: RECOMMENDATION_PROXIMITY_WEIGHTS };

function grid(): Variant[] {
  const out: Variant[] = [];
  for (const poolK of [5, 10])
    for (const differentCampus of [0, -0.05, -0.1, -0.2])
      for (const withinWindow of [0, 0.03, 0.06])
        for (const windowDays of [3, 7, 14]) {
          if (withinWindow === 0 && windowDays !== 7) continue;
          const weights: ProximityWeights = { differentCampus, withinWindow, windowDays };
          const zero = !differentCampus && !withinWindow;
          out.push({ name: zero ? `d3-pool${poolK}` : `p${poolK} c${differentCampus} w${withinWindow}/${windowDays}d`, poolK, weights: zero ? null : weights });
        }
  return out;
}

const row = (r: VariantResult) =>
  `| ${r.variant.name} | ${r.overall.top1} | ${r.overall.recall3} | ${r.overall.recall5} | ${r.overall.mrr} | ${r.lostToFound.recall5} | ${r.foundToLost.recall5} | ${r.confuserAboveAnswer.rate} | ${r.shownRecall} | ${r.noMatchShownRate} |`;

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a, i) => !a.startsWith("--") && !["--out", "--candidate"].includes(args[i - 1]));
  if (!file) throw new Error("usage: benchmark.ts <embeddings.json> [--grid | --candidate <json>] [--out result.json]");
  const outIndex = args.indexOf("--out");
  const out = outIndex >= 0 ? args[outIndex + 1] : null;
  const { vectors } = JSON.parse(await readFile(file, "utf8"));
  const corpus = loadCorpus();

  // --candidate '{"poolK":10,"weights":{...}}': 앱 상수를 바꾸기 전에 한 후보만 쌍별로 비교한다.
  const candidateIndex = args.indexOf("--candidate");
  const candidate: Variant | null =
    candidateIndex >= 0 ? { name: "candidate", ...(JSON.parse(args[candidateIndex + 1]) as Omit<Variant, "name">) } : null;
  const variants = args.includes("--grid") ? [BASELINE, ...grid()] : [BASELINE, candidate ?? CURRENT];
  const results = variants.map((v) => evaluateVariant(corpus, vectors, v));
  const base = results[0];

  console.log("| 변형 | Top-1 | R@3 | R@5 | MRR | R@5 분실→습득 | R@5 습득→분실 | 혼동글이 정답 위 | 표시 재현율(≥0.35) | no-match 표시율 |");
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  const sorted = args.includes("--grid") ? [base, ...results.slice(1).sort((a, b) => b.overall.mrr - a.overall.mrr || b.overall.recall5 - a.overall.recall5)] : results;
  for (const r of sorted.slice(0, args.includes("--grid") ? 25 : sorted.length)) console.log(row(r));

  if (!args.includes("--grid")) {
    const changes = rankChanges(base, results[1]);
    console.log(`\n좋아진 순위 ${changes.better.length}: ${changes.better.join(", ") || "-"}`);
    console.log(`나빠진 순위 ${changes.worse.length}: ${changes.worse.join(", ") || "-"}`);
    console.log("\n배치별 R@5(기준 → 현재):");
    for (const batch of Object.keys(base.byBatch)) console.log(`  ${batch}: ${base.byBatch[batch].recall5} → ${results[1].byBatch[batch].recall5} (n=${base.byBatch[batch].n})`);
    console.log("난이도별 R@5(기준 → 현재):");
    for (const d of Object.keys(base.byDifficulty)) console.log(`  ${d}: ${base.byDifficulty[d].recall5} → ${results[1].byDifficulty[d].recall5} (n=${base.byDifficulty[d].n})`);
  }
  if (out) {
    await writeFile(out, JSON.stringify({ benchmark: corpus.summary, results: args.includes("--grid") ? sorted.map(({ ranks: _ranks, ...r }) => r) : results }, null, 2));
    console.log(`Wrote ${out}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
