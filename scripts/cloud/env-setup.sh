#!/usr/bin/env bash
# MJU Find 클라우드 환경 Setup script (자동 생성: node scripts/cloud/build-env-setup.mjs, 수정 금지).
# claude.ai/code > 환경 > Setup script 에 이 파일 전체를 붙여 넣는다. root로 세션 전에 실행된다.
# 하는 일: (1) Node 24 확인·설치 (2) 고정된 관리 설정 /etc/claude-code/managed-settings.json 설치
#          (3) 고정 초기화 스크립트 /opt/mju/session-init.sh (4) 고정 권한 가드 /opt/mju/permission-guard.mjs 설치.
# 하지 않는 일: 작업 공간 신뢰 우회, 저장소의 .claude/settings.json 복사·실행, 비밀값 접근.
# managed-settings sha256(12)=d0e022e8e35c session-init sha256(12)=1d2fb4ea4082 permission-guard sha256(12)=61fcae4f49b3
set -uo pipefail

# Claude Code Web environment setup script for MJU Find.
#
# Paste this file's contents into claude.ai/code > environment > "Setup script"
# (docs/CLOUD_DEVELOPMENT.md). It runs as root on Ubuntu 24.04 before the
# session starts and its result is cached (~7 days), so it only installs the
# toolchain: Node 24 (the cloud image ships 20/21/22; Vercel runs 24.x).
# Project dependencies are installed by the SessionStart hook
# (scripts/cloud/session-start.sh), which can see the repository.
#
# Needs network access to nodejs.org (on the default "Limited" allowlist).
# Must exit 0; keep it well under the ~5 minute cache limit.
set -uo pipefail

NODE_VERSION=24.19.0
DEST=/opt/node24

# The Claude Code Web image already ships a Node 24 under /opt/node24 (v24.22.3 on 2026-12-08); keep any 24.x.
if [ -x "$DEST/bin/node" ] && "$DEST/bin/node" -v | grep -q '^v24\.'; then
  echo "node $("$DEST/bin/node" -v) already installed"
else
  arch=$(uname -m)
  case "$arch" in x86_64) a=x64 ;; aarch64) a=arm64 ;; *) echo "unsupported arch $arch"; exit 0 ;; esac
  file="node-v$NODE_VERSION-linux-$a.tar.xz"
  tmp=$(mktemp -d)
  if curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$file" -o "$tmp/$file" &&
     curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" &&
     (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -); then
    rm -rf "$DEST" && mkdir -p "$DEST" && tar -xJf "$tmp/$file" -C "$DEST" --strip-components=1
    echo "installed node $("$DEST/bin/node" -v)"
  else
    echo "WARNING: Node $NODE_VERSION download or checksum failed; sessions fall back to the image's Node 22"
  fi
  rm -rf "$tmp"
fi

# Put Node 24 first for every shell (login and non-login).
if [ -x "$DEST/bin/node" ]; then
  for b in node npm npx corepack; do ln -sf "$DEST/bin/$b" "/usr/local/bin/$b"; done
  echo "export PATH=$DEST/bin:\$PATH" > /etc/profile.d/node24.sh
fi

install -d -m 755 /etc/claude-code /opt/mju
cat > /etc/claude-code/managed-settings.json <<'MJU_EOF'
{
  "permissions": {
    "additionalDirectories": ["/home/user", "/tmp", "/mnt/project-files"],
    "allow": [
      "Bash(ls *)", "Bash(cat *)", "Bash(head *)", "Bash(tail *)", "Bash(wc *)", "Bash(grep *)", "Bash(rg *)", "Bash(find *)",
      "Bash(sed -n *)", "Bash(diff *)", "Bash(sort *)", "Bash(uniq *)", "Bash(cut *)", "Bash(tr *)", "Bash(nl *)", "Bash(column *)",
      "Bash(comm *)", "Bash(cmp *)", "Bash(jq *)", "Bash(which *)", "Bash(stat *)", "Bash(du *)", "Bash(df *)", "Bash(file *)",
      "Bash(tree *)", "Bash(realpath *)", "Bash(readlink *)", "Bash(basename *)", "Bash(dirname *)", "Bash(sha256sum *)",
      "Bash(sha1sum *)", "Bash(md5sum *)", "Bash(date)", "Bash(date *)", "Bash(echo *)", "Bash(printf *)", "Bash(pwd)", "Bash(true)",
      "Bash(test *)", "Bash(uname *)", "Bash(whoami)", "Bash(id)", "Bash(ps *)", "Bash(free *)", "Bash(uptime)",
      "Bash(mkdir *)", "Bash(touch *)", "Bash(cp *)", "Bash(mv *)", "Bash(chmod +x *)",
      "Bash(node -v)", "Bash(node --version)", "Bash(npm -v)", "Bash(npm --version)",
      "Bash(git status)", "Bash(git status *)", "Bash(git log *)", "Bash(git diff)", "Bash(git diff *)", "Bash(git show *)",
      "Bash(git branch)", "Bash(git branch *)", "Bash(git rev-parse *)", "Bash(git ls-files *)", "Bash(git ls-remote *)",
      "Bash(git fetch *)", "Bash(git pull)", "Bash(git pull *)", "Bash(git blame *)", "Bash(git grep *)", "Bash(git remote -v)",
      "Bash(git merge-base *)", "Bash(git rev-list *)", "Bash(git cat-file *)", "Bash(git describe *)", "Bash(git reflog *)",
      "Bash(git add *)", "Bash(git rm *)", "Bash(git mv *)", "Bash(git commit *)", "Bash(git switch *)", "Bash(git checkout -b *)",
      "Bash(git checkout -B *)", "Bash(git checkout claude/*)","Bash(git restore --staged *)",
      "Bash(git stash)", "Bash(git stash *)", "Bash(git merge *)", "Bash(git cherry-pick *)",
      "Bash(git push -u origin claude/*)", "Bash(git push origin claude/*)", "Bash(git push -u origin HEAD:claude/*)",
      "Bash(git push origin HEAD:claude/*)",
      "Bash(npm test)", "Bash(npm test *)", "Bash(npm run lint)", "Bash(npm run lint *)", "Bash(npm run build)",
      "Bash(npm run download-model)", "Bash(npm run operations:validate)", "Bash(npm ci)", "Bash(npm ci *)", "Bash(npm install)",
      "Bash(npm install *)", "Bash(npm i *)", "Bash(npm uninstall *)", "Bash(npm update *)", "Bash(npm ls *)", "Bash(npm view *)",
      "Bash(npm outdated)", "Bash(npm outdated *)", "Bash(npm audit)", "Bash(npm audit *)",
      "Bash(npx vitest *)", "Bash(npx eslint *)", "Bash(npx tsc *)", "Bash(npx next typegen)", "Bash(npx next typegen *)",
      "Bash(npx next build)", "Bash(npx prisma generate)", "Bash(npx prisma generate *)", "Bash(npx prisma validate *)",
      "Bash(npx prisma format *)", "Bash(npx playwright test *)",
      "Bash(bash scripts/ci/verify.sh)", "Bash(bash scripts/ci/verify.sh *)", "Bash(bash scripts/cloud/session-start.sh)",
      "Bash(node scripts/dev/gh-get.mjs *)", "Bash(node scripts/context/task-state.mjs *)", "Bash(node scripts/context/token-usage.mjs *)",
      "Bash(node scripts/ci/ci-digest.mjs *)", "Bash(node scripts/ci/merge-readiness.mjs *)", "Bash(node scripts/ci/merge-watch.mjs *)",
      "Bash(node scripts/ci/pr-risk.mjs *)", "Bash(node scripts/ci/pr-events.mjs *)", "Bash(node scripts/ci/delivery-metrics.mjs *)",
      "Bash(node scripts/cloud/build-env-setup.mjs)", "Bash(node scripts/cloud/build-env-setup.mjs *)",
      "Bash(node scripts/cloud/permissions/harness.mjs)", "Bash(node scripts/cloud/permissions/harness.mjs *)",
      "Bash(gh run view *)", "Bash(gh run list)", "Bash(gh run list *)", "Bash(gh pr view *)", "Bash(gh pr list *)",
      "Bash(gh pr diff *)", "Bash(gh pr checks *)", "Bash(gh issue view *)", "Bash(gh issue list *)", "Bash(gh repo view *)",
      "Bash(gh release list *)", "Bash(gh release view *)", "Bash(gh workflow list *)", "Bash(gh workflow view *)", "Bash(gh auth status)",
      "Edit(/src/**)", "Edit(/docs/**)", "Edit(/scripts/**)", "Edit(/public/**)", "Edit(/prisma/schema.prisma)", "Edit(/*.md)",
      "Edit(/*.ts)", "Edit(/*.mjs)", "Edit(/*.json)", "Edit(//tmp/**)", "Edit(//mnt/project-files/**)"
    ],
    "deny": [
      "Read(**/.env)", "Read(**/.env.local)", "Read(**/.env.*.local)", "Read(**/.env.production*)", "Read(**/.env.operations-*)",
      "Read(~/.config/gh/**)", "Read(~/.local/share/com.vercel.cli/**)", "Read(~/.ssh/**)", "Read(~/.netrc)", "Read(~/.git-credentials)",
      "Read(~/.npmrc)",
      "Bash(gh secret *)", "Bash(gh variable *)", "Bash(gh auth token*)", "Bash(gh pr merge *)", "Bash(gh pr review *)",
      "Bash(gh workflow run deploy-production*)", "Bash(gh workflow run rollback-production*)",
      "Bash(gh workflow run .github/workflows/deploy-production*)", "Bash(gh workflow run .github/workflows/rollback-production*)",
      "Bash(gh api *pulls/*/merge*)", "Bash(gh api *pending_deployments*)",
      "Bash(vercel env pull*)", "Bash(npx vercel env pull*)", "Bash(vercel pull*)", "Bash(npx vercel pull*)",
      "Bash(node .github/tools/setup/delivery-setup.mjs *--apply*)",
      "Edit(//etc/claude-code/**)", "Edit(//opt/mju/**)", "Bash(*/etc/claude-code*)", "Bash(*/opt/mju*)"
    ],
    "ask": [
      "Bash(git push *--force*)", "Bash(git push -f *)", "Bash(git push * -f)", "Bash(git push * -f *)", "Bash(git push *+*)",
      "Bash(git push *--delete*)", "Bash(git push * -d *)", "Bash(git push * :*)", "Bash(git push *--mirror*)", "Bash(git push *--prune*)",
      "Bash(git push *:vercel*)", "Bash(git push *:main*)", "Bash(git push *:refs/heads/vercel*)", "Bash(git push *:refs/heads/main*)",
      "Bash(git push * vercel)", "Bash(git push * vercel *)", "Bash(git push * main)", "Bash(git push * main *)",
      "Bash(node scripts/deployments/deploy.mjs production*)", "Bash(node scripts/db/approved-operation.mjs*)",
      "Bash(npm run operations:production*)", "Bash(node scripts/deployments/record.mjs*)", "Bash(npm run deployments:record*)",
      "Bash(vercel --prod*)", "Bash(npx vercel --prod*)", "Bash(vercel deploy --prod*)", "Bash(npx vercel deploy --prod*)",
      "Bash(vercel promote*)", "Bash(npx vercel promote*)", "Bash(vercel rollback*)", "Bash(npx vercel rollback*)",
      "Bash(vercel env add*)", "Bash(vercel env rm*)", "Bash(npx vercel env add*)", "Bash(npx vercel env rm*)",
      "Bash(npx prisma migrate deploy*)", "Bash(npx prisma migrate resolve*)", "Bash(npx prisma migrate reset*)",
      "Bash(npx prisma migrate dev*)", "Bash(npx prisma db push*)", "Bash(npx prisma db execute*)",
      "Bash(psql *)", "Bash(pg_dump *)", "Bash(pg_restore *)", "Bash(gh run rerun*)", "Bash(gh workflow run *)",
      "Edit(/.claude/**)", "Edit(/.github/workflows/**)", "Edit(/prisma/migrations/**)"
    ]
  },
  "autoMode": {
    "environment": [
      "$defaults",
      "MJU Find project threads: the git repository at /home/user/mju-lost-found (origin github.com/oyueo-mm/mju-lost-found, default branch vercel) is the trusted workspace. Working on claude/* branches, pushing them to origin, and opening or updating pull requests to vercel are routine.",
      "/tmp and /mnt/project-files (the project's shared files folder) are trusted scratch and deliverable locations.",
      "Owner-only, never without the user's explicit approval in this conversation: production deployment or rollback, production database changes, reading or changing secrets or credentials, changing GitHub settings, rulesets, environments or collaborators, approving deployments, merging or approving pull requests through the API, force pushes, and pushes to vercel or main."
    ]
  },
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|resume",
        "hooks": [
          {
            "type": "command",
            "command": "bash /opt/mju/session-init.sh",
            "timeout": 600
          }
        ]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node /opt/mju/permission-guard.mjs",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
MJU_EOF
cat > /opt/mju/session-init.sh <<'MJU_EOF'
#!/usr/bin/env bash
# MJU Find 클라우드 세션 초기화(고정본). 환경 Setup script가 /opt/mju/session-init.sh로 설치하고
# 관리 설정(managed-settings.json)의 SessionStart 훅이 실행한다. 저장소의 셸 스크립트·설정은 실행하지 않는다
# 단 prisma generate·next typegen은 저장소 의존성 코드를 실행한다(npm ci는 --ignore-scripts로 설치 스크립트 차단).
# (저장소 변경이 곧바로 세션 시작 코드가 되지 않게). 비밀값을 읽지 않으며 항상 exit 0.
# 출력은 요약 한 블록이다. 상세 로그는 /tmp/mju-init/*.log.
set -uo pipefail
LOG=/tmp/mju-init; mkdir -p "$LOG"
res=()
note() { res+=("$1"); }

# 1) Node 24
if [ -x /opt/node24/bin/node ]; then
  export PATH="/opt/node24/bin:$PATH"
  [ -n "${CLAUDE_ENV_FILE:-}" ] && echo 'export PATH="/opt/node24/bin:$PATH"' >> "$CLAUDE_ENV_FILE"
fi
case "$(node -v 2>/dev/null)" in v24.*) note "node=$(node -v)";; *) note "node=FAIL($(node -v 2>/dev/null || echo none))";; esac

# 2) 저장소 찾기(원격이 oyueo-mm/mju-lost-found인 것만)
repo=""
for d in "${CLAUDE_PROJECT_DIR:-}" "$(git -C "$PWD" rev-parse --show-toplevel 2>/dev/null)" "$PWD/mju-lost-found" /home/user/mju-lost-found /home/claude/mju-lost-found; do
  [ -n "$d" ] && [ -d "$d/.git" ] || continue
  git -C "$d" remote -v 2>/dev/null | grep -qE 'oyueo-mm/mju-lost-found(\.git)?[[:space:]]' && { repo=$d; break; }
done
if [ -z "$repo" ]; then echo "MJU-INIT repo=not-found (저장소 폴더에서 다시 실행: bash /opt/mju/session-init.sh)"; exit 0; fi
cd "$repo" || exit 0
note "repo=$repo"
echo 'export MJU_REPO="'"$repo"'"' >> "${CLAUDE_ENV_FILE:-/dev/null}"

# 3) 의존성(lockfile 해시가 같으면 생략)
stamp=node_modules/.mju-lock-sha256
want=$(cat package-lock.json package.json | sha256sum | cut -d' ' -f1)
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ]; then note "npm_ci=skip"
elif npm ci --ignore-scripts --no-audit --no-fund >"$LOG/npm-ci.log" 2>&1; then echo "$want" > "$stamp"; note "npm_ci=ok"
else note "npm_ci=FAIL(log $LOG/npm-ci.log)"; echo "MJU-INIT ${res[*]}"; tail -5 "$LOG/npm-ci.log"; exit 0; fi

# 4) 전체 git 이력(정책 보관 테스트가 과거 커밋을 읽음)
if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
  git fetch --unshallow --quiet >"$LOG/unshallow.log" 2>&1 && note "history=unshallowed" || note "history=FAIL"
else note "history=full"; fi

# 5) 생성물
npx --no-install prisma generate --config prisma7.config.ts >"$LOG/prisma.log" 2>&1 && note "prisma=ok" || note "prisma=FAIL(log $LOG/prisma.log)"
npx --no-install next typegen >"$LOG/typegen.log" 2>&1 && note "typegen=ok" || note "typegen=FAIL(log $LOG/typegen.log)"

# 6) 관리 설정 적용 여부(파일 존재·해시만 확인)
if [ -f /etc/claude-code/managed-settings.json ]; then note "managed=$(sha256sum /etc/claude-code/managed-settings.json | cut -c1-12)"; else note "managed=missing"; fi
if [ -f /opt/mju/permission-guard.mjs ]; then note "guard=$(sha256sum /opt/mju/permission-guard.mjs | cut -c1-12)"; else note "guard=missing"; fi

echo "MJU-INIT ${res[*]}"
echo "다음: bash scripts/ci/verify.sh --skip-install [--skip-build] | 인수인계: docs/operations/handover.md"
exit 0
MJU_EOF
cat > /opt/mju/permission-guard.mjs <<'MJU_EOF'
#!/usr/bin/env node
// MJU Find 권한 가드: Claude Code PreToolUse(Bash) 훅. 명령 "문자열"이 아니라 실제로 실행될 동작을 판정한다.
// 클라우드에서는 환경 Setup script가 /opt/mju/permission-guard.mjs 로 고정 설치하고 관리 설정이 실행한다
// (저장소 변경이 곧바로 권한 판정 코드가 되지 않게). 로컬 세션은 저장소 .claude/settings.json이 이 파일을 직접 실행한다.
//
// 판정(셸 명령을 단순 명령 단위로 나눠 각각 분류한 뒤 합친다):
//   deny  : 소유자 전용 동작. PR 병합·리뷰 승인, 배포 승인(pending_deployments), Environments·Ruleset·보호 규칙·
//           시크릿·변수·협업자·Actions 권한 변경, vercel·main 직접 Push, Production 배포·롤백 워크플로 실행,
//           시크릿 반출(gh auth token, vercel env pull·vercel pull), 소유자 전용 설정 스크립트의 --apply.
//   ask   : 사람이 확인해야 하는 동작. 강제 Push·원격 브랜치 삭제, Production 배포·롤백 CLI, 운영 DB 작업,
//           마이그레이션 적용, 워크플로 재실행·디스패치, DB 클라이언트.
//   allow : 판정할 수 있는 안전한 동작으로만 이루어진 명령. gh api 조회(GET)와 이 저장소의 일반 PR 작업
//           (생성·수정·댓글·담당자·리뷰 요청·Draft 전환), vercel 조회, 롤백 dry-run, 설정 스크립트 dry-run.
//           다른 명령과 묶이면(파이프의 단순 필터 제외) allow를 내지 않는다. 나머지는 권한 규칙이 정한다.
//   (없음): 가드가 판단하지 않는다. 관리 설정의 allow/ask/deny 규칙과 권한 모드가 정한다.
// 훅은 deny·ask 규칙을 무를 수 없다(Claude Code는 훅의 allow 뒤에도 deny·ask 규칙을 평가한다).
// 오류가 나면 아무 판정도 내지 않는다(규칙과 모드가 그대로 적용). 출력에 명령의 비밀값을 싣지 않는다.

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { posix } from "node:path";

const REPO = "oyueo-mm/mju-lost-found";
const PROTECTED_BRANCHES = new Set(["vercel", "main"]);

// ── 셸 분해 ────────────────────────────────────────────────────────────────────────────────────────────────
// 단순 명령 목록과 위험 신호(치환, 변수, 파일 리다이렉션, 해석 실패)를 돌려준다. 완전한 셸 파서는 아니며,
// 모호하면 allow를 내지 않는 쪽으로만 기운다(deny·ask 판정은 보이는 단어로 한다).
export function parseShell(src) {
  const segments = [];
  const substs = [];
  let words = [];
  let redirects = [];
  let word = null;
  let hasVar = false;
  let unsafe = false;
  const pendingHeredocs = [];
  const endWord = () => { if (word !== null) { words.push(word); word = null; } };
  const endSeg = () => { endWord(); if (words.length || redirects.length) segments.push({ words, redirects }); words = []; redirects = []; };
  const add = (s) => { word = (word ?? "") + s; };
  // `(`로 시작하는 $( ... ) 의 끝을 찾는다(따옴표·중첩 고려).
  const matchParen = (i) => {
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      const c = src[j];
      if (c === "\\") { j++; continue; }
      if (c === "'") { const k = src.indexOf("'", j + 1); if (k < 0) return -1; j = k; continue; }
      if (c === '"') { j++; while (j < src.length && src[j] !== '"') { if (src[j] === "\\") j++; j++; } continue; }
      if (c === "(") depth++;
      else if (c === ")") { depth--; if (depth === 0) return j; }
    }
    return -1;
  };
  const readDollar = (i) => {
    // i: '$' 위치. 반환: 다음 인덱스
    const n = src[i + 1];
    if (n === "(") {
      if (src[i + 2] === "(") { hasVar = true; const e = matchParen(i + 1); if (e < 0) { unsafe = true; return src.length; } add("$((...))"); return e + 1; }
      const e = matchParen(i + 1);
      if (e < 0) { unsafe = true; return src.length; }
      substs.push(src.slice(i + 2, e));
      add("$(...)");
      return e + 1;
    }
    if (n === "{" || n === "'" || /[A-Za-z0-9_@*#?$!-]/.test(n ?? "")) { hasVar = true; }
    add("$");
    return i + 1;
  };
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === " " || c === "\t") { endWord(); i++; continue; }
    if (c === "\n") {
      endSeg();
      i++;
      while (pendingHeredocs.length) {
        const { delim, strip } = pendingHeredocs.shift();
        // 본문은 데이터: 구분자 줄까지 건너뛴다.
        for (;;) {
          if (i >= src.length) { break; }
          const nl = src.indexOf("\n", i);
          const line = src.slice(i, nl < 0 ? src.length : nl);
          i = nl < 0 ? src.length : nl + 1;
          if ((strip ? line.replace(/^\t+/, "") : line) === delim) break;
        }
      }
      continue;
    }
    if (c === "#" && word === null) { const nl = src.indexOf("\n", i); i = nl < 0 ? src.length : nl; continue; }
    if (c === "\\") { if (src[i + 1] === "\n") { i += 2; continue; } add(src[i + 1] ?? ""); i += 2; continue; }
    if (c === "'") { const k = src.indexOf("'", i + 1); if (k < 0) { unsafe = true; add(src.slice(i + 1)); i = src.length; continue; } add(src.slice(i + 1, k)); i = k + 1; continue; }
    if (c === '"') {
      add("");
      let j = i + 1;
      for (; j < src.length && src[j] !== '"'; ) {
        const d = src[j];
        if (d === "\\" && j + 1 < src.length && '"\\$`\n'.includes(src[j + 1])) { add(src[j + 1]); j += 2; continue; }
        if (d === "$") { j = readDollar(j); continue; }
        if (d === "`") { const k = src.indexOf("`", j + 1); if (k < 0) { unsafe = true; j = src.length; break; } substs.push(src.slice(j + 1, k)); add("`...`"); j = k + 1; continue; }
        add(d); j++;
      }
      if (j >= src.length) unsafe = true;
      i = j + 1;
      continue;
    }
    if (c === "$") { i = readDollar(i); continue; }
    if (c === "`") { const k = src.indexOf("`", i + 1); if (k < 0) { unsafe = true; i = src.length; continue; } substs.push(src.slice(i + 1, k)); add("`...`"); i = k + 1; continue; }
    if (c === ";" || c === "|" || c === "(" || c === ")") { endSeg(); i += src[i + 1] === c || (c === "|" && src[i + 1] === "&") ? 2 : 1; continue; }
    if (c === "&") {
      if (src[i + 1] === ">") { endWord(); i = readRedirect(i, "&>"); continue; }
      endSeg(); i += src[i + 1] === "&" ? 2 : 1; continue;
    }
    if (c === ">" || c === "<") {
      let fd = null;
      if (word !== null && /^\d+$/.test(word)) { fd = word; word = null; }
      endWord();
      let op = c;
      let j = i + 1;
      while (j < src.length && "<>&|-".includes(src[j]) && op.length < 3) { op += src[j]; j++; }
      i = readRedirect(i, op, fd);
      continue;
    }
    add(c); i++;
  }
  endSeg();
  if (pendingHeredocs.length) { /* 본문 없는 heredoc: 그대로 둔다 */ }
  return { segments, substs, hasVar, unsafe };

  function readRedirect(i, op, fd = null) {
    let j = i + op.length;
    // 대상 단어 읽기
    while (src[j] === " " || src[j] === "\t") j++;
    let target = "";
    let quoted = false;
    for (; j < src.length; j++) {
      const d = src[j];
      if (" \t\n;|&()<>".includes(d)) break;
      if (d === "'" || d === '"') { quoted = true; const k = src.indexOf(d, j + 1); if (k < 0) { unsafe = true; j = src.length; break; } target += src.slice(j + 1, k); j = k; continue; }
      if (d === "$" || d === "`") hasVar = true;
      target += d;
    }
    if (op.startsWith("<<") && op !== "<<<") pendingHeredocs.push({ delim: target, strip: op === "<<-", quoted });
    redirects.push({ op, fd, target });
    return j;
  }
}

// ── 단순 명령 정규화 ────────────────────────────────────────────────────────────────────────────────────────
const WRAPPERS = new Set(["timeout", "time", "nice", "nohup", "stdbuf", "command", "builtin", "noglob", "exec"]);
export function normalize(words) {
  let w = [...words];
  let assigned = false;
  for (;;) {
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) { w.shift(); assigned = true; }
    if (!w.length) break;
    const h = w[0];
    if (h === "env") { w.shift(); while (w.length && (/^-/.test(w[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) { if (/^-(u|C|S)$/.test(w[0])) w.shift(); w.shift(); } assigned = true; continue; }
    if (WRAPPERS.has(h)) {
      w.shift();
      if (h === "timeout") { while (w.length && /^-/.test(w[0])) { if (/^-(s|k)$|^--(signal|kill-after)$/.test(w[0])) w.shift(); w.shift(); } if (w.length && /^\d/.test(w[0])) w.shift(); }
      else if (h === "nice") { if (w[0] === "-n") w.splice(0, 2); else if (/^-\d+$/.test(w[0] ?? "")) w.shift(); }
      else { while (w.length && /^-/.test(w[0])) w.shift(); }
      continue;
    }
    if (h === "xargs" && w.length > 1 && !/^-/.test(w[1])) { w.shift(); continue; }
    if (h === "npx") {
      // npx [--yes|-y|--no-install|--no] vercel ... → vercel ...
      let k = 1;
      while (k < w.length && /^-/.test(w[k])) k++;
      if (k < w.length && ["vercel", "prisma", "supabase"].includes(w[k])) { w = w.slice(k); continue; }
    }
    break;
  }
  return { words: w, assigned };
}

// ── 개별 동작 분류 ──────────────────────────────────────────────────────────────────────────────────────────
const D = (decision, reason) => ({ decision, reason });
const NONE = D(null, "");

// gh api 인자 해석
export function parseGhApi(args) {
  let method = null;
  let endpoint = null;
  let hasFields = false;
  let hasInput = false;
  const fields = {};
  const takesValue = new Set(["-H", "--header", "-q", "--jq", "-t", "--template", "--cache", "-p", "--preview", "--hostname"]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let m;
    if (a === "-X" || a === "--method") { method = (args[++i] ?? "").toUpperCase(); continue; }
    if ((m = /^-X(.+)$/.exec(a)) || (m = /^--method=(.+)$/.exec(a))) { method = m[1].toUpperCase(); continue; }
    if (a === "-f" || a === "-F" || a === "--field" || a === "--raw-field") { hasFields = true; const kv = args[++i] ?? ""; const e = kv.indexOf("="); if (e > 0) fields[kv.slice(0, e)] = kv.slice(e + 1); continue; }
    if ((m = /^(?:-[fF]|--(?:raw-)?field=)(.+)$/.exec(a))) { hasFields = true; const kv = m[1]; const e = kv.indexOf("="); if (e > 0) fields[kv.slice(0, e)] = kv.slice(e + 1); continue; }
    if (a === "--input") { hasInput = true; i++; continue; }
    if (/^--input=/.test(a)) { hasInput = true; continue; }
    if (takesValue.has(a)) { i++; continue; }
    if (/^-/.test(a)) continue;
    if (endpoint === null) endpoint = a;
  }
  if (!method) method = hasFields || hasInput ? "POST" : "GET";
  let ep = (endpoint ?? "").replace(/^https:\/\/api\.github\.com\//, "").replace(/^\//, "").replace(/[?#].*$/, "");
  return { method, endpoint: ep, fields, hasInput };
}

const OWNER_ONLY_ENDPOINTS = [
  [/(^|\/)pulls\/[^/]+\/merge$/, "PR 병합은 소유자가 한다(자동 병합은 merge-watch.mjs)"],
  [/(^|\/)pulls\/[^/]+\/reviews\/[^/]+\/(events|dismissals)$/, "리뷰 승인·해제는 소유자가 한다"],
  [/^repos\/[^/]+\/[^/]+\/merges$/, "브랜치 직접 병합은 소유자가 한다"],
  [/(^|\/)pending_deployments$|(^|\/)deployment_protection_rule$|\/actions\/runs\/[^/]+\/approve$/, "배포·실행 승인은 소유자가 한다"],
  [/(^|\/)environments(\/|$)/, "Environments 변경은 소유자가 한다"],
  [/(^|\/)rulesets(\/|$)|\/branches\/.+\/protection(\/|$)|(^|\/)protection(\/|$)/, "Ruleset·브랜치 보호 변경은 소유자가 한다"],
  [/(^|\/)(secrets|variables)(\/|$)/, "시크릿·변수 변경은 소유자가 한다"],
  [/(^|\/)(collaborators|invitations)(\/|$)/, "협업자 변경은 소유자가 한다"],
  [/\/actions\/permissions(\/|$)|\/actions\/oidc(\/|$)|^repos\/[^/]+\/[^/]+\/(hooks|keys|autolinks|transfer|topics|vulnerability-alerts|automated-security-fixes|private-vulnerability-reporting)(\/|$)/, "저장소 보안 설정 변경은 소유자가 한다"],
  [/^repos\/[^/]+\/[^/]+$/, "저장소 설정 변경·삭제는 소유자가 한다"],
  [/\/git\/refs\/heads\/(vercel|main)$/, "vercel·main 참조 변경은 소유자가 한다"],
  [/\/actions\/workflows\/(deploy-production|rollback-production)[^/]*\/(dispatches|enable|disable)$/, "Production 배포·롤백 워크플로 실행은 소유자가 한다"],
];
const ASK_ENDPOINTS = [
  [/\/actions\/workflows\/[^/]+\/(dispatches|enable|disable)$|^repos\/[^/]+\/[^/]+\/dispatches$/, "워크플로 실행·설정은 확인이 필요하다"],
  [/\/actions\/(runs|jobs)\/[^/]+\/(rerun|rerun-failed-jobs|cancel|force-cancel)$/, "워크플로 재실행·취소는 확인이 필요하다(배포 워크플로일 수 있음)"],
  [/\/ccr\/auto_merge$/, "자동 병합은 merge-watch.mjs enable(적격 검사 포함)로 켠다"],
  [/\/git\/refs\//, "원격 참조 변경은 확인이 필요하다"],
  [/^graphql$/, "GraphQL 변경 요청은 확인이 필요하다"],
];
// 이 저장소에서 확인 없이 하는 일반 PR·이슈 작업(메서드, 경로 접미사)
const ROUTINE_WRITES = [
  ["POST", /^pulls$/],
  ["PATCH", /^pulls\/\d+$/],
  ["POST", /^pulls\/\d+\/requested_reviewers$/],
  ["POST", /^pulls\/\d+\/comments$/],
  ["POST", /^pulls\/\d+\/comments\/\d+\/replies$/],
  ["POST", /^pulls\/\d+\/ccr\/(ready_for_review|convert_to_draft)$/],
  ["POST", /^pulls\/\d+\/ccr\/comments\/\d+\/resolve$/],
  ["POST", /^issues$/],
  ["PATCH", /^issues\/\d+$/],
  ["POST", /^issues\/\d+\/comments$/],
  ["PATCH", /^issues\/comments\/\d+$/],
  ["POST", /^issues\/\d+\/assignees$/],
  ["POST", /^issues\/\d+\/labels$/],
];

export function classifyGhApi(args) {
  const { method, endpoint, fields } = parseGhApi(args);
  if (!endpoint) return NONE;
  if (method === "GET" || method === "HEAD") {
    if (/^graphql$/.test(endpoint)) return NONE;
    return D("allow", "GitHub 조회(GET)");
  }
  if (endpoint.includes("$")) return D("ask", "대상 경로를 알 수 없는 GitHub 쓰기 요청");
  for (const [re, why] of OWNER_ONLY_ENDPOINTS) if (re.test(endpoint)) return D("deny", why);
  if (/(^|\/)pulls\/[^/]+\/reviews$/.test(endpoint) && /^approve$/i.test(fields.event ?? "")) return D("deny", "리뷰 승인은 소유자가 한다");
  for (const [re, why] of ASK_ENDPOINTS) if (re.test(endpoint)) return D("ask", why);
  const prefix = `repos/${REPO}/`;
  if (endpoint.toLowerCase().startsWith(prefix.toLowerCase())) {
    const rest = endpoint.slice(prefix.length);
    if (ROUTINE_WRITES.some(([m, re]) => m === method && re.test(rest))) {
      if (rest === "pulls" && fields.base !== undefined && fields.base !== "vercel") return NONE; // PR 대상은 vercel만
      return D("allow", "이 저장소의 일반 PR·이슈 작업");
    }
  }
  return NONE;
}

export function classifyGh(args) {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "api") return classifyGhApi(rest);
  if (sub === "secret" || sub === "variable") return D("deny", "시크릿·변수는 소유자가 관리한다");
  if (sub === "auth" && rest[0] === "token") return D("deny", "토큰 출력은 시크릿 접근이다");
  if (sub === "auth" && ["login", "logout", "refresh", "setup-git", "switch"].includes(rest[0])) return D("ask", "인증 변경은 확인이 필요하다");
  if (sub === "pr" && ["merge", "review"].includes(rest[0])) return D("deny", "PR 병합·리뷰 승인은 소유자가 한다");
  if (sub === "workflow" && rest[0] === "run") {
    const wf = rest.find((x, i) => i > 0 && !/^-/.test(x)) ?? "";
    if (/^(deploy-production|rollback-production)/.test(wf.replace(/^.*\//, ""))) return D("deny", "Production 배포·롤백 워크플로 실행은 소유자가 한다");
    return D("ask", "워크플로 실행은 확인이 필요하다");
  }
  if (sub === "workflow" && ["enable", "disable"].includes(rest[0])) return D("ask", "워크플로 설정 변경은 확인이 필요하다");
  if (sub === "run" && ["rerun", "cancel", "delete"].includes(rest[0])) return D("ask", "워크플로 재실행·취소는 확인이 필요하다");
  if (sub === "repo" && ["delete", "edit", "rename", "archive", "unarchive", "deploy-key"].includes(rest[0])) return D("deny", "저장소 설정 변경은 소유자가 한다");
  if (sub === "ruleset" && rest[0] && !["list", "view", "check"].includes(rest[0])) return D("deny", "Ruleset 변경은 소유자가 한다");
  if (sub === "release" && ["create", "delete", "edit", "upload"].includes(rest[0])) return D("ask", "릴리스 변경은 확인이 필요하다");
  return NONE;
}

function currentBranch(cwd) {
  if (!cwd) return null;
  try {
    // 훅 입력의 cwd에서 현재 브랜치를 읽는다(읽기 전용).
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
  } catch { return null; }
}

// git은 긴 옵션의 모호하지 않은 앞부분(예: --delet, --mirr)도 받는다. 앞부분이 3글자 이상이면 그 옵션으로 본다.
const longOpt = (a, names) => {
  const n = a.slice(2).split("=")[0];
  return n.length >= 3 && names.some((o) => o.startsWith(n));
};
// Push 대상 이름을 원격 브랜치 이름으로 바꾼다. git은 `heads/vercel`도 refs/heads/vercel로 해석한다(실측).
// 브랜치가 아닌 참조(refs/tags/..., tags/..., refs/<기타>)는 null.
export function pushDestBranch(dst) {
  let d = dst.replace(/^refs\/heads\//, "");
  if (d.startsWith("heads/")) d = d.slice("heads/".length);
  if (/^(refs|tags)\//.test(d)) return null;
  return d;
}

export function classifyGitPush(args, ctx = {}) {
  let force = false, del = false, mirror = false, dry = false;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") { pos.push(...args.slice(i + 1)); break; }
    if (/^--force(-with-lease|-if-includes)?(=|$)/.test(a) || longOpt(a, ["force", "force-with-lease", "force-if-includes"])) { force = true; continue; }
    if (a === "--delete" || longOpt(a, ["delete"])) { del = true; continue; }
    if (["--mirror", "--all", "--branches", "--prune", "--tags", "--follow-tags"].includes(a) || longOpt(a, ["mirror", "all", "branches", "prune", "tags", "follow-tags"])) { mirror = true; continue; }
    if (a === "-n" || a === "--dry-run") { dry = true; continue; }
    if (/^(-o|--push-option|--repo|--receive-pack|--exec)$/.test(a)) { i++; continue; }
    if (/^--/.test(a)) continue;
    if (/^-[A-Za-z]+$/.test(a)) { if (a.includes("f")) force = true; if (a.includes("d")) del = true; if (a.includes("n")) dry = true; continue; }
    pos.push(a);
  }
  if (dry) return D("allow", "git push --dry-run(실제 전송 없음)");
  if (force) return D("ask", "강제 Push는 승인이 필요하다");
  if (del) return D("ask", "원격 브랜치 삭제는 승인이 필요하다");
  if (mirror) return D("ask", "--mirror/--all/--prune/--tags Push는 확인이 필요하다");
  const [remote, ...refspecs] = pos;
  const dsts = [];
  // refspec이 없으면 대상은 upstream 설정에 따라 달라진다(예: origin/vercel을 추적하는 작업 브랜치). 판단하지 않는다.
  if (!refspecs.length) return NONE;
  for (const r of refspecs) {
    if (r.startsWith("+")) return D("ask", "강제 Push(+refspec)는 승인이 필요하다");
    if (r.includes("$")) return NONE;
    const colon = r.indexOf(":");
    let dst = colon >= 0 ? r.slice(colon + 1) : r;
    if (colon >= 0 && dst === "") return D("ask", "원격 브랜치 삭제는 승인이 필요하다");
    if (colon === 0) return D("ask", "원격 브랜치 삭제는 승인이 필요하다");
    if (dst === "HEAD" || dst === "@" || (colon < 0 && (r === "HEAD" || r === "@"))) { const b = ctx.branch !== undefined ? ctx.branch : currentBranch(ctx.cwd); if (!b) return NONE; dst = b; }
    const branch = pushDestBranch(dst);
    if (branch === null) return D("ask", "태그·브랜치 밖 참조 Push는 확인이 필요하다");
    dsts.push(branch);
  }
  if (dsts.some((d) => PROTECTED_BRANCHES.has(d))) return D("deny", "vercel·main에는 직접 Push하지 않는다(PR로만)");
  if (remote === "origin" && dsts.length && dsts.every((d) => /^claude\/[A-Za-z0-9._\/-]+$/.test(d))) return D("allow", "작업 브랜치(claude/*) Push");
  return NONE;
}

const VERCEL_VALUE_FLAGS = new Set(["--token", "-t", "--scope", "-S", "--cwd", "--team", "-T", "--local-config", "-A", "--global-config", "-Q", "--target", "--env", "-e", "--build-env", "-b", "--meta", "-m", "--regions", "--archive"]);
export function classifyVercel(args) {
  const pos = [];
  let prod = false;
  let request = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--prod" || a === "--production") { prod = true; continue; }
    if (a === "--target") { if ((args[i + 1] ?? "") === "production") prod = true; i++; continue; }
    if (/^--target=production$/.test(a)) { prod = true; continue; }
    if (/^(-X|--request|--method|-d|--data|--data-raw|--data-binary|--json)$/.test(a) || /^(-X|--request=|--method=|--data)/.test(a) && a.length > 2) { request = true; if (!a.includes("=")) i++; continue; }
    if (VERCEL_VALUE_FLAGS.has(a)) { i++; continue; }
    if (/^-/.test(a)) continue;
    pos.push(a);
  }
  const [sub = "deploy", sub2] = pos;
  const KNOWN = new Set(["deploy", "ls", "list", "inspect", "logs", "whoami", "env", "pull", "promote", "rollback", "redeploy", "alias", "aliases", "domains", "dns", "certs", "remove", "rm", "project", "projects", "teams", "switch", "integration", "git", "link", "login", "logout", "curl", "api", "help", "secrets", "target", "build", "dev", "init", "bisect", "telemetry", "blob", "cache"]);
  const s = KNOWN.has(sub) ? sub : "deploy"; // 첫 위치 인자가 하위 명령이 아니면 경로(deploy)
  if (s === "deploy" || s === "build") return prod ? D("ask", "Production 배포는 승인이 필요하다") : NONE;
  if (s === "promote" || s === "rollback" || s === "redeploy") return D("ask", "배포 승격·롤백·재배포는 승인이 필요하다");
  if (s === "pull") return D("deny", "vercel pull은 환경 변수(시크릿)를 파일로 내려받는다");
  if (s === "secrets") return D("deny", "시크릿은 소유자가 관리한다");
  if (s === "env") {
    if (sub2 === "pull") return D("deny", "vercel env pull은 시크릿 반출이다");
    if (sub2 === "ls" || sub2 === "list") return D("allow", "환경 변수 이름 조회");
    return D("ask", "환경 변수 변경은 승인이 필요하다");
  }
  if (["ls", "list", "inspect", "logs", "whoami", "help", "telemetry"].includes(s)) return D("allow", "Vercel 조회");
  if (s === "curl" || s === "api") return request ? D("ask", "Vercel 쓰기 요청은 확인이 필요하다") : D("allow", "Vercel 조회(GET)");
  if (["alias", "aliases", "domains", "dns", "certs", "project", "projects", "teams"].includes(s)) return sub2 === "ls" || sub2 === "list" || sub2 === "inspect" ? D("allow", "Vercel 조회") : D("ask", "Vercel 설정 변경은 확인이 필요하다");
  if (["remove", "rm", "integration", "git"].includes(s)) return D("ask", "Vercel 설정·배포 변경은 확인이 필요하다");
  return NONE;
}

export function classifyPrisma(args) {
  const pos = args.filter((a) => !/^-/.test(a));
  const [a, b] = pos;
  if (a === "migrate" && ["deploy", "resolve", "reset", "dev"].includes(b)) return D("ask", "마이그레이션 적용·해결·초기화는 승인 절차를 따른다");
  if (a === "db" && ["push", "execute", "seed", "pull"].includes(b)) return D("ask", "DB 직접 변경·조회는 승인 절차를 따른다");
  if (a === "generate" || a === "validate" || a === "format" || a === "version") return D("allow", "Prisma 로컬 작업(DB 접근 없음)");
  return NONE;
}

// node <스크립트> 와 npm run <스크립트>
export function classifyScript(script, args) {
  const s = script.replace(/^\.\//, "");
  const has = (f) => args.includes(f);
  if (s === "scripts/deployments/deploy.mjs") return args[0] === "production" ? D("ask", "Production 배포는 승인이 필요하다") : NONE;
  if (s === "scripts/deployments/rollback.mjs") return has("--dry-run") ? D("allow", "롤백 dry-run(조회만)") : D("ask", "Production 롤백은 승인이 필요하다");
  if (s === "scripts/db/approved-operation.mjs") return D("ask", "운영 DB 작업은 승인이 필요하다");
  if (s === "scripts/deployments/record.mjs") return D("ask", "배포 이력 기록은 운영 DB 쓰기다");
  if (s === ".github/tools/setup/delivery-setup.mjs") {
    if (args.some((a) => ["--apply", "first-preview", "restore"].includes(a))) return D("deny", "GitHub 보호 설정 적용은 소유자 터미널에서 한다");
    return D("allow", "설정 스크립트 dry-run(조회만)");
  }
  if (s === "scripts/ci/dependabot-cleanup.mjs") return has("--apply") ? D("ask", "Dependabot PR 닫기는 확인이 필요하다") : D("allow", "dry-run");
  return NONE;
}
const NPM_SCRIPTS = { "operations:production": "scripts/db/approved-operation.mjs", "deployments:record": "scripts/deployments/record.mjs" };

// ── 쓰기 대상·읽기 대상 경로 ─────────────────────────────────────────────────────────────────────────────────
// 허용 규칙(cp·mv·echo 리다이렉션 등)으로 쓰기가 열려 있어도, 확인이 필요한 경로(Edit 규칙의 ask와 같은 곳)와
// 정책 파일에 쓰는 명령은 가드가 ask·deny로 되돌린다. 셸 쓰기는 Edit 규칙을 거치지 않기 때문이다.
const POLICY_PATHS = [/^\/etc\/claude-code(\/|$)/, /^\/opt\/mju(\/|$)/];
const PROTECTED_PATHS = [
  [/(^|\/)\.github\/workflows(\/|$)/, "워크플로"],
  [/(^|\/)\.claude(\/|$)/, "Claude 설정"],
  [/(^|\/)\.git(\/|$)/, "Git 내부(훅·설정)"],
  [/(^|\/)prisma\/migrations(\/|$)/, "마이그레이션"],
  [/(^|\/)\.env(\.(?!example$)[^/]*)?$/, "환경 변수 파일"],
];
const GLOB = /[*?[{]/;
export function classifyWriteTarget(target, cwd) {
  if (!target || target === "/dev/null" || /^\/dev\/(stdout|stderr|fd\/\d+)$/.test(target)) return NONE;
  if (target.includes("$") || target.startsWith("~")) {
    // 변수·홈 경로는 펼친 값을 알 수 없다: 보호 경로 이름이 보이면 확인한다.
    const bare = target.replace(/^~/, "");
    if (POLICY_PATHS.some((re) => re.test(bare)) || PROTECTED_PATHS.some(([re]) => re.test(bare))) return D("ask", "보호 경로일 수 있는 쓰기는 확인이 필요하다");
    return NONE;
  }
  const abs = posix.normalize(cwd && !target.startsWith("/") ? posix.join(cwd, target) : target);
  const rel = posix.normalize(target);
  if (GLOB.test(target)) return D("ask", "와일드카드 대상 쓰기는 확인이 필요하다");
  if (POLICY_PATHS.some((re) => re.test(abs) || re.test(rel))) return D("deny", "관리 설정·권한 가드는 바꾸지 않는다");
  for (const [re, what] of PROTECTED_PATHS) if (re.test(abs) || re.test(rel)) return D("ask", `${what} 파일 쓰기는 확인이 필요하다`);
  return NONE;
}

// 와일드카드·중괄호로 .env 비밀 파일을 가리키는 읽기(이름이 그대로 적힌 경우는 Read deny 규칙이 막는다).
const SECRET_NAMES = [".env", ".env.local", ".env.development.local", ".env.production", ".env.production.local", ".env.operations-x"];
function braceExpand(w, depth = 0) {
  const m = /\{([^{}]*)\}/.exec(w);
  if (!m || depth > 4 || !m[1].includes(",")) return [w];
  return m[1].split(",").flatMap((alt) => braceExpand(w.slice(0, m.index) + alt + w.slice(m.index + m[0].length), depth + 1));
}
function globToRegex(g) {
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") { const k = g.indexOf("]", i + 2); if (k < 0) { re += "\\["; continue; } re += "[" + g.slice(i + 1, k).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]"; i = k; }
    else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
export function globMayReadSecret(word) {
  if (!GLOB.test(word)) return false;
  return braceExpand(word).some((w) => {
    const base = w.replace(/\/+$/, "").replace(/^.*\//, "");
    if (!GLOB.test(base)) return SECRET_NAMES.includes(base);
    if (!base.startsWith(".") && !base.startsWith("[") && !base.startsWith("?")) return false; // 셸 glob은 점 파일을 *로 잡지 않는다
    try { const re = globToRegex(base); return SECRET_NAMES.some((n) => re.test(n)); } catch { return true; }
  });
}
// 파일 내용을 읽거나 옮기는 명령(첫 위치 인자가 패턴·스크립트·필터인 명령은 그것을 뺀다)
const READERS = new Set(["cat", "head", "tail", "sort", "uniq", "cut", "nl", "column", "comm", "cmp", "diff", "less", "more", "strings", "od", "xxd", "hexdump", "base64", "cp", "mv", "ln", "grep", "egrep", "fgrep", "rg", "sed", "jq", "awk"]);
const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "sed", "jq", "awk"]);

// sed 스크립트가 출력·주소·치환만 쓰는지(e·w·r 명령과 s///e·s///w 플래그 없음). 판단이 어려우면 false.
export function isSafeSedScript(s) {
  let i = 0;
  const n = s.length;
  const delimited = (d) => {
    while (i < n) { if (s[i] === "\\") { i += 2; continue; } if (s[i] === "\n") return false; if (s[i] === d) { i++; return true; } i++; }
    return false;
  };
  const addr = () => {
    if (/\d/.test(s[i] ?? "")) { while (/[\d~]/.test(s[i] ?? "")) i++; return true; }
    if (s[i] === "$") { i++; return true; }
    if (s[i] === "/" || s[i] === "\\") { const d = s[i] === "/" ? "/" : s[i + 1]; if (!d || d === "\n") return null; i += s[i] === "/" ? 1 : 2; if (!delimited(d)) return null; while (/[IM]/.test(s[i] ?? "")) i++; return true; }
    return false;
  };
  const sp = () => { while (s[i] === " " || s[i] === "\t") i++; };
  for (;;) {
    while (i < n && /[\s;]/.test(s[i])) i++;
    if (i >= n) return true;
    if (s[i] === "}") { i++; continue; }
    const a1 = addr();
    if (a1 === null) return false;
    if (a1) {
      sp();
      if (s[i] === ",") { i++; sp(); if (s[i] === "+" || s[i] === "~") { i++; while (/\d/.test(s[i] ?? "")) i++; } else if (addr() !== true) return false; }
    }
    sp();
    if (s[i] === "!") { i++; sp(); }
    const c = s[i++];
    if (c === undefined) return false;
    if (c === "{") continue;
    if ("pPdDnNgGhHxzF=".includes(c)) continue;
    if (c === "q" || c === "Q" || c === "l") { sp(); while (/\d/.test(s[i] ?? "")) i++; continue; }
    if (c === "s" || c === "y") {
      const d = s[i++];
      if (!d || d === "\\" || d === "\n" || d === " ") return false;
      if (!delimited(d) || !delimited(d)) return false;
      if (c === "s") while (i < n && /[gpiImM0-9]/.test(s[i])) i++;
      continue;
    }
    return false; // a·i·c·r·R·w·W·e·b·t·:·# 등은 확인
  }
}
export function classifySed(args) {
  const scripts = [];
  const files = [];
  let inPlace = false, scriptFile = false, sandbox = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") { files.push(...args.slice(i + 1)); break; }
    if (a.startsWith("--")) {
      const name = a.slice(2).split("=")[0];
      const val = a.includes("=") ? a.slice(a.indexOf("=") + 1) : undefined;
      if ("in-place".startsWith(name) && name.length >= 2) inPlace = true;
      else if ("expression".startsWith(name) && name.length >= 2) scripts.push(val ?? args[++i] ?? "");
      else if ("file".startsWith(name) && name.length >= 2) scriptFile = true;
      else if (name === "sandbox") sandbox = true;
      else if ("line-length".startsWith(name) && name.length >= 2 && val === undefined) i++;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      for (let k = 1; k < a.length; k++) {
        const c = a[k];
        if (c === "i") { inPlace = true; break; }
        if (c === "e") { scripts.push(k + 1 < a.length ? a.slice(k + 1) : args[++i] ?? ""); break; }
        if (c === "f") { scriptFile = true; break; }
        if (c === "l") { if (k + 1 === a.length) i++; break; }
      }
      continue;
    }
    files.push(a);
  }
  if (!scripts.length && files.length) scripts.push(files.shift());
  if (inPlace) return { ...D("ask", "sed -i(파일 직접 수정)는 Edit 도구를 쓰거나 확인이 필요하다"), files };
  if (scriptFile) return { ...D("ask", "sed -f 스크립트 파일은 내용을 판정할 수 없다"), files };
  if (!sandbox && !scripts.every(isSafeSedScript)) return { ...D("ask", "sed 스크립트에 명령 실행·파일 쓰기(e·w·r 등)가 있을 수 있다"), files };
  return { ...NONE, files };
}

// 허용 규칙에 있는 조회 명령 가운데 파일을 쓰거나 다른 프로그램을 실행하는 옵션
function classifyReaderOptions(base, a) {
  if (base === "sort" && a.some((x) => /^-[^-]*o/.test(x) || /^--(o|ou|out|outp|outpu|output|com|comp|compr|compre|compres|compress|compress-)/.test(x))) return D("ask", "sort 출력 파일·압축 프로그램 옵션은 확인이 필요하다");
  if (base === "uniq" && a.filter((x) => !/^-/.test(x)).length > 1) return D("ask", "uniq의 두 번째 인자는 출력 파일이다");
  if (base === "tree" && a.some((x) => x === "-o" || /^-o./.test(x))) return D("ask", "tree -o는 파일을 쓴다");
  if (base === "find" && a.some((x) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(x))) return D("ask", "find의 실행·삭제·파일 쓰기 동작은 확인이 필요하다");
  if (base === "date" && a.some((x) => /^-s|^--set/.test(x))) return D("ask", "시스템 시간 변경은 확인이 필요하다");
  return NONE;
}

// 단순 명령이 쓰는 경로(리다이렉션 제외)
function writeTargets(base, a) {
  const pos = a.filter((x) => !/^-/.test(x));
  const opt = (re) => { const out = []; for (let i = 0; i < a.length; i++) { const m = re.exec(a[i]); if (m) out.push(m[1] || a[i + 1] || ""); } return out; };
  if (base === "cp" || base === "install") { const t = opt(/^(?:-t|--target-directory)(?:=(.+))?$/); return t.length ? t : pos.slice(-1); }
  if (["mv", "ln", "tee", "touch", "mkdir", "rm", "rmdir", "truncate", "chmod", "chown", "rsync"].includes(base)) return [...pos, ...opt(/^(?:-t|--target-directory)(?:=(.+))?$/)];
  if (base === "dd") return a.filter((x) => x.startsWith("of=")).map((x) => x.slice(3));
  return [];
}

const DB_CLIENTS = new Set(["psql", "pg_dump", "pg_dumpall", "pg_restore", "pgcli"]);
// 파이프 안에서 함께 써도 allow를 막지 않는 순수 필터(파일 인자 없이 표준 입력만 읽을 때)
const FILTERS = new Set(["head", "tail", "jq", "grep", "wc", "sort", "uniq", "cut", "tr", "cat", "column", "nl", "true"]);

const worst = (...rs) => rs.reduce((w, r) => (RANK[r.decision] && (!RANK[w.decision] || RANK[r.decision] > RANK[w.decision]) ? r : w), rs[0]);

// 단순 명령 하나(리다이렉션 포함)를 판정한다: 동작 판정 + 쓰기 대상 + .env 와일드카드 읽기.
export function classifySegment(rawWords, ctx = {}, redirects = []) {
  const primary = classifyCommand(rawWords, ctx);
  const { words } = normalize(rawWords);
  const extra = [];
  for (const r of redirects) {
    if (!r.op.includes(">")) continue;
    if (/&$/.test(r.op) && /^(\d+|-)$/.test(r.target)) continue; // >&2 같은 fd 복제
    extra.push(classifyWriteTarget(r.target, ctx.cwd));
  }
  if (words.length) {
    const [h, ...a] = words;
    const base = h.replace(/^.*\//, "");
    for (const t of writeTargets(base, a)) extra.push(classifyWriteTarget(t, ctx.cwd));
    extra.push(classifyReaderOptions(base, a));
    if (base === "git") {
      let i = 0;
      while (i < a.length && /^-/.test(a[i])) { if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(a[i])) i++; i++; }
      const sub = a[i];
      const rest = a.slice(i + 1);
      if (sub === "mv" || sub === "rm") for (const p of rest.filter((x) => !/^-/.test(x))) extra.push(classifyWriteTarget(p, ctx.cwd));
      if (["diff", "log", "show", "format-patch"].includes(sub) && rest.some((x) => /^--output(=|$)|^-o/.test(x) || (sub === "format-patch" && /^--output-directory/.test(x)))) extra.push(D("ask", "git 출력 파일 옵션은 확인이 필요하다"));
    }
    if (READERS.has(base)) {
      let files = a.filter((x) => !/^-/.test(x));
      if (base === "sed") files = primary.files ?? [];
      else if (PATTERN_FIRST.has(base) && !a.some((x) => /^-(e|f)$|^--(regexp|file|expression)/.test(x))) files = files.slice(1);
      if (files.some(globMayReadSecret)) extra.push(D("deny", "와일드카드가 .env 비밀 파일을 가리킬 수 있다"));
    }
  }
  const { files: _f, ...p } = primary;
  return extra.length ? worst(p, ...extra) : p;
}

function classifyCommand(rawWords, ctx = {}) {
  const { words } = normalize(rawWords);
  if (!words.length) return NONE;
  const [h, ...a] = words;
  const base = h.replace(/^.*\//, "");
  if (base === "gh") return classifyGh(a);
  if (base === "git") {
    // git -C <dir>, -c k=v 같은 전역 옵션 건너뛰기
    let i = 0;
    while (i < a.length && /^-/.test(a[i])) { if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(a[i])) i++; i++; }
    if (a[i] === "push") return classifyGitPush(a.slice(i + 1), ctx);
    return NONE;
  }
  if (base === "vercel") return classifyVercel(a);
  if (base === "prisma") return classifyPrisma(a);
  if (base === "supabase") return /^(db|migration)$/.test(a[0] ?? "") && /^(push|reset|repair|dump|lint)$/.test(a[1] ?? "") ? D("ask", "Supabase DB 작업은 승인 절차를 따른다") : NONE;
  if (DB_CLIENTS.has(base)) return D("ask", "DB 클라이언트 접속은 승인 절차를 따른다");
  if (base === "node" || base === "bun") {
    const i = a.findIndex((x) => !/^-/.test(x));
    if (i >= 0) return classifyScript(a[i], a.slice(i + 1));
    return NONE;
  }
  if (base === "npm" && (a[0] === "run" || a[0] === "run-script") && NPM_SCRIPTS[a[1]]) return classifyScript(NPM_SCRIPTS[a[1]], a.slice(2));
  if ((base === "bash" || base === "sh" || base === "zsh") && a[0] === "-c" && a[1] !== undefined) return { ...decide(a[1], ctx), nested: true };
  if (base === "eval") return { ...decide(a.join(" "), ctx), nested: true };
  if (base === "sed") return classifySed(a);
  if (FILTERS.has(base)) return D("filter", "");
  return NONE;
}

const RANK = { deny: 3, ask: 2 };
export function decide(command, ctx = {}) {
  let parsed;
  try { parsed = parseShell(String(command)); } catch { return NONE; }
  // `cd 경로`를 따라 이후 명령의 작업 폴더를 맞춘다(쓰기 대상 판정용, 근사치).
  let cwd = ctx.cwd;
  const results = parsed.segments.map((s) => {
    const r = classifySegment(s.words, { ...ctx, cwd }, s.redirects);
    if (s.words[0] === "cd" && s.words.length <= 2) {
      const t = s.words[1];
      if (!t || t.startsWith("~") || t.includes("$")) cwd = undefined;
      else cwd = t.startsWith("/") ? posix.normalize(t) : posix.join(cwd ?? "", t);
    }
    return { seg: s, r };
  });
  for (const sub of parsed.substs) results.push({ seg: { words: [], redirects: [] }, r: { ...decide(sub, ctx), nested: true } });
  // deny > ask
  let worst = null;
  for (const { r } of results) if (RANK[r.decision] && (!worst || RANK[r.decision] > RANK[worst.decision])) worst = r;
  if (worst) return D(worst.decision, worst.reason);
  // allow: 모든 단순 명령이 가드 허용 또는 필터이고, 가드 허용이 하나 이상, 치환·변수·파일 리다이렉션·해석 실패 없음
  if (parsed.unsafe || parsed.hasVar || parsed.substs.length) return NONE;
  const fileRedirect = parsed.segments.some((s) => s.redirects.some((r) => !(r.target === "/dev/null" || /^&?\d$|^-$/.test(r.target) || r.op === "<<" || r.op === "<<-" || r.op === "<<<" || /&$/.test(r.op) && /^\d$/.test(r.target))));
  if (fileRedirect) return NONE;
  const allowed = results.filter(({ r }) => r.decision === "allow");
  if (!allowed.length) return NONE;
  const ok = results.every(({ seg, r }) => r.decision === "allow" || (r.decision === "filter" && filterOnStdin(seg.words)));
  if (!ok) return NONE;
  return D("allow", allowed.map(({ r }) => r.reason).filter((v, i, arr) => arr.indexOf(v) === i).join(", "));
}
// 필터가 파일을 직접 읽지 않을 때만(파이프 입력 처리) 함께 허용한다. 파일 읽기는 권한 규칙(Read 규칙)이 판단한다.
function filterOnStdin(words) {
  const { words: w } = normalize(words);
  const [h, ...a] = w;
  if (h === "jq") return a.filter((x) => !/^-/.test(x)).length <= 1;
  if (h === "grep") return a.filter((x) => !/^-/.test(x)).length <= 1 && !a.some((x) => /^-[a-zA-Z]*r|^--recursive/.test(x));
  if (h === "true") return true;
  return a.every((x) => /^-/.test(x) || /^\d+$/.test(x));
}

// ── 훅 진입점 ───────────────────────────────────────────────────────────────────────────────────────────────
async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  let req;
  try { req = JSON.parse(input); } catch { return; }
  if (req.tool_name !== "Bash") return;
  const command = req.tool_input?.command;
  if (typeof command !== "string" || !command.trim()) return;
  const r = decide(command, { cwd: req.cwd });
  if (!r.decision || r.decision === "filter") return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: r.decision, permissionDecisionReason: `MJU-GUARD ${r.decision}: ${r.reason}` } }) + "\n");
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url).pathname); } catch { return false; } })();
if (isMain) {
  main().catch(() => { /* 판정 없음: 규칙과 모드가 결정 */ }).finally(() => process.exit(0));
}
MJU_EOF
chmod 644 /etc/claude-code/managed-settings.json /opt/mju/permission-guard.mjs
chmod 755 /opt/mju/session-init.sh
echo "installed managed-settings $(sha256sum /etc/claude-code/managed-settings.json | cut -c1-12), session-init, permission-guard $(sha256sum /opt/mju/permission-guard.mjs | cut -c1-12)"
exit 0
