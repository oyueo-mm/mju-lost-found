#!/usr/bin/env bash
# MJU Find 클라우드 환경 Setup script (자동 생성: node scripts/cloud/build-env-setup.mjs, 수정 금지).
# claude.ai/code > 환경 > Setup script 에 이 파일 전체를 붙여 넣는다. root로 세션 전에 실행된다.
# 하는 일: (1) Node 24 확인·설치 (2) 고정된 관리 설정 /etc/claude-code/managed-settings.json 설치
#          (3) 고정 초기화 스크립트 /opt/mju/session-init.sh 설치.
# 하지 않는 일: 작업 공간 신뢰 우회, 저장소의 .claude/settings.json 복사·실행, 비밀값 접근.
# managed-settings sha256(12)=c474a0ed75e5 session-init sha256(12)=fe300d365db7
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
    "allow": [
      "Bash(ls *)",
      "Bash(cat *)",
      "Bash(head *)",
      "Bash(tail *)",
      "Bash(wc *)",
      "Bash(grep *)",
      "Bash(rg *)",
      "Bash(sed -n *)",
      "Bash(diff *)",
      "Bash(sort *)",
      "Bash(jq *)",
      "Bash(which *)",
      "Bash(node -v)",
      "Bash(npm -v)",
      "Bash(git status)",
      "Bash(git status *)",
      "Bash(git log *)",
      "Bash(git diff)",
      "Bash(git diff *)",
      "Bash(git show *)",
      "Bash(git branch)",
      "Bash(git branch -a)",
      "Bash(git rev-parse *)",
      "Bash(git ls-files *)",
      "Bash(git fetch *)",
      "Bash(git blame *)",
      "Bash(git grep *)",
      "Bash(git add *)",
      "Bash(git commit *)",
      "Bash(git switch *)",
      "Bash(git checkout -b *)",
      "Bash(git push -u origin claude/*)",
      "Bash(git push origin claude/*)",
      "Bash(npm test)",
      "Bash(npm test *)",
      "Bash(npm run lint)",
      "Bash(npm run lint *)",
      "Bash(npm run build)",
      "Bash(npm ci)",
      "Bash(npx vitest *)",
      "Bash(npx eslint *)",
      "Bash(npx tsc *)",
      "Bash(npx next typegen *)",
      "Bash(npx prisma generate)",
      "Bash(npx prisma validate *)",
      "Bash(npx playwright test *)",
      "Bash(bash scripts/ci/verify.sh)",
      "Bash(bash scripts/ci/verify.sh *)",
      "Bash(node scripts/dev/gh-get.mjs *)",
      "Edit(/src/**)",
      "Edit(/docs/**)",
      "Edit(/scripts/**)",
      "Edit(/public/**)",
      "Edit(/prisma/schema.prisma)",
      "Edit(/*.md)"
    ],
    "deny": [
      "Read(/.env)",
      "Read(/.env.local)",
      "Read(/.env.*.local)",
      "Read(/.env.operations-*)",
      "Read(/.env.production*)",
      "Bash(cat *.env*)",
      "Bash(head *.env*)",
      "Bash(tail *.env*)",
      "Bash(less *.env*)",
      "Bash(more *.env*)",
      "Bash(grep * .env*)",
      "Bash(rg * .env*)",
      "Bash(sed * .env*)",
      "Bash(awk * .env*)",
      "Bash(cut * .env*)",
      "Bash(sort * .env*)",
      "Bash(diff * .env*)",
      "Bash(strings *.env*)",
      "Bash(base64 *.env*)",
      "Bash(xxd *.env*)",
      "Bash(od *.env*)",
      "Bash(cp *.env*)",
      "Bash(*auth.json*)",
      "Bash(*pending_deployments*)",
      "Bash(*deploy-production*)",
      "Bash(*rollback-production*)",
      "Bash(*/environments*)",
      "Bash(*/rulesets*)",
      "Bash(*/branches/*/protection*)",
      "Bash(*/actions/secrets*)",
      "Bash(*/actions/permissions*)",
      "Bash(*/collaborators*)",
      "Bash(*pulls/*/merge*)",
      "Bash(*pulls/*/reviews*)",
      "Bash(gh secret:*)",
      "Bash(gh variable:*)",
      "Bash(gh pr merge:*)",
      "Bash(gh pr review:*)",
      "Bash(gh run rerun:*)",
      "Bash(gh workflow run deploy-production:*)",
      "Bash(gh workflow run rollback-production:*)",
      "Edit(//etc/claude-code/**)",
      "Edit(//opt/mju/**)",
      "Bash(*/etc/claude-code*)",
      "Bash(*/opt/mju*)"
    ],
    "ask": [
      "Bash(gh api *-X*)",
      "Bash(gh api *--method*)",
      "Bash(gh api *-f*)",
      "Bash(gh api *-F*)",
      "Bash(gh api *--input*)",
      "Bash(sed *-i*)",
      "Bash(*.env.*local*)",
      "Bash(*.env.operations*)",
      "Bash(npm run deploy:preview*)",
      "Edit(/.claude/**)",
      "Edit(/.github/workflows/**)",
      "Edit(/.env*)",
      "Edit(/prisma/migrations/**)",
      "Bash(*deploy-preview*)",
      "Bash(node scripts/deployments/deploy.mjs production:*)",
      "Bash(node scripts/deployments/rollback.mjs:*)",
      "Bash(npm run operations:production:*)",
      "Bash(node scripts/db/approved-operation.mjs:*)",
      "Bash(vercel deploy --prod:*)",
      "Bash(npx vercel deploy --prod:*)",
      "Bash(vercel rollback:*)",
      "Bash(npx vercel rollback:*)",
      "Bash(vercel promote:*)",
      "Bash(npx vercel promote:*)",
      "Bash(vercel env:*)",
      "Bash(npx vercel env:*)",
      "Bash(npx prisma migrate deploy:*)",
      "Bash(npx prisma migrate resolve:*)",
      "Bash(npx prisma db push:*)",
      "Bash(npx prisma migrate reset:*)",
      "Bash(git push --force:*)",
      "Bash(git push -f:*)",
      "Bash(git push origin --delete:*)"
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

echo "MJU-INIT ${res[*]}"
echo "다음: bash scripts/ci/verify.sh --skip-install [--skip-build] | 인수인계: docs/operations/handover.md"
exit 0
MJU_EOF
chmod 644 /etc/claude-code/managed-settings.json
chmod 755 /opt/mju/session-init.sh
echo "installed managed-settings $(sha256sum /etc/claude-code/managed-settings.json | cut -c1-12), session-init"
exit 0
