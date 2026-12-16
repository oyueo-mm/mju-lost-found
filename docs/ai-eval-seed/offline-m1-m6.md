# M-1 오프라인 매칭 평가 · M-6 근접도 순위 (2026-12-16)

## 요약

- **M-1**: 249개 벤치마크(정답쌍 56, hard negative 87, no-match 50)를 DB·네트워크·유료 API 없이 다시 돌리는 평가 스크립트를 만들었다. 현재 척도(D3, `AI_SIMILARITY_SCALE_ID`)로 재현한 기준선이 2026-09-29 Preview 실측과 **R@5가 두 방향 모두 같다**(분실→습득 0.946, 습득→분실 0.964). no-match 표시율도 0.48로 같다(Preview: 0.35 최소값이 no-match 52%를 가림).
- **M-6**: 습득 시각·캠퍼스 근접도를 추천 *순서*에만, 그것도 최소값(0.35) 이상으로 화면에 보이는 후보끼리만 반영했다. 전후 비교에서 Top-1 0.813 → 0.830, MRR 0.877 → 0.888, R@5·표시 재현율은 그대로, **나빠진 쌍 0**. 화면의 AI 유사도 숫자와 최소값 판정은 바뀌지 않는다.

## 실행 방법

```bash
npx tsx scripts/ai-eval-seed/offline/render.ts <imageDir>                 # 합성 이미지 84장(sharp 전용 프로세스)
npx tsx scripts/ai-eval-seed/offline/embed.ts <imageDir> <embeddings.json> # 앱과 같은 모델(models/)로 임베딩
npx tsx scripts/ai-eval-seed/offline/benchmark.ts <embeddings.json>        # 기준선 vs 현재 앱 설정, 쌍별 변화
npx tsx scripts/ai-eval-seed/offline/benchmark.ts <embeddings.json> --grid # 가중치 후보 표
npx tsx scripts/ai-eval-seed/offline/benchmark.ts <embeddings.json> --candidate '{"poolK":5,"weights":{...}}'
node scripts/db/local-test-db.mjs run --reset -- npx tsx scripts/ai-eval-seed/offline/localdb-check.mts  # 실제 SQL 확인(로컬 임시 DB)
```

- 모델은 `node scripts/downloadModel.mjs`가 받는다(Hugging Face, 고정 리비전·SHA256 확인). 임베딩 캐시(약 2.4MB)는 다시 만들 수 있어 커밋하지 않는다.
- `benchmark.ts`는 수 초 안에 끝난다. 매칭 순위·척도·풀 크기를 바꾸는 PR은 이 표의 전후 비교를 PR 본문에 붙인다.
- 결과 원본: [offline-m1-m6-2026-12-16.json](offline-m1-m6-2026-12-16.json)(기준선·현재 설정, 쌍별 순위 포함).

## 방법

- 게시글: `ground-truth.json`의 id·역할과 seed 정의(`data.ts`·`data2.ts`·`data3.ts`)를 pairId·negId·noMatchId로 잇고, 제목·사진 유무가 ground truth와 정확히 같은지 확인한다(`corpus.ts`).
- 임베딩 입력: 앱과 같은 `buildEmbeddingText`(제목·본문·분류·장소)와 같은 합성 이미지 바이트.
- 순위: 반대 게시판에서 텍스트 cosine 상위 K ∪ 이미지 cosine 상위 K → `rankRecommendationCandidates`(앱과 **같은 함수**, `src/lib/recommendation/ranking.ts`) → 상위 5개.
- 지표: Top-1, R@3, R@5, MRR(두 방향 112개 목록), 혼동 글(hard negative·다른 쌍의 정답)이 정답 위에 온 목록 비율, 최소값 0.35 적용 뒤 정답이 보이는 비율, no-match 글에서 추천이 하나라도 보이는 비율(오탐 목록 비율).

## M-6 결과

| 변형 | Top-1 | R@3 | R@5 | MRR | 혼동 글이 정답 위 | 표시 재현율 | no-match 표시율 |
|---|---|---|---|---|---|---|---|
| 기준선(D3, 풀 5) | 0.813 | 0.938 | 0.955 | 0.877 | 0.221 | 0.929 | 0.48 |
| **채택(풀 5, 다른 캠퍼스 −0.1, 7일 내 습득 +0.03, 표시 후보끼리만)** | 0.830 | 0.938 | 0.955 | 0.888 | 0.221 | 0.929 | 0.48 |

- 좋아진 순위 3: P08 분실→습득 3→2, Q05 습득→분실 2→1, Q08 습득→분실 2→1. 나빠진 순위 0.
- 후보 표(`--grid`)는 평탄하다: 캠퍼스 감점 −0.05~−0.2, 날짜 가점 0.03~0.06, 기간 3~14일이 Top-1 0.830~0.839·MRR 0.888~0.892 범위다. 가장 작은 가중치를 골랐다. 개선 대부분은 캠퍼스 감점에서 나온다(날짜 가점만: MRR 0.879~0.883).
- **독립 검증 지적으로 고친 점(PR #95 첫 판)**: 처음에는 근접도로 순서를 바꾼 뒤 상위 5개를 자르고 그다음에 최소값을 적용해, 가점을 받은 최소값 미만 후보들이 보일 수 있던 후보를 밀어내 추천이 비는 경우가 있었다(예: 다른 캠퍼스 0.42 하나 + 같은 캠퍼스 0.33 다섯). 지금은 최소값 이상인 후보끼리만 순서를 바꾸고, 미만 후보는 그 뒤에 D3 순서로 붙는다. 첫 판의 R@5 0.964·MRR 0.900은 화면에 보이지 않는 최소값 미만 정답을 5위 안으로 끌어올린 몫이라 표시 재현율은 그때도 같았다. 풀 10은 이 수정 뒤 효과가 없어 빼고 기존 풀 5를 유지한다(pgvector LIMIT 변화 없음).

### 평가했지만 넣지 않은 것

| 후보 | 결과 | 판단 |
|---|---|---|
| 같은 장소(공식 장소명 기준) 가점 0.03~0.06 | 어떤 조합에서도 지표 변화 없음 | 넣지 않음(효과 없음, 복잡도만 늘어남) |
| 습득일이 분실일보다 2일 이상 앞서면 감점 −0.1 | MRR +0.006(Top-1 1건) | 넣지 않음: 실제로는 분실을 늦게 알아챈 사람이 알아챈 날을 적는 경우가 많아 정답을 밀어낼 위험이 크다 |

## 앱 변경

- `src/lib/recommendation/ranking.ts`: 순위 계산(순수 함수)·채택 값·캐시 식별자 `RECOMMENDATION_RANKING_ID`.
- `findCandidateCosines`가 같은 쿼리에서 캠퍼스와 KST 분실/습득 날짜(DATE 열, 없으면 시각의 KST 날짜)를 함께 돌려준다. 추가 쿼리 없음, pgvector LIMIT도 그대로(5).
- 추천 캐시는 식별자가 바뀌어 이전 행이 읽을 때 자연히 재계산된다(일괄 삭제·마이그레이션 없음).
- 날짜를 모르는 글·캠퍼스 값이 없는 글은 가감점 0(기존 D3 순서).

## 한계

- 합성 데이터다. 사진은 코드로 그린 이미지라 실제 사진의 이미지 유사도를 대표하지 않는다.
- seed는 배치마다 다른 시점에 만들어졌다. 여기서는 모든 배치를 한 기준 시각에 놓았으므로, 배치가 다른 글 사이의 날짜 간격은 Preview와 다를 수 있다(같은 배치 안 정답·혼동 글 간격은 seed와 같다).
- 데이터를 만든 사람이 정답을 알고 장소·시각을 정했다. 실제 글에서는 캠퍼스 기본값(인문캠퍼스)으로 남은 옛 글·잘못 고른 캠퍼스가 있을 수 있어 효과가 줄 수 있다. 감점은 순서만 바꾸고 숨기지 않으므로 그런 글도 목록에는 남는다.
- 검색(의미·이미지 검색)은 이 평가에 넣지 않았다. 검색은 기존 `evaluate-d3-249.ts`(Preview DB 필요)를 쓴다.
- **Preview 실사용 의존: 없음.** 다만 운영 반영 뒤 추천 클릭·반환 데이터로 다시 확인해야 한다(실제 효과 측정은 Production 출시 뒤).
