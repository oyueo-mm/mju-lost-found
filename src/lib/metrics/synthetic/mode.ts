import { cookies } from "next/headers";

import { isSyntheticAllowed } from "./guard";
import { isSyntheticScenario, type SyntheticScenario } from "./windows";

export const SYNTHETIC_COOKIE = "mju-synthetic-stats";

// The scenario this administrator picked, or null (real statistics). Honoured
// only where 가상 통계 may exist at all; anywhere else the cookie is ignored.
export async function currentSyntheticScenario(): Promise<SyntheticScenario | null> {
  if (!isSyntheticAllowed()) return null;
  const value = (await cookies()).get(SYNTHETIC_COOKIE)?.value;
  return isSyntheticScenario(value) ? value : null;
}
