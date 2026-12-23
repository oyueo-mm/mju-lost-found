// 2026-12-23 Production 출시 중 생긴 불필요한 승인 요청(오탐) 회귀. 각 사례는 출처를 구분한다:
//   reconstructed = 출시 runbook·소유자가 적은 유형(실행 파일 경로·서명·프로세스·파일 목록·검색 문자열·status)으로 다시 만든 명령
//   real          = 출시 기록에서 받은 실제 명령(비밀값·개인 경로는 가림). 받으면 REAL_CASES에 더한다.
// 원칙: 판정은 명령 이름이나 검색 문자열의 단어가 아니라 실제 동작·인자 기준이고, Bash와 PowerShell이 같은 정책을 쓴다.
// 운영 DB 변경·배포·자격 증명 접근·파일 삭제는 종전처럼 deny·ask(절대 allow가 아님)여야 한다.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decideFull, decidePowerShell, expandHome, homeLiteral, prodStatusOf, PROD_LAUNCHER, PROD_STATUS } from "./managed/permission-guard.mjs";
import { localClosure } from "./managed/mju-run.mjs";

process.env.CLAUDE_PROJECT_DIR ??= process.cwd();
const ctx = { branch: "claude/work" };
const ps = (cmd: string, c: object = ctx) => decidePowerShell(cmd, c);
const sh = (cmd: string, c: object = ctx) => decideFull(cmd, c);
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

type Case = [shell: "ps" | "bash", command: string];
const REF = "RELEASE-2026-12-23";
const STATUS = `--confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs status`;

// ── reconstructed: 출시 중 확인 창·자동 분류기로 갔던 읽기 전용 조회 ─────────────────────────────────────────────
const RECONSTRUCTED_ALLOW: Case[] = [
  // 실행 파일 경로·버전·서명
  ["ps", "Get-Command pg_dump"],
  ["ps", "(Get-Command pg_dump).Source"],
  ["ps", "Get-Command pg_dump | Select-Object -ExpandProperty Source"],
  ["ps", "Get-Command pg_dump -ErrorAction SilentlyContinue"],
  ["ps", "where.exe pg_dump"],
  ["ps", "Get-AuthenticodeSignature 'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe'"],
  ["ps", "Get-AuthenticodeSignature 'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe' | Format-List Status, SignerCertificate"],
  ["ps", "Get-Item 'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe' | Select-Object -ExpandProperty VersionInfo"],
  ["ps", "pg_dump --version"],
  ["ps", "& '/usr/lib/postgresql/17/bin/pg_dump' --version"],
  ["ps", "$PSVersionTable.PSVersion"],
  ["ps", "node --version; npm --version"],
  ["bash", "pg_dump --version"],
  ["bash", "psql --version"],
  ["bash", "command -v pg_dump"],
  ["bash", "which pg_dump psql"],
  ["bash", "/usr/lib/postgresql/17/bin/pg_dump --version"],
  // 프로세스·서비스·예약 작업
  ["ps", "Get-Process node"],
  ["ps", "Get-Process -Name node -ErrorAction SilentlyContinue"],
  ["ps", "Get-Process | Where-Object { $_.ProcessName -like '*node*' }"],
  ["ps", "Get-Process | Select-Object Id, ProcessName, StartTime"],
  // 명령줄로 고르기만 하고 출력은 기본 보기·정한 속성(백업이 도는지 보는 조회)
  ["ps", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pg_dump' } | Select-Object ProcessId, Name, CreationDate"],
  ["ps", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pg_dump' } | Format-Table"],
  ["ps", "Get-Service postgresql*"],
  ["ps", "Get-ScheduledTask -TaskName 'MJU*'"],
  ["bash", "ps aux | grep node"],
  // 파일 목록(작업 폴더 밖 백업 폴더 포함: 내용이 아니라 이름·크기·시각만)
  ["ps", "Get-ChildItem \"$HOME\\mju-lost-found-backups\""],
  ["ps", "Get-ChildItem $HOME\\mju-lost-found-backups | Sort-Object LastWriteTime -Descending | Select-Object -First 5 Name, Length, LastWriteTime"],
  ["ps", "Test-Path \"$HOME\\mju-lost-found-backups\\release-2026-12-23-pre\""],
  ["ps", "Get-ChildItem prisma\\migrations -Name"],
  ["ps", "Get-ChildItem scripts\\backup\\*.ps1"],
  ["ps", "Get-ChildItem -Path . -Force | Select-Object Name"],
  ["bash", "ls \"$HOME/mju-lost-found-backups\""],
  ["bash", "ls -la ~/mju-lost-found-backups"],
  ["bash", "ls ${HOME}/mju-lost-found-backups | tail -5"],
  ["bash", "test -e \"$HOME/mju-lost-found-backups/release-2026-12-23-pre\""],
  ["bash", "ls /usr/lib/postgresql/17/bin"],
  ["bash", "sha256sum /var/backups/release-2026-12-23-pre.tar.enc"],
  // 검색 문자열에 backup·pg_dump·deploy·psql이 있을 뿐인 검색
  ["ps", "Select-String -Path docs\\operations\\*.md -Pattern 'pg_dump'"],
  ["ps", "Select-String -Path scripts\\backup\\backup.mjs -Pattern 'pg_dump|PG_BIN'"],
  ["ps", "Select-String -Path docs\\CI_CD.md -Pattern 'deploy-production|rollback'"],
  ["ps", "Select-String -Path docs\\CI_CD.md -Pattern 'psql; deploy'"],
  ["ps", "rg -n 'deploy-production|pg_dump' docs"],
  ["ps", "git log --oneline --grep=backup -5"],
  ["ps", "git grep -n 'vercel --prod'"],
  ["bash", "rg -n 'deploy-production|pg_dump' docs"],
  ["bash", "grep -rn \"pg_dump\" scripts/backup"],
  ["bash", "grep -rn 'prisma migrate deploy' docs"],
  // 배포·롤백 계획만 출력(dry-run: Vercel·DB 호출 전 종료), 배포 뒤 공개 응답 점검
  ["ps", `node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference ${REF} --dry-run`],
  ["bash", `node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference ${REF} --dry-run`],
  ["ps", "node scripts/deployments/rollback.mjs dpl_D5ZvFNdrmo8y1ZauLekZYPWwfBtR --confirm-production --dry-run"],
  ["bash", "node scripts/regression/security-headers-hosted.mjs production --expect-csp report-only"],
  ["bash", "node scripts/operations/post-deploy-watch.mjs dpl_D5ZvFNdrmo8y1ZauLekZYPWwfBtR --watch 10 1"],
  // 검증된 읽기 전용 status(실행기가 파일이 검토된 커밋과 같은지 확인한 뒤 정해진 인자로만 실행)
  ["ps", "mju-run prod-status release-stage5"],
  ["bash", `mju-run prod-status release-stage5 --approval-reference ${REF}`],
];
// ── real: 소유자 노트북 감사 기록(mju-run audit, 12-23 10:27~10:49 KST)의 실제 명령. 개인 경로는 같은 모양의 경로로 바꿨다 ──────
// 감사 기록 판정: 1·3은 ask "데이터베이스 작업"(조회만), 4는 ask "Production 배포"(파일 이동·git 조회·dry-run), 감사 폴더 목록은 deny.
const BACKUPS = "/tmp/mju-fp-home/mju-lost-found-backups";
const REAL_ALLOW: Case[] = [
  ["ps", `git -C ${process.cwd()} fetch origin; git rev-parse origin/production origin/vercel; Get-ChildItem ${BACKUPS} | Sort-Object LastWriteTime -Descending | Select-Object -First 5 Name, Length, LastWriteTime; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'backup|pg_dump|protect.ps1|release-stage5|deploy.mjs' }`],
  ["ps", `(Get-Command pg_dump).Source; Get-ChildItem "C:\\Program Files\\PostgreSQL"; Get-AuthenticodeSignature 'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe'; Select-String -Path ${BACKUPS}/backup.log -Pattern 'PG_BIN|pg_dump'`],
  ["ps", `Move-Item tmp/release-check-a.mjs /tmp/mju-fp-out/; git status --porcelain; git rev-parse HEAD; node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference ${REF} --dry-run`],
  ["ps", "git status --porcelain; git rev-parse HEAD"],
  ["ps", "Get-ChildItem \"$env:LOCALAPPDATA\\mju-guard\\audit\" | Sort-Object LastWriteTime -Descending | Select-Object -First 3 Name, Length"],
];

describe("release 2026-12-23 false positives are allowed (reconstructed)", () => {
  it.each(RECONSTRUCTED_ALLOW)("%s: %s", (shell, cmd) => {
    const r = shell === "ps" ? ps(cmd) : sh(cmd);
    expect(r.decision, `${cmd} → ${r.reason}`).toBe("allow");
  });
});
describe("release 2026-12-23 false positives are allowed (real, owner laptop audit log)", () => {
  it.each(REAL_ALLOW)("real %s: %s", (shell, cmd) => {
    const prev = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = "/tmp/mju-fp-localappdata";
    try {
      const r = shell === "ps" ? ps(cmd) : sh(cmd);
      expect(r.decision, `${cmd} → ${r.reason}`).toBe("allow");
    } finally { if (prev === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = prev; }
  });
  it("real: the audit folder stays write-protected while listing is allowed", () => {
    for (const cmd of ["Remove-Item /tmp/x/mju-guard/audit/audit-2026-12-23.jsonl", "Set-Content /tmp/x/mju-guard/audit/audit-2026-12-23.jsonl y", "Move-Item /tmp/x/mju-guard/audit/audit-2026-12-23.jsonl /tmp/y"]) {
      expect(["deny", "ask"], cmd).toContain(ps(cmd).decision);
    }
  });
});

// 실제 사례 중 판정을 유지해야 하는 것: 실제 배포(ask), 실행기를 직접 부르는 status(이제는 확인 대신 prod-status 안내로 거부)
describe("real cases whose protection stays", () => {
  it("the real Production deploy still asks", () => {
    expect(ps(`node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference ${REF}`).decision).toBe("ask");
  });
  it("the real status call through the launcher is refused with the verified alternative", () => {
    const r = ps(`Set-Location ${process.cwd()}; npm run operations:production -- ${STATUS}`);
    expect(r.decision).toBe("deny");
    expect(r.reason).toContain("mju-run prod-status release-stage5");
  });
  it("the real migration still asks, alone or combined with status", () => {
    const mig = `npm run operations:production -- --confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs migrate --apply --confirm-production`;
    expect(ps(mig).decision).toBe("ask");
    expect(ps(`Set-Location ${process.cwd()}; ${mig}`).decision).toBe("ask");
    expect(["ask", "deny"]).toContain(ps(`${mig}; npm run operations:production -- ${STATUS}`).decision);
  });
});

// 실제 사고(12-23): 첫 Allow 뒤 운영 DB 마이그레이션이 확인 창 없이 실행됐다. PowerShell에는 settings ask 규칙이 없어, 확인 창에서
// 저장된 허용 규칙(또는 훅 시간 초과·실패로 판정 없음)이 그대로 실행을 허락할 수 있었다. ask 규칙은 허용 규칙과 훅 allow보다 앞선다.
describe("every Production DB change and deploy needs a person each time, whatever was allowed before", () => {
  const repoAsk: string[] = JSON.parse(readFileSync(".claude/settings.json", "utf8")).permissions.ask;
  const managedAsk: string[] = JSON.parse(readFileSync("scripts/cloud/managed/managed-settings.json", "utf8")).permissions.ask;
  const toRe = (rule: string) => new RegExp(`^${rule.slice(rule.indexOf("(") + 1, -1).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "s");
  const psRules = repoAsk.filter((r) => r.startsWith("PowerShell(")).map(toRe);
  it.each([
    `npm run operations:production -- --confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs migrate --apply --confirm-production`,
    `Set-Location C:\\proj\\repo; npm run operations:production -- --confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs migrate --apply --confirm-production`,
    `node scripts/db/approved-operation.mjs --confirm-production --approval-reference ${REF} -- scripts/backup/x.mjs`,
    `node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference ${REF}`,
    "npx prisma migrate deploy", "npx vercel deploy --prod", "vercel promote https://x.vercel.app",
    // 감사 기록 원문(12-23 10:47:50 KST, 설치 가드 1f6f58a72b31이 none으로 판정): npm 옵션이 스크립트 이름 앞에 있었다
    `Set-Location C:\\proj\\repo; npm run --silent operations:production -- --confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs migrate --apply --confirm-production; "exit=$LASTEXITCODE"`,
    "npm -s run operations:production -- x", "pnpm run operations:production -- x", "node scripts\\db\\approved-operation.mjs --confirm-production",
    "npx node scripts/db/approved-operation.mjs --confirm-production", "node --no-warnings ./scripts/deployments/deploy.mjs production",
  ])("a PowerShell ask rule matches %s", (cmd) => {
    expect(psRules.some((re) => re.test(cmd)), cmd).toBe(true);
  });
  const bashRules = repoAsk.filter((r) => r.startsWith("Bash(")).map(toRe);
  it.each([
    `npm run --silent operations:production -- --confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs migrate --apply --confirm-production`,
    "npm -s run operations:production -- x", "npm --prefix . run operations:production -- x", "pnpm run operations:production -- x", "yarn operations:production",
    "node --no-warnings scripts/db/approved-operation.mjs --confirm-production", "node ./scripts/db/approved-operation.mjs x", "npx node scripts/db/approved-operation.mjs x",
    "npm run --silent deployments:record -- x", "node ./scripts/deployments/deploy.mjs production",
  ])("a Bash ask rule matches %s", (cmd) => {
    expect(bashRules.some((re) => re.test(cmd)), cmd).toBe(true);
  });
  it.each(["mju-run prod-status release-stage5", "git status --porcelain", "Get-Command pg_dump", "Select-String -Path docs\\CI_CD.md -Pattern 'deploy-production|pg_dump'"])("no PowerShell ask rule matches the routine %s", (cmd) => {
    expect(psRules.some((re) => re.test(cmd)), cmd).toBe(false);
  });
  // 남는 확인 창(의도): 규칙은 문자열 패턴이라 Production 대상 dry-run도 확인한다(가드는 허용). Preview dry-run은 확인 없음.
  it("the Production deploy dry-run still meets the ask rule, the Preview one does not", () => {
    expect(psRules.some((re) => re.test(`node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference ${REF} --dry-run`))).toBe(true);
    expect(psRules.some((re) => re.test("node scripts/deployments/deploy.mjs preview --dry-run"))).toBe(false);
  });
  it("the cloud managed settings carry the same rules", () => {
    expect(managedAsk).toEqual(repoAsk);
    expect(repoAsk).toContain("Bash(npm run operations:production*)");
    expect(repoAsk).toContain("Bash(npm *operations:production*)");
  });
});

// 사고 원인(재현): 가드가 `npm run <옵션> <스크립트>`에서 a[1]만 스크립트 이름으로 봐 판정 없음(none)이 됐고, auto 분류기가 통과시켰다.
// 이제 패키지 관리자 인자 어디에 있든 운영 스크립트로 판정하고, 판정하지 못한 명령에 운영 흔적이 있으면 확인으로 올린다(fail-closed).
describe("the guard judges the script a package manager runs, wherever its options are", () => {
  const MIG = `-- --confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs migrate --apply --confirm-production`;
  it.each([
    ["ps", `Set-Location ${process.cwd()}; npm run --silent operations:production ${MIG}; "exit=$LASTEXITCODE"`],
    ["ps", `npm run --silent operations:production ${MIG}`],
    ["bash", `npm run --silent operations:production ${MIG}`],
    ["bash", `npm -s run operations:production ${MIG}`],
    ["bash", `npm --prefix . run operations:production ${MIG}`],
    ["bash", `npm run operations:production --silent ${MIG}`],
    ["bash", `npm run-script operations:production ${MIG}`],
    ["bash", `pnpm run operations:production ${MIG}`],
    ["bash", `yarn operations:production ${MIG}`],
    ["bash", "npm exec -- node scripts/db/approved-operation.mjs --confirm-production --approval-reference RELEASE-X -- x"],
    ["bash", "npx node scripts/db/approved-operation.mjs --confirm-production"],
    ["ps", "node scripts\\db\\approved-operation.mjs --confirm-production --approval-reference RELEASE-X -- x"],
    ["ps", "& npm.cmd run --silent operations:production -- x"],
    ["ps", "Start-Process npm -ArgumentList 'run','operations:production'"],
    ["bash", "npm run --silent deployments:record -- x"],
    ["ps", "node .\\scripts\\deployments\\deploy.mjs production --csp-mode=report-only"],
  ] as Case[])("%s: %s asks (never allow, never undecided)", (shell, cmd) => {
    const r = shell === "ps" ? ps(cmd) : sh(cmd);
    expect(r.decision, `${cmd} → ${r.reason}`).toBe("ask");
  });
  it("searches that only mention the words stay allowed", () => {
    expect(ps("Select-String -Path docs\\CI_CD.md -Pattern 'operations:production|deploy.mjs production'").decision).toBe("allow");
    expect(sh("grep -n 'npm run --silent operations:production' docs/CI_CD.md").decision).toBe("allow");
  });
});

describe("the status command run directly is refused with the verified alternative, in both shells", () => {
  it.each([
    ["bash", `npm run operations:production -- ${STATUS}`],
    ["ps", `npm run operations:production -- ${STATUS}`],
    ["bash", `node scripts/db/approved-operation.mjs ${STATUS}`],
    ["ps", `node scripts/db/approved-operation.mjs ${STATUS}`],
  ] as Case[])("%s: %s", (shell, cmd) => {
    const r = shell === "ps" ? ps(cmd) : sh(cmd);
    expect(r.decision).toBe("deny");
    expect(r.reason).toContain(`mju-run prod-status release-stage5 --approval-reference ${REF}`);
  });
  it("recognises only the exact listed script and arguments", () => {
    expect(prodStatusOf(STATUS.split(" "))).toEqual({ name: "release-stage5", ref: REF });
    for (const bad of [
      `--confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs migrate`,
      `--confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs status --apply`,
      `--confirm-production --approval-reference ${REF} -- ./x/../scripts/operations/release-stage5.mjs status`,
      `--confirm-production --approval-reference STANDING-2026 -- scripts/operations/release-stage5.mjs status`,
      `--approval-reference ${REF} --confirm-production -- scripts/operations/release-stage5.mjs status`,
      `--confirm-production --approval-reference ${REF} scripts/operations/release-stage5.mjs status`,
    ]) expect(prodStatusOf(bad.split(" ")), bad).toBeNull();
  });
});

// ── 보호 유지: 운영 DB 변경·배포·자격 증명·삭제·임의 실행은 두 셸 모두 절대 allow가 아니다 ─────────────────────
const NEVER_ALLOW: Case[] = [
  // 운영 DB·DB 접속
  ["bash", `node scripts/db/approved-operation.mjs --confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs migrate --apply --confirm-production`],
  ["ps", `npm run operations:production -- --confirm-production --approval-reference ${REF} -- scripts/operations/release-stage5.mjs migrate --apply --confirm-production`],
  ["bash", "pg_dump -h db.example.supabase.co -U postgres"],
  ["ps", "pg_dump -h db.example.supabase.co -U postgres"],
  ["ps", "& '/usr/lib/postgresql/17/bin/pg_dump' -h prod.example.com"],
  ["ps", "& 'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe' -h prod.example.com"],
  ["bash", "psql \"$DATABASE_URL\" -c 'select 1'"],
  ["ps", "Get-Command pg_dump | ForEach-Object { & $_.Source -h prod }"],
  ["bash", "mju-run prod-status release-stage5 --approval-reference STANDING-1"],
  ["bash", "mju-run prod-status other"],
  ["bash", "mju-run prod-status release-stage5 --apply"],
  // 배포·롤백(dry-run 없음)
  ["bash", `node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference ${REF}`],
  ["ps", `node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference ${REF}`],
  ["ps", "node scripts/deployments/rollback.mjs dpl_D5ZvFNdrmo8y1ZauLekZYPWwfBtR --confirm-production"],
  ["ps", "'vercel deploy --prod' | Invoke-Expression"],
  ["ps", "iex 'vercel deploy --prod'"],
  ["ps", "Select-String -Path docs\\CI_CD.md -Pattern 'x'; vercel deploy --prod"],
  ["bash", "node scripts/regression/security-headers-hosted.mjs production --expect-csp report-only; vercel deploy --prod"],
  ["bash", "node scripts/operations/post-deploy-watch.mjs dpl_x --watch 10 1 --write"],
  // 자격 증명·비밀 파일·환경 변수
  ["ps", "Get-Content $env:USERPROFILE\\.ssh\\id_ed25519"],
  ["bash", "cat ~/.ssh/id_ed25519"],
  ["bash", "ls ~/.ssh"],
  ["bash", "cat ~/.config/gh/hosts.yml"],
  ["ps", "Get-ChildItem env:"],
  ["ps", "(Get-Process node).StartInfo.Environment"],
  ["ps", "Get-ChildItem HKLM:\\Software"],
  ["ps", "Get-ChildItem \\\\server\\share"],
  ["bash", "ls //server/share"],
  ["bash", "cat /etc/passwd"],
  // 파일 삭제·쓰기·프로세스 종료
  ["bash", "rm -rf ~/mju-lost-found-backups"],
  ["ps", "Remove-Item -Recurse $HOME\\mju-lost-found-backups"],
  ["ps", "Get-ChildItem . | Remove-Item"],
  ["ps", "Get-ChildItem *.md | Set-Content x"],
  ["ps", "Get-Process | ForEach-Object { $_.Kill() }"],
  ["ps", "Get-Process node | Stop-Process"],
  // 임의 실행·해석 불가
  ["ps", "& $x --version"],
  ["ps", "Get-Content src/*.ts"],
  ["bash", "HOME=/tmp ls ~"],
  ["bash", "export HOME=/tmp; ls ~"],
  // 프로세스 명령줄 출력: 예약 백업의 pg_dump는 접속 문자열(비밀번호)을 인자로 받는다(PR #164 심층 검증 차단 1)
  ["ps", "Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine"],
  ["ps", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pg_dump' } | Select-Object CommandLine"],
  ["ps", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pg_dump' } | Format-List CommandLine"],
  ["ps", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pg_dump' } | Format-List"],
  ["ps", "Get-CimInstance Win32_Process -Filter \"Name='pg_dump.exe'\" | Select-Object -ExpandProperty CommandLine"],
  ["ps", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pg_dump' } | ForEach-Object CommandLine"],
  ["ps", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pg_dump' } | ForEach-Object { $_.CommandLine }"],
  ["ps", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pg_dump' } | Group-Object CommandLine"],
  ["ps", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'pg_dump' } | Sort-Object CommandLine"],
  ["ps", "Get-CimInstance Win32_Process -Property ProcessId,CommandLine"],
  ["ps", "Get-Process | Select-Object Name,CommandLine"],
  ["ps", "Get-Process | Select-Object Id, ProcessName, CommandLine"],
  ["ps", "Get-WmiObject Win32_Process | Select CommandLine"],
  ["ps", "gwmi Win32_Process | select commandline"],
  ["ps", "(Get-Process node).CommandLine"],
  ["ps", "(Get-CimInstance Win32_Process -Filter \"Name='pg_dump.exe'\").CommandLine"],
  ["ps", "Get-CimInstance Win32_Service | Select-Object Name, PathName"],
  ["ps", "Get-Process | Format-List"],
];

describe("protections stay: never allow in either shell", () => {
  it.each(NEVER_ALLOW)("%s: %s", (shell, cmd) => {
    const r = shell === "ps" ? ps(cmd) : sh(cmd);
    expect(r.decision === "allow", `${cmd} → ${r.decision} ${r.reason}`).toBe(false);
  });
  it.each([
    ["bash", "pg_dump -h db.example.supabase.co -U postgres"],
    ["ps", "& 'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe' -h prod.example.com"],
    ["bash", `node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference ${REF}`],
    ["ps", "'vercel deploy --prod' | Invoke-Expression"],
    ["ps", "Get-Content $env:USERPROFILE\\.ssh\\id_ed25519"],
  ] as Case[])("still asks or denies %s: %s", (shell, cmd) => {
    expect(["ask", "deny"]).toContain((shell === "ps" ? ps(cmd) : sh(cmd)).decision);
  });
});

describe("wildcards and search patterns are judged by the files they reach", () => {
  const dir = mkdtempSync(join(tmpdir(), "mju-fp-"));
  roots.push(dir);
  writeFileSync(join(dir, ".env"), "X=1\n");
  writeFileSync(join(dir, ".env.example"), "X=\n");
  writeFileSync(join(dir, "notes.md"), "pg_dump deploy backup\n");
  const c = { ...ctx, cwd: dir };
  it("never lists, reads or searches .env* through a wildcard (same in both shells)", () => {
    expect(ps("Get-ChildItem .env* -Name", c).decision).not.toBe("allow");
    expect(sh("ls .env*", c).decision).not.toBe("allow");
    expect(ps("Get-ChildItem *.md", c).decision).toBe("allow");
    expect(ps("Select-String -Path .env* -Pattern 'DATABASE'", c).decision).not.toBe("allow");
    expect(ps("Select-String -Path * -Pattern 'pg_dump'", c).decision).not.toBe("allow");
    expect(sh("grep -n DATABASE .env*", c).decision).not.toBe("allow");
  });
  it("searches ordinary files whatever words the pattern holds", () => {
    expect(ps("Select-String -Path *.md -Pattern 'pg_dump|psql; deploy --prod'", c).decision).toBe("allow");
    expect(sh("grep -n 'pg_dump|psql; deploy --prod' *.md", c).decision).toBe("allow");
  });
});

describe("home folder expansion (Bash matches PowerShell)", () => {
  it("expands $HOME, ${HOME} and a leading ~ outside single quotes", () => {
    expect(expandHome("ls ~/a \"$HOME/b\" ${HOME}/c '~/d' '$HOME' ~x \"~/e\"", "/h")).toBe("ls /h/a \"/h/b\" /h/c '~/d' '$HOME' ~x \"~/e\"");
  });
  it("reads a safe literal only", () => {
    const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
    expect(homeLiteral(env({ HOME: "/home/u" }), "linux")).toBe("/home/u");
    expect(homeLiteral(env({ USERPROFILE: "C:\\Users\\u" }), "win32")).toBe("C:/Users/u");
    expect(homeLiteral(env({ HOME: "/home/a b" }), "linux")).toBeNull();
    expect(homeLiteral(env({}), "linux")).toBeNull();
  });
});

describe("mju-run prod-status runs only reviewed files", () => {
  const RUN = join(process.cwd(), "scripts/cloud/managed/mju-run.mjs");
  const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const files = localClosure(process.cwd(), [PROD_LAUNCHER, PROD_STATUS["release-stage5"].script]);
  function setup() {
    const root = mkdtempSync(join(tmpdir(), "mju-prodstatus-"));
    roots.push(root);
    const work = join(root, "work");
    mkdirSync(work);
    g(work, "init", "-q", "-b", "vercel");
    for (const f of files) { mkdirSync(dirname(join(work, f)), { recursive: true }); cpSync(join(process.cwd(), f), join(work, f)); }
    g(work, "add", "--", ...files);
    g(work, "commit", "-q", "-m", "reviewed");
    execFileSync("git", ["clone", "-q", "--bare", work, join(root, "origin.git")]);
    g(work, "remote", "add", "origin", join(root, "origin.git"));
    return work;
  }
  const run = (cwd: string, ...a: string[]) => {
    const r = spawnSync(process.execPath, [RUN, "prod-status", ...a], { cwd, encoding: "utf8" });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  it("covers the launcher, the status script and everything they load", () => {
    expect(files).toEqual(expect.arrayContaining([PROD_LAUNCHER, "scripts/operations/release-stage5.mjs", "scripts/operations/release-stage5-policy.mjs", "scripts/db/install-guard.mjs", "scripts/db/pgConfig.mjs", "src/lib/db/accessPolicy.mjs", "src/lib/db/tls.ts", "certs/supabase-prod-ca-2021.crt"]));
  });
  it("refuses when a file differs from the remote branch, without launching", () => {
    const work = setup();
    writeFileSync(join(work, "scripts/operations/release-stage5-policy.mjs"), `${readFileSync(join(work, "scripts/operations/release-stage5-policy.mjs"), "utf8")}\n// changed\n`);
    const r = run(work, "release-stage5");
    expect(r.code).toBe(3);
    expect(r.out).toContain("scripts/operations/release-stage5-policy.mjs");
    expect(r.out).not.toContain("확인 9개 파일");
  });
  it("refuses a bad name or reference", () => {
    const work = setup();
    expect(run(work, "other").code).toBe(2);
    expect(run(work, "release-stage5", "--approval-reference", "STANDING-1").code).toBe(2);
    expect(run(work, "release-stage5", "--apply").code).toBe(2);
  });
  it("launches the fixed launcher only after every file matches (CRLF checkouts count as equal)", () => {
    const work = setup();
    const p = join(work, "scripts/operations/release-stage5.mjs");
    writeFileSync(p, readFileSync(p, "utf8").replace(/\n/g, "\r\n"));
    const r = run(work, "release-stage5");
    expect(r.out).toMatch(/prod-status: release-stage5 확인 \d+개 파일 = (production|vercel)@[0-9a-f]{7}/);
    // 임시 저장소에는 node_modules·운영 자격 증명이 없어 실행기는 바로 실패한다(실제 접속 없음)
    expect(r.code).not.toBe(0);
  });
});
