// M-1 오프라인 매칭 평가: 249개 벤치마크 게시글을 DB 없이 다시 만든다.
//
// docs/ai-eval-seed/ground-truth.json 은 게시글 id·역할(정답쌍/hard negative/
// no-match)만 갖고 있고, 본문·장소·캠퍼스·시각은 seed 정의(data.ts·data2.ts·
// data3.ts)에만 있다. 여기서 두 쪽을 pairId·negId·noMatchId 로 잇고 제목이
// ground truth 와 정확히 같은지 확인한다(다르면 즉시 실패).
//
// 시각: seed 는 배치마다 다른 시점에 "지금으로부터 createdAgoH 시간 전"으로
// 만들어졌다. 여기서는 모든 배치를 하나의 기준 시각(SEED_NOW)에 놓는다. 같은
// 배치 안의 정답·혼동 게시글 사이 간격은 seed 와 같고, 배치가 다른 게시글
// 사이 간격만 실제 Preview 와 다를 수 있다(평가 문서에 한계로 적는다).
//
// 합성 데이터다: 실제 이용자 글·사진이 아니며 개인정보가 없다.
import { readFileSync } from "node:fs";
import path from "node:path";

import { NEGATIVES, PAIRS, type Board, type PostSpec } from "../data";
import { NEW_NEGATIVES, NEW_PAIRS, NO_MATCH, REUSED_IMAGES, REUSED_NEG_IDS, REUSED_PAIR_IDS } from "../data2";
import { NEGATIVES3, NO_MATCH3, PAIRS3 } from "../data3";

// 고정 기준 시각: 실행할 때마다 결과가 같도록 Date.now()를 쓰지 않는다.
export const SEED_NOW = Date.parse("2026-09-29T12:00:00+09:00");
const HOUR_MS = 3_600_000;

export type Role = "answer" | "hardNegative" | "noMatch";

export type CorpusPost = {
  key: string; // `${board}:${id}` -- ground-truth id 그대로
  board: Board;
  id: number;
  role: Role;
  batch: string;
  title: string;
  description: string;
  category: string;
  campus: string;
  location: string | null;
  createdAt: number;
  // 분실/습득 시각. seed 의 eventGapH 가 null 이면 모름(null).
  eventAt: number | null;
  image: PostSpec["image"] | null;
};

export type BenchmarkPair = {
  pairId: string;
  batch: string;
  difficulty: "easy" | "medium" | "hard";
  lost: number;
  found: number;
  // 정답보다 위에 오면 안 되는 게시글 id(반대 게시판 기준).
  confusers: { lost: number[]; found: number[] };
};

export type NoMatchSource = { noMatchId: string; board: Board; id: number; proximity: string | null };

export type Corpus = { posts: CorpusPost[]; pairs: BenchmarkPair[]; noMatch: NoMatchSource[]; summary: unknown };

type GtPost = { board: Board; id: number; title: string; batch: string; role: Role; pairId?: string; negId?: string; noMatchId?: string; hasImage: boolean };

function specForAnswer(pairId: string, board: Board): PostSpec {
  const fromNew = NEW_PAIRS.find((p) => p.pairId === pairId) ?? PAIRS3.find((p) => p.pairId === pairId);
  if (fromNew) return fromNew[board];
  const original = PAIRS.find((p) => p.pairId === pairId);
  if (!original) throw new Error(`No seed spec for pair ${pairId}`);
  const reusedKey = `${pairId}-${board}`;
  return REUSED_PAIR_IDS.includes(pairId) ? { ...original[board], image: REUSED_IMAGES[reusedKey] ?? original[board].image } : original[board];
}

function specForNegative(negId: string): PostSpec {
  const fromNew = NEW_NEGATIVES.find((n) => n.negId === negId) ?? NEGATIVES3.find((n) => n.negId === negId);
  if (fromNew) return fromNew.post;
  const original = NEGATIVES.find((n) => n.negId === negId);
  if (!original) throw new Error(`No seed spec for negative ${negId}`);
  return REUSED_NEG_IDS.includes(negId) ? { ...original.post, image: REUSED_IMAGES[negId] ?? original.post.image } : original.post;
}

function specForNoMatch(noMatchId: string): PostSpec {
  const found = NO_MATCH.find((m) => m.noMatchId === noMatchId) ?? NO_MATCH3.find((m) => m.noMatchId === noMatchId);
  if (!found) throw new Error(`No seed spec for no-match ${noMatchId}`);
  return found.post;
}

export function loadCorpus(root = process.cwd()): Corpus {
  const gt = JSON.parse(readFileSync(path.join(root, "docs", "ai-eval-seed", "ground-truth.json"), "utf8"));
  const posts: CorpusPost[] = (gt.posts as GtPost[]).map((p) => {
    const spec =
      p.role === "answer" ? specForAnswer(p.pairId!, p.board) : p.role === "hardNegative" ? specForNegative(p.negId!) : specForNoMatch(p.noMatchId!);
    if (spec.title !== p.title) throw new Error(`Title mismatch for ${p.board}:${p.id}: "${spec.title}" != "${p.title}"`);
    if (Boolean(spec.image) !== p.hasImage) throw new Error(`Image mismatch for ${p.board}:${p.id}`);
    const createdAt = SEED_NOW - spec.createdAgoH * HOUR_MS;
    return {
      key: `${p.board}:${p.id}`,
      board: p.board,
      id: p.id,
      role: p.role,
      batch: p.batch,
      title: spec.title,
      description: spec.description,
      category: spec.category,
      campus: spec.campus,
      location: spec.location,
      createdAt,
      eventAt: spec.eventGapH === null ? null : createdAt - spec.eventGapH * HOUR_MS,
      image: spec.image ?? null,
    };
  });
  const keys = new Set(posts.map((p) => p.key));
  if (keys.size !== posts.length) throw new Error("Duplicate post key in ground truth");

  type GtPair = { pairId: string; batch: string; difficulty: BenchmarkPair["difficulty"]; lost: { id: number }; found: { id: number }; crossPairConfusers?: { board: Board; id: number }[] };
  const negatives = gt.hardNegatives as { board: Board; id: number; confusableWith: string[] }[];
  const pairs: BenchmarkPair[] = (gt.pairs as GtPair[]).map((p) => {
    const confusers = { lost: [] as number[], found: [] as number[] };
    for (const n of negatives) if (n.confusableWith.includes(p.pairId)) confusers[n.board].push(n.id);
    for (const c of p.crossPairConfusers ?? []) if (!confusers[c.board].includes(c.id)) confusers[c.board].push(c.id);
    return { pairId: p.pairId, batch: p.batch, difficulty: p.difficulty, lost: p.lost.id, found: p.found.id, confusers };
  });
  const noMatch: NoMatchSource[] = (gt.noMatch as { noMatchId: string; board: Board; id: number; proximity?: string }[]).map((m) => ({
    noMatchId: m.noMatchId,
    board: m.board,
    id: m.id,
    proximity: m.proximity ?? null,
  }));
  return { posts, pairs, noMatch, summary: gt.summary };
}
