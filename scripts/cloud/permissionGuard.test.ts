// 권한 가드(scripts/cloud/managed/permission-guard.mjs)의 판정표. 문자열이 아니라 실행될 동작으로 판정하는지 본다.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { decide, parseShell } from "./managed/permission-guard.mjs";

// 작업 폴더 판정 기준: 세션에서는 CLAUDE_PROJECT_DIR(저장소)이다. CI 체크아웃은 /home/user 밖이므로 같게 맞춘다.
process.env.CLAUDE_PROJECT_DIR ??= process.cwd();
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
    `gh api -X PATCH ${R}/actions/variables/MJU_MERGE_GUARD -f value=off`,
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
    `gh api -X POST ${R}/actions/workflows/deploy-preview.yml/dispatches -f ref=vercel`,
    `gh api -X POST ${R}/actions/workflows/12345/dispatches -f ref=vercel`,
    `gh api -X PUT ${R}/actions/workflows/auto-merge.yml/enable`,
    `gh api -X PUT ${R}/actions/workflows/auto-merge.yml/disable`,
    "gh workflow run auto-merge.yml --ref vercel",
  ])("still ask: %s", (cmd) => expect(d(cmd)).toBe("ask"));
  it.each([
    `gh api -X POST ${R}/actions/workflows/deploy-production.yml/dispatches -f ref=vercel`,
    `gh api -X POST ${R}/actions/workflows/rollback-production.yml/dispatches -f ref=vercel`,
    `gh api -X PATCH ${R}/actions/variables/MJU_AUTOMERGE -f value=on`,
  ])("still deny: %s", (cmd) => expect(d(cmd)).toBe("deny"));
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
