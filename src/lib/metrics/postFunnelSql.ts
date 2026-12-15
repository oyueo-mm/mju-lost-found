import { Prisma } from "@/generated/prisma/client";
import { createHash } from "node:crypto";
import { FUNNEL_STEPS, funnelPrerequisite, type PostFunnel, type FunnelStep } from "./postFunnel";

// `counted`: the counter the transition adds to -- the step itself, or
// "login_excluded" for a guest's sign-in into an account the statistics leave
// out (same bit as 로그인 성공, so one attempt is counted once either way).
export function postFunnelTransition(flow: PostFunnel, step: FunnelStep, counted: FunnelStep | "login_excluded" = step) {
    const bit = 1 << FUNNEL_STEPS.indexOf(step);
    const required = funnelPrerequisite(step, flow.cohort);
    const key = `post-funnel:${createHash("sha256").update(`${flow.id}:${flow.board}:${flow.cohort}:${flow.day}`).digest("hex")}`;
    const window = new Date(`${flow.day}T00:00:00Z`);
    const metric = `post_funnel.v1.${flow.board}.${flow.cohort}.${counted}`;
    return Prisma.sql`
      WITH admitted AS (
        INSERT INTO "RateLimitCounter" ("key", "window_start", "count")
        SELECT ${key}, ${window}, ${bit} WHERE ${required} = 0
        ON CONFLICT ("key", "window_start") DO UPDATE
          SET "count" = "RateLimitCounter"."count" | ${bit}
          WHERE ("RateLimitCounter"."count" & ${bit}) = 0
            AND ("RateLimitCounter"."count" & ${required}) = ${required}
        RETURNING 1
      ), advanced AS (
        UPDATE "RateLimitCounter" SET "count" = "count" | ${bit}
        WHERE "key" = ${key} AND "window_start" = ${window} AND ${required} <> 0
          AND ("count" & ${bit}) = 0 AND ("count" & ${required}) = ${required}
        RETURNING 1
      )
      INSERT INTO "MetricDaily" ("day", "metric", "value")
      SELECT ${flow.day}::date, ${metric}, 1 WHERE EXISTS (SELECT 1 FROM admitted) OR EXISTS (SELECT 1 FROM advanced)
      ON CONFLICT ("day", "metric") DO UPDATE SET "value" = "MetricDaily"."value" + 1`;
}
