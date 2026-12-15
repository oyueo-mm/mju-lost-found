export const FUNNEL_STEPS = ["enter", "start", "submit", "login_start", "login_success", "complete"] as const;
export type FunnelStep = typeof FUNNEL_STEPS[number];
export type PostFunnel = { id: string; board: "lost" | "found"; cohort: "guest" | "member"; day: string; expires: number };
export const POST_FUNNEL_KEY = "mju-find:post-funnel:v1:";
export function parsePostFunnel(raw: unknown, now = Date.now()): PostFunnel | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as PostFunnel;
  if (!/^[0-9a-f-]{36}$/.test(v.id) || !["lost", "found"].includes(v.board) || !["guest", "member"].includes(v.cohort)) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.day) || !Number.isFinite(v.expires) || v.expires < now || v.expires > now + 86400000) return null;
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const age = (Date.parse(today) - Date.parse(v.day)) / 86400000;
  return age >= 0 && age <= 1 ? v : null;
}
export function funnelPrerequisite(step: FunnelStep, cohort: PostFunnel["cohort"]): number {
  return step === "enter" ? 0 : step === "start" ? 1 : step === "submit" ? 3
    : step === "login_start" ? 7 : step === "login_success" ? 15 : cohort === "guest" ? 31 : 7;
}
