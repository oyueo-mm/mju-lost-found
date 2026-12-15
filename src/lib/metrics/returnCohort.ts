// 반환 코호트 (R-1, docs/SERVICE_IMPROVEMENT_CANDIDATES.md): of the posts
// registered in a period, how many were marked done (찾음 / 완료) and how
// long that took, by registration week (KST, from Monday) and by kind.
//
// Read from what the service already keeps -- the posts' registration time
// and current status, and the first status change into done
// (PostStatusChange) -- so nothing new is collected. Aggregates only: no
// post id, title or author leaves the loader.
//
// Limits, kept honest rather than guessed:
// - "Done" is the author's own mark (or an institution's 반환 처리), not a
//   confirmed hand-over. A post marked done and put back is not done.
// - Status history began on its own day (sinceLabel("completed")): a post
//   marked done with no history row has no known completion time. It counts
//   as done but is left out of the time figures and the within-N rates.
// - Posts deleted by their authors (removed) are left out; a post deleted
//   for good leaves no row to count.
// - Every post counts, the ones staff registered too (most 습득물): the
//   same posts every visitor sees on the boards.

export const COHORT_MAX_POSTS = 20_000; // per board; the loader reads the oldest first and says when it cut
export const COHORT_MIN_TIME_SAMPLE = 5; // fewer completion times than this: no median / p75
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * HOUR_MS;

export type CohortPost = {
  type: "lost" | "found";
  createdAt: number; // ms
  campus: string;
  custody: boolean; // 습득물 an institution keeps (always false for 분실물)
  done: boolean; // current status is 찾음 / 완료
  doneAt: number | null; // first status change into done (null: unknown or not done)
};

export type WithinRate = { n: number; d: number }; // done within N days / posts old enough (time known)
export type CohortStats = {
  posts: number;
  done: number;
  timeUnknown: number; // done, completion time unknown (before status history)
  within7: WithinRate;
  within30: WithinRate;
  times: number; // completion times known
  medianHours: number | null; // null: fewer than COHORT_MIN_TIME_SAMPLE times
  p75Hours: number | null;
};
export type CohortGroupKey = "lost" | "found" | "found_custody" | "found_self" | `campus:${string}`;
export type ReturnCohorts = {
  total: CohortStats;
  weeks: ({ week: string } & CohortStats)[]; // registration week (KST Monday), oldest first
  groups: ({ key: CohortGroupKey } & CohortStats)[];
  truncated?: boolean; // the loader read only the oldest posts of a very long range
};

// Nearest-rank percentile of sorted values.
function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

export function cohortStatsOf(posts: CohortPost[], now: number): CohortStats {
  const durations: number[] = [];
  const within = (days: number): WithinRate => {
    const r = { n: 0, d: 0 };
    for (const p of posts) {
      if (p.createdAt + days * DAY_MS > now) continue; // too young to tell
      if (p.done && p.doneAt === null) continue; // done, but when is unknown
      r.d++;
      if (p.done && p.doneAt !== null && p.doneAt - p.createdAt <= days * DAY_MS) r.n++;
    }
    return r;
  };
  let done = 0;
  let timeUnknown = 0;
  for (const p of posts) {
    if (!p.done) continue;
    done++;
    if (p.doneAt === null) timeUnknown++;
    else durations.push(Math.max(0, p.doneAt - p.createdAt) / HOUR_MS);
  }
  durations.sort((a, b) => a - b);
  const enough = durations.length >= COHORT_MIN_TIME_SAMPLE;
  return {
    posts: posts.length,
    done,
    timeUnknown,
    within7: within(7),
    within30: within(30),
    times: durations.length,
    medianHours: enough ? percentile(durations, 0.5) : null,
    p75Hours: enough ? percentile(durations, 0.75) : null,
  };
}

// KST Monday ("YYYY-MM-DD") of the week a time falls in.
export function kstWeekOf(ms: number): string {
  const kst = new Date(ms + KST_OFFSET_MS);
  const back = (kst.getUTCDay() + 6) % 7; // days since Monday
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() - back)).toISOString().slice(0, 10);
}

export function returnCohortsOf(posts: CohortPost[], now: number): ReturnCohorts {
  const byWeek = new Map<string, CohortPost[]>();
  for (const p of posts) {
    const week = kstWeekOf(p.createdAt);
    byWeek.set(week, [...(byWeek.get(week) ?? []), p]);
  }
  const groups: [CohortGroupKey, (p: CohortPost) => boolean][] = [
    ["lost", (p) => p.type === "lost"],
    ["found", (p) => p.type === "found"],
    ["found_custody", (p) => p.type === "found" && p.custody],
    ["found_self", (p) => p.type === "found" && !p.custody],
  ];
  const campuses = [...new Set(posts.map((p) => p.campus))].sort((a, b) => a.localeCompare(b));
  for (const campus of campuses) groups.push([`campus:${campus}`, (p) => p.campus === campus]);
  return {
    total: cohortStatsOf(posts, now),
    weeks: [...byWeek.keys()].sort().map((week) => ({ week, ...cohortStatsOf(byWeek.get(week)!, now) })),
    groups: groups.map(([key, test]) => ({ key, ...cohortStatsOf(posts.filter(test), now) })).filter((g) => g.posts > 0),
  };
}

// "3시간", "2.5일": a completion time for the dashboard.
export function durationText(hours: number): string {
  if (hours < 1) return "1시간 미만";
  if (hours < 48) return `${Math.round(hours)}시간`;
  const days = hours / 24;
  return `${days < 10 ? days.toFixed(1).replace(/\.0$/, "") : Math.round(days)}일`;
}
