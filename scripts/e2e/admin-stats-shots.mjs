#!/usr/bin/env node
// 관리자 운영 통계 화면 캡처 (변경 전후 비교용, 2026-12-15 관리자 분석 대시보드 개편에서 만듦).
//
//   npm run build
//   node scripts/e2e/admin-stats-shots.mjs --label before|after [--profiles desktop-1440,mobile-390]
//   (it re-runs itself inside `scripts/db/local-test-db.mjs run --reset`)
//
// What it does: starts the production build (`next start`) against the throw-away
// local database (PGlite, scripts/db/local-test-db.mjs), fills it with SYNTHETIC
// aggregate counters (MetricDaily) and a few fixture posts so every section of
// /admin/stats has something to draw (adminStatsFixture.mjs), signs in a fixture admin
// with a cookie minted from a random AUTH_SECRET that exists only in this process tree,
// and captures the page at desktop / tablet / mobile / dark profiles (Playwright
// Chromium emulation).
//
// The numbers are made up for layout review only. They never leave the local
// database, which is reset on the next run. It refuses any DATABASE_URL that
// accessPolicy does not classify as "local".
//
// Output: .e2e-artifacts/admin-stats-shots/<label>/ (gitignored):
//   <profile>-full.png        the whole page (device scale 1 when very tall)
//   <profile>-section-NN.png  each table-of-contents section, device scale 2
//   <profile>-viewport.png    the first screen as a person sees it
//   summary.json              section names, page height, overflow per profile
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import "../db/install-guard.mjs";
import { pgConfig } from "../db/pgConfig.mjs";
import { assertDatabaseEnvironment } from "../../src/lib/db/accessPolicy.mjs";
import { assertLocalTestDatabase } from "../db/local-test-db.mjs";
import { createAdminStatsFixture, startServer } from "./adminStatsFixture.mjs";
import { labelSynthetic } from "./syntheticLabel.mjs";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
if (process.env.MJU_LOCAL_TEST_DB !== "1") {
  const child = spawn(process.execPath, [join(ROOT, "scripts/db/local-test-db.mjs"), "run", "--reset", "--", "node", fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    cwd: ROOT, stdio: "inherit", env: { ...process.env, MJU_LOCAL_DB_MAX_CONNECTIONS: "4" },
  });
  child.on("exit", (code) => process.exit(code ?? 1));
  await new Promise(() => {});
}
if (assertDatabaseEnvironment(process.env) !== "local") throw new Error("admin-stats-shots runs only against the local test database.");
if (!existsSync(join(ROOT, ".next", "BUILD_ID"))) throw new Error("No production build: run `npm run build` first.");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const LABEL = arg("--label", "current").replace(/[^a-z0-9-]/gi, "");
const PORT = Number(process.env.E2E_PORT ?? 3121);
const OUT = join(ROOT, ".e2e-artifacts", "admin-stats-shots", LABEL);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
process.env.AUTH_SECRET = randomUUID() + randomUUID();

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { default: pg } = await import("pg");
const db = new pg.Client(pgConfig(process.env.DATABASE_URL));
await db.connect();
await assertLocalTestDatabase(db); // localhost alone is not proof: the DB must hold this run's token

const fixture = await createAdminStatsFixture({ root: ROOT, db });
const admin = await fixture.makeUser("admin", { isAdmin: true });
const seeded = await fixture.seed();
console.log(`seeded ${seeded.counters} counters and ${seeded.posts} posts (local DB only)`);
const { base: BASE, stop } = await startServer({ root: ROOT, port: PORT, logPath: join(OUT, "server.log") });

const PROFILES = {
  "desktop-1440": { viewport: { width: 1440, height: 900 } },
  "tablet-820": { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true },
  "mobile-390": { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  "mobile-320": { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true },
  "dark-1440": { viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
  "dark-390": { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" },
};
const wanted = arg("--profiles", Object.keys(PROFILES).join(",")).split(",");
const browser = await chromium.launch();
const summary = { label: LABEL, base: "local build + PGlite, synthetic counters, Playwright Chromium (emulation)", profiles: {} };
try {
  for (const profile of wanted) {
    const ctx = await browser.newContext({ locale: "ko-KR", ...PROFILES[profile], deviceScaleFactor: 2 });
    await ctx.addInitScript(() => localStorage.setItem("mju-find:stats-opt-out", "1"));
    await ctx.addCookies([{ name: "authjs.session-token", value: admin.token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const res = await page.goto(`${BASE}/admin/stats`, { waitUntil: "networkidle" });
    if (!res || res.status() >= 400 || page.url().includes("/login")) throw new Error(`${profile}: /admin/stats ${res?.status()} ${page.url()}`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(OUT, `${profile}-viewport.png`) });
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    // Full page at scale 1 when a 2x image would pass Chromium's size limit.
    if (height * 2 > 16000) {
      const small = await browser.newContext({ locale: "ko-KR", ...PROFILES[profile], deviceScaleFactor: 1 });
      await small.addInitScript(() => localStorage.setItem("mju-find:stats-opt-out", "1"));
      await small.addCookies([{ name: "authjs.session-token", value: admin.token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
      const p = await small.newPage();
      await p.goto(`${BASE}/admin/stats`, { waitUntil: "networkidle" });
      await p.waitForTimeout(500);
      await p.screenshot({ path: join(OUT, `${profile}-full.png`), fullPage: true });
      await small.close();
    } else {
      await page.screenshot({ path: join(OUT, `${profile}-full.png`), fullPage: true });
    }
    const sections = await page.$$eval("[data-stats-section][id]", (els) => els.map((el) => ({ id: el.id, name: el.getAttribute("data-stats-section"), level: el.getAttribute("data-stats-level") ?? "1" })));
    let n = 0;
    for (const s of sections) {
      if (s.level !== "1") continue;
      n += 1;
      const el = page.locator(`[id="${s.id}"]`);
      await el.scrollIntoViewIfNeeded();
      const box = await el.boundingBox();
      if (!box || box.height * 2 > 16000) continue;
      await el.screenshot({ path: join(OUT, `${profile}-section-${String(n).padStart(2, "0")}.png`) });
    }
    summary.profiles[profile] = { height, overflow, sections: sections.map((s) => `${s.level === "1" ? "" : "  "}${s.name}`), errors: errors.slice(0, 5) };
    console.log(`${profile}: height ${height}px, overflow ${overflow}px, ${sections.length} sections${errors.length ? `, errors: ${errors.length}` : ""}`);
    await ctx.close();
  }
} finally {
  await browser.close().catch(() => {});
  stop();
  await db.end();
}
// Synthetic counters: every capture carries a visible "합성 데이터" strip (syntheticLabel.mjs).
for (const f of readdirSync(OUT).filter((name) => name.endsWith(".png"))) await labelSynthetic(join(OUT, f));
summary.synthetic = "모든 캡처 위쪽에 '합성 데이터 · 실제 이용 수치 아님' 띠를 붙였다";
writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
console.log(`output: ${OUT}`);
process.exit(0);
