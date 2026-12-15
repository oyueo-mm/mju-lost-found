import { postFunnelTransition } from "./postFunnelSql";
import { headers } from "next/headers";
import { prisma } from "@/lib/db/prisma";
import { checkRateLimit, clientIpFrom } from "@/lib/rateLimit";
import { currentAudience } from "./record";
import { FUNNEL_STEPS, parsePostFunnel, type FunnelStep } from "./postFunnel";

// One atomic bit transition and aggregate increment across all instances.
// The short-lived dedupe row contains only a random attempt hash, never a
// user/account/IP/content value. Existing rate-counter retention removes it.
export async function recordPostFunnel(raw: unknown, step: FunnelStep, completedOnServer = false) {
  try {
    const flow = parsePostFunnel(raw);
    if (!flow || !FUNNEL_STEPS.includes(step) || (step === "complete" && !completedOnServer)) return;
    if (flow.cohort === "member" && step.startsWith("login_")) return;
    const audience = await currentAudience();
    if (audience === "internal" || audience === "unclassified") return;
    if ((step === "login_success" || step === "complete") && audience !== "member") return;
    const h = await headers();
    if (!(await checkRateLimit("postFunnel", { ip: clientIpFrom(h) })).ok) return;
    if (!(await checkRateLimit("postFunnel", { global: true })).ok) return;
    await prisma.$executeRaw(postFunnelTransition(flow, step));
  } catch { /* Measurement must never block writing or signing in. */ }
}
