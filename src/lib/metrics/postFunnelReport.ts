import { FUNNEL_STEPS, type FunnelStep } from "./postFunnel";

// 게시글 등록 전환, step to step: for each column (board x entry cohort),
// how many attempts reached each stage, how many of the previous stage's
// attempts went on (rate) and how many stopped there (drop). The previous
// stage is the one each step requires (lib/metrics/postFunnel.ts
// funnelPrerequisite): for a member the login stages do not apply and
// completion follows the register click directly. Totals only -- the
// counters (post_funnel.v1.<board>.<cohort>.<step>) hold no attempt, user
// or content values.

export const FUNNEL_PREFIX = "post_funnel.v1.";
export const FUNNEL_BOARDS = ["lost", "found"] as const;
export const FUNNEL_COHORTS = ["guest", "member"] as const;
export const FUNNEL_STEP_LABELS: Record<FunnelStep, string> = {
  enter: "작성 화면 진입",
  start: "작성 시작",
  submit: "등록 클릭",
  login_start: "로그인 시작",
  login_success: "로그인 성공",
  complete: "게시글 등록 완료",
};

// A guest attempt whose sign-in ended in an account the statistics leave out
// (an admin, or a non-university account let in by the Google test mode) is
// counted here instead of 로그인 성공 (post_funnel.v1.<board>.guest.login_excluded,
// from 2026-12-15): it left the funnel because of who signed in, not because
// the person gave up, so it is not part of that stage's drop.
export const FUNNEL_EXCLUDED = "login_excluded";

export type FunnelStage = {
  step: FunnelStep;
  count: number;
  previous: FunnelStep | null;
  rate: number | null; // count / (previous stage's count - excluded) (null: first stage or no base)
  drop: number | null; // previous - excluded - count, never below 0 (null: first stage)
  excluded: number; // attempts set aside at this stage (only 로그인 성공 has any)
  ofEntered: number | null; // count / enter
};
export type FunnelColumn = {
  board: (typeof FUNNEL_BOARDS)[number];
  cohort: (typeof FUNNEL_COHORTS)[number];
  stages: FunnelStage[]; // only the stages that apply to the cohort
  biggestDrop: FunnelStep | null; // the stage with the largest drop (ties: earliest)
  excluded: number; // attempts set aside after sign-in (see FUNNEL_EXCLUDED)
};

export function stepsFor(cohort: FunnelColumn["cohort"]): FunnelStep[] {
  return cohort === "member" ? FUNNEL_STEPS.filter((s) => !s.startsWith("login_")) : [...FUNNEL_STEPS];
}

export function funnelReportOf(totals: Iterable<[string, number]>): FunnelColumn[] {
  const counts = new Map<string, number>();
  for (const [metric, n] of totals) counts.set(metric, (counts.get(metric) ?? 0) + Math.max(0, Number(n) || 0));
  return FUNNEL_BOARDS.flatMap((board) =>
    FUNNEL_COHORTS.map((cohort) => {
      const steps = stepsFor(cohort);
      const countOf = (step: FunnelStep) => counts.get(`${FUNNEL_PREFIX}${board}.${cohort}.${step}`) ?? 0;
      const entered = countOf("enter");
      const excluded = cohort === "guest" ? (counts.get(`${FUNNEL_PREFIX}${board}.${cohort}.${FUNNEL_EXCLUDED}`) ?? 0) : 0;
      const stages = steps.map((step, i): FunnelStage => {
        const count = countOf(step);
        const previous = i === 0 ? null : steps[i - 1];
        const aside = step === "login_success" ? excluded : 0;
        const base = previous ? Math.max(0, countOf(previous) - aside) : 0;
        return {
          step,
          count,
          previous,
          rate: previous && base ? count / base : null,
          drop: previous ? Math.max(0, base - count) : null,
          excluded: aside,
          ofEntered: entered ? count / entered : null,
        };
      });
      let biggestDrop: FunnelStep | null = null;
      let most = 0;
      for (const s of stages) if ((s.drop ?? 0) > most) [most, biggestDrop] = [s.drop ?? 0, s.step];
      return { board, cohort, stages, biggestDrop, excluded };
    }),
  );
}
