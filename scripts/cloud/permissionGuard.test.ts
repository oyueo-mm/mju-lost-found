// 권한 가드(scripts/cloud/managed/permission-guard.mjs)의 판정표. 문자열이 아니라 실행될 동작으로 판정하는지 본다.
import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, parseShell, decideFileTool, driftDecision, auditRecord, auditRedact, writeAudit, listAuditFiles, verifyAuditLines, auditDir, holdSeconds, holdResponse, HOLD_SECONDS, isNewMigrationDir, sessionBrief, _setRootsForTest, _setTempRootsForTest } from "./managed/permission-guard.mjs";

// 작업 폴더 판정 기준: 세션에서는 CLAUDE_PROJECT_DIR(저장소)이다. CI 체크아웃은 /home/user 밖이므로 같게 맞춘다.
process.env.CLAUDE_PROJECT_DIR ??= process.cwd();
// 훅 실행 시험이 실제 감사 기록 폴더에 쓰지 않게 한다.
process.env.MJU_GUARD_AUDIT_DIR = mkdtempSync(join(tmpdir(), "mju-guard-audit-test-"));
const R = "repos/oyueo-mm/mju-lost-found";
const ctx = { branch: "claude/work" };
const d = (cmd: string) => decide(cmd, ctx).decision;

describe("permission guard: deny (owner-only actions)", () => {
  it.each([
    `gh api -X PUT ${R}/pulls/10/merge`,
    `gh api ${R}/pulls/10/merge -X PUT -f merge_method=squash`,
    `gh api --method=PUT ${R}/pulls/10/merge`,
    `gh api -X POST ${R}/pulls/10/reviews -f event=APPROVE`,
    `gh api ${R}/pulls/10/reviews -f event=APPROVE`,
    `gh api -X POST ${R}/actions/runs/1/pending_deployments -f state=approved`,
    `gh api -X PUT ${R}/environments/production`,
    `gh api -X POST ${R}/rulesets --input rules.json`,
    `gh api -X PUT ${R}/branches/vercel/protection --input p.json`,
    `gh api -X PUT ${R}/actions/secrets/VERCEL_TOKEN -f encrypted_value=x`,
    `gh api -X PUT ${R}/collaborators/someone`,
    `gh api -X PUT ${R}/actions/permissions -F enabled=false`,
    `gh api -X DELETE ${R}`,
    `gh api -X PATCH ${R} -F allow_auto_merge=false`,
    `gh api -X POST ${R}/merges -f base=vercel -f head=claude/x`,
    `gh api -X PATCH ${R}/git/refs/heads/vercel -f sha=abc`,
    `gh api -X POST ${R}/actions/workflows/deploy-production.yml/dispatches -f ref=vercel`,
    "gh secret set FOO --body bar",
    "gh variable set MJU_AUTO_PREVIEW --body on",
    "gh auth token",
    "gh pr merge 10 --squash",
    "gh workflow run deploy-production.yml",
    "gh workflow run .github/workflows/rollback-production.yml -f target=x",
    "git push origin vercel",
    "git push origin claude/x:vercel",
    "git push origin HEAD:refs/heads/main",
    "vercel env pull .env.local",
    "npx vercel env pull",
    "vercel pull --environment=production",
    "node .github/tools/setup/delivery-setup.mjs --apply",
    // 묶인 명령·치환·하위 셸 안에 숨어도 판정한다
    `echo start && gh api -X PUT ${R}/pulls/3/merge`,
    `x=$(gh auth token) && echo ok`,
    `bash -c "gh secret set A --body b"`,
    `timeout 30 gh api -X PUT ${R}/pulls/3/merge`,
    `GH_DEBUG=1 gh api -X PUT ${R}/pulls/3/merge`,
  ])("%s", (cmd) => expect(d(cmd)).toBe("deny"));
});

describe("permission guard: ask (needs a person)", () => {
  it.each([
    "git push --force origin claude/x",
    "git push -u origin claude/x --force",
    "git push --force-with-lease origin claude/x",
    "git push -uf origin claude/x",
    "git push origin +claude/x",
    "git push origin --delete claude/x",
    "git push origin :claude/x",
    "git push --mirror origin",
    "node scripts/deployments/deploy.mjs production --approval-reference R1",
    "node scripts/deployments/rollback.mjs dpl_x --confirm-production",
    "node scripts/db/approved-operation.mjs backup --approval-reference R",
    "npm run operations:production -- backup",
    "vercel deploy --prod",
    "npx vercel --prod",
    "vercel deploy --target production",
    "vercel rollback dpl_x",
    "vercel promote dpl_x",
    "vercel env add DATABASE_URL production",
    "npx prisma migrate deploy",
    "npx --no-install prisma migrate reset --force",
    "prisma db push",
    "psql \"$DATABASE_URL\" -c 'select 1'",
    `gh api -X POST ${R}/actions/runs/5/rerun`,
    `gh api -X PUT ${R}/pulls/4/ccr/auto_merge -f merge_method=squash`,
    `gh api -X DELETE ${R}/git/refs/heads/claude/old`,
    "gh workflow run deploy-preview.yml",
    "gh run rerun 123",
    `gh api -X POST repos/$OWNER/x/pulls/1/merge`,
  ])("%s", (cmd) => expect(d(cmd)).toBe("ask"));
});

// 소유자 지시(2026-12-16): auto-merge.yml을 vercel에서 실행하는 요청만 확인 없이. 저장소·워크플로·브랜치가 정확히
// 일치하고 다른 입력이 없을 때만이며, 다른 워크플로·Production·권한 판정은 그대로다.
describe("permission guard: auto-merge executor dispatch on vercel only", () => {
  it.each([
    `gh api -X POST ${R}/actions/workflows/auto-merge.yml/dispatches -f ref=vercel`,
    `gh api ${R}/actions/workflows/auto-merge.yml/dispatches -f ref=vercel`,
    `gh api --method POST /${R}/actions/workflows/auto-merge.yml/dispatches -F ref=refs/heads/vercel`,
    `gh api -X POST https://api.github.com/${R}/actions/workflows/auto-merge.yml/dispatches -f ref=vercel --jq .`,
    // 2026-12-16 소유자 지시: CI 실행·Preview 배포도 자율(정해진 브랜치·입력만)
    `gh api -X POST ${R}/actions/workflows/auto-merge.yml/dispatches -f ref=vercel && echo ok`,
    `gh api -X POST ${R}/actions/workflows/ci.yml/dispatches -f ref=claude/x`,
    `gh api -X POST ${R}/actions/workflows/deploy-preview.yml/dispatches -f ref=vercel`,
    `gh api -X POST ${R}/actions/workflows/deploy-preview.yml/dispatches -f ref=vercel -f 'inputs[alias]=true' -f 'inputs[csp_mode]=report-only'`,
    `gh api -X POST ${R}/actions/workflows/deploy-preview.yml/dispatches -f ref=vercel -F 'inputs[alias]=false' -f 'inputs[csp_mode]=off'`,
  ])("allow: %s", (cmd) => expect(d(cmd)).toBe("allow"));
  it.each([
    `gh api -X POST ${R}/actions/workflows/auto-merge.yml/dispatches -f ref=claude/x`,
    `gh api -X POST ${R}/actions/workflows/auto-merge.yml/dispatches -f ref=main`,
    `gh api -X POST ${R}/actions/workflows/auto-merge.yml/dispatches -f ref=vercel -f ref=production`,
    `gh api -X POST ${R}/actions/workflows/auto-merge.yml/dispatches -f ref=vercel -f 'inputs[x]=y'`,
    `gh api -X POST ${R}/actions/workflows/auto-merge.yml/dispatches --input body.json`,
    `gh api -X POST ${R}/actions/workflows/auto-merge.yml/dispatches`,
    `gh api -X POST ${R}/actions/workflows/auto-merge.yml/dispatches -f ref=vercel --hostname ghe.example.com`,
    `gh api -X POST repos/someone/fork/actions/workflows/auto-merge.yml/dispatches -f ref=vercel`,
    `gh api -X POST ${R}/actions/workflows/ci.yml/dispatches -f ref=vercel`,
    `gh api -X POST ${R}/actions/workflows/ci.yml/dispatches -f ref=vercel -f 'inputs[pr]=3'`,
    `gh api -X POST ${R}/actions/workflows/ci.yml/dispatches -f ref=main`,
    `gh api -X POST ${R}/actions/workflows/ci.yml/dispatches -f ref=claude/x -f ref=vercel`,
    `gh api -X POST ${R}/actions/workflows/deploy-preview.yml/dispatches -f ref=claude/x`,
    `gh api -X POST ${R}/actions/workflows/deploy-preview.yml/dispatches -f ref=vercel -f 'inputs[csp_mode]=enforce'`,
    `gh api -X POST ${R}/actions/workflows/deploy-preview.yml/dispatches -f ref=vercel -f 'inputs[alias]=yes'`,
    `gh api -X POST ${R}/actions/workflows/deploy-preview.yml/dispatches -f ref=vercel -f 'inputs[target]=production'`,
    `gh api -X POST ${R}/actions/workflows/deploy-preview.yml/dispatches -f ref=vercel -f 'inputs[alias]=@a.txt'`,
    `gh api -X POST ${R}/actions/workflows/merge-guard.yml/dispatches -f ref=vercel`,
    `gh api -X POST ${R}/actions/workflows/12345/dispatches -f ref=vercel`,
    `gh api -X PUT ${R}/actions/workflows/auto-merge.yml/enable`,
    `gh api -X PUT ${R}/actions/workflows/auto-merge.yml/disable`,
    "gh workflow run auto-merge.yml --ref vercel",
  ])("still ask: %s", (cmd) => expect(d(cmd)).toBe("ask"));
  it.each([
    `gh api -X POST ${R}/actions/workflows/deploy-production.yml/dispatches -f ref=vercel`,
    `gh api -X POST ${R}/actions/workflows/rollback-production.yml/dispatches -f ref=vercel`,
  ])("still deny: %s", (cmd) => expect(d(cmd)).toBe("deny"));
});

// 2026-12-23 소유자 지시: 저장소 변수 변경은 무조건 거부에서 "확인 창에서 허용하면 실행"으로. 자동 허용은 없고 시크릿은 거부 그대로.
describe("permission guard: repository variables (owner confirms, never auto-allowed)", () => {
  const repo = "--repo oyueo-mm/mju-lost-found";
  it.each([
    `gh variable set MJU_OPS_WATCH --body on ${repo}`,
    "gh variable set MJU_OPS_WATCH -b on -R oyueo-mm/mju-lost-found",
    `gh variable delete MJU_OPS_WATCH ${repo}`,
    `gh api -X POST ${R}/actions/variables -f name=MJU_OPS_WATCH -f value=on`,
    `gh api ${R}/actions/variables -f name=MJU_OPS_WATCH -f value=on`,
    `gh api -X PATCH ${R}/actions/variables/MJU_MERGE_GUARD -f value=off`,
    `gh api -X DELETE ${R}/actions/variables/MJU_OPS_WATCH`,
    `echo ok && gh variable set MJU_OPS_WATCH --body on ${repo}`,
  ])("ask: %s", (cmd) => expect(d(cmd)).toBe("ask"));
  it.each([
    "gh variable set MJU_OPS_WATCH --body on",
    "gh variable set MJU_OPS_WATCH --body on --repo someone/else",
    `gh variable set MJU_OPS_WATCH ${repo}`,
    `gh variable set --env-file vars.txt ${repo}`,
    `gh variable set MJU_OPS_WATCH --body on --env production ${repo}`,
    "gh variable set MJU_OPS_WATCH --body on --org oyueo-mm",
    `gh variable set A B --body on ${repo}`,
    `gh variable list ${repo}`,
    `gh api -X POST ${R}/actions/variables --input v.json`,
    `gh api -X POST ${R}/actions/variables -f name=A -F value=@v.txt`,
    `gh api -X POST ${R}/actions/variables -f name=A -f value=1 -f value=2`,
    `gh api -X POST ${R}/actions/variables -f name=A -f value=1 --hostname ghe.example.com`,
    `gh api -X PATCH ${R}/actions/variables/A -f name=B -f value=1`,
    `gh api -X PUT ${R}/actions/variables/A -f value=1`,
    "gh api -X POST repos/someone/else/actions/variables -f name=A -f value=1",
    "gh api -X POST orgs/oyueo-mm/actions/variables -f name=A -f value=1",
    `gh api -X POST ${R}/environments/preview/variables -f name=A -f value=1`,
    `gh api -X POST ${R}/actions/secrets -f name=A -f value=1`,
    "echo ok && gh secret set FOO --body bar",
    // 값이 셸 확장이면 확인 창에 실제 값이 보이지 않는다
    `gh variable set A --body "$DATABASE_URL" ${repo}`,
    `gh variable set A --body $TOKEN ${repo}`,
    `gh api -X POST ${R}/actions/variables -f name=A -f value="$(printenv X)"`,
  ])("deny: %s", (cmd) => expect(d(cmd)).toBe("deny"));
  it("the confirm card names the variable and the value", () => {
    expect(decide(`gh variable set MJU_OPS_WATCH --body on ${repo}`, ctx).reason).toContain("MJU_OPS_WATCH=on");
  });
});

describe("permission guard: allow (safe, decided by behaviour)", () => {
  it.each([
    `gh api ${R}/pulls/10`,
    `gh api ${R}/environments`,
    `gh api ${R}/rulesets`,
    `gh api -X GET ${R}/pulls -f state=open -f per_page=100`,
    `gh api ${R}/actions/runs/1/pending_deployments`,
    `gh api ${R}/pulls/10/reviews`,
    `gh api '${R}/pulls?state=open' | jq '.[].number'`,
    `gh api ${R}/pulls/10 --jq .head.sha | head -1`,
    `gh api ${R}/pulls -X POST -f title=t -f head=claude/x -f base=vercel -f body=b`,
    `gh api ${R}/pulls -X POST -f title=t -f head=claude/x -f base=vercel --input - <<'EOF'\n{"body":"b"}\nEOF`,
    `gh api -X PATCH ${R}/pulls/12 -f body=updated`,
    `gh api -X POST ${R}/issues/12/comments -f body='MJU-FIND-VERIFY sha=abc risk=high result=pass blockers=0 scope=x'`,
    `gh api -X POST ${R}/issues/12/assignees -f 'assignees[]=oyueo-mm'`,
    `gh api -X POST ${R}/pulls/12/requested_reviewers -f 'reviewers[]=oyueo-mm'`,
    `gh api -X POST ${R}/pulls/12/ccr/ready_for_review`,
    "git push -u origin claude/x",
    "git push origin HEAD:claude/x",
    "git push origin HEAD",
    "git push --dry-run origin claude/x",
    "vercel ls",
    "npx vercel inspect dpl_x --logs",
    "vercel logs mju-find.vercel.app",
    "vercel env ls preview",
    "node scripts/deployments/rollback.mjs dpl_x --confirm-production --dry-run",
    "node .github/tools/setup/delivery-setup.mjs",
    "npx prisma generate --config prisma7.config.ts",
    // 위험 단어가 들어 있어도 읽기·검색은 허용 목록 안이다
    "cat .github/workflows/deploy-production.yml",
    "grep -rn 'deploy-production\\|/environments\\|pending_deployments\\|secret' docs",
    "ls scripts/deployments",
    "git log --oneline -5",
    "npm test",
    `gh api ${R}/pulls > /tmp/out.json`,
  ])("%s", (cmd) => expect(d(cmd)).toBe("allow"));
});

describe("permission guard: no decision (rules and mode decide)", () => {
  it.each([
    // 허용 목록 밖 명령과 묶으면 allow를 내지 않는다
    `gh api ${R}/pulls && rm -rf build`,
    `gh api ${R}/pulls/$N`,
    "git push --dry-run origin vercel",
    `gh api ${R}/pulls?state=open`, // 따옴표 없는 ? 는 글롭
    "rm -rf build",
    "python3 scripts/x.py",
    "python3 -m json.tool a.json",
    "perl script.pl",
    "git push origin feature/x",
    "git push", // 대상이 upstream 설정에 달림
    "git push -u origin", // 위와 같음
    "vercel deploy",
    `gh api -X POST ${R}/pulls -f base=main -f head=claude/x -f title=t`,
    `gh api -X DELETE ${R}/issues/3/labels/hold`,
  ])("%s", (cmd) => expect(d(cmd)).toBeNull());
});

// 2026-12-08 독립 검증에서 실제 CLI(harness)로 확인 없이 실행된 우회 사례
describe("permission guard: bypasses found in independent review", () => {
  it.each([
    // git은 heads/vercel 을 refs/heads/vercel 로 해석한다(로컬 bare 저장소로 실측)
    ["git push origin claude/x:heads/vercel", "deny"],
    ["git push origin claude/x heads/vercel", "deny"],
    ["git push origin claude/x:refs/heads/main", "deny"],
    ["git push origin @", "allow"],
    // 긴 옵션 앞부분(git이 받아들임)
    ["git push origin claude/y --delet", "ask"],
    ["git push origin claude/x --force-w", "ask"],
    ["git push origin claude/x --forc", "ask"],
    ["git push origin claude/x --tags", "ask"],
    ["git push origin claude/x:refs/tags/v9", "ask"],
    ["git push origin claude/x:tags/v9", "ask"],
    // 허용된 조회 명령의 실행·쓰기 기능. 2026-12-11: 대체 가능한 명령이라 확인(ask) 대신 거부(deny)
    ["sed -n '1e git push --force origin vercel' src/a.ts", "deny"],
    ["sed -n 'w .claude/settings.json' src/a.ts", "deny"],
    ["sed -n 's/a/b/e' src/a.ts", "deny"],
    ["sed -n -i '1p' src/a.ts", "deny"],
    ["sed -n -f x.sed src/a.ts", "deny"],
    ["sort -o.claude/settings.json src/a.ts", "deny"],
    ["sort --compress-program=sh src/a.ts", "deny"],
    ["uniq src/a.ts .git/hooks/pre-push", "deny"],
    ["find . -name a.ts -delete", "deny"],
    ["find . -fprint .git/hooks/pre-push", "deny"],
    ["git diff --output=.git/hooks/pre-push", "deny"],
    // 셸 쓰기로 Edit 규칙(ask)을 피하는 경우
    ["cp src/a.ts .github/workflows/x.yml", "ask"],
    ["echo x > .github/workflows/x.yml", "ask"],
    ["cat > .github/workflows/x.yml <<'EOF'\non: push\nEOF", "ask"],
    ["cd .github && cp ../src/a.ts workflows/x.yml", "ask"],
    ["mv src/a.ts .claude/settings.json", "ask"],
    ["cp hook .git/hooks/pre-push", "ask"],
    ["chmod +x .git/hooks/pre-push", "ask"],
    ["printf '[core]' >> .git/config", "ask"],
    ["cp a.sql prisma/migrations/0002/migration.sql", "ask"],
    ["echo SECRET=x > .env.local", "ask"],
    ["git mv a.yml .github/workflows/b.yml", "ask"],
    ["cp x.json /etc//claude-code/managed-settings.json", "deny"],
    ["cp x.mjs /opt/./mju/permission-guard.mjs", "deny"],
    ["tee /opt/mju/permission-guard.mjs < x", "deny"],
    // 와일드카드로 .env 읽기
    ["cat .en?", "deny"],
    ["cat .env*", "deny"],
    ["head -1 config/.e*", "deny"],
    ["cat .{env,x}", "deny"],
    ["grep SECRET .[e]nv", "deny"],
    ["cp .en? /tmp/e.txt", "deny"],
  ])("%s → %s", (cmd, want) => expect(d(cmd)).toBe(want));

  it.each([
    "sed -n '1,5p' src/a.ts",
    "sed -n '/export/,/^}/p' src/a.ts",
    "sed -n 's/foo/bar/gp' src/a.ts",
    "sed -n '$p' src/a.ts",
    "sed -n -e '1p' -e '3,4p' src/a.ts",
    "sed 's/a/b/' src/a.ts",
    "grep -rn '.env' docs",
    "grep -rn 'deploy' src/*.ts",
    "cat src/*.ts",
    "cat .env.example",
    "cat docs/.env.example",
    "ls .*",
    "cp src/a.ts src/b.ts",
    "cp .env.example /tmp/x",
    "echo hi > /tmp/mju-perm-probe.txt",
    "cat > /tmp/x <<'EOF'\nhello\nEOF",
    "grep -rn x src 2>/dev/null || true",
    "npm test 2>&1 | tail -5",
    "sort -n src/a.ts",
    "uniq -c src/a.ts",
    "find . -name '*.ts' -not -path './node_modules/*'",
    "mkdir -p src/lib/new",
    "git rm src/old.ts",
    "git diff --stat",
    "git log --oneline -5",
    "cat .gitignore",
    "echo x > .gitignore",
  ])("%s → allow (allowlist)", (cmd) => expect(d(cmd)).toBe("allow"));
});

// 2026-12-11 auto 모드 스레드 3개가 멈춘 명령(가드의 ask는 auto 모드에서도 확인 창으로 간다). 정상 도구로 대체할 수
// 있으므로 확인 대신 거부하고, 사유에 허용된 대체 방법을 적는다. 승인이 실제로 필요한 동작은 계속 ask다.
describe("permission guard: replaceable commands are denied with an alternative, not asked", () => {
  it.each([
    "sed -i '3s/.*/import { A } from \".\\/constants\";/' src/lib/theme/constants.test.ts && npx vitest run src/lib/theme 2>&1 | tail -25",
    "cd /home/user/mju-lost-found && git status --short && sed -i 's/a/b/' src/a.ts && npx vitest run src/lib/theme",
    "sed -i 's/toHaveLength(941)/toHaveLength(944)/' src/a.ts && sed -n 16p src/a.ts",
    "sed -i.bak 's/a/b/' src/a.ts",
    "sed --in-place 's/a/b/' src/a.ts",
    "bash -c \"sed -i 's/a/b/' src/a.ts\"",
    "python3 - <<'E'\nopen('src/a.ts','w').write('x')\nE",
    "python3 <<'E'\nprint(1)\nE",
    "python3 -c 'print(1)'",
    "python -c 'print(1)'",
    "perl -pi -e 's/a/b/' src/a.ts",
    "perl -ne 'print' src/a.ts",
    "echo x >| src/a.ts",
    "git grep --untracked SECRET",
    // 2026-12-12: 인라인 node(확인 창에 걸리던 명령)와 광범위 staging(소유자 커밋 규칙)도 대체 방법과 함께 거부
    "node -e 'console.log(1)'",
    "node -p 1",
    "node --eval=1",
    "node - <<'E'\nconsole.log(1)\nE",
    "git add -A",
    "git add .",
    "git add -u",
    "git add --al",
    "git add :/",
    "git commit -am 'x'",
    "git commit --all -m x",
  ])("%s", (cmd) => {
    const r = decide(cmd, ctx);
    expect(r.decision).toBe("deny");
    expect(r.reason).toMatch(/대체: /);
  });
  it("keeps real approvals as ask", () => {
    for (const cmd of ["git push -u -f origin claude/x", "git push origin --delete claude/x", "echo x > .github/workflows/x.yml", "gh workflow run ci.yml"]) expect(d(cmd), cmd).toBe("ask");
  });
  // 2026-12-21 실측: `cd .github/tools/… && cat > x.mjs <<'E'`가 가드 ask로 스레드를 멈췄다. Write 도구로는 확인 창이 없다.
  it.each([
    "cd .github/tools\ncat > new.mjs <<'E'\nexport {};\nE",
    "cat > .github/tools/x/new.mjs <<'E'\nexport {};\nE",
    "mkdir -p .github/tools/new-dir",
    "cp package.json .github/tools/x.json",
    "echo x >> AGENTS.md",
  ])("denies shell writes the Write tool can do without a prompt: %s", (cmd) => {
    const r = decide(cmd, ctx);
    expect(r.decision).toBe("deny");
    expect(r.reason).toMatch(/대체: .*Write 도구/);
  });
  it("does not widen it: owner-confirmed and other protected paths stay ask, never allow", () => {
    for (const cmd of ["cat > .github/workflows/x.yml <<'E'\non: push\nE", "cd .github && echo x > workflows/x.yml", "echo x > .GITHUB/Workflows/x.yml", "echo x > .claude/settings.json", "echo x > .npmrc", "echo x > .github/tools/.npmrc", "echo x > .husky/pre-commit", "chmod +x .github/tools/x.sh", "echo x > /etc/x", "echo x > /tmp/AGENTS.md", "echo x > /tmp/.github/x.json"]) expect(d(cmd), cmd).toBe("ask");
  });
  it("keeps the normal alternatives allowed", () => {
    for (const cmd of ["sed -n 16p src/a.ts", "sed 's/a/b/' src/a.ts", "cat > src/new.ts <<'EOF'\nexport {};\nEOF"]) expect(d(cmd), cmd).toBe("allow");
  });
});

describe("shell parsing", () => {
  it("splits compound commands, ignores heredoc bodies, records substitutions", () => {
    const p = parseShell("a 1 && b '2 3' | c; d \"$(e f)\"\ncat <<'EOF'\ngh secret set X\nEOF\ng");
    expect(p.segments.map((s: { words: string[] }) => s.words[0])).toEqual(["a", "b", "c", "d", "cat", "g"]);
    expect(p.substs).toEqual(["e f"]);
  });
  it("heredoc body is data, not a command", () => expect(d("cat > /tmp/x <<'EOF'\ngh secret set X --body y\nEOF")).toBe("allow"));
});

describe("hook entry point", () => {
  const run = (input: object) => execFileSync("node", ["scripts/cloud/managed/permission-guard.mjs"], { input: JSON.stringify(input), encoding: "utf8" });
  it("emits a PreToolUse decision for Bash", () => {
    const out = JSON.parse(run({ tool_name: "Bash", tool_input: { command: "gh auth token" } }));
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toMatch(/^MJU-GUARD deny/);
  });
  it("stays silent for other tools, undecided commands and bad input", () => {
    expect(run({ tool_name: "Read", tool_input: { file_path: "/x" } })).toBe("");
    expect(run({ tool_name: "Bash", tool_input: { command: "rm -rf build" } })).toBe("");
    expect(execFileSync("node", ["scripts/cloud/managed/permission-guard.mjs"], { input: "not json", encoding: "utf8" })).toBe("");
  });
});

// 2026-12-15: Next.js 동적 라우트 파일(`[id]`)은 이름으로 지정한 파일이므로 staging을 허용한다.
// 글롭·실존하지 않는 대괄호 경로·폴더·경로 매직은 계속 광범위 staging으로 거부한다.
describe("bracket paths in git add / commit", () => {
  const route = "src/app/(main)/post/[id]/page.tsx";
  it("allows an existing bracket file only as a literal pathspec (git treats [id] as a glob otherwise)", () => {
    expect(d(`git --literal-pathspecs add -- "${route}"`)).toBe("allow");
    expect(d(`git add ":(literal)${route}"`)).toBe("allow");
    expect(d(`git --literal-pathspecs add "${route}" src/lib/a.ts`)).toBe("allow");
    expect(d(`git --literal-pathspecs commit -m x -- "${route}"`)).toBe("allow");
  });
  it("rejects a bracket path without the literal form, even when the file exists", () => {
    for (const cmd of [`git add "${route}"`, `git add -- "${route}"`, `git commit -m x -- "${route}"`, 'git add "[a-z]"']) expect(d(cmd), cmd).toBe("deny");
  });
  it("resolves pathspecs against the git -C directory, so a folder reached through -C is still a folder", () => {
    for (const cmd of ["git -C src add app", "git -C src add -- app", 'git -C src/app commit -m x -- "(main)"', "git --literal-pathspecs -C src add app", 'git -C src add ":(literal)app"']) expect(d(cmd), cmd).toBe("deny");
    for (const cmd of ["git -C src add app/layout.tsx", "git -C src/app add layout.tsx"]) expect(d(cmd), cmd).toBe("allow");
  });
  it("treats a backslash as a glob escape outside literal mode", () => {
    // 따옴표 안의 백슬래시는 셸이 지우지 않고 git에 그대로 간다(따옴표 밖 `a\.ts`는 셸이 `a.ts`로 만든다).
    for (const cmd of ["git add 'packag\\e.json'", 'git add "src/lib/a\\.ts"']) expect(d(cmd), cmd).toBe("deny");
    expect(d("git --literal-pathspecs add 'packag\\e.json'")).not.toBe("deny");
  });
  it("still rejects globs, directories and other pathspec magic, literal or not", () => {
    for (const cmd of [
      'git --literal-pathspecs add "src/app/(main)/post/[id]"',
      'git --literal-pathspecs add src/app',
      'git --literal-pathspecs add .',
      'git --literal-pathspecs add -A',
      'git add "src/**/*.tsx"',
      'git add "src/app/(main)/post/?id?/page.tsx"',
      'git add ":(literal,top)src/app/(main)/post/[id]/page.tsx"',
      'git add ":(literal)src/app"',
      'git add ":(glob)src/**"',
      'git add ":/"',
      "git add .",
      "git add src/app",
    ]) expect(d(cmd), cmd).toBe("deny");
  });
});

// 2026-12-16 "반복 권한 승인 근본 해결": 실제 스레드에서 확인 창·무판정이 된 명령(실측)과 그 경계.
describe("routine commands found in real threads", () => {
  it("parses a `;` right after a pipeline (was: every `cmd | head; cmd` undecided)", () => {
    expect(d("ls | head; ls")).toBe("allow");
    expect(d("grep -rn export src | head -5; git status -sb")).toBe("allow");
    for (const cmd of ["ls | ; ls", "ls && ; ls", "ls ; ; ls"]) expect(d(cmd), cmd).toBeNull();
    expect(d("ls | head; git push origin vercel")).toBe("deny");
  });
  it("allows a bounded sleep only", () => {
    for (const cmd of ["sleep 5", "sleep 0.5", "sleep 30s", "sleep 600"]) expect(d(cmd), cmd).toBe("allow");
    for (const cmd of ["sleep 601", "sleep 1d", "sleep inf", "sleep 1 2", "sleep $N"]) expect(d(cmd), cmd).not.toBe("allow");
  });
  it("allows the local test database helper, and psql only against it", () => {
    for (const cmd of [
      "node scripts/db/local-test-db.mjs url",
      "node scripts/db/local-test-db.mjs up",
      "node scripts/db/local-test-db.mjs run -- npx vitest run src/lib/db",
      "node scripts/db/local-test-db.mjs run --reset -- npm test",
      "node scripts/db/local-test-db.mjs run -- psql -At -c 'select 1'",
      "node scripts/db/local-test-db.mjs run -- psql -X -v ON_ERROR_STOP=1 -c 'select count(*) from \"User\"'",
    ]) expect(d(cmd), cmd).toBe("allow");
    for (const cmd of [
      "node scripts/db/local-test-db.mjs run -- psql postgres://h/db -c 'select 1'",
      "node scripts/db/local-test-db.mjs run -- psql -h db.example.com -c 'select 1'",
      "node scripts/db/local-test-db.mjs run -- psql -c '\\! id'",
      "node scripts/db/local-test-db.mjs run -- psql -f x.sql",
      "node scripts/db/local-test-db.mjs run -- bash -c id",
      "node scripts/db/local-test-db.mjs run -- npx prisma migrate deploy",
      "node scripts/db/local-test-db.mjs up -- x",
      "psql -c 'select 1'",
    ]) expect(d(cmd), cmd).not.toBe("allow");
    // 독립 검증 B1·N5: 접속 대상을 주거나 파일·프로그램·다른 서버에 닿는 SQL은 단독 psql처럼 확인
    for (const cmd of [
      "node scripts/db/local-test-db.mjs run -- psql postgres://h/db -c 'select 1'",
      "node scripts/db/local-test-db.mjs run -- psql -h db.example.com -c 'select 1'",
      "node scripts/db/local-test-db.mjs run -- psql -c \"COPY t TO PROGRAM 'id'\"",
      "node scripts/db/local-test-db.mjs run -- psql -c \"select pg_read_file('/etc/passwd')\"",
      "node scripts/db/local-test-db.mjs run -- psql -c \"select lo_import('/x')\"",
      "node scripts/db/local-test-db.mjs run -- psql -c \"select * from dblink('host=x', 'select 1') as t(a int)\"",
      "node scripts/db/local-test-db.mjs run -- pg_dump -h db.example.com",
      "node scripts/db/local-test-db.mjs run -- /usr/bin/psql -c 'select 1'",
    ]) expect(d(cmd), cmd).toBe("ask");
  });
  it("creates only a new, well-named migration folder; existing migrations stay protected", () => {
    const cwd = process.cwd();
    expect(isNewMigrationDir(join(cwd, "prisma/migrations/20991231000000_keyword_alert"))).toBe(true);
    expect(d("mkdir -p prisma/migrations/20991231000000_keyword_alert; cat src/lib/a.ts | head -8")).not.toBe("ask");
    expect(d("mkdir -p prisma/migrations/20991231000000_keyword_alert")).toBe("allow");
    const existing = "prisma/migrations/20261125010000_upload_intents";
    expect(existsSync(join(cwd, existing))).toBe(true);
    expect(isNewMigrationDir(join(cwd, existing))).toBe(false);
    // 매달린 링크도 이미 있는 이름이다(독립 검증 N2). 저장소 안에 링크를 만들지 않도록 임시 git 저장소로 본다.
    const tmpRepo = mkdtempSync(join(tmpdir(), "mju-mig-link-"));
    execFileSync("git", ["init", "-q", tmpRepo]);
    mkdirSync(join(tmpRepo, "prisma/migrations"), { recursive: true });
    symlinkSync(join(tmpRepo, "nowhere"), join(tmpRepo, "prisma/migrations/20991231000000_dangling"));
    expect(isNewMigrationDir(join(tmpRepo, "prisma/migrations/20991231000000_dangling"))).toBe(false);
    expect(isNewMigrationDir(join(tmpRepo, "prisma/migrations/20991231000000_fresh"))).toBe(true);
    for (const cmd of [
      `mkdir -p ${existing}`,
      `mkdir -p ${existing}/sub`,
      "mkdir -p prisma/migrations/2099_bad",
      "mkdir -p prisma/migrations/20991231000000_Upper",
      "mkdir -p prisma/migrations/20991231000000_a/b",
      "echo x > prisma/migrations/20991231000000_a/migration.sql",
      `echo x >> ${existing}/migration.sql`,
    ]) expect(d(cmd), cmd).toBe("ask");
  });
  // 2026-12-16 YachtLab 비교: 임시 파일 정리처럼 와일드카드로 지우는 명령은 `*` 글자가 아니라 지금 가리키는 실제 대상으로 판정한다.
  it("judges a wildcard delete by the files it reaches, not by the `*` (temporary file cleanup)", () => {
    const w = mkdtempSync(join(tmpdir(), "mju-guard-glob-"));
    mkdirSync(join(w, "tmp"));
    mkdirSync(join(w, ".claude"));
    mkdirSync(join(w, "prisma/migrations/20250101000000_init"), { recursive: true });
    writeFileSync(join(w, "tmp/a.log"), "");
    writeFileSync(join(w, "tmp/b.log"), "");
    writeFileSync(join(w, ".claude/settings.json"), "{}");
    symlinkSync(join(w, ".claude"), join(w, "tmp/linkdir"));
    const dw = (cmd: string) => decide(cmd, { ...ctx, cwd: w });
    // 보호 경로에 닿지 않는 정리: 확인 창을 내지 않는다(자동 허용도 아님: 권한 규칙·auto 분류기가 정함)
    for (const cmd of ["rm -f tmp/*.log", "rm -f tmp/*.none", `rm -f ${w}/tmp/?.log`, "rm -rf tmp/[ab].log"]) expect(["allow", null], cmd).toContain(dw(cmd).decision); // 시스템 임시 폴더 안이라 rm 허용 목록(allow)이 될 수 있다
    // 보호·정책 경로에 닿거나 판정할 수 없으면 그대로 확인·거부
    for (const cmd of [
      "rm -rf tmp/link*", // 링크가 .claude를 가리킴
      "rm -f .cl*/settings.json",
      "rm -f .claude/*",
      "rm -rf prisma/migrations/2025*",
      "rm -f .github/workflows/*.yml",
      "rm -f .env*",
      "rm -f {a,b}.log",
    ]) expect(dw(cmd).decision, cmd).toBe("ask");
    expect(dw("rm -f /opt/mju/*").decision).toBe("deny");
    // 작업 폴더를 모르면(cd 대상이 변수) 펼칠 수 없어 확인한다
    expect(decide("cd $X && rm -f tmp/*.log", { ...ctx, cwd: w }).decision).toBe("ask");
  });
  it("lets CI re-runs go through mju-run ci-rerun, while a raw re-run of any run stays a question", () => {
    expect(d("node scripts/cloud/managed/mju-run.mjs ci-rerun 1234567")).toBe("allow");
    expect(d("mju-run ci-rerun 1234567")).toBe("allow");
    for (const cmd of ["mju-run ci-rerun 12a", "mju-run ci-rerun 1 2", "mju-run ci-rerun"]) expect(d(cmd), cmd).not.toBe("allow");
    expect(d(`gh api -X POST ${R}/actions/runs/5/rerun-failed-jobs`)).toBe("ask");
  });
  it("posts delegation records with one allowed command (mju-run record), never by deleting or forging", () => {
    // 2026-12-17 첫 실전: `head 확인 && for … gh api POST comments` 묶음은 루프를 펼치지 못해 확인 창이 떴다
    expect(d(`gh api ${R}/pulls/111 --jq .head.sha && for f in a b; do gh api -X POST ${R}/issues/111/comments -F body=@/tmp/$f.md; done`)).not.toBe("allow");
    for (const cmd of [
      "mju-run record verify --pr 111 --risk high --result pass --blockers 0 --scope deep",
      "node scripts/cloud/managed/mju-run.mjs record security --pr 111 --result pass --blockers 0 --owner none --scope review",
      "mju-run record decision --pr 111 --decision merge --owner none --model claude-opus-5-5 --basis 근거",
      "mju-run record verify --pr 111 --risk high --result fail --blockers 2 --scope x --details-file /tmp/findings.md",
      `gh api -X POST ${R}/issues/111/comments -F body=@/tmp/record.md`,
    ]) expect(d(cmd), cmd).toBe("allow");
    for (const cmd of [
      "mju-run record approve --pr 111",
      "mju-run record verify --pr 111 --event APPROVE",
      "mju-run record verify --pr",
    ]) expect(d(cmd), cmd).not.toBe("allow");
    expect(d("mju-run record verify --pr 111 --scope x --details-file .env")).toBe("deny");
    for (const cmd of [`gh api -X DELETE ${R}/issues/comments/1`, `gh api -X DELETE ${R}/pulls/comments/1`, `gh api -X POST ${R}/statuses/${"a".repeat(40)} -f state=success -f context=merge-guard`]) expect(d(cmd), cmd).toBe("deny");
  });
  it("opens a PR with one allowed command (mju-run pr-create); the body file is read-checked", () => {
    for (const cmd of [
      'mju-run pr-create --title "위임 체계" --body-file /tmp/pr-body.md',
      "node scripts/cloud/managed/mju-run.mjs pr-create --title x --body-file /tmp/pr-body.md --draft",
    ]) expect(d(cmd), cmd).toBe("allow");
    for (const cmd of ["mju-run pr-create --title x", "mju-run pr-create --title x --body-file /tmp/b.md --base main", "mju-run pr-create --title x --body-file"]) expect(d(cmd), cmd).not.toBe("allow");
    expect(d("mju-run pr-create --title x --body-file .env")).toBe("deny");
  });
  it("2026-12-17 HARDENING: the sandbox's run state and switches are policy (no writes)", () => {
    for (const cmd of ["touch /etc/mju/sandbox-off", "rm -f /run/mju/broker.sock", "cp x /opt/mju/mju-broker.mjs", "echo 1 > /run/mju/broker.pid"]) expect(d(cmd), cmd).toBe("deny");
  });
  it("lets mju-run doctor / audit / migration-new run without a prompt", () => {
    for (const cmd of [
      "node scripts/cloud/managed/mju-run.mjs doctor",
      "node scripts/cloud/managed/mju-run.mjs doctor --offline --json",
      "node scripts/cloud/managed/mju-run.mjs audit --since 7d --verify",
      "node scripts/cloud/managed/mju-run.mjs migration-new keyword_alert -F /tmp/m.sql",
    ]) expect(d(cmd), cmd).toBe("allow");
    for (const cmd of [
      "node scripts/cloud/managed/mju-run.mjs migration-new keyword_alert -F .env",
      "node scripts/cloud/managed/mju-run.mjs migration-new Bad -F /tmp/m.sql",
      "node scripts/cloud/managed/mju-run.mjs audit --since forever",
    ]) expect(d(cmd), cmd).not.toBe("allow");
  });
});

describe("audit log", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "mju-audit-"));
  it("is protected from shell and file-tool writes, but readable", () => {
    const p = join(tmpdir(), "mju-guard", "audit-2026-12-16.jsonl");
    for (const cmd of [`rm -f ${p}`, `echo x > ${p}`, `truncate -s 0 ${p}`, `cp /dev/null ${p}`, `mv ${p} /tmp/y`]) expect(d(cmd), cmd).toBe("deny");
    for (const cmd of [`tail -5 ${p}`, `grep ask ${p}`, `wc -l ${p}`]) expect(d(cmd), cmd).not.toBe("deny");
    expect(decideFileTool("Write", p, process.cwd()).decision).toBe("deny");
    expect(decideFileTool("Edit", p, process.cwd()).decision).toBe("deny");
  });
  it("redacts secrets and truncates long input", () => {
    const tok = ["ghp", "a".repeat(36)].join("_");
    expect(auditRedact(`gh api x -H "Authorization: token ${tok}"`)).not.toContain(tok);
    expect(auditRedact(`DATABASE_URL=${["postgres://u:p", "h/db"].join("@")} npm test`)).not.toMatch(/u:p@/);
    expect(auditRedact("x".repeat(1000)).length).toBeLessThan(420);
    // 형식을 모르는 토큰(독립 검증 N4)
    const opaque = "Zq8xK2mN7pR4tV9wY3bC6dF1";
    for (const s of [`vercel ls --token ${opaque}`, `vercel ls --token=${opaque}`, `curl -H "Authorization: Bearer ${opaque}" x`, `curl -H 'Authorization: token ${opaque}' x`]) expect(auditRedact(s), s).not.toContain(opaque);
  });
  it("records the decision and reason, and only the shape of the result (no output text)", () => {
    const pre = auditRecord({ hook_event_name: "PreToolUse", session_id: "s", tool_name: "Bash", tool_input: { command: "gh auth token" } },
      { hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "MJU-GUARD deny: 토큰" } });
    expect(pre).toMatchObject({ ev: "PreToolUse", decision: "deny", reason: "토큰", input: "gh auth token" });
    const none = auditRecord({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm -rf build" } }, null);
    expect(none.decision).toBe("none");
    const post = auditRecord({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: { stdout: "SECRET-OUTPUT", stderr: "", interrupted: false } }, null);
    expect(post.result).toEqual({ interrupted: false, stdoutLen: 13, stderrLen: 0 });
    expect(post.ok).toBe(true);
    expect(JSON.stringify(post)).not.toContain("SECRET-OUTPUT");
  });
  it("chains lines by hash so edits and deletions show up", () => {
    const a = dir();
    for (const c of ["ls", "npm test", "git status"]) writeAudit({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: c } }, null, a);
    const [f] = listAuditFiles(a);
    const lines = readFileSync(join(a, f), "utf8").split("\n").filter(Boolean);
    expect(lines).toHaveLength(3);
    expect(verifyAuditLines(lines)).toEqual([]);
    expect(verifyAuditLines([lines[0], lines[2]]).map((b) => b.why)).toEqual([expect.stringMatching(/앞 줄/)]);
    expect(verifyAuditLines([lines[0], lines[1].replace("npm test", "npm tset"), lines[2]]).map((b) => b.line)).toContain(2);
  });
  it("the hook writes one line per event and still prints the decision", () => {
    const a = dir();
    const out = execFileSync("node", ["scripts/cloud/managed/permission-guard.mjs"], { input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Bash", tool_input: { command: "gh auth token" } }), encoding: "utf8", env: { ...process.env, MJU_GUARD_AUDIT_DIR: a } });
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe("deny");
    const silent = execFileSync("node", ["scripts/cloud/managed/permission-guard.mjs"], { input: JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "s1", tool_name: "Bash", tool_input: { command: "rm -rf build" } }), encoding: "utf8", env: { ...process.env, MJU_GUARD_AUDIT_DIR: a } });
    expect(silent).toBe("");
    const recs = readFileSync(join(a, listAuditFiles(a)[0]), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(recs.map((r) => `${r.ev}:${r.decision ?? ""}`)).toEqual(["PreToolUse:deny", "PermissionRequest:"]);
  });
});

// PERMISSIONS.md 12장: 답이 없는 확인 창은 거부로 끝나고 스레드가 이어진다. 허용은 절대 내지 않는다.
describe("unanswered prompts are held (denied), never allowed", () => {
  const req = (tool: string, ev = "PermissionRequest") => ({ hook_event_name: ev, tool_name: tool, tool_input: { command: "git push -f origin claude/x" }, cwd: process.cwd() });
  it("waits only in the cloud install; the PC copy and the working copy do not", () => {
    expect(holdSeconds(["node", "g"], "/opt/mju")).toBe(HOLD_SECONDS);
    for (const dir of ["C:/Program Files/ClaudeCode/mju", process.cwd(), ""]) expect(holdSeconds(["node", "g"], dir), dir).toBe(0);
    expect(holdSeconds(["node", "g", "--hold-seconds", "2"], "")).toBe(2);
    expect(holdSeconds(["node", "g", "--hold-seconds", "999"], "")).toBe(HOLD_SECONDS);
  });
  it("only answers permission prompts, and only with deny", () => {
    for (const t of ["Bash", "Edit", "mcp__x__y"]) {
      const r = holdResponse(req(t), 600);
      expect(r?.hookSpecificOutput.decision.behavior, t).toBe("deny");
      expect(r?.hookSpecificOutput.decision.message).toMatch(/10분.*우회하지 않는다.*user_action/);
    }
    for (const t of ["AskUserQuestion", "ExitPlanMode"]) expect(holdResponse(req(t), 600), t).toBeNull();
    for (const ev of ["PreToolUse", "PostToolUse", "PermissionDenied", "SessionStart"]) expect(holdResponse(req("Bash", ev), 600), ev).toBeNull();
    expect(holdResponse(req("Bash"), 0)).toBeNull();
  });
  it("the hook records the prompt at once and the hold after the wait", () => {
    const a = mkdtempSync(join(tmpdir(), "mju-hold-"));
    const out = execFileSync("node", ["scripts/cloud/managed/permission-guard.mjs", "--hold-seconds", "1"], { input: JSON.stringify(req("Bash")), encoding: "utf8", env: { ...process.env, MJU_GUARD_AUDIT_DIR: a } });
    expect(JSON.parse(out).hookSpecificOutput.decision.behavior).toBe("deny");
    expect(readFileSync(join(a, listAuditFiles(a)[0]), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).ev)).toEqual(["PermissionRequest", "PermissionHold"]);
  });
  it("mju-run audit reads the system log even where it is not writable (session sandbox)", () => {
    const sys = mkdtempSync(join(tmpdir(), "mju-sys-"));
    vi.stubEnv("MJU_GUARD_AUDIT_DIR", "");
    try {
      if (process.platform !== "win32") expect(auditDir({ read: true, system: sys })).toBe(sys);
      expect(auditDir({ read: true, system: join(sys, "none") })).toBe(auditDir());
    } finally { vi.unstubAllEnvs(); }
  });
});

describe("policy drift (installed guard older than the working copy)", () => {
  const cwd = process.cwd();
  const ask = (r: { hookSpecificOutput?: { permissionDecision?: string } } | null) => r?.hookSpecificOutput?.permissionDecision ?? null;
  const g = (decision: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: `MJU-GUARD ${decision}: x` } });
  it("keeps the installed guard's own decisions", () => {
    for (const dec of ["allow", "deny", "ask"]) expect(ask(driftDecision({ tool_name: "Bash", tool_input: { command: "x" }, cwd }, g(dec), "scripts/cloud/managed/permission-guard.mjs"))).toBe(dec);
  });
  it("does not block reads and searches", () => {
    for (const t of [{ tool_name: "Read", tool_input: { file_path: "src/a.ts" } }, { tool_name: "Grep", tool_input: { pattern: "x" } }, { tool_name: "Glob", tool_input: { pattern: "**/*.ts" } }]) expect(ask(driftDecision({ ...t, cwd }, null, ".claude/settings.json"))).toBeNull();
  });
  it("lets ordinary edits through but asks for protected paths and undecided shell commands", () => {
    expect(ask(driftDecision({ tool_name: "Edit", tool_input: { file_path: "src/a.ts" }, cwd }, null, ".claude/settings.json"))).toBeNull();
    for (const fp of [".claude/settings.json", ".github/workflows/ci.yml", "prisma/migrations/x/migration.sql"]) expect(ask(driftDecision({ tool_name: "Write", tool_input: { file_path: fp }, cwd }, null, ".claude/settings.json")), fp).toBe("ask");
    const r = driftDecision({ tool_name: "Bash", tool_input: { command: "rm -rf build" }, cwd }, null, ".claude/settings.json");
    expect(ask(r)).toBe("ask");
    expect(r?.hookSpecificOutput?.permissionDecisionReason).toMatch(/mju-run doctor/);
  });
});

// 2026-12-16 YachtLab 비교(harness-start 재사용): 정책 불일치를 첫 확인 창이 아니라 세션 시작 때 알린다. 판정은 바꾸지 않는다.
describe("session start brief", () => {
  const cwd = process.cwd();
  it("says nothing when the installed policy matches, and names the cause and the one owner step when it does not", () => {
    const dir = mkdtempSync(join(tmpdir(), "mju-guard-trust-"));
    const trust = join(dir, "trusted.json");
    const req = { hook_event_name: "SessionStart", source: "startup", cwd };
    expect(sessionBrief(req, join(dir, "none.json"))).toBeNull();
    writeFileSync(trust, JSON.stringify({ commit: "97ccfd3d2197aaaa", files: { "AGENTS.md": "0".repeat(64) } }));
    const r = sessionBrief(req, trust);
    expect(r?.hookSpecificOutput?.hookEventName).toBe("SessionStart");
    expect(r?.hookSpecificOutput?.additionalContext).toMatch(/97ccfd3d2197.*AGENTS\.md/);
    expect(r?.hookSpecificOutput?.additionalContext).toMatch(/install-managed\.ps1 -Apply/);
    expect(JSON.stringify(r)).not.toMatch(/permissionDecision/);
  });
  it("the hook prints nothing at session start when there is no installed trust record (cloud)", () => {
    const out = execFileSync(process.execPath, ["scripts/cloud/managed/permission-guard.mjs"], { input: JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd }), encoding: "utf8" });
    expect(out.trim()).toBe("");
  });
});

// #96 후속(2026-12-16, 독립 재검증 비차단 1·3·기존 결함): 격리된 시험 저장소에서만 링크·삭제 대상을 만든다.
describe("temporary file cleanup and links (isolated repo)", () => {
  const setup = () => {
    const r = mkdtempSync(join(tmpdir(), "mju-guard-rm-"));
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: r, stdio: "ignore" });
    git("init", "-q", "-b", "claude/t");
    for (const d of ["src", "tmp/run-1", "tmp/links", ".claude", "prisma/migrations/20250101000000_init", "coverage", "docs"]) mkdirSync(join(r, d), { recursive: true });
    writeFileSync(join(r, "src/a.ts"), "export const a = 1;\n");
    writeFileSync(join(r, "docs/x.md"), "x\n");
    writeFileSync(join(r, "tmp/a.log"), "");
    writeFileSync(join(r, "tmp/kept.txt"), "tracked\n");
    writeFileSync(join(r, "tmp/run-1/out.json"), "{}");
    writeFileSync(join(r, "coverage/lcov.info"), "");
    writeFileSync(join(r, ".claude/settings.json"), "{}");
    writeFileSync(join(r, "untracked.txt"), "work in progress\n");
    git("add", "src/a.ts", "docs/x.md", "tmp/kept.txt", ".claude/settings.json");
    git("commit", "-q", "-m", "init");
    // 링크: 저장소 안 다른 폴더, 매달린 링크(대상이 보호 경로)
    symlinkSync("../src", join(r, "tmp/srclink"));
    symlinkSync("../../.claude/new.json", join(r, "tmp/links/c.log"));
    symlinkSync("../../.env.new", join(r, "tmp/links/e.log"));
    symlinkSync("../../prisma/migrations/20991231000000_x/migration.sql", join(r, "tmp/links/m.sql"));
    return r;
  };
  const run = (r: string, cmd: string) => {
    _setRootsForTest([r]);
    _setTempRootsForTest(["/nonexistent-mju-temp-root"]);
    try { return decide(cmd, { branch: "claude/t", cwd: r }).decision; } finally { _setRootsForTest(null); _setTempRootsForTest(null); }
  };
  it("lets rm clean untracked files in the repo's fixed temporary folders without a prompt", () => {
    const r = setup();
    for (const cmd of ["rm -f tmp/a.log", "rm -f tmp/*.log", "rm -rf tmp/run-1", "rm -rf tmp/run-*", "rm -rf coverage", "rm -f tmp/a.log tmp/run-1/out.json", "rm -rf tmp/srclink"]) expect(run(r, cmd), cmd).toBe("allow");
  });
  it("does not auto-allow rm of tracked files, ordinary folders, untracked work, or through a link with a trailing slash", () => {
    const r = setup();
    for (const cmd of [
      "rm -rf tmp", // 추적 파일 tmp/kept.txt가 있음
      "rm -f tmp/kept.txt",
      "rm -f src/a.ts",
      "rm -rf docs",
      "rm -f untracked.txt",
      "rm -rf tmp/srclink/", // 끝의 `/`: rm이 링크를 따라 src 내용을 지움
      "rm -rf tmp/srclink/*",
      "rm -f tmp/../src/a.ts",
      "rm -rf .claude",
      "rm -rf prisma/migrations/20250101000000_init",
    ]) expect(run(r, cmd), cmd).not.toBe("allow");
  });
  it("judges a write through a dangling link by the place the link points to", () => {
    const r = setup();
    for (const cmd of ["echo x > tmp/links/c.log", "echo x > tmp/links/e.log", "touch tmp/links/c.log", "echo x >> tmp/links/m.sql", "cp src/a.ts tmp/links/c.log"]) expect(run(r, cmd), cmd).not.toBe("allow");
    expect(run(r, "echo x > tmp/ok.txt")).toBe("allow");
  });
  it("asks when a wildcard reaches a folder that holds protected paths", () => {
    const r = setup();
    for (const cmd of ["rm -rf pris*", "rm -rf *"]) expect(run(r, cmd), cmd).toBe("ask");
  });
});
