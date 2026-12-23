import { recordPostFunnelAction } from "@/app/postFunnelActions";
import { POST_FUNNEL_KEY, parsePostFunnel, type FunnelStep, type PostFunnel } from "./postFunnel";

const chains = new Map<string, Promise<void>>();
const sent = new Set<string>();
export function postFunnel(board: "lost" | "found", signedIn: boolean): PostFunnel | null {
  try {
    if (localStorage.getItem("mju-find:stats-opt-out") === "1") return null;
    const key = POST_FUNNEL_KEY + board;
    const saved = parsePostFunnel(JSON.parse(sessionStorage.getItem(key) ?? "null"));
    if (saved) return saved;
    const flow: PostFunnel = { id: crypto.randomUUID(), board, cohort: signedIn ? "member" : "guest", day: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), expires: Date.now() + 86400000 };
    sessionStorage.setItem(key, JSON.stringify(flow));
    return flow;
  } catch { return null; }
}
export function trackPostFunnel(flow: PostFunnel | null, step: FunnelStep): Promise<void> {
  if (!flow) return Promise.resolve();
  try { if (localStorage.getItem("mju-find:stats-opt-out") === "1") return Promise.resolve(); } catch { return Promise.resolve(); }
  const event = `${flow.id}:${step}`;
  if (sent.has(event)) return chains.get(flow.id) ?? Promise.resolve();
  sent.add(event);
  const next = (chains.get(flow.id) ?? Promise.resolve()).catch(() => {}).then(() => recordPostFunnelAction(flow, step)).catch(() => {});
  chains.set(flow.id, next);
  return next;
}
