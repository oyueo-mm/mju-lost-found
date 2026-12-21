"use server";

import { revalidatePath } from "next/cache";

import { requireAdmin } from "@/lib/auth/session";
import { applyScenario, clearScenario } from "@/lib/metrics/synthetic/apply";
import { isSyntheticScenario } from "@/lib/metrics/synthetic/windows";

export type SyntheticActionState = { error: string } | { ok: string };

// Full administrators only (re-read on every call); the Preview-database
// guard lives in apply.ts and runs before any query, so a Production or
// unrecognised target is refused no matter who asks.
export async function previewSyntheticAction(action: "apply" | "clear", scenario: string): Promise<SyntheticActionState> {
  await requireAdmin();
  if (action !== "apply" && action !== "clear") return { error: "잘못된 요청입니다." };
  if (scenario !== "all" && !isSyntheticScenario(scenario)) return { error: "알 수 없는 시나리오입니다." };
  try {
    if (action === "apply") {
      if (scenario === "all") return { error: "시나리오 하나를 고르세요." };
      const r = await applyScenario(scenario);
      revalidatePath("/admin/stats");
      return { ok: `${r.from} ~ ${r.to}에 ${r.rows.toLocaleString("ko-KR")}개 집계값을 넣었습니다.` };
    }
    const r = await clearScenario(scenario);
    revalidatePath("/admin/stats");
    return { ok: `가상 집계값 ${r.deleted.toLocaleString("ko-KR")}개를 지웠습니다.` };
  } catch (e) {
    return { error: e instanceof Error && e.message.startsWith("[synthetic-stats]") ? e.message : "처리하지 못했습니다." };
  }
}
