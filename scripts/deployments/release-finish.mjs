#!/usr/bin/env node
/**
 * After deploy.mjs in deploy-production.yml (docs/operations/PRODUCTION-OPS.md 2장): make sure the new deployment is the
 * one people get, check the public pages, and go back to the previous deployment by itself when the check fails.
 *
 *   node scripts/deployments/release-finish.mjs <deploy log> --rollback <dpl_…> --deploy-exit <n>   (VERCEL_TOKEN, project link)
 *
 * Domains are moved only after exit 3 of deploy.mjs. Any other failure (CSP mismatch, recording) is never promoted: only
 * checked, and taken back when it is live and broken.
 * The approval the owner gave covers "this deployment, or back to the previous one"; nothing else is touched, and the
 * database is never changed here. Exit 0 = new version live and checked; 1 = rolled back or needs a person.
 */
import { appendFileSync, readFileSync } from "node:fs";

import { check } from "./production-smoke.mjs";
import { checkRollbackTarget } from "./rollbackPolicy.mjs";
import { mayPromote } from "./releasePolicy.mjs";
import { vercelApi, waitForLive } from "./vercelApi.mjs";

const [logFile, ...rest] = process.argv.slice(2);
const rollbackTo = rest[rest.indexOf("--rollback") + 1];
const deployExit = rest.includes("--deploy-exit") ? rest[rest.indexOf("--deploy-exit") + 1] : "";
if (!logFile || !/^\d+$/.test(deployExit ?? "") || !/^dpl_[A-Za-z0-9]+$/.test(rollbackTo ?? "")) { console.error("usage: release-finish.mjs <deploy log> --rollback <dpl_…> --deploy-exit <n>"); process.exit(2); }
const say = (line) => { console.log(line); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`); };

try {
  const id = /"id":\s*"(dpl_[A-Za-z0-9]+)"/.exec(readFileSync(logFile, "utf8"))?.[1];
  if (!id) throw new Error("새 배포 ID를 찾지 못했습니다. 운영은 이전 버전 그대로일 수 있습니다");
  const link = JSON.parse(readFileSync(".vercel/project.json", "utf8"));
  const api = vercelApi({ token: process.env.VERCEL_TOKEN ?? "", orgId: link.orgId, projectId: link.projectId });
  const d = await api.deployment(id);
  if (d.target !== "production" || d.state !== "READY") throw new Error(`새 배포가 준비되지 않았습니다(${d.state}). 운영은 바뀌지 않았습니다`);

  let live = await waitForLive(id, { tries: 3 });
  if (!live.ok && mayPromote(deployExit)) {
    // after an earlier rollback Vercel does not move the domains by itself
    await api.promote(id);
    say(`도메인을 새 배포로 승격 요청: ${id}`);
    live = await waitForLive(id);
  }
  const results = live.ok ? await check({ expected: id }) : [{ name: "domain", ok: false, detail: `도메인이 ${live.live ?? "응답 없음"}` }];
  const failed = results.filter((r) => !r.ok);
  if (!failed.length) {
    say(`배포 완료: ${id} (${String(d.gitSha).slice(0, 7)}), 공개 화면 ${results.length}항목 통과`);
    if (!["0", "3"].includes(deployExit)) { say("배포 단계가 오류로 끝났습니다(위 로그). 새 버전이 운영 중이니 확인이 필요합니다"); process.exitCode = 1; }
  }
  else {
    for (const f of failed) say(`점검 실패 ${f.name}: ${f.detail}`);
    if (live.live === rollbackTo) say("운영은 이전 배포 그대로입니다");
    else {
      const old = await api.deployment(rollbackTo);
      const verdict = checkRollbackTarget({ ...old, hasTlsCode: null });
      if (!verdict.ok) throw new Error(`자동 롤백 대상이 허용되지 않음: ${verdict.reason}. Rollback Production을 직접 실행하세요`);
      await api.rollback(rollbackTo);
      const back = await waitForLive(rollbackTo);
      say(back.ok ? `자동 롤백 완료: ${rollbackTo}` : `자동 롤백 요청 뒤 도메인 확인 실패(현재 ${back.live ?? "응답 없음"}): 직접 확인하세요`);
    }
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`::error::${String(error?.message ?? error).split("\n")[0]}`);
  process.exitCode = 1;
}
