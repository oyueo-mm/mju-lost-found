import { databaseContext, databaseTarget } from "@/lib/db/accessPolicy.mjs";

// Where Preview 가상 통계 may exist at all: the Preview runtime on the
// Preview project's database, or a plain local development database (local
// checks). Production's runtime or database, an unrecognised target and a
// missing URL are all "no". Pure (no database access), so reports can use it.

export type SyntheticTarget = "preview" | "local";

export function assertSyntheticAllowed(env: Record<string, string | undefined> = process.env): SyntheticTarget {
  const context = databaseContext(env);
  const target = databaseTarget(env.DATABASE_URL);
  if (context === "preview" && target === "preview") return "preview";
  if (context === "development" && target === "local") return "local";
  throw new Error("[synthetic-stats] 가상 통계는 Preview(또는 로컬 시험) 데이터베이스에서만 쓸 수 있습니다.");
}

export function isSyntheticAllowed(env: Record<string, string | undefined> = process.env): boolean {
  try {
    assertSyntheticAllowed(env);
    return true;
  } catch {
    return false;
  }
}
