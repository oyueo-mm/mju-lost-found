#!/usr/bin/env node
/**
 * Preview smoke in a real browser, without the owner's PC (docs/operations/CLOUD-ONLY.md 5장).
 *
 * Opens the public (signed-out) pages of ONE Preview deployment in Chromium at a phone, a dark phone and a desktop
 * width and records per page: HTTP status, uncaught page errors, console error count and horizontal overflow. Also
 * reads /api/version and compares the deployed commit with --expect-sha.
 *
 *   node scripts/e2e/preview-smoke.mjs --base <url> [--key-file <path>] [--expect-sha <40 hex>] [--shots <dir>]
 *   node scripts/e2e/preview-smoke.mjs --extract-key <vercel project json>   prints the automation bypass key, or nothing
 *
 * Runs at the end of deploy-preview.yml (owner switch MJU_PREVIEW_SMOKE=on) where the Vercel deployment-protection
 * bypass key is read with the Preview project's own token BEFORE Playwright is installed. The key goes ONLY to the
 * Preview hosts below and is never printed by the smoke run. Nothing is uploaded: this repository and its logs are
 * public and Preview pages show test posts, so the log carries statuses and counts, not page text or screenshots.
 * Signed-in pages (Google OAuth) are out of scope: no real account session is placed in Actions. Exit 1 on a failure.
 * Playwright is resolved from PLAYWRIGHT_MODULE (a directory with node_modules/playwright) or the normal lookup.
 */
import { mkdirSync, readFileSync, appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

/** Hosts the bypass key may be sent to: the fixed Preview address and per-deployment URLs of mju-find-preview. */
export const PREVIEW_BASE = /^https:\/\/(mju-lost-found-preview\.vercel\.app|mju-find-preview-[a-z0-9]+-oyueo\.vercel\.app)$/;
/** Local runs (testing this script against `next start`) get no key. */
export const LOCAL_BASE = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;

export const PAGES = ["/", "/lost", "/found", "/search", "/guide", "/policy/privacy", "/policy/terms"];
/** Three views: every page render costs Vercel Active CPU (Hobby, shared with Production), so no full matrix. */
export const VIEWS = [
  { id: "mobile-320", width: 320, height: 640, mobile: true, scheme: "light" },
  { id: "dark-390", width: 390, height: 844, mobile: true, scheme: "dark" },
  { id: "desktop-1440", width: 1440, height: 900, mobile: false, scheme: "light" },
];

/** Pure. Validates the target before any key is read. */
export function checkBase(base, hasKey) {
  if (PREVIEW_BASE.test(base ?? "")) return { ok: true };
  if (!hasKey && LOCAL_BASE.test(base ?? "")) return { ok: true };
  return { ok: false, reason: hasKey ? "the bypass key goes only to Preview hosts of mju-find-preview" : "base must be a Preview host or http://127.0.0.1:<port>" };
}

/** Pure. The automation bypass key from a Vercel project object (GET /v9/projects/:id), or null. */
export function extractKey(project) {
  const entries = Object.entries(project?.protectionBypass ?? {});
  const hit = entries.find(([, v]) => v?.scope === "automation-bypass");
  return hit && /^[A-Za-z0-9]{16,64}$/.test(hit[0]) ? hit[0] : null;
}

/** Pure. One page×view result → failure reasons (empty = pass). Only counts and code-level messages, never page text. */
export function judge(r) {
  const reasons = [];
  if (!(r.status >= 200 && r.status < 400)) reasons.push(`status ${r.status ?? "none"}`);
  if (r.overflow > 1) reasons.push(`horizontal overflow ${r.overflow}px`);
  if (r.pageErrors?.length) reasons.push(`page error x${r.pageErrors.length}: ${String(r.pageErrors[0]).slice(0, 100)}`);
  if (r.consoleErrors > 0) reasons.push(`console error x${r.consoleErrors}`);
  if (r.navigation) reasons.push(`navigation: ${String(r.navigation).slice(0, 100)}`);
  return reasons;
}

/** Pure. Console lines that are not page faults: CSP report-only notices (Production runs report-only). */
export function isNoise(text) {
  return /\[Report Only\]|report-only/i.test(String(text));
}

/** Pure. Markdown summary for the job log / step summary (no headers, no key, no page text). */
export function summarize(results, version) {
  const failed = results.filter((r) => r.reasons.length);
  const versionOk = version.status === 200 && (!version.expected || version.gitSha === version.expected);
  const lines = [
    `### Preview smoke ${failed.length || !versionOk ? "FAIL" : "PASS"} (${results.length - failed.length}/${results.length} page views)`,
    "",
    `- /api/version ${version.status}: ${version.gitSha ?? "unknown"}${version.expected ? (version.gitSha === version.expected ? " (expected)" : ` (EXPECTED ${version.expected})`) : ""}`,
  ];
  for (const f of failed) lines.push(`- FAIL ${f.view} ${f.path}: ${f.reasons.join("; ")}`);
  return { text: lines.join("\n"), ok: versionOk && !failed.length };
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
}

async function main() {
  const projectFile = arg("extract-key");
  if (projectFile) {
    const key = extractKey(JSON.parse(readFileSync(projectFile, "utf8").replace(/^[^{]*/, "")));
    if (key) process.stdout.write(key);
    return;
  }
  const base = arg("base");
  const keyFile = arg("key-file");
  const expected = arg("expect-sha");
  const shots = arg("shots");
  const gate = checkBase(base, Boolean(keyFile));
  if (!gate.ok) throw new Error(gate.reason);
  if (expected && !/^[0-9a-f]{40}$/.test(expected)) throw new Error("--expect-sha must be 40 hex");
  const key = keyFile ? readFileSync(keyFile, "utf8").trim() : null;
  if (keyFile && !/^[A-Za-z0-9]{16,64}$/.test(key ?? "")) throw new Error("bypass key file is empty or malformed");
  const headers = key ? { "x-vercel-protection-bypass": key, "x-vercel-set-bypass-cookie": "samesitenone" } : {};
  if (shots) mkdirSync(shots, { recursive: true });

  const require = createRequire(process.env.PLAYWRIGHT_MODULE ? join(process.env.PLAYWRIGHT_MODULE, "x.js") : import.meta.url);
  const { chromium } = require("playwright");

  const versionRes = await fetch(`${base}/api/version`, { headers, redirect: "manual" });
  const versionBody = versionRes.ok ? await versionRes.json().catch(() => ({})) : {};
  const version = { status: versionRes.status, gitSha: versionBody.gitSha ?? null, expected };

  const browser = await chromium.launch();
  const results = [];
  try {
    for (const v of VIEWS) {
      const context = await browser.newContext({ viewport: { width: v.width, height: v.height }, isMobile: v.mobile, hasTouch: v.mobile, colorScheme: v.scheme, locale: "ko-KR", extraHTTPHeaders: headers });
      for (const path of PAGES) {
        const page = await context.newPage();
        const pageErrors = [];
        let consoleErrors = 0;
        page.on("pageerror", (e) => pageErrors.push(e.message));
        page.on("console", (m) => { if (m.type() === "error" && !isNoise(m.text())) consoleErrors += 1; });
        let status = null, overflow = 0, navigation = null;
        try {
          const res = await page.goto(`${base}${path}`, { waitUntil: "networkidle", timeout: 45_000 });
          status = res?.status() ?? null;
          overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          if (shots) await page.screenshot({ path: join(shots, `${v.id}${path === "/" ? "-home" : path.replace(/\//g, "-")}.png`) });
        } catch (e) {
          navigation = String(e?.message ?? e).split("\n")[0];
        }
        const r = { view: v.id, path, status, overflow, pageErrors, consoleErrors, navigation };
        results.push({ view: v.id, path, status, overflow, reasons: judge(r) });
        await page.close();
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }

  const { text, ok } = summarize(results, version);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n");
  if (!ok) process.exit(1);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((e) => { console.error(`preview-smoke: ${String(e?.message ?? e).split("\n")[0]}`); process.exit(1); });
}
