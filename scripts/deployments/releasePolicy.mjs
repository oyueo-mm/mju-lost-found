// Decisions of the cloud release pipeline (docs/operations/PRODUCTION-OPS.md 2장). Pure and unit tested; the scripts
// release-plan.mjs, release-migrate.mjs, production-smoke.mjs and production-watch.mjs read the world and ask here.
import { isAdditiveStatement, sqlStatements } from "../ci/merge-guard.mjs";
import { isAppChange } from "../ci/auto-preview.mjs";

export const MIGRATION_NAME = /^\d{14}_[a-z0-9_]+$/;
const SHA = /^[0-9a-f]{40}$/;

/**
 * Migrations a release adds, from `git diff --no-renames --name-status <live>..HEAD -- prisma/migrations`.
 * @param {string} nameStatus @returns {{ added: string[], problems: string[] }}
 */
export function releaseMigrations(nameStatus) {
  const added = new Set(), problems = [];
  for (const line of String(nameStatus ?? "").split("\n").filter(Boolean)) {
    const m = /^([A-Z])\tprisma\/migrations\/(?:([^/]+)\/migration\.sql|(.+))$/.exec(line);
    if (!m || !m[2] || !MIGRATION_NAME.test(m[2])) problems.push(`마이그레이션 폴더의 예상 밖 변경: ${line.replace(/\s+/g, " ").slice(0, 120)}`);
    else if (m[1] !== "A") problems.push(`이미 만든 마이그레이션이 바뀌었거나 지워짐: ${m[2]}`);
    else added.add(m[2]);
  }
  return { added: [...added].sort(), problems };
}

/** A DO block that only REVOKEs from the client roles (this repository's usual tail of a new-table migration). */
const REVOKE_ONLY_DO = /DO\s+\$\$([\s\S]*?)\$\$\s*;/gi;
function dropRevokeOnlyBlocks(sql) {
  return sql.replace(REVOKE_ONLY_DO, (all, body) => {
    const code = body.replace(/--.*$/gm, "");
    const executes = [...code.matchAll(/\bEXECUTE\b([^;]*)/gi)].map((m) => m[1]);
    const onlyRevoke = executes.length > 0 && executes.every((e) => /^\s*format\('REVOKE [^']*',\s*r\)\s*$/i.test(e));
    return onlyRevoke && !/\b(UPDATE|DELETE|INSERT|DROP|ALTER|CREATE|GRANT|TRUNCATE|PERFORM|CALL|COPY|SET)\b/i.test(code) ? "" : all;
  });
}
/** Tightening access of client roles does not affect the previous app version (it connects as the table owner). */
const TIGHTEN = [/^ALTER TABLE (ONLY )?\S+ ENABLE ROW LEVEL SECURITY$/, /^REVOKE ALL (PRIVILEGES )?ON (TABLE |SEQUENCE )?\S+ FROM (PUBLIC|ANON|AUTHENTICATED)(, (PUBLIC|ANON|AUTHENTICATED))*$/];

/**
 * May the pipeline apply this migration before the app and may the PREVIOUS app keep running on the result (rollback)?
 * Allow-list: anything not recognised goes to the manual procedure (docs/operations.md 4장), never through here.
 * @returns {{ problems: string[], notes: string[] }}
 */
export function migrationSafety(name, sql) {
  const statements = sqlStatements(dropRevokeOnlyBlocks(String(sql ?? "")));
  if (!statements) return { problems: [`${name}: 자동으로 읽을 수 없는 SQL(함수·DO 블록)`], notes: [] };
  const problems = [], notes = [];
  for (const st of statements) {
    if (TIGHTEN.some((re) => re.test(st))) continue;
    if (!isAdditiveStatement(st)) problems.push(`${name}: 추가형이 아닌 문장 (${st.slice(0, 60)})`);
    else if (/^ALTER TABLE/.test(st)) {
      for (const part of st.split(/,\s*(?=ADD |ALTER )/)) {
        if (/\bADD (COLUMN )?/.test(part) && !/\bADD (CONSTRAINT|CHECK|UNIQUE|PRIMARY|FOREIGN|EXCLUDE)\b/.test(part) && /\bNOT NULL\b/.test(part.replace(/CHECK \(.*\)/, "")) && !/\bDEFAULT\b/.test(part)) problems.push(`${name}: 기본값 없는 NOT NULL 열(이전 버전 앱의 쓰기가 실패함)`);
        if (/\bADD (CONSTRAINT|CHECK|UNIQUE|PRIMARY|FOREIGN|EXCLUDE)\b/.test(part)) notes.push(`${name}: 기존 표에 제약 추가(기존 행 검사, 이전 버전 앱의 쓰기도 제약을 받음)`);
      }
    } else if (/^CREATE UNIQUE INDEX/.test(st)) notes.push(`${name}: 고유 인덱스 추가(기존 표라면 중복 행이 있을 때 실패)`);
  }
  return { problems, notes: [...new Set(notes)] };
}

/**
 * Is what will be deployed exactly what ran on Preview? `source` is the release PR's head (second parent of the
 * production merge commit). The newest successful Preview must be the source or an ancestor with no app change since.
 */
export function previewProblems({ source, sourceInVercel, treeEqual, previewSha, previewIsAncestor, filesSincePreview }) {
  const out = [];
  if (!SHA.test(source ?? "")) return ["production 끝이 릴리스 PR의 병합 커밋이 아님"];
  if (!sourceInVercel) out.push("릴리스 커밋이 vercel 이력에 없음(검증된 계보가 아님)");
  if (!treeEqual) out.push("production 트리가 릴리스 커밋의 트리와 다름");
  if (!SHA.test(previewSha ?? "")) out.push("성공한 Preview 배포를 찾지 못함");
  else if (previewSha !== source && !previewIsAncestor) out.push("마지막 Preview 배포가 릴리스 커밋의 조상이 아님");
  else if (previewSha !== source) {
    const app = filesSincePreview === null ? null : filesSincePreview.filter(isAppChange);
    if (app === null) out.push("Preview 이후 변경을 읽지 못함");
    else if (app.length) out.push(`Preview 배포 뒤 앱 파일 ${app.length}개가 바뀜(예: ${app[0]}): 최신 vercel의 Preview 배포 성공 후 다시 실행`);
  }
  return out;
}

/**
 * The approval gate itself: an environment that hands out write credentials must require the owner's review, allow only
 * `production`, and let no admin skip it. `env` = GET /repos/{r}/environments/{name}, `branches` = its branch policies.
 */
export function gateProblems(name, env, branches, { reviewer, needsReview }) {
  if (!env) return [`환경 ${name}이 없음`];
  const out = [];
  const required = (env.protection_rules ?? []).find((r) => r.type === "required_reviewers");
  const logins = (required?.reviewers ?? []).map((r) => r.reviewer?.login);
  if (needsReview && !logins.includes(reviewer)) out.push(`환경 ${name}에 필수 승인자(${reviewer})가 없음`);
  if (needsReview && env.can_admins_bypass !== false) out.push(`환경 ${name}: 관리자 우회가 꺼져 있지 않음`);
  if (!env.deployment_branch_policy?.custom_branch_policies) out.push(`환경 ${name}: 배포 브랜치 제한이 없음`);
  else if (!Array.isArray(branches) || branches.length !== 1 || branches[0]?.name !== "production" || (branches[0]?.type ?? "branch") !== "branch") out.push(`환경 ${name}: 배포 브랜치가 production 하나가 아님`);
  return out;
}

/**
 * _prisma_migrations of the target against the release: only `expected` may be pending, nothing else may differ.
 * @param {Record<string, string>} local name -> sha256 of migration.sql in this checkout
 * @param {{ migration_name: string, checksum: string, applied: boolean, rolled_back: boolean }[]} rows
 * @param {string[]} expected @returns {string[]} pending (sorted) @throws when anything is off
 */
export function pendingMigrations(local, rows, expected) {
  if (rows.some((r) => !r.applied && !r.rolled_back)) throw new Error("끝나지 않은 마이그레이션 행이 있음: 수동 확인 필요");
  const applied = new Map(rows.filter((r) => r.applied && !r.rolled_back).map((r) => [r.migration_name, r.checksum]));
  for (const [name, checksum] of applied) {
    if (!local[name]) throw new Error(`DB에만 있는 마이그레이션: ${name}`);
    if (local[name] !== checksum) throw new Error(`적용된 마이그레이션의 내용이 저장소와 다름: ${name}`);
  }
  const pending = Object.keys(local).filter((n) => !applied.has(n)).sort();
  const unlisted = pending.filter((n) => !expected.includes(n));
  if (unlisted.length) throw new Error(`승인 목록에 없는 대기 마이그레이션: ${unlisted.join(", ")}`);
  // part of the list may already be applied: after an app rollback the database keeps the earlier release's migrations
  return pending;
}

/** The deployment to roll back to: the newest READY production deployment older than the live one that policy allows. */
export function resolvePreviousTarget(deployments, liveId, check) {
  const list = [...(deployments ?? [])].sort((a, b) => Number(b.createdAt ?? b.created) - Number(a.createdAt ?? a.created));
  const live = list.find((d) => (d.uid ?? d.id) === liveId);
  if (!live) return null;
  const liveAt = Number(live.createdAt ?? live.created);
  return list.find((d) => {
    const id = d.uid ?? d.id;
    return id !== liveId && Number(d.createdAt ?? d.created) < liveAt && check({ id, target: d.target ?? null, state: d.readyState ?? d.state ?? null, hasTlsCode: null }).ok;
  }) ?? null;
}

/** Hours since an ISO time; null when unknown. */
export const hoursSince = (iso, now) => (iso && Number.isFinite(Date.parse(iso)) ? (now - Date.parse(iso)) / 3600_000 : null);
export const BACKUP_START_HOURS = 20;
export const BACKUP_ALERT_HOURS = 30;
/** A release merged this long ago and still not live is reported (it waits for an approval, or failed). */
export const RELEASE_DRIFT_HOURS = 6;

/**
 * What the watch does now. `backup`: newest success and whether a run is in progress. Never starts a second run, and
 * after a failed attempt waits 2 hours before the next one.
 */
export function watchPlan({ now, health, lastBackupAt, lastBackupAttemptAt, backupRunning, liveSha, productionSha, productionMergedAt, liveContainsProduction }) {
  const alerts = [];
  for (const h of health ?? []) if (!h.ok) alerts.push({ key: `health:${h.name}`, text: `공개 화면 확인 실패: ${h.name} (${h.detail})` });
  const age = hoursSince(lastBackupAt, now), attempt = hoursSince(lastBackupAttemptAt, now);
  const startBackup = !backupRunning && (age === null || age >= BACKUP_START_HOURS) && (attempt === null || attempt >= 2);
  if (age === null || age >= BACKUP_ALERT_HOURS) alerts.push({ key: "backup:stale", text: age === null ? "성공한 클라우드 백업이 없습니다" : `마지막 클라우드 백업 성공이 ${Math.floor(age)}시간 전입니다` });
  const merged = hoursSince(productionMergedAt, now);
  if (liveSha && productionSha && liveSha !== productionSha && !liveContainsProduction && merged !== null && merged >= RELEASE_DRIFT_HOURS) {
    alerts.push({ key: "release:not-live", text: `병합된 릴리스 ${productionSha.slice(0, 7)}가 ${Math.floor(merged)}시간째 운영에 없습니다(승인 대기 또는 실패)` });
  }
  return { startBackup, alerts };
}
