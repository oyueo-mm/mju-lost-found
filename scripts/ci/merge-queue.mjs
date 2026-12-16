/**
 * Merge queue planning for MJU Find (docs/operations/DELIVERY-POLICY.md §5). Pure functions, no network. Ported from
 * YachtLab scripts/ci/merge-queue.mjs and reduced to what fits here: the `vercel` ruleset is not strict (no
 * up-to-date requirement) and the owner merges by hand, so there is no update-branch or auto-merge step. The plan says
 * who acts next on every open PR and in which order the ready ones should be offered to the owner (one batch, one
 * message), plus the files several PRs change at once (coordination hint for the lead thread).
 */

/** Who has to act next. */
export const CAUSES = {
  fix: "작성 스레드 수정",
  hold: "보류(Draft·라벨·닫힘·대상 브랜치)",
  verify: "독립 검증 기록 필요",
  ci: "CI 진행·대기",
  github: "GitHub 계산 중",
  owner: "소유자 병합 가능",
};

const CODE_CAUSE = {
  conflict: "fix", "ci-failed": "fix", "verification-failed": "fix", "open-blockers": "fix",
  closed: "hold", draft: "hold", "hold-label": "hold", "wrong-base": "hold",
  "verification-missing": "verify", "verification-stale": "verify", "verification-weaker": "verify", "verification-unreadable": "verify",
  "ci-missing": "ci", "ci-running": "ci", "mergeable-unknown": "github",
  "dependency-open": "hold", "dependency-closed": "fix", "dependency-unreadable": "github",
};
export const PRIORITY = ["fix", "hold", "verify", "ci", "github", "owner"];
export const ACT_CAUSES = new Set(["fix", "verify", "owner"]);

export function primaryCause(r) {
  const codes = [...(r.blockers ?? []), ...(r.waiting ?? [])].map((x) => x.code);
  if (r.automation) return { cause: "hold", codes: ["automation", ...codes] };
  if (!codes.length) return { cause: "owner", codes };
  const causes = new Set(codes.map((c) => CODE_CAUSE[c] ?? "fix"));
  return { cause: PRIORITY.find((c) => causes.has(c)) ?? "fix", codes };
}

const DOC_PATH = /^(docs\/|[^/]+\.md$)/;
export function isLight(r, files) {
  return r.risk === "low" && files.length > 0 && files.every((f) => DOC_PATH.test(f));
}

/** Pairs of open PRs that change the same file, and files that three or more PRs change. */
export function fileOverlap(filesByPr) {
  const owners = new Map();
  for (const [pr, files] of Object.entries(filesByPr)) for (const f of files) owners.set(f, [...(owners.get(f) ?? []), Number(pr)]);
  const pairs = new Map();
  for (const [f, prs] of owners) for (let i = 0; i < prs.length; i += 1) for (let j = i + 1; j < prs.length; j += 1) {
    const key = `${Math.min(prs[i], prs[j])}-${Math.max(prs[i], prs[j])}`;
    pairs.set(key, [...(pairs.get(key) ?? []), f]);
  }
  return {
    pairs: [...pairs].map(([k, files]) => ({ a: Number(k.split("-")[0]), b: Number(k.split("-")[1]), files })).sort((x, y) => y.files.length - x.files.length || x.a - y.a),
    hot: [...owners].filter(([, prs]) => prs.length >= 3).map(([file, prs]) => ({ file, prs })).sort((x, y) => y.prs.length - x.prs.length),
  };
}

/**
 * Ready PRs first (light docs PRs together, then code by the time they became ready), then everything else by cause.
 * Two ready PRs that touch the same file are flagged: merge the first, then re-check the second (`clash`).
 */
export function planQueue(results, filesByPr = {}) {
  const enriched = results.map((r) => ({ ...r, ...primaryCause(r), light: isLight(r, filesByPr[r.number] ?? []) }));
  const ready = enriched.filter((r) => r.cause === "owner")
    .sort((a, b) => Number(b.light) - Number(a.light) || String(a.since ?? "9").localeCompare(String(b.since ?? "9")) || a.number - b.number);
  const overlap = fileOverlap(Object.fromEntries(results.map((r) => [r.number, filesByPr[r.number] ?? []])));
  const shares = (n, m) => overlap.pairs.find((p) => (p.a === n && p.b === m) || (p.a === m && p.b === n))?.files ?? [];
  const queue = ready.map((r, i) => ({
    position: i + 1, number: r.number, title: r.title ?? "", risk: r.risk, light: r.light, since: r.since ?? null,
    clash: ready.slice(0, i).flatMap((p) => shares(p.number, r.number)).slice(0, 3),
  }));
  const attention = enriched.filter((r) => r.cause !== "owner")
    .map((r) => ({ number: r.number, title: r.title ?? "", cause: r.cause, codes: r.codes, risk: r.risk }))
    .sort((a, b) => PRIORITY.indexOf(a.cause) - PRIORITY.indexOf(b.cause) || a.number - b.number);
  return { queue, attention, overlap };
}

export function renderPlan(plan) {
  const lines = ["### 병합 계획 (읽기 전용, 병합은 소유자)", ""];
  if (plan.queue.length) {
    lines.push("| 순서 | PR | 위험도 | 종류 | 앞선 PR과 겹치는 파일 |", "|---|---|---|---|---|");
    for (const q of plan.queue) lines.push(`| ${q.position} | #${q.number} ${String(q.title).slice(0, 40).replace(/\|/g, "/")} | ${q.risk} | ${q.light ? "문서" : "코드"} | ${q.clash.length ? q.clash.join(", ") + " (앞 PR 병합 뒤 재확인)" : "—"} |`);
  } else lines.push("소유자 병합 가능한 PR 없음.");
  if (plan.attention.length) {
    lines.push("", "**먼저 처리할 PR:**");
    const by = {};
    for (const a of plan.attention) (by[a.cause] ??= []).push(a);
    for (const c of PRIORITY) if (by[c]) lines.push(`- ${CAUSES[c]}: ${by[c].map((a) => `#${a.number}(${a.codes.join("/")})`).join(", ")}`);
  }
  if (plan.overlap.hot.length) lines.push("", `여러 PR이 함께 바꾸는 파일: ${plan.overlap.hot.slice(0, 5).map((h) => `${h.file} ← ${h.prs.map((n) => "#" + n).join(",")}`).join("; ")}`);
  return lines.join("\n");
}
