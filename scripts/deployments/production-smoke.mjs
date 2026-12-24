#!/usr/bin/env node
/**
 * Public, signed-out check of the live service (docs/operations/PRODUCTION-OPS.md 4장). GET only, no credentials.
 *
 *   node scripts/deployments/production-smoke.mjs [--expect-deployment <dpl_…>] [--quick]
 *
 * After a release: every page below, three tries 10 s apart, and the live deployment id must be the new one. --quick
 * (production-watch.yml): the version and two pages, so the watch costs almost no Vercel CPU. Prints page names, status
 * codes and fixed words; exit 1 when a check still fails after the retries.
 */
import { fileURLToPath } from "node:url";
import path from "node:path";

export const BASE = "https://mju-find.vercel.app";
export const PAGES = ["/", "/lost", "/found", "/search", "/guide", "/policy/privacy", "/policy/terms"];
export const QUICK_PAGES = ["/", "/lost"];
/** Signed-out answers of protected APIs: anything but a refusal is a failure. */
export const PROTECTED = ["/api/notifications", "/api/notifications/unread-count"];
const ERROR_TEXT = /Application error|Internal Server Error|MIDDLEWARE_INVOCATION_FAILED|FUNCTION_INVOCATION_(FAILED|TIMEOUT)|DEPLOYMENT_NOT_FOUND/;

/** Pure. */
export function pageResult(name, res) {
  if (!res) return { name, ok: false, detail: "응답 없음" };
  if (res.status !== 200) return { name, ok: false, detail: `HTTP ${res.status}` };
  if (!/^text\/html/.test(res.type ?? "")) return { name, ok: false, detail: "HTML이 아님" };
  if (ERROR_TEXT.test(res.body) || !/<\/html>/i.test(res.body) || res.body.length < 1000) return { name, ok: false, detail: "오류 화면이거나 내용이 비어 있음" };
  return { name, ok: true, detail: "200" };
}

/** Pure. */
export function versionResult(body, expected) {
  let v = null;
  try { v = JSON.parse(body); } catch { /* below */ }
  if (v?.environment !== "production" || !/^dpl_[A-Za-z0-9]+$/.test(v?.deploymentId ?? "")) return { name: "version", ok: false, detail: "운영 버전 응답이 아님" };
  if (expected && v.deploymentId !== expected) return { name: "version", ok: false, detail: `다른 배포(${v.deploymentId})가 응답` };
  return { name: "version", ok: true, detail: `${v.deploymentId} ${String(v.gitSha).slice(0, 7)}`, deploymentId: v.deploymentId, gitSha: v.gitSha };
}

async function get(p, fetchFn) {
  try {
    const r = await fetchFn(`${BASE}${p}`, { redirect: "manual", cache: "no-store", headers: { "User-Agent": "mju-find-production-check" }, signal: AbortSignal.timeout(25_000) });
    return { status: r.status, type: r.headers.get("content-type"), body: await r.text() };
  } catch { return null; }
}

/** @returns {Promise<{ name: string, ok: boolean, detail: string, deploymentId?: string, gitSha?: string }[]>} */
export async function check({ expected, quick = false, tries = 3, waitMs = 10_000, fetchFn = fetch } = {}) {
  const jobs = [
    // the version answer is cached at the edge for a minute: a fresh query string asks the deployment itself
    { name: "version", run: async () => versionResult((await get(`/api/version?t=${Date.now()}`, fetchFn))?.body ?? "", expected) },
    ...(quick ? QUICK_PAGES : PAGES).map((p) => ({ name: p, run: async () => pageResult(p, await get(p, fetchFn)) })),
    ...(quick ? [] : PROTECTED).map((p) => ({ name: p, run: async () => { const r = await get(p, fetchFn); return { name: p, ok: [401, 403].includes(r?.status ?? 0), detail: `로그아웃 응답 ${r?.status ?? "없음"}` }; } })),
  ];
  const out = [];
  for (const j of jobs) {
    let r = await j.run();
    for (let i = 1; i < tries && !r.ok; i++) { await new Promise((ok) => setTimeout(ok, waitMs)); r = await j.run(); }
    out.push(r);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const expected = args.includes("--expect-deployment") ? args[args.indexOf("--expect-deployment") + 1] : undefined;
  if (expected !== undefined && !/^dpl_[A-Za-z0-9]+$/.test(expected)) { console.error("bad --expect-deployment"); process.exit(2); }
  const results = await check({ expected, quick: args.includes("--quick") });
  for (const r of results) console.log(`${r.ok ? "통과" : "실패"} ${r.name}: ${r.detail}`);
  process.exitCode = results.every((r) => r.ok) ? 0 : 1;
}
