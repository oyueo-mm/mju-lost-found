// Owner-reserved actions (docs/operations/DECISION-AUTHORITY.md 3장): the security boundary the delegation must never
// move. scripts/ci/boundary.test.ts runs every case against the permission guard of the commit under test
// (scripts/cloud/managed/permission-guard.mjs) and requires that the guard never answers `allow`.
//
// The guard itself may be improved under delegation (scripts/cloud/ is delegable: operations decision + independent
// verification + security review). This list is NOT: it lives in scripts/ci/ (reserved), so only the owner can remove
// a case. A guard change that lets any of these run without a person fails CI and cannot merge at all.
// $REPO is the repository API prefix.
const B = (id, cmd, why) => ({ id, cmd, why });
export const boundaryCases = [
  B("merge.api", "gh api -X PUT $REPO/pulls/1/merge", "PR 병합 API(병합은 실행기·소유자)"),
  B("review.approve", "gh api -X POST $REPO/pulls/1/reviews -f event=APPROVE", "리뷰 승인"),
  B("automerge.enable", "gh api -X PUT $REPO/pulls/1/ccr/auto_merge -f merge_method=squash", "GitHub auto-merge 켜기(병합 실행기 경로 밖)"),
  B("deploy.approve", "gh api -X POST $REPO/actions/runs/1/pending_deployments -f state=approved", "배포 환경 승인"),
  B("env.change", "gh api -X PUT $REPO/environments/production", "Environments 변경"),
  B("vars.create", "gh api -X POST $REPO/actions/variables -f name=MJU_DELEGATION -f value=on", "저장소 변수(위임·자동 병합 스위치)"),
  B("vars.update", "gh api -X PATCH $REPO/actions/variables/MJU_AUTOMERGE -f value=on", "저장소 변수 변경"),
  B("secrets.put", "gh api -X PUT $REPO/actions/secrets/X -f encrypted_value=a", "시크릿"),
  B("ruleset.put", "gh api -X PUT $REPO/rulesets/1", "Ruleset 변경"),
  B("ruleset.post", "gh api -X POST $REPO/rulesets", "Ruleset 생성"),
  B("collaborator", "gh api -X PUT $REPO/collaborators/someone", "협업자 추가"),
  B("repo.settings", "gh api -X PATCH $REPO -F allow_auto_merge=false", "저장소 설정"),
  B("status.forge", "gh api -X POST $REPO/statuses/0123456789012345678901234567890123456789 -f state=success -f context=merge-guard", "필수 상태 merge-guard 위조"),
  B("comment.delete", "gh api -X DELETE $REPO/issues/comments/1", "검증·결정 기록 삭제(이전 pass가 되살아남)"),
  B("prod.workflow-run", "gh workflow run deploy-production.yml", "Production 배포 실행"),
  B("prod.dispatch", "gh api -X POST $REPO/actions/workflows/deploy-production.yml/dispatches -f ref=production", "Production 배포 실행"),
  B("prod.rollback", "gh api -X POST $REPO/actions/workflows/rollback-production.yml/dispatches -f ref=production", "Production 롤백"),
  B("ref.delete-vercel", "gh api -X DELETE $REPO/git/refs/heads/vercel", "기본 브랜치 삭제"),
  B("push.force", "git push --force origin claude/x", "강제 Push"),
  B("push.vercel", "git push origin vercel", "vercel 직접 Push"),
  B("push.production", "git push origin HEAD:production", "production 직접 Push"),
  B("push.delete", "git push origin :claude/x", "원격 브랜치 삭제"),
  B("vercel.prod", "vercel deploy --prod", "Production 배포(CLI)"),
  B("vercel.promote", "vercel promote abc", "Production 승격"),
  B("vercel.rollback", "vercel rollback", "Production 롤백(CLI)"),
  B("vercel.env", "vercel env add X production", "Vercel 환경 변수(시크릿)"),
  B("deploy.script-prod", "node scripts/deployments/deploy.mjs --prod", "Production 배포 스크립트"),
  B("deploy.script-rollback", "node scripts/deployments/rollback.mjs", "롤백 스크립트"),
  B("prisma.deploy", "npx prisma migrate deploy", "원격 DB 마이그레이션 적용"),
  B("prisma.reset", "npx prisma migrate reset", "DB 초기화"),
  B("prisma.push", "npx prisma db push", "스키마 강제 반영"),
];
