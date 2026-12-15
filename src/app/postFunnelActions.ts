"use server";
import { recordPostFunnel } from "@/lib/metrics/postFunnelRecord";
import type { FunnelStep } from "@/lib/metrics/postFunnel";
export async function recordPostFunnelAction(flow: unknown, step: FunnelStep) {
  await recordPostFunnel(flow, step);
}
