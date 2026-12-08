// 권한 가드(scripts/cloud/managed/permission-guard.mjs)의 판정표. 문자열이 아니라 실행될 동작으로 판정하는지 본다.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { decide, parseShell } from "./managed/permission-guard.mjs";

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

describe("permission guard: allow (safe, decided by behaviour)", () => {
  it.each([
    `gh api ${R}/pulls/10`,
    `gh api ${R}/environments`,
    `gh api ${R}/rulesets`,
    `gh api -X GET ${R}/pulls -f state=open -f per_page=100`,
    `gh api ${R}/actions/runs/1/pending_deployments`,
    `gh api ${R}/pulls/10/reviews`,
    `gh api ${R}/pulls?state=open | jq '.[].number'`,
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
    "git push --dry-run origin vercel",
    "vercel ls",
    "npx vercel inspect dpl_x --logs",
    "vercel logs mju-find.vercel.app",
    "vercel env ls preview",
    "node scripts/deployments/rollback.mjs dpl_x --confirm-production --dry-run",
    "node .github/tools/setup/delivery-setup.mjs",
    "npx prisma generate --config prisma7.config.ts",
  ])("%s", (cmd) => expect(d(cmd)).toBe("allow"));
});

describe("permission guard: no decision (rules and mode decide)", () => {
  it.each([
    // 위험 단어가 들어 있어도 읽기·검색은 가드가 막지 않는다(규칙이 허용)
    "cat .github/workflows/deploy-production.yml",
    "grep -rn 'deploy-production\\|/environments\\|pending_deployments\\|secret' docs",
    "ls scripts/deployments",
    "git log --oneline -5",
    "npm test",
    // 가드 허용과 다른 명령을 묶으면 allow를 내지 않는다
    `gh api ${R}/pulls && rm -rf build`,
    `gh api ${R}/pulls > /tmp/out.json`,
    `gh api ${R}/pulls/$N`,
    "git push origin feature/x",
    "git push", // 대상이 upstream 설정에 달림
    "git push -u origin", // 위와 같음
    "vercel deploy",
    `gh api -X POST ${R}/pulls -f base=main -f head=claude/x -f title=t`,
    `gh api -X DELETE ${R}/issues/3/labels/hold`,
  ])("%s", (cmd) => expect(d(cmd)).toBeNull());
});

describe("shell parsing", () => {
  it("splits compound commands, ignores heredoc bodies, records substitutions", () => {
    const p = parseShell("a 1 && b '2 3' | c; d \"$(e f)\"\ncat <<'EOF'\ngh secret set X\nEOF\ng");
    expect(p.segments.map((s: { words: string[] }) => s.words[0])).toEqual(["a", "b", "c", "d", "cat", "g"]);
    expect(p.substs).toEqual(["e f"]);
  });
  it("heredoc body is data, not a command", () => expect(d("cat > /tmp/x <<'EOF'\ngh secret set X --body y\nEOF")).toBeNull());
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
    expect(run({ tool_name: "Bash", tool_input: { command: "ls" } })).toBe("");
    expect(execFileSync("node", ["scripts/cloud/managed/permission-guard.mjs"], { input: "not json", encoding: "utf8" })).toBe("");
  });
});
