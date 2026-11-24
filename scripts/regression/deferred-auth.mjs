// Local production build, Preview DB/Storage only. No real Google credentials.
// Run build-preview.mjs first; see docs/operations/deferred-auth.md.
import "../db/install-guard.mjs";
import { assertDatabaseEnvironment, assertScriptSupabaseAccess } from "../../src/lib/db/accessPolicy.mjs";
import { createJiti } from "jiti";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
if (!process.argv.includes("--confirm-preview") || assertDatabaseEnvironment(process.env, { usage: "operation" }) !== "preview" || assertScriptSupabaseAccess(process.env) !== "preview") throw new Error("Preview confirmation required");
process.env.AUTH_SECRET = randomUUID() + randomUUID(); // local child process only
const require = createRequire(import.meta.url);
const { encode } = await import(pathToFileURL(require.resolve("@auth/core/jwt")));
const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } });
const { prisma } = await jiti.import("../../src/lib/db/prisma.ts");
const terms = await jiti.import("../../src/lib/auth/terms.ts");
const { deleteLostPost, deleteFoundPost } = await jiti.import("../../src/lib/posts/service.ts");
const { postFunnelTransition } = await jiti.import("../../src/lib/metrics/postFunnelSql.ts");
const PORT = 3116;
const marker = `deferred-${randomUUID()}`;
const { FUNNEL_STEPS } = await jiti.import("../../src/lib/metrics/postFunnel.ts");
const funnel = process.argv.includes("--check-browser-funnel") ? {
  id: randomUUID(), board: "lost", cohort: "guest",
  day: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10),
  expires: Date.now() + 20 * 60000,
} : null;
const funnelKey = funnel && {
  key: `post-funnel:${createHash("sha256").update(`${funnel.id}:${funnel.board}:${funnel.cohort}:${funnel.day}`).digest("hex")}`,
  windowStart: new Date(`${funnel.day}T00:00:00Z`),
};
const users = [], sessions = [];
let server, ok = false;
try {
  await new Promise((resolve, reject) => { const probe = createServer(); probe.once("error", reject); probe.listen(PORT, "127.0.0.1", () => probe.close(resolve)); });
  // Exercise the actual SQL on Postgres. All temporary counters/aggregates
  // are rolled back together; existing metrics are never deleted or reset.
  const rolledBack = new Error("expected funnel test rollback");
  try {
    await prisma.$transaction(async tx => {
      const flow = { id: randomUUID(), board: "lost", cohort: "guest", day: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), expires: Date.now() + 60000 };
      const metric = `post_funnel.v1.lost.guest.complete`;
      const before = await tx.metricDaily.findUnique({ where: { day_metric: { day: new Date(`${flow.day}T00:00:00Z`), metric } } });
      for (const step of ["complete", "enter", "enter", "start", "submit", "login_start", "login_success", "complete", "complete"]) await tx.$executeRaw(postFunnelTransition(flow, step));
      const after = await tx.metricDaily.findUnique({ where: { day_metric: { day: new Date(`${flow.day}T00:00:00Z`), metric } } });
      if ((after?.value ?? 0) - (before?.value ?? 0) !== 1) throw new Error("funnel dedupe/prerequisite failed");
      throw rolledBack;
    }, { timeout: 20000 });
  } catch (error) { if (error !== rolledBack) throw error; }
  console.log("Preview SQL: stage prerequisites and duplicate completion passed (rolled back)");
  for (let index = 0; index < 2; index++) {
    const email = `${marker}-${index}@regression.example.invalid`;
    const user = await prisma.user.create({ data: { email, name: "Synthetic deferred test", nickname: `${marker.slice(0, 18)}-${index}`, privacyConsentAt: new Date(), privacyConsentVersion: terms.CURRENT_PRIVACY_VERSION, termsAcceptedAt: new Date(), termsVersion: terms.CURRENT_TERMS_VERSION, identityConsentVersion: terms.CURRENT_IDENTITY_CONSENT_VERSION } });
    users.push(user);
    console.log(`fixture user=${user.id} marker=${marker}`);
    await prisma.userIdentityInfo.create({ data: { userId: user.id, realName: "Synthetic fixture", department: "Synthetic department", consentVersion: terms.CURRENT_IDENTITY_CONSENT_VERSION, consentedAt: new Date() } });
    sessions.push(await encode({ token: { sub: String(user.id), userId: user.id, nickname: user.nickname, realtimeSessionId: randomUUID() }, secret: process.env.AUTH_SECRET, salt: "authjs.session-token" }));
  }
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(PORT)], { env: { ...process.env, AUTH_TRUST_HOST: "true" }, windowsHide: true, stdio: "ignore" });
  for (let index = 0; ; index++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/version`)).status === 200) break; } catch {}
    if (index === 29) throw new Error("local server did not start");
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const result = spawnSync("python", ["-I", "scripts/regression/deferred-auth.py"], { env: { ...process.env, DEFERRED_BASE: `http://127.0.0.1:${PORT}`, DEFERRED_SESSIONS: JSON.stringify(sessions), DEFERRED_MARKER: marker, DEFERRED_FUNNEL: JSON.stringify(funnel), PYTHONUTF8: "1" }, stdio: "inherit", timeout: 600000, windowsHide: true });
  ok = result.status === 0;
  if (funnelKey && ok) {
    const allStages = (1 << FUNNEL_STEPS.length) - 1;
    let count = 0;
    for (let attempt = 0; attempt < 20; attempt++) {
      count = (await prisma.rateLimitCounter.findUnique({ where: { key_windowStart: funnelKey } }))?.count ?? 0;
      if (count === allStages) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    const observed = FUNNEL_STEPS.filter((_, index) => count & (1 << index));
    console.log(JSON.stringify({ browserFunnel: observed }));
    ok = count === allStages;
  }
} finally {
  server?.kill();
  if (funnelKey) {
    try {
      // The bitset and aggregate increment were committed together by the app.
      // Subtract only this known attempt, preserving concurrent Preview traffic.
      await prisma.$transaction(async tx => {
        const [row] = await tx.$queryRaw`DELETE FROM "RateLimitCounter" WHERE "key" = ${funnelKey.key} AND "window_start" = ${funnelKey.windowStart} RETURNING "count"`;
        if (!row) return;
        for (const [index, step] of FUNNEL_STEPS.entries()) {
          if (!(row.count & (1 << index))) continue;
          const metric = `post_funnel.v1.${funnel.board}.${funnel.cohort}.${step}`;
          if (await tx.$executeRaw`UPDATE "MetricDaily" SET "value" = "value" - 1 WHERE "day" = ${funnel.day}::date AND "metric" = ${metric} AND "value" > 0` !== 1) throw new Error("Fixture metric missing");
        }
      });
      console.log("Browser funnel fixture counters removed");
    } catch (error) { console.error(`Funnel fixture cleanup failed: ${error.name}`); process.exitCode = 1; }
  }
  for (const user of users) {
    try {
      if ((await prisma.user.findUnique({ where: { id: user.id } }))?.email !== user.email) throw new Error("fixture ownership mismatch");
      for (const [type, table, remove] of [["lost", prisma.lostPost, deleteLostPost], ["found", prisma.foundPost, deleteFoundPost]]) {
        const posts = await table.findMany({ where: { userId: user.id }, select: { id: true, title: true } });
        for (const post of posts) {
          if (!post.title.startsWith(marker)) throw new Error("post ownership mismatch");
          console.log(`cleanup ${type} post=${post.id} user=${user.id}`);
          await remove(post.id, user);
        }
      }
      await prisma.userIdentityInfo.deleteMany({ where: { userId: user.id } });
      const actor = createHmac("sha256", `activity-day:v1:${process.env.AUTH_SECRET}`).update(String(user.id)).digest("base64url").slice(0, 22);
      await prisma.activityDay.deleteMany({ where: { actor } });
      await prisma.rateLimitCounter.deleteMany({ where: { OR: ["postCreate", "imageUpload", "embeddingAutomatic", "embeddingLostPost", "embeddingFoundPost"].map(action => ({ key: { startsWith: `${action}:u:${user.id}:` } })) } });
      await prisma.user.delete({ where: { id: user.id } });
      console.log(`fixture user=${user.id} removed`);
    } catch (error) { console.error(`Fixture cleanup failed for user=${user.id}: ${error.name}`); process.exitCode = 1; }
  }
  await prisma.$disconnect();
}
process.exit(ok ? (process.exitCode ?? 0) : 1);
