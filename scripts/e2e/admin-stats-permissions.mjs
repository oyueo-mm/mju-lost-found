#!/usr/bin/env node
// 관리자 통계: 권한별 화면과 Excel·CSV 내보내기가 같은 값·같은 범위를 보이는지 확인한다
// (2026-12-15 관리자 분석 대시보드 개편 후속, PR #55·#59).
//
//   npm run build
//   node scripts/e2e/admin-stats-permissions.mjs
//   (it re-runs itself inside `scripts/db/local-test-db.mjs run --reset`)
//
// Local only: the production build (`next start`) against the throw-away local database with the synthetic
// counters of adminStatsFixture.mjs. Fixture accounts per permission tier sign in with cookies minted from a random
// AUTH_SECRET that exists only in this process tree. For each tier it reads the 운영 통계 tab, downloads the
// 운영 요약·방문 통계 CSV and the Excel workbook through the page's own 내보내기 button, and checks:
//   - the totals on screen equal the file's (방문 세션·페이지뷰·검색 합계, 관리자 페이지뷰)
//   - 관리자 페이지뷰·로그인·검색 (screen) and the 관리자 페이지뷰(제외분) column (CSV·Excel) appear only for
//     stats.admins (전체 조회), the 관리자 활동 tab's boundary
//   - an account with stats.admins alone gets no 운영 통계 tab and no 내보내기
// Output: .e2e-artifacts/admin-stats-permissions/report.json (+ the downloaded files, gitignored). Exit 1 on a failure.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";

import "../db/install-guard.mjs";
import { pgConfig } from "../db/pgConfig.mjs";
import { assertDatabaseEnvironment } from "../../src/lib/db/accessPolicy.mjs";
import { assertLocalTestDatabase } from "../db/local-test-db.mjs";
import { createAdminStatsFixture, startServer } from "./adminStatsFixture.mjs";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
if (process.env.MJU_LOCAL_TEST_DB !== "1") {
  const child = spawn(process.execPath, [join(ROOT, "scripts/db/local-test-db.mjs"), "run", "--reset", "--", "node", fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    cwd: ROOT, stdio: "inherit", env: { ...process.env, MJU_LOCAL_DB_MAX_CONNECTIONS: "4" },
  });
  child.on("exit", (code) => process.exit(code ?? 1));
  await new Promise(() => {});
}
if (assertDatabaseEnvironment(process.env) !== "local") throw new Error("admin-stats-permissions runs only against the local test database.");
if (!existsSync(join(ROOT, ".next", "BUILD_ID"))) throw new Error("No production build: run `npm run build` first.");

const PORT = Number(process.env.E2E_PORT ?? 3122);
const OUT = join(ROOT, ".e2e-artifacts", "admin-stats-permissions");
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
const TIERS = [
  { key: "operations", label: "운영 통계만 (stats.operations)", account: { permissions: ["stats.operations"] }, ops: true, adminActivity: false },
  { key: "ops+users", label: "운영·사용자 통계 (운영·홍보 담당 프리셋과 같은 통계 권한)", account: { permissions: ["stats.operations", "stats.users"] }, ops: true, adminActivity: false },
  { key: "ops+admins", label: "운영 통계 + 관리자 통계 (stats.admins)", account: { permissions: ["stats.operations", "stats.admins"] }, ops: true, adminActivity: true },
  { key: "full", label: "최고 관리자 (isAdmin)", account: { isAdmin: true }, ops: true, adminActivity: true },
  { key: "admins-only", label: "관리자 통계만 (stats.admins)", account: { permissions: ["stats.admins"] }, ops: false, adminActivity: true },
];
for (const tier of TIERS) tier.user = await fixture.makeUser(tier.key.replace(/[^a-z]/g, ""), tier.account);
const seeded = await fixture.seed();
console.log(`seeded ${seeded.counters} counters and ${seeded.posts} posts (local DB only)`);
const { base: BASE, stop } = await startServer({ root: ROOT, port: PORT, logPath: join(OUT, "server.log") });

// ---------- helpers ----------
const num = (text) => (text == null ? null : Number(String(text).replace(/[^0-9.-]/g, "")) || (/\d/.test(String(text)) ? 0 : null));
function parseCsv(text) {
  const rows = [];
  for (const line of text.replace(/^﻿/, "").split(/\r\n/)) {
    if (line.startsWith("#")) continue;
    const cells = [];
    let cur = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") { cells.push(cur); cur = ""; } else cur += c;
    }
    cells.push(cur);
    rows.push(cells);
  }
  return rows;
}
function unzip(buf) {
  const out = new Map();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    out.set(name, (method === 0 ? raw : inflateRawSync(raw)).toString("utf8"));
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

// The KPI tile labelled `label` inside area `areaId`: its value's number.
const kpi = (page, areaId, label) =>
  page.evaluate(([areaId, label]) => {
    const area = document.getElementById(areaId);
    const tile = [...(area?.querySelectorAll("div") ?? [])].find((d) => d.firstElementChild?.firstElementChild?.textContent === label && d.children.length >= 2);
    return tile ? tile.children[1].textContent : null;
  }, [areaId, label]);
const excluded = (page, label) =>
  page.evaluate((label) => {
    const dt = [...document.querySelectorAll("#stats-overview dt")].find((d) => d.textContent === label);
    return dt ? dt.nextElementSibling?.textContent ?? "" : null;
  }, label);

async function download(page, { format, dataset }) {
  const panel = page.locator("#stats-details");
  await panel.getByText(format === "xlsx" ? "Excel (.xlsx) · 권장" : "CSV (.csv)", { exact: true }).click();
  if (format === "csv") await panel.locator("select").selectOption(dataset);
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), panel.getByRole("button", { name: "내보내기", exact: true }).click()]);
  const path = join(OUT, `${page.__tier}-${format === "csv" ? dataset : "workbook"}.${format}`);
  await file.saveAs(path);
  return readFileSync(path);
}

// ---------- run ----------
const failures = [];
const check = (tier, what, ok, detail) => {
  (tier.checks ??= []).push({ what, ok, detail });
  if (!ok) failures.push(`${tier.key}: ${what} (${JSON.stringify(detail)})`);
};
const browser = await chromium.launch();
try {
  for (const tier of TIERS) {
    const ctx = await browser.newContext({ locale: "ko-KR", viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    await ctx.addInitScript(() => localStorage.setItem("mju-find:stats-opt-out", "1"));
    await ctx.addCookies([{ name: "authjs.session-token", value: tier.user.token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    const page = await ctx.newPage();
    page.__tier = tier.key;
    const res = await page.goto(`${BASE}/admin/stats`, { waitUntil: "networkidle" });
    check(tier, "통계 화면 열림", !!res && res.status() < 400 && !page.url().includes("/login"), { status: res?.status(), url: page.url().replace(BASE, "") });
    const hasOps = (await page.locator("#stats-overview").count()) > 0;
    check(tier, tier.ops ? "운영 통계 탭이 보임" : "운영 통계 탭이 보이지 않음", hasOps === tier.ops, { hasOps });
    const hasExport = (await page.getByRole("button", { name: "내보내기", exact: true }).count()) > 0;
    if (!tier.ops) {
      check(tier, "내보내기 없음", !hasExport, { hasExport });
      await ctx.close();
      continue;
    }

    const screen = {
      sessions: num(await kpi(page, "stats-overview", "방문 세션")),
      pageViews: num(await kpi(page, "stats-traffic", "페이지뷰")),
      searches: num(await kpi(page, "stats-overview", "검색 이용")),
      adminPv: await excluded(page, "관리자 페이지뷰"),
      adminLogins: await excluded(page, "관리자 로그인"),
      adminSearches: await excluded(page, "관리자 검색"),
      testModeLogins: await excluded(page, "테스트 모드 계정 로그인"),
      adminPvColumn: (await page.locator("#stats-details th", { hasText: "관리자 페이지뷰(제외분)" }).count()) > 0,
    };
    tier.screen = screen;
    const adminRows = [screen.adminPv, screen.adminLogins, screen.adminSearches].map((v) => v !== null);
    check(tier, `관리자 페이지뷰·로그인·검색 행 ${tier.adminActivity ? "보임" : "숨김"}`, adminRows.every((v) => v === tier.adminActivity), adminRows);
    check(tier, `기간별 표의 관리자 페이지뷰 열 ${tier.adminActivity ? "보임" : "숨김"}`, screen.adminPvColumn === tier.adminActivity, screen.adminPvColumn);
    check(tier, "테스트 모드 계정 로그인 행은 모두에게 보임", screen.testModeLogins !== null, screen.testModeLogins);

    // CSV: 운영 요약 and 방문 통계
    const summary = parseCsv((await download(page, { format: "csv", dataset: "summary" })).toString("utf8"));
    const summaryValue = (label) => num(summary.find((r) => r[1] === label)?.[2]);
    const visits = parseCsv((await download(page, { format: "csv", dataset: "visits" })).toString("utf8"));
    const header = visits.find((r) => r.includes("페이지뷰(비로그인)")) ?? [];
    const total = visits.find((r) => r[0] === "합계" && r.length === header.length) ?? [];
    const col = (label) => num(total[header.indexOf(label)]);
    const file = {
      sessions: summaryValue("방문 세션 합계"),
      pageViews: summaryValue("페이지뷰 합계"),
      searches: summaryValue("검색 합계"),
      visitsSessions: col("방문 세션 합계"),
      visitsPageViews: col("페이지뷰 합계"),
      adminPvColumn: header.includes("관리자 페이지뷰(제외분)"),
      adminPv: header.includes("관리자 페이지뷰(제외분)") ? col("관리자 페이지뷰(제외분)") : null,
    };
    tier.csv = file;
    check(tier, "방문 세션: 화면 = 운영 요약 CSV = 방문 통계 CSV 합계", screen.sessions !== null && screen.sessions === file.sessions && file.sessions === file.visitsSessions, [screen.sessions, file.sessions, file.visitsSessions]);
    check(tier, "페이지뷰: 화면 = 운영 요약 CSV = 방문 통계 CSV 합계", screen.pageViews !== null && screen.pageViews === file.pageViews && file.pageViews === file.visitsPageViews, [screen.pageViews, file.pageViews, file.visitsPageViews]);
    check(tier, "검색 이용: 화면 = 운영 요약 CSV 검색 합계", screen.searches !== null && screen.searches === file.searches, [screen.searches, file.searches]);
    check(tier, `CSV 관리자 페이지뷰 열 ${tier.adminActivity ? "있음" : "없음"}`, file.adminPvColumn === tier.adminActivity, file.adminPvColumn);
    if (tier.adminActivity) check(tier, "관리자 페이지뷰: 화면 = CSV 합계", num(screen.adminPv) === file.adminPv, [screen.adminPv, file.adminPv]);

    // Excel: the 방문 통계 sheet
    const sheets = unzip(await download(page, { format: "xlsx" }));
    const visitsSheet = [...sheets.entries()].find(([name, xml]) => name.startsWith("xl/worksheets/") && xml.includes("운영 통계 — 방문 통계<"))?.[1] ?? "";
    const xlsxHasColumn = visitsSheet.includes("관리자 페이지뷰(제외분)");
    tier.xlsx = { visitsSheet: visitsSheet.length > 0, adminPvColumn: xlsxHasColumn };
    check(tier, "Excel 방문 통계 시트 있음", visitsSheet.length > 0, visitsSheet.length);
    check(tier, `Excel 관리자 페이지뷰 열 ${tier.adminActivity ? "있음" : "없음"}`, xlsxHasColumn === tier.adminActivity, xlsxHasColumn);
    check(tier, "Excel 방문 통계 시트에 CSV와 같은 페이지뷰 합계", visitsSheet.includes(`<v>${file.visitsPageViews}</v>`), file.visitsPageViews);
    await ctx.close();
  }
} finally {
  await browser.close().catch(() => {});
  stop();
  await db.end();
}

const report = { base: "local build + PGlite, synthetic counters (adminStatsFixture.mjs), Playwright Chromium", period: "최근 30일(기본)", tiers: TIERS.map((t) => ({ key: t.key, label: t.label, ops: t.ops, adminActivity: t.adminActivity, checks: t.checks, screen: t.screen, csv: t.csv, xlsx: t.xlsx })), failures };
writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
for (const t of TIERS) console.log(`${t.checks?.every((c) => c.ok) ? "PASS" : "FAIL"} ${t.label}: ${t.checks?.filter((c) => c.ok).length}/${t.checks?.length}`);
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`report: ${join(OUT, "report.json")}`);
process.exit(0);
