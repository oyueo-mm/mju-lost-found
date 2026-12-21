"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";

import { requireAdmin } from "@/lib/auth/session";
import { isSyntheticAllowed } from "@/lib/metrics/synthetic/guard";
import { clearLegacySynthetic } from "@/lib/metrics/synthetic/legacy";
import { isSyntheticScenario } from "@/lib/metrics/synthetic/windows";
import { SYNTHETIC_COOKIE } from "@/lib/metrics/synthetic/mode";

// 가상 통계 mode is only a choice stored in this browser's cookie: it writes
// nothing to the database. Full administrators only (re-read on every call),
// and only where the runtime is Preview on the Preview database (guard.ts).
export async function setSyntheticScenarioAction(value: string): Promise<void> {
  await requireAdmin();
  if (!isSyntheticAllowed()) return;
  const jar = await cookies();
  if (isSyntheticScenario(value)) jar.set(SYNTHETIC_COOKIE, value, { httpOnly: true, sameSite: "lax", path: "/admin", maxAge: 8 * 3600 });
  else jar.delete({ name: SYNTHETIC_COOKIE, path: "/admin" });
  revalidatePath("/admin/stats");
}

// The one write in this feature: removes what the first version (PR #143)
// stored in the Preview database. Only dates in 2024-2025 are touched.
export async function clearLegacySyntheticAction(): Promise<{ error: string } | { ok: string }> {
  await requireAdmin();
  try {
    const n = await clearLegacySynthetic();
    revalidatePath("/admin/stats");
    return { ok: `이전 방식으로 넣어 둔 가상 집계값 ${n.toLocaleString("ko-KR")}개를 지웠습니다.` };
  } catch {
    return { error: "지우지 못했습니다(Preview 데이터베이스에서만 가능합니다)." };
  }
}
