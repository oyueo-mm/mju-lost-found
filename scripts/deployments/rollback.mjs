#!/usr/bin/env node
// Production rollback with the safety rules of rollbackPolicy.mjs.
//
//   node scripts/deployments/rollback.mjs <dpl_… | deployment URL> --confirm-production [--dry-run]
//   node scripts/deployments/rollback.mjs --previous --confirm-production [--dry-run]     (GitHub Actions only)
//
// 1. resolves the target: id, target, state, URL (--previous: the deployment that was live
//    right before the live one, as deploy.mjs recorded it; without a record it refuses and lists candidates);
// 2. reads its commit and checks it contains the database TLS code;
// 3. refuses forbidden targets (and, once SSL is enforced, pre-TLS ones);
// 4. rolls back, then confirms mju-find.vercel.app serves the target.
// With VERCEL_TOKEN (rollback-production.yml, deploy-production.yml: a token limited to the project) everything goes
// through the REST API (vercelApi.mjs); without it (owner's PC) through the logged-in Vercel CLI, as before.
// No database access. Prints ids, states and commits only.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkRollbackTarget, FIRST_TLS_COMMIT } from "./rollbackPolicy.mjs";
import { resolvePreviousTarget } from "./releasePolicy.mjs";
import { liveDeploymentId, vercelApi, waitForLive } from "./vercelApi.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const link = JSON.parse(readFileSync(join(ROOT, ".vercel/project.json"), "utf8"));
const scope = link.orgId;
const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
const names = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const previous = flags.includes("--previous");
const arg = names[0];
const token = process.env.VERCEL_TOKEN;
if (!flags.includes("--confirm-production") || names.length !== (previous ? 0 : 1) || /["\s`$]/.test(arg ?? "") || flags.some((f) => !["--confirm-production", "--dry-run", "--previous"].includes(f)) || (previous && !token)) {
  console.error("usage: rollback.mjs <dpl_… | deployment URL> --confirm-production [--dry-run]\n       rollback.mjs --previous --confirm-production [--dry-run]   (VERCEL_TOKEN required)");
  process.exit(2);
}
const sh = (cmd) => spawnSync(cmd, { cwd: ROOT, shell: true, encoding: "utf8", windowsHide: true, maxBuffer: 8 << 20 });
const api = token ? vercelApi({ token, orgId: scope, projectId: link.projectId }) : null;

let d;
if (api) {
  let ref = arg;
  if (previous) {
    const live = await api.deployment(await liveDeploymentId(api));
    const found = await resolvePreviousTarget(live, api.deployment, checkRollbackTarget);
    if (!found.id) {
      console.log(`현재 운영: ${live.id}. ${found.reason}. 아래에서 정상이던 배포를 골라 target에 넣고 다시 실행하세요.`);
      for (const c of (await api.productionDeployments()).filter((x) => x.id !== live.id && checkRollbackTarget({ ...x, hasTlsCode: null }).ok).slice(0, 5)) console.log(`- ${c.id} (${c.gitSha?.slice(0, 7) ?? "?"}, ${new Date(Number(c.createdAt)).toISOString().slice(0, 16)}Z)`);
      process.exit(1);
    }
    ref = found.id;
  }
  d = await api.deployment(ref);
} else {
  const inspect = sh(`npx --no-install vercel inspect ${arg} --scope ${scope}`);
  const text = `${inspect.stdout}\n${inspect.stderr}`;
  d = {
    id: /\bid\s+(dpl_[A-Za-z0-9]+)/.exec(text)?.[1] ?? null,
    url: /\burl\s+(https:\/\/[a-z0-9-]+\.vercel\.app)/.exec(text)?.[1] ?? null,
    target: /\btarget\s+(\w+)/.exec(text)?.[1] ?? null,
    state: /\bstatus\s+\S*\s*(READY|ERROR|BUILDING|QUEUED|CANCELED|INITIALIZING)/i.exec(text)?.[1]?.toUpperCase() ?? null,
    gitSha: null,
  };
  if (d.url) {
    const v = sh(`npx --no-install vercel curl "${d.url}/api/version" --scope ${scope} -- --silent --max-time 30`);
    try { d.gitSha = JSON.parse(v.stdout.trim().split(/\r?\n/).at(-1)).gitSha ?? null; } catch { /* unknown */ }
  }
}
const { id, url, target, state, gitSha: sha } = d;
const hasTlsCode = /^[a-f0-9]{40}$/.test(sha ?? "") ? spawnSync("git", ["merge-base", "--is-ancestor", FIRST_TLS_COMMIT, sha], { cwd: ROOT }).status === 0 : null;
const verdict = checkRollbackTarget({ id, target, state, hasTlsCode });
console.log(JSON.stringify({ id, url, target, state, gitSha: sha, hasTlsCode, verdict }, null, 1));
if (!verdict.ok) { console.error(`rollback refused: ${verdict.reason}`); process.exit(1); }
if (flags.includes("--dry-run")) { console.log("dry run: not rolled back"); process.exit(0); }

if (api) await api.rollback(id);
else {
  const r = spawnSync(`npx --no-install vercel rollback ${url} --yes --scope ${scope}`, { cwd: ROOT, shell: true, stdio: "inherit", windowsHide: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const { ok, live } = await waitForLive(id);
console.log(ok ? `mju-find.vercel.app = ${id}` : `확인 필요: 도메인이 ${live ?? "확인 실패"}을(를) 가리킵니다`);
console.log("다음 Production 배포는 자동 승격되지 않습니다(deploy.mjs가 알려 줌). 필요하면 `vercel promote`.");
process.exitCode = ok ? 0 : 3;
