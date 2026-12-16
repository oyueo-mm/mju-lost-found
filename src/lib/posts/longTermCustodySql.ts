import { Prisma } from "@/generated/prisma/client";

import { longTermCutoff } from "./longTermCustody";

// R-4: SQL pieces for the 장기 보관 list on /items, kept out of the page so the
// local-DB check (scripts/items/longterm-localdb-check.mts) runs the same SQL.
// `p` is the "FoundPost" alias.

// 보관 시작 시각(기관 접수 확인, 없으면 등록일) as timestamptz, independent of the
// session time zone: created_at is a UTC timestamp without time zone. confirmedAt
// is written only by the server (toISOString()); the finder's custody input
// schema is strict and cannot carry it.
export const CUSTODY_STARTED_SQL = Prisma.sql`(CASE WHEN p.custody->>'confirmedAt' ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (p.custody->>'confirmedAt')::timestamptz ELSE (p.created_at AT TIME ZONE 'UTC') END)`;

// Kept for at least `days` KST calendar days (see longTermCutoff).
export function longTermCustodySql(days: number, now: Date = new Date()): Prisma.Sql {
  return Prisma.sql`${CUSTODY_STARTED_SQL} < ${longTermCutoff(days, now).toISOString()}::timestamptz`;
}
