#!/usr/bin/env node
// Release E2E check (단계 3 출시 전 검증에서 만듦, 이후 출시에 재사용).
//
//   npm run build
//   node scripts/e2e/release-check.mjs [--only <id,...>] [--browser chromium|webkit] [--perf-strict]
//   (--perf-strict: mobile-perf fails when a screen is over the LCP/INP budget)
//   (WebKit needs its browser build and system libraries: see the procedure doc)
//   (it re-runs itself inside `scripts/db/local-test-db.mjs run --reset`)
// Procedure, hosted-Preview and real-device steps: docs/operations/release-verification.md
//
// What it is: a full-stack check of a production build (`next start`) against the
// throw-away local database (PGlite + pgvector, scripts/db/local-test-db.mjs), driven
// by Playwright Chromium in desktop / mobile / dark-mode EMULATION. It never touches
// Preview or Production: it refuses any DATABASE_URL that accessPolicy does not
// classify as "local", and the sign-in cookies are minted with a random AUTH_SECRET
// that exists only in this process tree.
//
// What it is NOT: real Google OAuth, Supabase Storage (photo upload to the bucket),
// Realtime, or a real phone. Those are checked on the hosted Preview with a real
// browser and listed as such in docs/operations/release-verification.md.
//
// Output: .e2e-artifacts/release-check/<timestamp>/report.json + report.md + screenshots.
// Every check records pass / fail / skip with its evidence; the exit code is 1 when
// any check fails.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createJiti } from "jiti";

import "../db/install-guard.mjs";
import { pgConfig } from "../db/pgConfig.mjs";
import { assertDatabaseEnvironment } from "../../src/lib/db/accessPolicy.mjs";
import { assertLocalTestDatabase } from "../db/local-test-db.mjs";
import * as a11y from "./a11y.mjs";
import * as perf from "./mobilePerf.mjs";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
// Entry point: re-run itself inside a fresh local test database (enough socket
// connections for the app's pg pool), so one command does everything.
if (process.env.MJU_LOCAL_TEST_DB !== "1") {
  const child = spawn(process.execPath, [join(ROOT, "scripts/db/local-test-db.mjs"), "run", "--reset", "--", "node", fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    cwd: ROOT, stdio: "inherit", env: { ...process.env, MJU_LOCAL_DB_MAX_CONNECTIONS: "4" },
  });
  child.on("exit", (code) => process.exit(code ?? 1));
  await new Promise(() => {}); // the child owns the run
}
if (assertDatabaseEnvironment(process.env) !== "local") {
  throw new Error("release-check runs only against the local test database (scripts/db/local-test-db.mjs run -- ...).");
}
if (!existsSync(join(ROOT, ".next", "BUILD_ID"))) throw new Error("No production build: run `npm run build` first.");

const only = (() => {
  const i = process.argv.indexOf("--only");
  return i >= 0 ? new Set(process.argv[i + 1].split(",")) : null;
})();
const BROWSER = (() => {
  const i = process.argv.indexOf("--browser");
  const name = i >= 0 ? process.argv[i + 1] : "chromium";
  if (name !== "chromium" && name !== "webkit") throw new Error("--browser must be chromium or webkit");
  return name;
})();
const PORT = Number(process.env.E2E_PORT ?? 3120);
const BASE = `http://127.0.0.1:${PORT}`;
const RUN = `${new Date().toISOString().replace(/[:.]/g, "-")}${BROWSER === "webkit" ? "-webkit" : ""}`;
const OUT = join(ROOT, ".e2e-artifacts", "release-check", RUN);
mkdirSync(OUT, { recursive: true });
process.env.AUTH_SECRET = randomUUID() + randomUUID(); // this process tree only, never written anywhere
process.env.CRON_SECRET = randomUUID(); // local daily-cron calls (status-check), this process tree only

const require = createRequire(import.meta.url);
const { chromium, webkit, devices } = require("playwright");
const { encode } = await import(pathToFileURL(require.resolve("@auth/core/jwt")).href);
const jiti = createJiti(import.meta.url, { alias: { "@": join(ROOT, "src") } });
const terms = await jiti.import("../../src/lib/auth/terms.ts");
// Plain pg (behind install-guard's local-only check): Prisma's error formatter
// breaks under jiti and would hide the real error.
const { default: pg } = await import("pg");
const db = new pg.Client(pgConfig(process.env.DATABASE_URL));
await db.connect();
// localhost is not proof (a tunnel can lead elsewhere): the database must hold this run's token.
await assertLocalTestDatabase(db);
const one = async (sql, params) => (await db.query(sql, params)).rows[0];

const marker = `e2e-${RUN.slice(0, 19)}`;
const PHOTO = join(ROOT, "docs/ai-eval-seed/query-images/DEMO-1.jpg");
const results = [];
const env = `local build + PGlite, Playwright ${BROWSER === "webkit" ? "WebKit, Safari device descriptors" : "Chromium"} (emulation)`;

function record(id, item, result, evidence) {
  results.push({ id, item, result, env, evidence });
  console.log(`${result.toUpperCase().padEnd(4)} ${id} ${item}${result === "pass" ? "" : ` -- ${evidence}`}`);
}
async function check(id, item, fn) {
  if (only && !only.has(id)) return;
  try {
    const evidence = await fn();
    record(id, item, "pass", evidence);
  } catch (error) {
    record(id, item, "fail", String(error?.message ?? error).slice(0, 600));
  }
}
const expect = (cond, message) => { if (!cond) throw new Error(message); };

// ---------- fixtures (local database only) ----------
async function makeUser(tag, extra = {}) {
  const user = await one(
    `INSERT INTO "User" (email, name, nickname, is_admin, privacy_consent_at, privacy_consent_version, terms_accepted_at, terms_version, identity_consent_version, updated_at)
     VALUES ($1, 'E2E fixture', $2, $3, now(), $4, now(), $5, $6, now()) RETURNING id, nickname, email`,
    [`${marker}-${tag}@e2e.example.invalid`, `${tag}-${marker.slice(-6)}`, Boolean(extra.isAdmin), terms.CURRENT_PRIVACY_VERSION, terms.CURRENT_TERMS_VERSION, terms.CURRENT_IDENTITY_CONSENT_VERSION],
  );
  await db.query(`INSERT INTO "UserIdentityInfo" (user_id, real_name, department, consent_version, consented_at, updated_at) VALUES ($1, 'E2E fixture', 'E2E department', $2, now(), now())`, [user.id, terms.CURRENT_IDENTITY_CONSENT_VERSION]);
  const token = await encode({ token: { sub: String(user.id), userId: user.id, nickname: user.nickname, realtimeSessionId: randomUUID() }, secret: process.env.AUTH_SECRET, salt: "authjs.session-token" });
  return { user, token };
}
const cookie = (token) => [{ name: "authjs.session-token", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }];

const member = await makeUser("member");
const admin = await makeUser("admin", { isAdmin: true });
const post = (table, title, description, campus, column) => one(
  `INSERT INTO "${table}" (user_id, title, description, category, campus, updated_at${column ? `, ${column}` : ""}) VALUES ($1, $2, $3, 'wallet', $4, now()${column ? ", now()" : ""}) RETURNING id, title`,
  [member.user.id, title, description, campus],
);
const publicPost = await post("LostPost", `${marker} 공개 검정 지갑`, `${marker} 비공개여야 할 본문`, "인문캠퍼스");
const hiddenPost = await post("FoundPost", `${marker} 숨긴 습득물`, "hidden", "자연캠퍼스", "temp_hidden_at");
const removedPost = await post("LostPost", `${marker} 탈퇴 정리된 글`, "removed", "인문캠퍼스", "removed_at");

// ---------- server ----------
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(PORT)], {
  cwd: ROOT, env: { ...process.env, AUTH_TRUST_HOST: "true", AUTH_URL: BASE, NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"],
});
let serverErrors = "";
const serverLog = createWriteStream(join(OUT, "server.log"));
server.stdout.pipe(serverLog);
server.stderr.on("data", (chunk) => { serverLog.write(chunk); serverErrors = (serverErrors + chunk).slice(-4000); });
for (let i = 0; ; i++) {
  try { if ((await fetch(`${BASE}/api/version`)).ok) break; } catch { /* starting */ }
  if (i === 60) throw new Error(`server did not start: ${serverErrors}`);
  await new Promise((r) => setTimeout(r, 1000));
}

// The checks name profiles by size; under --browser webkit the same names map to
// Playwright's Safari device descriptors (iPhone 13, iPhone SE, Desktop Safari).
// This is WebKit EMULATION on Linux, not iOS Safari on a real iPhone.
const PROFILES = BROWSER === "webkit" ? {
  "desktop-1440": { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } },
  "mobile-390": devices["iPhone 13"],
  "mobile-320": devices["iPhone SE"],
  "dark-390": { ...devices["iPhone 13"], colorScheme: "dark" },
  "dark-1440": { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
} : {
  "desktop-1440": { viewport: { width: 1440, height: 900 } },
  "mobile-390": { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  "mobile-320": { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  "dark-390": { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" },
  "dark-1440": { viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
};
const browser = await (BROWSER === "webkit" ? webkit : chromium).launch();
// Made-up student-number-shaped search text: an identifier that must never be stored or shown.
const STUDENT_NO = "60239999";
const DESKTOP_UA ="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
async function context(profile, token, extra = {}) {
  const ctx = await browser.newContext({ locale: "ko-KR", ...PROFILES[profile], ...extra });
  // Keep synthetic traffic out of visitor statistics, like the existing regression scripts.
  await ctx.addInitScript(() => localStorage.setItem("mju-find:stats-opt-out", "1"));
  if (token) await ctx.addCookies(cookie(token));
  return ctx;
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
// WebKit refuses images over 32767 px; very tall pages (admin stats at 320 px, 2x) keep the viewport only.
const shot = async (page, name) => {
  const tall = await page.evaluate(() => document.documentElement.scrollHeight * window.devicePixelRatio > 30000);
  return page.screenshot({ path: join(OUT, `${name}.png`), fullPage: !tall });
};

try {
  await check("regression-pages", "기존 화면 회귀(공개·로그인·관리자, 5개 뷰포트/모드)", async () => {
    const pages = [["home", "/"], ["lost", "/lost"], ["found", "/found"], ["search", "/search?q=%EC%A7%80%EA%B0%91"], ["post", `/post/${publicPost.id}?type=lost`], ["privacy", "/policy/privacy"], ["login", "/login"], ["lost-new", "/lost/new"]];
    const seen = [];
    for (const profile of Object.keys(PROFILES)) {
      const ctx = await context(profile);
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      for (const [name, path] of pages) {
        const res = await page.goto(BASE + path, { waitUntil: "networkidle" });
        expect(res && res.status() < 400, `${profile} ${path} status ${res?.status()}`);
        const over = await overflow(page);
        expect(over <= 1, `${profile} ${path} horizontal overflow ${over}px`);
        if (profile.startsWith("dark")) {
          const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
          const [r, g, b] = bg.match(/\d+/g).map(Number);
          expect(r + g + b < 200, `${profile} ${path} not dark: ${bg}`);
        }
        await shot(page, `${profile}-${name}`);
      }
      expect(errors.length === 0, `${profile} page errors: ${errors.slice(0, 3).join(" | ")}`);
      seen.push(profile);
      await ctx.close();
    }
    for (const [name, path, token] of [["me", "/me", member.token], ["admin", "/admin", admin.token]]) {
      const ctx = await context("desktop-1440", token);
      const page = await ctx.newPage();
      const res = await page.goto(BASE + path, { waitUntil: "networkidle" });
      expect(res && res.status() < 400 && !page.url().includes("/login"), `${name} not reachable signed in: ${res?.status()} ${page.url()}`);
      await shot(page, `desktop-1440-${name}`);
      await ctx.close();
    }
    return `${pages.length} pages × ${seen.length} profiles + /me, /admin: status < 400, no horizontal overflow, no page errors, dark background in dark profiles`;
  });

  await check("deferred-auth-draft", "지연 로그인: 비로그인 작성→사진 포함 초안 새로고침 복원→로그인 요구→로그인 후 복원→1회 등록", async () => {
    const ctx = await context("mobile-390");
    const page = await ctx.newPage();
    const creates = [];
    page.on("request", (r) => { if (r.method() === "POST" && r.url() === `${BASE}/api/posts`) creates.push(r.url()); });
    await page.goto(`${BASE}/lost/new`);
    await page.locator('input[name="title"]').waitFor({ state: "visible" });
    await page.waitForFunction(() => !document.querySelector('input[name="title"]').disabled);
    const title = `${marker} 지연 로그인 초안`;
    await page.fill('input[name="title"]', title);
    await page.fill('textarea[name="description"]', `${marker} 초안 본문`);
    await page.locator('input[type="file"][multiple]').setInputFiles(PHOTO);
    await page.locator('img[src^="blob:"]').first().waitFor();
    await page.waitForTimeout(800);
    await page.reload();
    await page.waitForFunction((t) => document.querySelector('input[name="title"]')?.value === t, title, { timeout: 20000 });
    expect((await page.locator('img[src^="blob:"]').count()) === 1, "photo not restored after reload");
    const plain = await page.evaluate((m) => JSON.stringify(sessionStorage).includes(`${m} 초안 본문`), marker);
    expect(!plain, "draft body stored as plain text in sessionStorage");
    await page.getByRole("button", { name: "등록하기", exact: true }).click();
    await page.waitForURL(/\/login\?/, { timeout: 20000 });
    expect(creates.length === 0, "a post was created before sign-in");
    await ctx.addCookies(cookie(member.token));
    await page.goto(`${BASE}/lost/new`);
    await page.waitForFunction((t) => document.querySelector('input[name="title"]')?.value === t, title, { timeout: 20000 });
    expect((await page.locator('img[src^="blob:"]').count()) === 1, "photo not restored after sign-in");
    expect(creates.length === 0, "auto-published on sign-in");
    // No Supabase Storage locally: remove the photo, then submit the restored text.
    await page.getByRole("button", { name: "이미지 삭제" }).first().click();
    await page.getByRole("button", { name: "등록하기", exact: true }).click();
    await page.waitForURL(/\/post\/\d+\?type=lost/, { timeout: 60000 });
    expect(creates.length === 1, `expected 1 create request, saw ${creates.length}`);
    await shot(page, "deferred-created");
    const id = Number(new URL(page.url()).pathname.split("/").pop());
    // delete through the same API the 삭제 menu uses
    const status = await page.evaluate(async (postId) => (await fetch(`/api/posts/${postId}?type=lost`, { method: "DELETE" })).status, id);
    expect(status === 200, `delete status ${status}`);
    const after = await page.goto(`${BASE}/post/${id}?type=lost`);
    expect(after.status() === 404, `deleted post still served: ${after.status()}`);
    await ctx.close();
    return `post ${id}: photo + text restored after reload and after sign-in, no request before submit, exactly 1 create, deleted (DELETE 200, then 404). Photo upload itself not exercised (no Storage locally)`;
  });

  await check("campus-recommend", "학과별 캠퍼스 추천과 수동 변경, 학과 미전송", async () => {
    const ctx = await context("desktop-1440");
    const page = await ctx.newPage();
    const leaks = [];
    page.on("request", (r) => { const s = r.url() + (r.postData() ?? ""); if (s.includes("컴퓨터공학과") || s.includes(encodeURIComponent("컴퓨터공학과"))) leaks.push(r.url()); });
    await page.goto(`${BASE}/found/new`);
    await page.waitForFunction(() => !document.querySelector('input[name="title"]').disabled);
    const pressed = () => page.$$eval('[aria-label="캠퍼스 선택"] [aria-pressed="true"]', (els) => els.map((e) => e.textContent.trim()));
    await page.getByLabel("학과로 캠퍼스 추천").selectOption("컴퓨터공학과");
    expect((await pressed()).join() === "자연캠퍼스", `recommendation not applied: ${await pressed()}`);
    await page.getByRole("button", { name: "인문캠퍼스", exact: true }).click();
    expect((await pressed()).join() === "인문캠퍼스", "manual choice not applied");
    await page.fill('input[name="title"]', `${marker} 캠퍼스 확인`);
    expect((await pressed()).join() === "인문캠퍼스", "manual choice lost while editing");
    // Picking a department again is an explicit choice: it applies that department's campus.
    await page.getByLabel("학과로 캠퍼스 추천").selectOption("경영학과");
    expect((await pressed()).join() === "인문캠퍼스", "경영학과 should recommend 인문캠퍼스");
    await page.getByLabel("학과로 캠퍼스 추천").selectOption("컴퓨터공학과");
    const stored = await page.evaluate(() => localStorage.getItem("mju.departmentPref"));
    await page.goto(`${BASE}/lost/new`);
    await page.waitForFunction(() => !document.querySelector('input[name="title"]').disabled);
    expect((await pressed()).join() === "자연캠퍼스", "stored department not used on a new form");
    expect(leaks.length === 0, `department sent to the server: ${leaks[0]}`);
    await ctx.close();
    return `recommend → 자연캠퍼스, manual 인문캠퍼스 kept while editing, re-picking a department applies its campus, stored on device only (${stored}), next form recommends again, no request carried the department`;
  });

  await check("search-text-private", "검색 원문 비노출: 이름·학번은 저장되지 않고 허용 낱말만 집계", async () => {
    const queries = ["검정 지갑", "홍길동 지갑", `학번 ${STUDENT_NO} 에어팟`, "검정 지갑", "검정 지갑", "홍길동 지갑", "홍길동 지갑"];
    // Through the real board UI: short queries run as one browser request to the
    // unified search API, which is where the counting happens.
    // Earlier checks spend the anonymous AI-search ceiling (rateLimit/aiSearch.ts);
    // a search refused there runs no search and is not counted. Local DB only.
    await db.query(`DELETE FROM "RateLimitCounter" WHERE key LIKE 'aiSearch%'`);
    // Counting skips bots (a HeadlessChrome user agent) and repeats from the same
    // client within 30 minutes, so each search comes from its own emulated client.
    for (const [i, q] of queries.entries()) {
      const ctx = await context("desktop-1440", null, { userAgent: DESKTOP_UA, extraHTTPHeaders: { "x-forwarded-for": `198.51.100.${10 + i}` } });
      const page = await ctx.newPage();
      const res = await page.goto(`${BASE}/lost?q=${encodeURIComponent(q)}`, { waitUntil: "networkidle" });
      expect(res.ok(), `search ${q} status ${res.status()}`);
      await ctx.close();
    }
    // The same client repeating a search is counted once.
    const again = await context("desktop-1440", null, { userAgent: DESKTOP_UA, extraHTTPHeaders: { "x-forwarded-for": "198.51.100.10" } });
    await (await again.newPage()).goto(`${BASE}/lost?q=${encodeURIComponent(queries[0])}`, { waitUntil: "networkidle" });
    await again.close();
    // Daily counts are buffered and written in batches (record.ts: at most every 20 s).
    let rows = [];
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      ({ rows } = await db.query(`SELECT metric, value FROM "MetricDaily" WHERE metric LIKE '%search.demand.v1.lost.all'`));
      if ((rows[0]?.value ?? 0) >= queries.length) break;
    }
    ({ rows } = await db.query(`SELECT metric, value FROM "MetricDaily" WHERE metric LIKE '%search%'`));
    const all = rows.map((r) => r.metric).join("\n");
    expect(rows.length > 0, "no search metrics recorded");
    for (const bad of ["홍길동", STUDENT_NO]) expect(!all.includes(bad), `stored metric contains "${bad}"`);
    expect(all.includes("지갑"), `vocabulary word 지갑 not counted; metrics: ${rows.map((r) => `${r.metric}=${r.value}`).join(", ").slice(0, 400)}`);
    const wallet = rows.filter((r) => /(^|\.)search\.term\.v1\.lost\.[np]\..*지갑/.test(r.metric)).reduce((n, r) => n + r.value, 0);
    expect(wallet === 6, `지갑 counted ${wallet} times, expected 6 (3 "검정 지갑" + 3 "홍길동 지갑" reduced to the word; the repeat not counted); rows: ${rows.map((r) => `${r.metric}=${r.value}`).join(", ").slice(0, 500)}`);
    return `${rows.length} search metric rows (${rows.map((r) => `${r.metric}=${r.value}`).join(", ").slice(0, 300)}); none contain the name or phone digits; 지갑 counted 6×, same-client repeat ignored`;
  });

  // 2026-12-15 관리자 분석 대시보드 개편: the three views became parts of the
  // 8-area dashboard (화면 간 이동 흐름, 등록 전환 퍼널, 검색·미충족 수요 영역).
  await check("admin-stats-sections", "관리자 운영 통계 3개 섹션(화면 이동·등록 전환·검색 낱말), 320/390/1440", async () => {
    const seen = [];
    for (const profile of ["mobile-320", "mobile-390", "desktop-1440", "dark-1440"]) {
      const ctx = await context(profile, admin.token);
      const page = await ctx.newPage();
      const res = await page.goto(`${BASE}/admin/stats`, { waitUntil: "networkidle" });
      expect(res.status() < 400 && !page.url().includes("/login"), `admin stats ${res.status()} ${page.url()}`);
      for (const heading of ["화면 간 이동 흐름", "등록 전환 퍼널", "검색·미충족 수요"]) {
        expect(await page.getByRole("heading", { name: heading }).count() > 0, `${profile}: missing section ${heading}`);
      }
      const text = await page.locator("main").innerText();
      expect(!text.includes("홍길동") && !text.includes(STUDENT_NO), `${profile}: raw search text shown`);
      const section = await page.locator('[data-stats-section="검색·미충족 수요"]').innerText();
      if (!only || only.has("search-text-private")) expect(/지갑/.test(section), `${profile}: counted word 지갑 not in the search section`);
      const over = await overflow(page);
      expect(over <= 1, `${profile}: horizontal overflow ${over}px`);
      // Narrow screens: a stats table must scroll sideways inside its box, not break
      // every label into one character per line (seen at 320 px before 2026-12-13).
      const broken = await page.$$eval("main table th, main table td", (cells) => cells.filter((cell) => {
        if (!cell.textContent.trim()) return false;
        const range = document.createRange();
        range.selectNodeContents(cell);
        return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 2;
      }).map((cell) => cell.textContent.trim()).slice(0, 5));
      expect(broken.length === 0, `${profile}: table cells wrapped over 2+ lines: ${broken.join(" | ")}`);
      await shot(page, `${profile}-admin-stats`);
      // Section-sized images are what a person actually reviews (the full page is very long).
      for (const [i, name] of ["화면 간 이동 흐름", "검색·미충족 수요"].entries()) {
        await page.locator(`[data-stats-section="${name}"]`).screenshot({ path: join(OUT, `${profile}-admin-section-${i + 1}.png`) });
      }
      await page.locator('[data-stats-section="등록 전환 퍼널"]').screenshot({ path: join(OUT, `${profile}-admin-section-funnel.png`) });
      seen.push(profile);
      await ctx.close();
    }
    return `3 sections present in ${seen.join(", ")}; 지갑(3회 이상) shown, 이름·학번 not shown; no page overflow`;
  });

  await check("share-metadata", "공유 메타데이터와 숨긴·정리된 게시글 정보 보호", async () => {
    const html = await (await fetch(`${BASE}/post/${publicPost.id}?type=lost`)).text();
    const og = (p) => html.match(new RegExp(`<meta property="og:${p}" content="([^"]*)"`))?.[1] ?? "";
    expect(og("title").includes(publicPost.title), `og:title missing title: ${og("title")}`);
    expect(!og("description").includes("비공개여야 할 본문") && !og("description").includes(member.user.nickname), `og:description leaks: ${og("description")}`);
    // removed (탈퇴 정리): 404 for everyone but admins. temp-hidden (임시 숨김): a 200
    // "임시 숨김 처리된 게시글이에요" screen for everyone but the author and admins.
    for (const [post, type, status] of [[hiddenPost, "found", 200], [removedPost, "lost", 404]]) {
      const res = await fetch(`${BASE}/post/${post.id}?type=${type}`);
      const body = await res.text();
      expect(res.status === status, `${post.title}: status ${res.status}, expected ${status}`);
      if (status === 200) expect(body.includes("임시 숨김 처리된 게시글이에요"), `${post.title}: hidden notice not shown`);
      expect(!body.includes(post.title), `${post.title}: title present in the response`);
      expect(/<meta name="robots" content="noindex/.test(body), `${post.title}: no noindex`);
    }
    const ctx = await context("mobile-390");
    const page = await ctx.newPage();
    await page.goto(`${BASE}/post/${publicPost.id}?type=lost`);
    // One share menu since PR #56 (owner request): a single "공유" button opens the copy items.
    const shareButton = page.getByRole("button", { name: "공유", exact: true });
    expect(await shareButton.count() === 1, "share menu button 공유 missing");
    await shareButton.click();
    for (const name of ["링크 복사", "에브리타임용 공유"]) expect(await page.getByRole("menuitem", { name, exact: true }).count() === 1, `share menu item ${name} missing`);
    await ctx.close();
    // 단계 4 E-1: 에브리타임용 공유 copies a short post made of public fields plus the link.
    const clip = await context("desktop-1440");
    await clip.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    const clipPage = await clip.newPage();
    await clipPage.goto(`${BASE}/post/${publicPost.id}?type=lost`);
    await clipPage.getByRole("button", { name: "공유", exact: true }).click();
    await clipPage.getByRole("menuitem", { name: "에브리타임용 공유", exact: true }).click();
    await clipPage.getByText("에브리타임에 붙여 넣을 글을 복사했어요.").waitFor({ timeout: 10000 });
    const copied = await clipPage.evaluate(() => navigator.clipboard.readText());
    await clip.close();
    const lines = copied.split("\n");
    expect(lines[0] === `[분실] ${publicPost.title}`, `everytime text head: ${lines[0]}`);
    expect(lines.some((l) => l.includes("인문캠퍼스")), "everytime text has no campus");
    expect(lines.at(-1).endsWith(`/post/${publicPost.id}?type=lost&utm_source=everytime&utm_medium=share`), `everytime text link: ${lines.at(-1)}`);
    expect(!copied.includes("비공개여야 할 본문") && !copied.includes(member.user.nickname), "everytime text leaks the body or the author");
    return `public: og:title has the title, og:description only type·campus·brand (${og("description")}); temp-hidden post: 200 임시 숨김 notice, removed post: 404, both noindex with the title absent; share menu opens with 링크 복사·에브리타임용 공유; 에브리타임 text ${JSON.stringify(lines.slice(0, -1))} + utm link, no body/author`;
  });

  await check("link-preview-crawlers", "링크 미리보기 크롤러가 받는 HTML(쿠키·JS 없음, 메타 위치)", async () => {
    // What a messenger's link-preview fetcher receives: one plain GET, no cookies, no JS.
    // Next streams metadata into <body> for user agents outside its HTML_LIMITED_BOT
    // list; fetchers that read only <head> then show no preview. KakaoTalk's scraper
    // identifies as facebookexternalhit + kakaotalk-scrap. Everytime's fetcher user
    // agent is not published, so generic app fetchers are probed and reported.
    const agents = {
      kakaotalk: "facebookexternalhit/1.1; kakaotalk-scrap/1.0; +https://devtalk.kakao.com/t/scrap/33984",
      "kakaotalk-scrap-only": "kakaotalk-scrap/1.0; +https://devtalk.kakao.com/t/scrap/33984",
      "generic-okhttp": "okhttp/4.12.0",
      "generic-browser-like": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36",
    };
    const placement = {};
    for (const [name, ua] of Object.entries(agents)) {
      const res = await fetch(`${BASE}/post/${publicPost.id}?type=lost`, { headers: { "user-agent": ua } });
      const html = await res.text();
      expect(res.status === 200, `${name}: status ${res.status}`);
      const head = html.slice(0, html.indexOf("</head>"));
      const tag = /<meta property="og:title" content="([^"]*)"/;
      const where = tag.test(head) ? "head" : tag.test(html) ? "body" : "none";
      expect(where !== "none", `${name}: no og:title in the HTML`);
      expect(!/<meta[^>]*비공개여야 할 본문/.test(html), `${name}: post body in a meta tag`);
      placement[name] = where;
    }
    expect(placement.kakaotalk === "head", `KakaoTalk scraper gets og:title in ${placement.kakaotalk}, not <head>`);
    return `og:title placement by user agent: ${Object.entries(placement).map(([k, v]) => `${k}=${v}`).join(", ")}; all 200 without cookies`;
  });

  // 단계 4 O-2: a picked photo can be masked before upload; the masked copy
  // replaces it in the gallery and the covered area is solid black, as shown
  // in the editor (a mosaic let digits be read back, PR #75 verification).
  await check("photo-mask", "사진 가리기(단색 채우기) 320/다크 390/1440, 원본 대신 가린 사진", async () => {
    // Inside a box (0..1 fractions): mean difference between neighbouring
    // pixels (a photo's detail) and the brightest channel value seen.
    const detail = (page, rect) => page.evaluate(async ({ rect }) => {
      const img = document.querySelector('ul img[src^="blob:"]');
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const x = Math.floor(rect.x * c.width), y = Math.floor(rect.y * c.height);
      const w = Math.floor(rect.w * c.width), h = Math.floor(rect.h * c.height);
      const d = g.getImageData(x, y, w, h).data;
      let sum = 0, n = 0, max = 0;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const a = (j * w + i) * 4;
        max = Math.max(max, d[a], d[a + 1], d[a + 2]);
        if (i === 0) continue;
        const b = a - 4;
        sum += Math.abs(d[a] - d[b]) + Math.abs(d[a + 1] - d[b + 1]) + Math.abs(d[a + 2] - d[b + 2]);
        n++;
      }
      return { value: sum / n / 3, max, src: img.src };
    }, { rect });
    const RECT = { x: 0.2, y: 0.3, w: 0.5, h: 0.3 };
    const results = [];
    for (const profile of ["mobile-320", "dark-390", "desktop-1440"]) {
      const ctx = await context(profile, member.token);
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${BASE}/found/new`);
      await page.locator('input[type="file"][multiple]').setInputFiles(PHOTO);
      await page.locator('ul img[src^="blob:"]').first().waitFor();
      const before = await detail(page, RECT);
      await page.locator("[data-photo-mask-open]").first().click();
      const dialog = page.locator("[data-photo-mask-dialog]");
      await dialog.waitFor({ state: "visible" });
      const surface = dialog.locator("[data-photo-mask-surface]");
      const box = await surface.boundingBox();
      await page.mouse.move(box.x + box.width * RECT.x, box.y + box.height * RECT.y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * (RECT.x + RECT.w), box.y + box.height * (RECT.y + RECT.h), { steps: 8 });
      await page.mouse.up();
      expect((await dialog.locator("[data-photo-mask-rect]").count()) === 1, `${profile}: drag did not make a box`);
      // What the editor shows is what the file gets: an opaque black box.
      const shown = await dialog.locator("[data-photo-mask-rect]").first().evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, opacity: s.opacity };
      });
      expect(shown.bg === "rgb(0, 0, 0)" && shown.opacity === "1", `${profile}: editor box is ${JSON.stringify(shown)}, not opaque black`);
      for (const b of await dialog.getByRole("button").all()) {
        const h = (await b.boundingBox())?.height ?? 0;
        expect(h >= 44, `${profile} dialog button "${await b.innerText()}" is ${h}px tall`);
      }
      const over = await overflow(page);
      expect(over <= 1, `${profile} horizontal overflow ${over}px with the dialog open`);
      await shot(page, `${profile}-photo-mask-dialog`);
      await dialog.locator("[data-photo-mask-apply]").click();
      await dialog.waitFor({ state: "hidden", timeout: 15000 });
      await page.waitForFunction((src) => document.querySelector('ul img[src^="blob:"]')?.src !== src, before.src);
      // the box, less a 1% rim for the drag rounding and WebP edge ringing
      const after = await detail(page, { x: RECT.x + 0.01, y: RECT.y + 0.01, w: RECT.w - 0.02, h: RECT.h - 0.02 });
      expect(before.max > 40, `${profile}: test photo area was already dark (max ${before.max})`);
      expect(after.max <= 8 && after.value < 0.5, `${profile}: covered area is not solid black (max ${after.max}, detail ${after.value.toFixed(2)} vs ${before.value.toFixed(1)})`);
      expect((await page.locator('ul img[src^="blob:"]').count()) === 1, `${profile}: gallery should still hold one photo`);
      expect(errors.length === 0, `${profile} page errors: ${errors.join(" | ")}`);
      await shot(page, `${profile}-photo-mask-after`);
      results.push(`${profile} detail ${before.value.toFixed(1)}→${after.value.toFixed(2)}, max ${before.max}→${after.max}`);
      await ctx.close();
    }
    return `drag → opaque black box in the editor → 적용: covered area solid black (${results.join("; ")}); buttons ≥44px; no overflow or page errors; one photo stays in the gallery`;
  });

  // 단계 4 O-1: "다음 습득물 등록" keeps the 보관 상태 of the previous post,
  // starts from the photos, and nothing of the previous item (its draft or
  // its receipt) reaches the next form.
  await check("quick-register", "연속 등록: 보관 상태 이어받기·사진 우선·이전 글 초안/영수증 차단, 320/다크 390/1440", async () => {
    const prev = await one(
      `INSERT INTO "FoundPost" (user_id, title, description, category, campus, custody, created_at, updated_at) VALUES ($1, $2, 'quick register fixture', 'wallet', '자연캠퍼스', $3::jsonb, now(), now()) RETURNING id`,
      [member.user.id, `${marker} 이전 물건`, JSON.stringify({ state: "REPORTED", place: "학생지원팀" })],
    );
    const leak = `${marker} 이전 물건 초안`;
    const results = [];
    for (const profile of ["mobile-320", "dark-390", "desktop-1440"]) {
      const ctx = await context(profile, member.token);
      // what a failed photo step on the previous post leaves behind
      await ctx.addInitScript(({ owner, id, title }) => {
        if (sessionStorage.getItem("qr-seeded")) return;
        sessionStorage.setItem("qr-seeded", "1");
        localStorage.setItem(`mju-find:post-draft:v1:${owner}:found`, JSON.stringify({
          title, description: title, categoryCode: null, subcategory: null, campus: "자연캠퍼스", location: "", locationUnknown: true,
          date: "", time: "", dateUnknown: true, exactTime: false, organizationId: null, photoCount: 0, createdPostId: id, savedAt: Date.now(),
        }));
        sessionStorage.setItem("mju-find:post-receipt:found", JSON.stringify({ id, owner, expires: Date.now() + 3600000 }));
      }, { owner: member.user.id, id: prev.id, title: leak });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${BASE}/found/new?after=${prev.id}`, { waitUntil: "networkidle" });
      expect(new URL(page.url()).pathname === "/found/new", `${profile}: sent to ${page.url()} (the previous post's receipt)`);
      const notice = await page.locator("[data-next-post-notice]").innerText();
      expect(notice.includes("보관 상태"), `${profile}: notice does not say the 보관 상태 came over: ${notice}`);
      const firstIsPhotos = await page.evaluate(() => document.querySelector("form section")?.hasAttribute("data-photo-section") ?? false);
      expect(firstIsPhotos, `${profile}: the photo section is not first`);
      expect(await page.locator("[data-photo-first-hint]").isVisible(), `${profile}: no masking hint next to the photos`);
      const handed = page.getByRole("button", { name: "기관에 맡김" });
      expect((await handed.getAttribute("aria-pressed")) === "true", `${profile}: 기관에 맡김 not chosen`);
      const placeValues = await page.locator("fieldset input").evaluateAll((els) => els.map((e) => e.value));
      expect(placeValues.includes("학생지원팀"), `${profile}: place not filled (${JSON.stringify(placeValues)})`);
      expect((await page.locator('input[name="title"]').inputValue()) === "", `${profile}: title is not empty`);
      expect(!(await page.content()).includes(leak), `${profile}: the previous post's draft shows on the next form`);
      await page.waitForFunction((key) => localStorage.getItem(key) === null, `mju-find:post-draft:v1:${member.user.id}:found`, { timeout: 5000 });
      expect((await page.evaluate(() => sessionStorage.getItem("mju-find:post-receipt:found"))) === null, `${profile}: receipt not cleared`);
      const over = await overflow(page);
      expect(over <= 1, `${profile} horizontal overflow ${over}px`);
      expect(errors.length === 0, `${profile} page errors: ${errors.join(" | ")}`);
      await shot(page, `${profile}-quick-register`);
      results.push(profile);
      await ctx.close();
    }
    // A plain new found post (no 연속 등록, no organization) starts empty. On a
    // computer it keeps the photos last; on a phone it starts from them (X-1).
    const ctx = await context("desktop-1440", member.token, { userAgent: DESKTOP_UA });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/found/new`, { waitUntil: "networkidle" });
    const plainFirst = await page.evaluate(() => document.querySelector("form section")?.hasAttribute("data-photo-section") ?? false);
    expect(!plainFirst, "a plain found post on a computer should keep the photos last");
    expect((await page.getByRole("button", { name: "기관에 맡김" }).getAttribute("aria-pressed")) === "false", "a plain found post must start with no 보관 상태");
    await ctx.close();
    await db.query(`DELETE FROM "FoundPost" WHERE id = $1 AND user_id = $2`, [prev.id, member.user.id]);
    return `?after=${prev.id} (기관에 맡김·학생지원팀): ${results.join(", ")} -- notice names 보관 상태, photos first with the masking hint, 기관에 맡김 + place filled, title empty, previous draft not shown and cleared, receipt cleared without a redirect; plain /found/new on a computer keeps photos last`;
  });

  // 단계 4 X-1: a plain found post from a phone starts from the photos (camera
  // button first on screen, masking hint next to it); the lost form keeps its order.
  await check("photo-first-mobile", "휴대폰 습득물 등록은 사진 먼저(촬영 버튼·가리기 안내), 분실물·PC는 기존 순서, 320/다크 390", async () => {
    const PHONE_UA = "Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    const seen = [];
    for (const profile of ["mobile-320", "dark-390"]) {
      for (const token of [member.token, null]) {
        const ctx = await context(profile, token, { userAgent: PHONE_UA });
        const page = await ctx.newPage();
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto(`${BASE}/found/new`, { waitUntil: "networkidle" });
        const first = await page.evaluate(() => document.querySelector("form section")?.hasAttribute("data-photo-section") ?? false);
        expect(first, `${profile}${token ? "" : " (signed out)"}: the photo section is not first`);
        expect(await page.locator("[data-photo-first-hint]").isVisible(), `${profile}: no masking hint next to the photos`);
        const camera = page.locator('label:has(input[capture="environment"])').first();
        const cameraBox = await camera.boundingBox();
        const titleBox = await page.locator('input[name="title"]').boundingBox();
        expect(cameraBox && titleBox && cameraBox.y < titleBox.y, `${profile}: camera button is not above the title`);
        expect(cameraBox.height >= 44, `${profile}: camera button ${cameraBox.height}px tall (want >= 44)`);
        expect((await overflow(page)) <= 1, `${profile}: horizontal overflow`);
        expect(errors.length === 0, `${profile} page errors: ${errors.join(" | ")}`);
        if (token) {
          await shot(page, `${profile}-photo-first-found`);
          await page.goto(`${BASE}/lost/new`, { waitUntil: "networkidle" });
          const lostFirst = await page.evaluate(() => document.querySelector("form section")?.hasAttribute("data-photo-section") ?? false);
          expect(!lostFirst, `${profile}: the lost form should keep the photos last`);
        }
        seen.push(`${profile}${token ? "" : "(비로그인)"}`);
        await ctx.close();
      }
    }
    return `${seen.join(", ")}: phone UA → photos first, camera button above the title (>= 44px), masking hint shown, no overflow; /lost/new keeps photos last`;
  });

  // 단계 4 R-3: the daily cron sends one in-app "찾으셨나요?" per open post at 14/30 days.
  await check("status-check", "오래된 글 상태 확인 알림: 14·30일 열린 글만 1회, 중복 없음, 알림에서 글로 이동", async () => {
    const ago = (days) => `now() - interval '${days} days'`;
    const mk = async (table, title, days, extra = "") => one(
      `INSERT INTO "${table}" (user_id, title, description, category, campus, created_at, updated_at${extra ? `, ${extra.split("=")[0]}` : ""}) VALUES ($1, $2, 'status check fixture', 'wallet', '인문캠퍼스', ${ago(days)}, now()${extra ? `, ${extra.split("=")[1]}` : ""}) RETURNING id`,
      [member.user.id, `${marker} ${title}`],
    );
    const due14 = await mk("LostPost", "14일 열린 분실물", 15);
    const due30 = await mk("FoundPost", "30일 열린 습득물", 31);
    const young = await mk("LostPost", "10일 된 글", 10);
    const old = await mk("LostPost", "60일 된 글", 60);
    const done = await mk("LostPost", "이미 찾은 글", 15, "status='찾음'");
    const hidden = await mk("FoundPost", "숨긴 글", 15, "temp_hidden_at=now()");
    // a deactivated (탈퇴) author: the post stays, no notification may be queued for them
    const withdrawn = await makeUser("withdrawn");
    await db.query(`UPDATE "User" SET deleted_at = now() WHERE id = $1`, [withdrawn.user.id]);
    const orphan = await one(`INSERT INTO "LostPost" (user_id, title, description, category, campus, created_at, updated_at) VALUES ($1, $2, 'status check fixture', 'wallet', '인문캠퍼스', ${ago(15)}, now()) RETURNING id`, [withdrawn.user.id, `${marker} 탈퇴 작성자 글`]);
    const cron = () => fetch(`${BASE}/api/admin/settings`, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
    expect((await fetch(`${BASE}/api/admin/settings`)).status === 401, "cron without the secret must be refused");
    for (let i = 0; i < 2; i++) {
      const res = await cron();
      expect(res.ok, `cron run ${i + 1} status ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const { rows } = await db.query(`SELECT related_type, related_id, title FROM "Notification" WHERE user_id = $1 AND type = 'post_managed' ORDER BY related_id`, [member.user.id]);
    const got = rows.map((r) => `${r.related_type}:${r.related_id}`).sort();
    const want = [`lost_post_check_14:${due14.id}`, `found_post_check_30:${due30.id}`].sort();
    expect(JSON.stringify(got) === JSON.stringify(want), `notifications ${JSON.stringify(got)}, expected ${JSON.stringify(want)} (young ${young.id}, old ${old.id}, done ${done.id}, hidden ${hidden.id} must get none; two runs, no duplicate)`);
    const toWithdrawn = await one(`SELECT count(*)::int AS n FROM "Notification" WHERE user_id = $1`, [withdrawn.user.id]);
    expect(toWithdrawn.n === 0, `a deactivated author got ${toWithdrawn.n} notification(s) for post ${orphan.id}`);
    await db.query(`DELETE FROM "LostPost" WHERE user_id = $1`, [withdrawn.user.id]);
    await db.query(`DELETE FROM "UserIdentityInfo" WHERE user_id = $1`, [withdrawn.user.id]);
    await db.query(`DELETE FROM "User" WHERE id = $1 AND email LIKE $2`, [withdrawn.user.id, `${marker}-%`]);
    const ctx = await context("mobile-390", member.token);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/notifications`, { waitUntil: "networkidle" });
    await page.getByText("잃어버린 물건을 찾으셨나요?").first().tap();
    await page.waitForURL(new RegExp(`/post/${due14.id}\\?type=lost`), { timeout: 15000 });
    await shot(page, "mobile-390-status-check-post");
    await ctx.close();
    await db.query(`DELETE FROM "Notification" WHERE user_id = $1`, [member.user.id]);
    return `2 cron runs: ${got.join(", ")} only (10·60일, 찾음, 숨김, 탈퇴 작성자 제외, 중복 없음); 401 without the secret; tapping the notification opens /post/${due14.id}?type=lost`;
  });

  // 단계 4 S-1: a 0건 search screen offers a keyword alert with the words filled in
  // and a 분실물 post; presses and alerts made from there are fixed daily counts.
  await check("zero-result", "0건 화면 다음 행동(알림 미리 채움·분실물 글), 320/다크 390/1440, 고정 이름 합계만", async () => {
    const words = `${marker.slice(-6)} 없는물건`;
    const path = `/found?q=${encodeURIComponent(words)}`;
    for (const profile of ["mobile-320", "dark-390", "desktop-1440"]) {
      const ctx = await context(profile);
      const page = await ctx.newPage();
      await page.goto(BASE + path, { waitUntil: "networkidle" });
      const box = page.locator("[data-zero-result-actions]");
      await box.waitFor({ timeout: 15000 });
      for (const link of await box.locator("a").all()) {
        const h = (await link.boundingBox())?.height ?? 0;
        expect(h >= 44, `${profile} button "${await link.innerText()}" is ${h}px tall`);
      }
      expect((await box.locator("a").count()) === 2, `${profile}: expected 알림 + 분실물 글 buttons on the 습득물 board`);
      const over = await overflow(page);
      expect(over <= 1, `${profile} horizontal overflow ${over}px`);
      await shot(page, `${profile}-zero-result`);
      await ctx.close();
    }
    // Counting: a browser that did not opt out of statistics (unlike context()).
    const counted = async (token, ip) => {
      const ctx = await browser.newContext({ locale: "ko-KR", ...PROFILES["mobile-390"], userAgent: DESKTOP_UA, extraHTTPHeaders: { "x-forwarded-for": ip } });
      if (token) await ctx.addCookies(cookie(token));
      return ctx;
    };
    const signedIn = await counted(member.token, "198.51.100.71");
    const page = await signedIn.newPage();
    await page.goto(BASE + path, { waitUntil: "networkidle" });
    await page.locator("[data-zero-result-actions] a").first().tap();
    await page.waitForURL(/\/me\/keyword-alerts\?/, { timeout: 15000 });
    const url = new URL(page.url());
    expect(url.searchParams.get("from") === "zero" && url.searchParams.get("type") === "found", `alert link ${url.search}`);
    await page.locator("[data-keyword-alert-prefill]").waitFor({ timeout: 15000 });
    const alertForm = page.locator("form").filter({ has: page.getByRole("button", { name: "추가하기", exact: true }) });
    const filled = await alertForm.locator("input[type=text]").first().inputValue();
    expect(filled === words, `keyword field "${filled}", expected the search words`);
    await shot(page, "mobile-390-zero-result-alert-prefill");
    await alertForm.getByRole("button", { name: "추가하기", exact: true }).tap();
    await page.locator("[data-keyword-alert-prefill]").waitFor({ state: "detached", timeout: 15000 });
    const alert = await one(`SELECT keyword, post_type FROM "KeywordAlert" WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [member.user.id]);
    expect(alert?.keyword === words, `created alert ${JSON.stringify(alert)}`);
    await signedIn.close();
    const anon = await counted(null, "198.51.100.72");
    const anonPage = await anon.newPage();
    await anonPage.goto(BASE + path, { waitUntil: "networkidle" });
    await anonPage.locator("[data-zero-result-actions] a", { hasText: "분실물 글 올리기" }).tap();
    await anonPage.waitForURL(/\/lost\/new/, { timeout: 15000 });
    await anon.close();
    let rows = [];
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      ({ rows } = await db.query(`SELECT metric, value FROM "MetricDaily" WHERE metric LIKE 'conversion.zero_result.%' ORDER BY metric`));
      if (rows.length >= 3) break;
    }
    const got = Object.fromEntries(rows.map((r) => [r.metric, r.value]));
    for (const event of ["alert", "alert_created", "lost_post"]) expect(got[`conversion.zero_result.v1.${event}`] === 1, `${event} counted ${got[`conversion.zero_result.v1.${event}`]}; rows ${JSON.stringify(got)}`);
    const stray = await one(`SELECT count(*)::int AS n FROM "MetricDaily" WHERE metric LIKE $1`, [`%${marker.slice(-6)}%`]);
    expect(stray.n === 0, "a metric name contains the search words");
    return `buttons ≥44px, no overflow (320·다크 390·1440); 알림 link prefilled "${words}" (습득물) and saved; MetricDaily ${JSON.stringify(got)}; no metric holds the words`;
  });

  // 단계 4 S-5: a 0건 search with a campus filter offers the same search without it.
  await check("zero-result-relax", "0건 조건 완화 버튼(캠퍼스 해제), 320/다크 390/1440", async () => {
    const words = `${marker.slice(-6)} 없는물건`;
    const path = `/found?q=${encodeURIComponent(words)}&campus=${encodeURIComponent("자연캠퍼스")}`;
    for (const profile of ["mobile-320", "dark-390", "desktop-1440"]) {
      const ctx = await context(profile);
      const page = await ctx.newPage();
      await page.goto(BASE + path, { waitUntil: "networkidle" });
      const box = page.locator("[data-zero-result-relax]");
      await box.waitFor({ timeout: 15000 });
      const links = await box.locator("a").all();
      expect(links.length === 1, `${profile}: expected one relax button, got ${links.length}`);
      expect(((await links[0].boundingBox())?.height ?? 0) >= 44, `${profile} relax button under 44px`);
      const over = await overflow(page);
      expect(over <= 1, `${profile} horizontal overflow ${over}px`);
      if (profile === "mobile-320") await shot(page, `${profile}-zero-result-relax`);
      await links[0].click();
      await page.waitForURL((u) => !u.search.includes("campus"), { timeout: 15000 });
      expect(new URL(page.url()).searchParams.get("q") === words, `${profile}: search words lost after relaxing`);
      await ctx.close();
    }
    return "relax button ≥44px, no overflow (320·다크 390·1440); campus removed, words kept";
  });

  // 단계 4 S-3: typing shows representative vocabulary words; choosing one fills
  // the search box. Nothing is stored (no request carries the typed text).
  await check("search-suggest", "검색어 자동 완성(허용 어휘 대표 낱말), 320/다크 390/1440", async () => {
    for (const profile of ["mobile-320", "dark-390", "desktop-1440"]) {
      const ctx = await context(profile);
      const page = await ctx.newPage();
      const requests = [];
      page.on("request", (r) => requests.push(r.url()));
      await page.goto(BASE + "/search", { waitUntil: "networkidle" });
      const input = page.locator("input[name=q]");
      await input.click();
      await input.pressSequentially("검정 지", { delay: 60 });
      const list = page.locator("[role=listbox] [role=option]");
      await list.first().waitFor({ timeout: 15000 });
      const texts = await list.allInnerTexts();
      expect(texts.includes("지갑"), `${profile}: expected 지갑 in ${JSON.stringify(texts)}`);
      for (const option of await list.all()) expect(((await option.boundingBox())?.height ?? 0) >= 44, `${profile} option under 44px`);
      const over = await overflow(page);
      expect(over <= 1, `${profile} horizontal overflow ${over}px`);
      await shot(page, `${profile}-search-suggest`);
      await list.filter({ hasText: /^지갑$/ }).first().click();
      expect((await input.inputValue()) === "검정 지갑 ", `${profile}: input "${await input.inputValue()}"`);
      expect(!requests.some((u) => u.includes(encodeURIComponent("검정")) && !u.includes("/search")), `${profile}: typed text appeared in a request`);
      await ctx.close();
    }
    return "자동 완성 ≥44px, no overflow (320·다크 390·1440); 선택 시 입력 채움, 입력 문구가 요청에 실리지 않음";
  });

  // 단계 4 G-1·G-2: the home JSON-LD names the operator team and site search, and
  // /guide opens without signing in, with every internal link answering.
  await check("guide", "분실물 찾는 법 안내(/guide)와 홈 구조화 데이터, 320/다크 390/1440", async () => {
    const errors = [];
    for (const profile of ["mobile-320", "dark-390", "desktop-1440"]) {
      const ctx = await context(profile);
      const page = await ctx.newPage();
      page.on("console", (m) => m.type() === "error" && errors.push(`${profile}: ${m.text()}`));
      const res = await page.goto(BASE + "/guide", { waitUntil: "networkidle" });
      expect(res.status() === 200, `${profile} /guide status ${res.status()}`);
      expect((await page.locator("h1").innerText()) === "명지대학교 분실물 찾는 법", `${profile} h1`);
      const over = await overflow(page);
      expect(over <= 1, `${profile} /guide horizontal overflow ${over}px`);
      await shot(page, `${profile}-guide`);
      await ctx.close();
    }
    expect(errors.length === 0, `console errors: ${errors.slice(0, 3).join(" | ")}`);
    const ctx = await context("desktop-1440");
    const page = await ctx.newPage();
    await page.goto(BASE + "/guide", { waitUntil: "networkidle" });
    const links = await page.locator("main a[href^='/']").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    const statuses = [];
    for (const href of new Set(links)) statuses.push([href, (await ctx.request.get(BASE + href, { maxRedirects: 0 })).status()]);
    const broken = statuses.filter(([, s]) => s >= 400);
    expect(broken.length === 0, `broken guide links ${JSON.stringify(broken)}`);
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    const ld = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
    expect(ld.name === "명지대학교 분실물 센터" && ld.publisher?.name === "명지대학교 분실물 센터 운영팀", `JSON-LD ${JSON.stringify(ld).slice(0, 200)}`);
    expect(ld.potentialAction?.target?.urlTemplate?.endsWith("/search?q={search_term_string}"), "SearchAction target");
    // The footer renders its sections twice (desktop columns, mobile menu); one is visible.
    const footer = await page.locator("footer a[href='/guide']").filter({ visible: true }).count();
    expect(footer === 1, `visible footer /guide links: ${footer}`);
    await ctx.close();
    return `/guide 200 with no overflow or console errors (320·다크 390·1440); links ${statuses.map(([h, s]) => `${h}=${s}`).join(", ")}; home JSON-LD publisher + SearchAction; footer link`;
  });

  // 단계 4 X-5: axe-core WCAG 2.x A·AA (2.2 target-size 포함) on the main public
  // and signed-in screens. critical/serious fail; moderate/minor are recorded.
  await check("a11y", "접근성 자동 점검(axe WCAG 2.2 AA, 주요 화면 × 모바일 390·다크 390·1440)", async () => {
    const pages = [["home", "/"], ["lost", "/lost"], ["found", "/found"], ["search", "/search?q=%EC%A7%80%EA%B0%91"], ["post", `/post/${publicPost.id}?type=lost`], ["guide", "/guide"], ["login", "/login"], ["lost-new", "/lost/new"], ["found-new", "/found/new"],
      ["items", "/items"], ["organizations", "/organizations"], ["privacy", "/policy/privacy"], ["terms", "/policy/terms"], ["community", "/policy/community"]];
    const signedIn = [["me", "/me"], ["keyword-alerts", "/me/keyword-alerts"], ["posts-mine", "/posts/mine"], ["notifications", "/notifications"], ["chat", "/chat"], ["feedback", "/feedback"], ["me-thanks", "/me/thanks"], ["me-comments", "/me/comments"]];
    const adminPages = [["admin", "/admin"], ["admin-stats", "/admin/stats"], ["admin-stats-users", "/admin/stats?tab=users"], ["admin-stats-admins", "/admin/stats?tab=admins"], ["admin-stats-dev", "/admin/stats?tab=dev"], ["admin-utm", "/admin/utm"],["admin-posts", "/admin/posts"], ["admin-reports", "/admin/reports"], ["admin-users", "/admin/users"]];
    const rows = [];
    for (const profile of ["mobile-390", "dark-390", "desktop-1440"]) {
      for (const [list, token] of [[pages, null], [signedIn, member.token], [adminPages, admin.token]]) {
        // Reduced motion: ScrollReveal keeps below-the-fold sections at opacity 0 until
        // scrolled into view, and axe would score that transient state (1.05:1) instead
        // of the colors a reader actually sees once the section has arrived.
        const ctx = await context(profile, token, { reducedMotion: "reduce" });
        const page = await ctx.newPage();
        for (const [name, path] of list) {
          const res = await page.goto(BASE + path, { waitUntil: "networkidle" });
          expect(res && res.status() < 400, `${profile} ${path} status ${res?.status()}`);
          await page.addScriptTag({ path: a11y.axeSourcePath() });
          rows.push({ page: name, profile, violations: await page.evaluate(a11y.runAxeInPage, [...a11y.A11Y_TAGS]) });
        }
        await ctx.close();
      }
    }
    writeFileSync(join(OUT, "a11y.json"), JSON.stringify({ tags: a11y.A11Y_TAGS, blocking: a11y.A11Y_BLOCKING, rows }, null, 2));
    const verdict = a11y.summarizeA11y(rows);
    expect(verdict.blockers.length === 0, `critical/serious: ${verdict.blockers.slice(0, 8).join(" | ")} -- ${verdict.summary}`);
    return verdict.summary;
  });

  // 단계 4 X-4: on a phone the post's main action is always reachable: either its own
  // button is on screen or the fixed bar shows it (never both), and md+ has no bar.
  await check("post-sticky-action", "상세 하단 고정 행동 버튼(스크롤로 사라지면 표시), 320/다크 390/1440", async () => {
    for (const profile of ["mobile-320", "dark-390", "desktop-1440"]) {
      const ctx = await context(profile);
      const page = await ctx.newPage();
      await page.goto(`${BASE}/post/${publicPost.id}?type=lost`, { waitUntil: "networkidle" });
      const main = page.locator("#post-main-action");
      expect((await main.count()) === 1, `${profile}: main action missing`);
      const bar = page.locator("[data-post-sticky-action]");
      if (profile === "desktop-1440") {
        expect((await bar.count()) === 0 || !(await bar.isVisible()), "desktop shows the fixed bar");
      } else {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForTimeout(500);
        const mainVisible = await main.evaluate((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
        const barVisible = (await bar.count()) > 0 && (await bar.isVisible());
        expect(mainVisible !== barVisible, `${profile}: main action visible=${mainVisible}, fixed bar visible=${barVisible}`);
        if (barVisible) {
          const box = await bar.boundingBox();
          const nav = await page.locator("nav[aria-label]").last().boundingBox();
          expect(box.height >= 44, `${profile} bar ${box.height}px`);
          expect(!nav || box.y + box.height <= nav.y + 1, `${profile}: bar overlaps the tab bar`);
        }
        const over = await overflow(page);
        expect(over <= 1, `${profile} horizontal overflow ${over}px`);
        await shot(page, `${profile}-post-sticky-action`);
      }
      await ctx.close();
    }
    return "main action or fixed bar (exactly one) on 320·다크 390, no bar on 1440, bar clear of the tab bar, no overflow";
  });

  await check("privacy-notice", "개인정보처리방침 검색어 통계 고지와 변경 안내", async () => {
    const ctx = await context("desktop-1440");
    const page = await ctx.newPage();
    await page.goto(`${BASE}/policy/privacy`);
    const text = await page.locator("main").innerText();
    for (const phrase of ["검색어 통계", "정한 낱말", "90일"]) expect(text.includes(phrase), `policy lacks "${phrase}"`);
    const effective = text.match(/시행일[^0-9\n]{0,12}\d{4}\D{1,3}\d{1,2}\D{1,3}\d{1,2}/)?.[0] ?? "(시행일 날짜 없음)";
    await page.goto(`${BASE}/`);
    const bar = await page.locator("[data-privacy-notice-bar]").count();
    await ctx.close();
    return `policy has 검색어 통계·정한 낱말·90일; ${effective}; home notice bar count ${bar}`;
  });

  // 단계 4 E-3: arriving from 에브리타임 (utm_source or referrer), home and the
  // boards start with a "search, then keyword alert" tip; other visits do not.
  await check("everytime-arrival", "에브리타임 유입 첫 화면 안내(검색·알림 받기), 320/다크 390/1440, 다른 유입은 없음", async () => {
    const seen = [];
    const cases = [
      ["mobile-320", null, "/?utm_source=everytime&utm_medium=post", {}],
      ["dark-390", member.token, "/found?utm_source=et", {}],
      ["desktop-1440", null, "/lost", { referer: "https://everytime.kr/385590/v/1" }],
    ];
    for (const [profile, token, path, headers] of cases) {
      const ctx = await context(profile, token, { extraHTTPHeaders: headers });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(BASE + path, { waitUntil: "networkidle" });
      const tip = page.locator("[data-everytime-welcome]");
      expect(await tip.isVisible(), `${profile} ${path}: no 에브리타임 tip`);
      expect((await tip.getByRole("link", { name: "물건 검색하기" }).getAttribute("href")) === "/search", `${profile}: search link`);
      expect((await tip.getByRole("link", { name: "키워드 알림 받기" }).getAttribute("href")) === "/me/keyword-alerts", `${profile}: alert link`);
      const heights = await tip.locator("a, button").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      expect(heights.every((h) => h >= 44), `${profile}: touch targets ${JSON.stringify(heights)} (want >= 44px)`);
      expect((await overflow(page)) <= 1, `${profile} ${path}: horizontal overflow`);
      await shot(page, `${profile}-everytime-arrival`);
      await tip.getByRole("button", { name: "안내 닫기" }).click();
      expect((await tip.count()) === 0, `${profile}: tip did not close`);
      expect(errors.length === 0, `${profile} page errors: ${errors.join(" | ")}`);
      seen.push(`${profile} ${path}${headers.referer ? " (referrer)" : ""}`);
      await ctx.close();
    }
    const ctx = await context("mobile-390", null, { extraHTTPHeaders: { referer: "https://www.google.com/" } });
    const page = await ctx.newPage();
    for (const path of ["/", "/found?utm_source=instagram", "/lost"]) {
      await page.goto(BASE + path, { waitUntil: "networkidle" });
      expect((await page.locator("[data-everytime-welcome]").count()) === 0, `tip shown for ${path} from another source`);
    }
    await ctx.close();
    return `${seen.join(", ")}: tip with /search and /me/keyword-alerts (>= 44px), closes, no overflow; none for google referrer, utm instagram`;
  });

  // 단계 4 U-2: right after the first keyword alert, an iPhone-like browser (which
  // can always show the install instructions) sees the install card once; a second
  // alert shows none, and nothing is stored on the server.
  await check("alert-install-offer", "키워드 알림 생성 직후 설치 안내 1회, 320/다크 390", async () => {
    for (const profile of ["mobile-320", "dark-390"]) {
      const ctx = await context(profile, member.token, { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" });
      const page = await ctx.newPage();
      await page.goto(`${BASE}/me/keyword-alerts`, { waitUntil: "networkidle" });
      const form = page.locator("form").filter({ has: page.getByRole("button", { name: "추가하기", exact: true }) });
      const add = async (word) => {
        await form.locator("input[type=text]").first().fill(word);
        await form.getByRole("button", { name: "추가하기", exact: true }).tap();
      };
      const card = page.getByText("앱처럼 설치하기", { exact: true });
      expect((await card.count()) === 0, `${profile}: install card shown before any alert`);
      await add(`${marker.slice(-6)}설치${profile.length}`);
      await card.waitFor({ timeout: 15000 });
      const over = await overflow(page);
      expect(over <= 1, `${profile} horizontal overflow ${over}px`);
      await shot(page, `${profile}-alert-install-offer`);
      await page.getByRole("button", { name: "앱 설치 안내 닫기" }).tap();
      await add(`${marker.slice(-6)}두번째${profile.length}`);
      await page.waitForTimeout(1500);
      expect((await card.count()) === 0, `${profile}: install card offered a second time`);
      await ctx.close();
    }
    return "설치 안내가 첫 알림 직후에만(320·다크 390), 닫은 뒤 두 번째 알림에는 없음";
  });

  await check("return-route", "반환 경로 선택 질문: 완료 직후 1회, 터치로 답, 고정 이름 일별 합계만(320·다크·1440)", async () => {
    const seen = [];
    for (const profile of ["mobile-320", "dark-390", "desktop-1440"]) {
      const target = await post("LostPost", `${marker} 반환 경로 ${profile}`, "return route", "인문캠퍼스");
      const ctx = await context(profile, member.token);
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${BASE}/post/${target.id}?type=lost`, { waitUntil: "networkidle" });
      const press = (locator) => (PROFILES[profile].hasTouch ? locator.tap() : locator.click());
      await press(page.getByRole("button", { name: "게시글 관리 메뉴" }));
      await press(page.getByRole("menuitem", { name: /찾음/ }));
      const dialog = page.getByRole("dialog", { name: "어떻게 돌려받으셨나요? (선택)" });
      await dialog.waitFor({ timeout: 10_000 });
      const box = await dialog.boundingBox();
      const width = await page.evaluate(() => window.innerWidth);
      expect(box && box.x >= 0 && box.x + box.width <= width + 1, `${profile}: question box outside the screen ${JSON.stringify(box)} / ${width}`);
      const buttons = await dialog.getByRole("button").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      expect(buttons.length === 5 && buttons.every((h) => h >= 44), `${profile}: answer buttons ${JSON.stringify(buttons)} (want 5, each >= 44px)`);
      expect((await overflow(page)) <= 1, `${profile}: horizontal overflow`);
      await shot(page, `${profile}-return-route-question`);
      await press(dialog.getByRole("button", { name: "경비실·보관 장소에서" }));
      await page.getByText("답해 주셔서 고맙습니다.").waitFor({ timeout: 10_000 });
      await shot(page, `${profile}-return-route-thanks`);
      expect(errors.length === 0, `${profile} page errors: ${errors.slice(0, 3).join(" | ")}`);
      seen.push(profile);
      await ctx.close();
    }
    // the counters are written in the server's next batched write (seconds)
    let total = 0;
    for (let i = 0; i < 40 && total < seen.length; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      total = Number((await one(`SELECT coalesce(sum("value"), 0) AS n FROM "MetricDaily" WHERE "metric" = 'return.route.v1.lost.desk.member'`)).n);
    }
    expect(total === seen.length, `return.route.v1.lost.desk.member = ${total}, want ${seen.length}`);
    const names = (await db.query(`SELECT DISTINCT "metric" FROM "MetricDaily" WHERE "metric" LIKE 'return.route.%'`)).rows.map((r) => r.metric);
    expect(names.every((n) => /^return\.route\.v1\.(lost|found)\.(chat|desk|direct|other)\.(member|internal)$/.test(n)), `unexpected names ${names.join(", ")}`);
    return `${seen.join(", ")}: question after 찾음, inside the screen, 5 buttons >= 44px, answered by ${BROWSER === "webkit" ? "WebKit" : "Chromium"} touch/click; MetricDaily ${names.join(", ")} = ${total}`;
  });

  // 단계 4 X-3: mobile LCP·INP per main screen under Lighthouse-like mobile throttling
  // (scripts/e2e/mobilePerf.mjs). Chromium only: throttling and the LCP/event-timing
  // entries come from Chromium. Over budget fails only with --perf-strict; otherwise
  // the numbers and the over-budget count are recorded for release-to-release comparison.
  if (BROWSER === "webkit") {
    if (!only || only.has("mobile-perf")) record("mobile-perf", "모바일 LCP·INP 성능 예산(주요 화면 6개, 저사양 감속)", "skip", "Chromium 전용(CPU·네트워크 감속과 LCP·event 타이밍)");
  } else await check("mobile-perf", "모바일 LCP·INP 성능 예산(주요 화면 6개, 저사양 감속)", async () => {
    const pages = [["home", "/"], ["lost", "/lost"], ["found", "/found"], ["search", "/search?q=%EC%A7%80%EA%B0%91"], ["post", `/post/${publicPost.id}?type=lost`], ["lost-new", "/lost/new"]];
    const rows = [];
    for (const [name, path] of pages) {
      const ctx = await context("mobile-390");
      await ctx.addInitScript(perf.installPerfObservers);
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: perf.PERF_THROTTLE.latencyMs, downloadThroughput: perf.PERF_THROTTLE.downloadBytesPerSec, uploadThroughput: perf.PERF_THROTTLE.uploadBytesPerSec });
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: perf.PERF_THROTTLE.cpuRate });
      const res = await page.goto(BASE + path, { waitUntil: "load", timeout: 120_000 });
      expect(res && res.status() < 400, `${path} status ${res?.status()}`);
      await page.waitForLoadState("networkidle", { timeout: 60_000 }).catch(() => {});
      // LCP stops at the first input: read it before interacting.
      const lcp = await page.evaluate(() => window.__mjuPerf?.lcp ?? null);
      // Typical first interaction: tap the first visible text box and type, else move focus.
      const box = page.locator('input[type="search"]:visible, input[type="text"]:visible, textarea:visible').first();
      if (await box.count()) {
        await box.tap();
        // ASCII keys: each one is a keydown interaction (Hangul would be inserted as text, no key events).
        await page.keyboard.type("wallet", { delay: 120 });
      } else {
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
      }
      await page.waitForTimeout(1500);
      const state = await page.evaluate(() => window.__mjuPerf ?? null);
      rows.push({ name, lcp, inp: perf.inpOf(state?.interactions), interactions: Object.keys(state?.interactions ?? {}).length, lcpElement: state?.lcpElement ?? null });
      await ctx.close();
    }
    writeFileSync(join(OUT, "mobile-perf.json"), JSON.stringify({ budget: perf.PERF_BUDGET, throttle: perf.PERF_THROTTLE, rows }, null, 2));
    const verdict = perf.judgePerf(rows);
    expect(verdict.unmeasured.length === 0, `not measured: ${verdict.unmeasured.join(", ")}`);
    if (process.argv.includes("--perf-strict")) expect(verdict.over.length === 0, `over budget: ${verdict.over.join(", ")} -- ${verdict.summary}`);
    return verdict.summary;
  });
} finally {
  await browser.close().catch(() => {});
  server.kill();
  // Cleanup: only this run's fixtures (the local database is throw-away anyway).
  const ids = [member.user.id, admin.user.id];
  // Rows that reference a fixture user (posts, images, drafts, rate counters...) go
  // first; the local database is thrown away after the run in any case.
  try {
    for (const table of ["LostPost", "FoundPost", "UserIdentityInfo"]) await db.query(`DELETE FROM "${table}" WHERE user_id = ANY($1)`, [ids]);
    // Opening /admin records an AdminVisit (ON DELETE RESTRICT on the admin user).
    await db.query(`DELETE FROM "AdminVisit" WHERE admin_user_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM "User" WHERE id = ANY($1) AND email LIKE $2`, [ids, `${marker}-%`]);
  } catch (error) {
    console.error(`fixture cleanup (local DB, discarded by local-test-db reset): ${error.message}`);
  }
  await db.end();
}

const summary = { run: RUN, base: "local", env, passed: results.filter((r) => r.result === "pass").length, failed: results.filter((r) => r.result === "fail").length, results };
writeFileSync(join(OUT, "report.json"), JSON.stringify(summary, null, 2));
writeFileSync(join(OUT, "report.md"), [`# release-check ${RUN}`, "", `환경: ${env}`, "", "| ID | 항목 | 결과 | 근거 |", "| --- | --- | --- | --- |", ...results.map((r) => `| ${r.id} | ${r.item} | ${r.result} | ${r.evidence.replace(/\|/g, "\\|")} |`), ""].join("\n"));
console.log(`report: ${join(OUT, "report.md")}`);
process.exit(summary.failed ? 1 : 0);
