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
    // A guest who signs in to an admin or Google-test-mode account leaves the
    // funnel there; that is counted apart (a total only), so the 로그인 성공
    // stage does not read as people giving up. Every other step of such an
    // account is still left out.
    const excluded = step === "login_success" && flow.cohort === "guest" && (audience === "internal" || audience === "unclassified");
    if (!excluded && (audience === "internal" || audience === "unclassified")) return;
    if (!excluded && (step === "login_success" || step === "complete") && audience !== "member") return;
    const h = await headers();
    if (!(await checkRateLimit("postFunnel", { ip: clientIpFrom(h) })).ok) return;
    if (!(await checkRateLimit("postFunnel", { global: true })).ok) return;
    await prisma.$executeRaw(postFunnelTransition(flow, step, excluded ? "login_excluded" : step));
  } catch { /* Measurement must never block writing or signing in. */ }
}
