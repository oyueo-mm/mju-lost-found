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
// /admin/stats has something to draw, signs in a fixture admin with a cookie minted
// from a random AUTH_SECRET that exists only in this process tree, and captures the
// page at desktop / tablet / mobile / dark profiles (Playwright Chromium emulation).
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
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createJiti } from "jiti";

import "../db/install-guard.mjs";
import { pgConfig } from "../db/pgConfig.mjs";
import { assertDatabaseEnvironment } from "../../src/lib/db/accessPolicy.mjs";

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
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = join(ROOT, ".e2e-artifacts", "admin-stats-shots", LABEL);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
process.env.AUTH_SECRET = randomUUID() + randomUUID();

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { encode } = await import(pathToFileURL(require.resolve("@auth/core/jwt")).href);
const jiti = createJiti(import.meta.url, { alias: { "@": join(ROOT, "src") } });
const terms = await jiti.import("../../src/lib/auth/terms.ts");
const { default: pg } = await import("pg");
const db = new pg.Client(pgConfig(process.env.DATABASE_URL));
await db.connect();
const one = async (sql, params) => (await db.query(sql, params)).rows[0];

// ---------- fixtures ----------
const marker = `shots-${Date.now()}`;
async function makeUser(tag, isAdmin) {
  const user = await one(
    `INSERT INTO "User" (email, name, nickname, is_admin, privacy_consent_at, privacy_consent_version, terms_accepted_at, terms_version, identity_consent_version, updated_at)
     VALUES ($1, 'Shots fixture', $2, $3, now(), $4, now(), $5, $6, now()) RETURNING id, nickname`,
    [`${marker}-${tag}@e2e.example.invalid`, `${tag}-${marker.slice(-6)}`, isAdmin, terms.CURRENT_PRIVACY_VERSION, terms.CURRENT_TERMS_VERSION, terms.CURRENT_IDENTITY_CONSENT_VERSION],
  );
  const token = await encode({ token: { sub: String(user.id), userId: user.id, nickname: user.nickname, realtimeSessionId: randomUUID() }, secret: process.env.AUTH_SECRET, salt: "authjs.session-token" });
  return { user, token };
}
const member = await makeUser("member", false);
const admin = await makeUser("admin", true);

// Deterministic pseudo-random numbers, so before/after captures draw the same data.
let seed = 20261215;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const int = (lo, hi) => Math.floor(lo + rand() * (hi - lo + 1));
const kstDay = (offset) => new Date(Date.now() + 9 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const DAYS = 40;
const rows = [];
const put = (day, metric, value) => value && rows.push([day, metric, value]);
// Names that addDailyCount stores under audience_v3. (record.ts); the view strips it.
const stored = (metric) => (/^(visit\.|search\.|recommend\.|active\.|auth\.login\.)/.test(metric) ? `audience_v3.${metric}` : metric);
const KINDS = ["home", "lost", "found", "search", "post", "write", "chat", "me", "login"];
const DEVICES = ["mobile", "pc", "tablet", "other"];
const DUR = ["lt10s", "10to30s", "30to60s", "1to3m", "3to5m", "5to10m", "10mplus"];
const PAGES = ["1", "2", "3to4", "5to9", "10plus"];
const split = (total, weights) => {
  const sum = weights.reduce((a, w) => a + w, 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  parts[0] += total - parts.reduce((a, p) => a + p, 0);
  return parts;
};
for (let i = DAYS - 1; i >= 0; i--) {
  const day = kstDay(-i);
  const weekend = [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
  const sessions = int(weekend ? 25 : 45, weekend ? 45 : 90) + (DAYS - i);
  const [sAnon, sMember] = split(sessions, [3, 1]);
  put(day, stored("visit.session.anon"), sAnon);
  put(day, stored("visit.session.member"), sMember);
  const pv = sessions * int(2, 4);
  const [pAnon, pMember] = split(pv, [2, 1]);
  put(day, stored("visit.pv.anon"), pAnon);
  put(day, stored("visit.pv.member"), pMember);
  split(sessions, [6, 3, 1, 0.2]).forEach((n, k) => put(day, stored(`visit.device.${DEVICES[k]}.session`), n));
  split(pv, [6, 3, 1, 0.2]).forEach((n, k) => put(day, stored(`visit.device.${DEVICES[k]}.pv`), n));
  split(sessions, [5, 3, 2, 0.6, 0.4, 0.3]).forEach((n, k) => put(day, stored(`visit.ref.${["direct", "everytime", "internal", "google", "naver", "kakao"][k]}`), n));
  if (i < 20) put(day, stored("visit.utm_source.everytime"), int(2, 8));
  if (i < 20) put(day, stored("visit.utm_campaign.launch"), int(1, 6));
  split(pv, [5, 3, 2, 2, 4, 1, 1, 0.5, 0.7]).forEach((n, k) => {
    const [a, m] = split(n, [2, 1]);
    put(day, stored(`visit.page.${KINDS[k]}.anon`), a);
    put(day, stored(`visit.page.${KINDS[k]}.member`), m);
  });
  // flow: every distribution sums to the same number of sessions
  split(sessions, [5, 2, 2, 1, 0.5]).forEach((n, k) => put(day, stored(`visit.start.page.${["home", "lost", "post", "search", "found"][k]}`), n));
  split(sessions, [1, 1, 2, 3, 3, 2, 1]).forEach((n, k) => put(day, stored(`visit.start.hour.${String(8 + k * 2).padStart(2, "0")}`), n));
  const perDevice = split(sessions, [6, 3, 1, 0.2]);
  perDevice.forEach((n, k) => {
    put(day, stored(`visit.flow.sessions.${DEVICES[k]}`), n);
    put(day, stored(`visit.flow.dursec.${DEVICES[k]}`), n * int(60, 160));
    split(n, [3, 2, 2, 3, 1, 1, 0.5]).forEach((m, j) => put(day, stored(`visit.flow.dur.${DUR[j]}.${DEVICES[k]}`), m));
    split(n, [4, 3, 2, 1, 1]).forEach((m, j) => put(day, stored(`visit.flow.exit.${["home", "post", "lost", "search", "found"][j]}.${DEVICES[k]}`), m));
  });
  split(sessions, [4, 3, 2, 1, 0.3]).forEach((n, k) => put(day, stored(`visit.flow.pages.${PAGES[k]}`), n));
  split(sessions, [3, 3, 2, 1, 1]).forEach((n, k) => put(day, stored(`visit.flow.path.${["home", "home", "lost", "post", "search"][k]}.${["home", "post", "post", "post", "post"][k]}`), n));
  split(sessions, [1, 1, 2, 3, 3, 2, 1]).forEach((n, k) => put(day, stored(`visit.flow.endhour.${String(9 + k * 2).padStart(2, "0")}`), n));
  const closed = Math.floor(sessions * 0.8);
  put(day, stored("visit.flow.closed"), closed);
  put(day, stored("visit.flow.open"), sessions - closed);
  // 화면 이동 (visit.step.<from>.<to>)
  for (const [from, to, w] of [["home", "lost", 6], ["home", "found", 4], ["home", "search", 3], ["lost", "post", 7], ["found", "post", 4], ["search", "post", 3], ["post", "chat", 1], ["post", "lost", 2], ["home", "write", 1], ["write", "login", 1], ["login", "write", 1]]) {
    put(day, stored(`visit.step.${from}.${to}`), int(1, 3) * w);
  }
  // 검색 성공 (visit.search_success.v1.*): search screen views and the ones followed by a detail within 30 minutes
  const searchViews = int(3, 9);
  put(day, stored("visit.search_success.v1.search"), searchViews);
  put(day, stored("visit.search_success.v1.detail"), int(0, searchViews));
  // searches
  for (const kind of ["keyword", "semantic", "image"]) {
    const n = kind === "keyword" ? int(10, 30) : kind === "semantic" ? int(2, 8) : int(0, 2);
    const [a, m] = split(n, [3, 1]);
    put(day, stored(`search.${kind}.anon`), a);
    put(day, stored(`search.${kind}.member`), m);
  }
  put(day, stored("recommend.shown.member"), int(3, 12));
  if (i < 25) {
    for (const board of ["all", "lost", "found"]) {
      const all = int(board === "all" ? 6 : 4, board === "all" ? 14 : 10);
      put(day, stored(`search.demand.v1.${board}.all`), all);
      put(day, stored(`search.demand.v1.${board}.zero`), int(0, Math.ceil(all / 3)));
      put(day, stored(`search.demand.v1.${board}.other`), int(0, 3));
      put(day, stored(`search.demand.v1.${board}.otherzero`), int(0, 1));
    }
    for (const [term, w] of [["지갑", 5], ["에어팟", 4], ["학생증", 3], ["우산", 2], ["이어폰", 2], ["노트북", 1], ["텀블러", 1], ["안경", 0.4]]) {
      const board = ["all", "lost", "found"][int(0, 2)];
      put(day, stored(`search.term.v1.${board}.n.${term}`), Math.round(int(0, 2) * w));
      put(day, stored(`search.term.v1.${board}.z.${term}`), term === "에어팟" || term === "노트북" ? int(0, 2) : int(0, 1) * (rand() < 0.2 ? 1 : 0));
    }
  }
  if (i < 30) put(day, stored(`auth.login.hour.${String(int(9, 22)).padStart(2, "0")}`), int(1, 5));
  if (i < 30) put(day, stored("auth.login.internal"), int(0, 2));
  // counters that start with the dashboard release: only the last few days, so the 부터 notes show
  if (i < 5) put(day, stored("auth.login.unclassified"), int(1, 3));
  if (i < 5) put(day, "post_funnel.v1.lost.guest.login_excluded", int(0, 2));
  // 게시글 등록 전환 (post_funnel.v1.<board>.<cohort>.<step>, written directly)
  if (i < 14) {
    for (const board of ["lost", "found"]) {
      const enter = int(board === "lost" ? 6 : 3, board === "lost" ? 14 : 8);
      const start = Math.round(enter * 0.7), submit = Math.round(start * 0.6), ls = Math.round(submit * 0.8), ok = Math.round(ls * 0.75), done = Math.round(ok * 0.9);
      [["enter", enter], ["start", start], ["submit", submit], ["login_start", ls], ["login_success", ok], ["complete", done]].forEach(([s, n]) => put(day, `post_funnel.v1.${board}.guest.${s}`, n));
      const me = int(1, 4);
      [["enter", me], ["start", me], ["submit", Math.max(0, me - 1)], ["complete", Math.max(0, me - 1)]].forEach(([s, n]) => put(day, `post_funnel.v1.${board}.member.${s}`, n));
    }
  }
}
// API timings are left empty: the section then shows its own "no records" state.
for (const [day, metric, value] of rows) {
  await db.query(`INSERT INTO "MetricDaily" ("day", "metric", "value") VALUES ($1::date, $2, $3) ON CONFLICT ("day", "metric") DO UPDATE SET "value" = "MetricDaily"."value" + EXCLUDED."value"`, [day, metric, value]);
}
// Posts across both campuses and a few categories, written by the member fixture.
const CATS = ["wallet", "card_id", "earphones", "electronics", "bag", "clothing", "etc"];
for (let i = 0; i < 60; i++) {
  const table = i % 3 === 0 ? "FoundPost" : "LostPost";
  const offset = -int(0, DAYS - 1);
  const { rows: [post] } = await db.query(
    `INSERT INTO "${table}" (user_id, title, description, category, category_code, campus, created_at, updated_at) VALUES ($1, $2, 'fixture', $3, $3, $4, now() + ($5 || ' days')::interval, now()) RETURNING id, created_at`,
    [member.user.id, `${marker} 게시글 ${i}`, CATS[int(0, CATS.length - 1)], rand() < 0.6 ? "인문캠퍼스" : "자연캠퍼스", String(offset)],
  );
  // 반환 코호트: about half marked done some hours to days after registration (never in the future)
  if (rand() < 0.5) {
    const lost = table === "LostPost";
    const doneAt = new Date(Math.min(Date.now(), new Date(post.created_at).getTime() + int(1, 24 * 12) * 3_600_000));
    await db.query(`UPDATE "${table}" SET status = $1 WHERE id = $2`, [lost ? "찾음" : "완료", post.id]);
    await db.query(
      `INSERT INTO "PostStatusChange" (post_type, post_id, from_status, to_status, changed_by_user_id, action, created_at) VALUES ($1, $2, $3, $4, $5, 'owner_status', $6)`,
      [lost ? "lost" : "found", post.id, lost ? "찾는 중" : "보관 중", lost ? "찾음" : "완료", member.user.id, doneAt],
    );
  }
}
console.log(`seeded ${rows.length} counters and 60 posts (local DB only)`);

// ---------- server ----------
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(PORT)], {
  cwd: ROOT, env: { ...process.env, AUTH_TRUST_HOST: "true", AUTH_URL: BASE, NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"],
});
const serverLog = createWriteStream(join(OUT, "server.log"));
server.stdout.pipe(serverLog);
server.stderr.pipe(serverLog);
for (let i = 0; ; i++) {
  try { if ((await fetch(`${BASE}/api/version`)).ok) break; } catch { /* starting */ }
  if (i === 60) throw new Error("server did not start");
  await new Promise((r) => setTimeout(r, 1000));
}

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
  server.kill();
  await db.end();
}
writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
console.log(`output: ${OUT}`);
process.exit(0);
