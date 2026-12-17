#!/usr/bin/env bash
# MJU Find 클라우드 세션 초기화(고정본). 환경 Setup script가 /opt/mju/session-init.sh로 설치하고
# 관리 설정(managed-settings.json)의 SessionStart 훅이 실행한다. 저장소의 셸 스크립트·설정은 실행하지 않는다
# (저장소 변경이 곧바로 세션 시작 코드가 되지 않게). 저장소 코드를 실행하는 단계(prisma generate·next typegen)는
# 세션 격리(mju-sandbox.sh: 오프라인·정책 파일 읽기 전용)에서 돌린다. 네트워크가 필요한 단계(npm ci --ignore-scripts,
# git fetch)는 네트워크 중개자와 같은 검사(mju-broker.mjs exec)로 바깥에서 돌린다. 비밀값을 읽지 않으며 항상 exit 0.
# 출력은 요약 한 블록이다. 상세 로그는 /tmp/mju-init/*.log.
set -uo pipefail
LOG=/tmp/mju-init; mkdir -p "$LOG"
res=()
note() { res+=("$1"); }

# 0) 세션 격리·네트워크 중개자(docs/operations/HARDENING.md). 이 스크립트가 격리 안에서 돌면 설정이 잘못된 것이다.
if [ "${MJU_SANDBOXED:-}" = "1" ]; then echo "MJU-INIT sandbox=MISCONFIGURED(초기화 훅이 격리 안에서 실행됨: 중개자를 시작할 수 없다)"; fi
SBX=/opt/mju/mju-sandbox.sh
BRK=/opt/mju/mju-broker.mjs
sandbox() { if [ -f "$SBX" ] && [ ! -e /etc/mju/sandbox-off ]; then bash "$SBX" "$1"; else bash -c "$1"; fi; }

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

# 2-1) 네트워크 중개자 시작(격리 안의 gh·git push·npm install은 이것을 거친다) + 오프라인 네임스페이스 준비
if [ -f "$BRK" ] && [ ! -e /etc/mju/sandbox-off ]; then
  node "$BRK" ensure >/dev/null 2>&1 && note "broker=ok" || note "broker=FAIL"
  sandbox "true" >/dev/null 2>&1 && note "sandbox=on" || note "sandbox=FAIL"
elif [ -e /etc/mju/sandbox-off ]; then note "sandbox=off(소유자 설정)"; else note "sandbox=missing"; fi
net() { if [ -f "$BRK" ] && [ ! -e /etc/mju/sandbox-off ]; then node "$BRK" exec "$@"; else "$@"; fi; }

# 3) 의존성(lockfile 해시가 같으면 생략). 저장소 .npmrc가 있으면 설치하지 않는다(레지스트리·git 경로 변경 방지).
stamp=node_modules/.mju-lock-sha256
want=$(cat package-lock.json package.json | sha256sum | cut -d' ' -f1)
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ]; then note "npm_ci=skip"
elif [ -e .npmrc ]; then note "npm_ci=SKIP(.npmrc 있음)"
elif net npm ci --ignore-scripts --no-audit --no-fund >"$LOG/npm-ci.log" 2>&1; then echo "$want" > "$stamp"; note "npm_ci=ok"
else note "npm_ci=FAIL(log $LOG/npm-ci.log)"; echo "MJU-INIT ${res[*]}"; tail -5 "$LOG/npm-ci.log"; exit 0; fi

# 4) 전체 git 이력(정책 보관 테스트가 과거 커밋을 읽음). 중개자 검사(로컬 git 설정 허용 목록, 훅 끔)를 거친다.
if [ "$(git -c core.fsmonitor=false rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
  if [ -f "$BRK" ] && [ ! -e /etc/mju/sandbox-off ]; then node "$BRK" exec git fetch --unshallow --quiet >"$LOG/unshallow.log" 2>&1; else git fetch --unshallow --quiet >"$LOG/unshallow.log" 2>&1; fi && note "history=unshallowed" || note "history=FAIL"
else note "history=full"; fi

# 5) 생성물(저장소 의존성 코드 실행: 격리 안에서)
sandbox "cd '$repo' && npx --no-install prisma generate --config prisma7.config.ts" >"$LOG/prisma.log" 2>&1 && note "prisma=ok" || note "prisma=FAIL(log $LOG/prisma.log)"
sandbox "cd '$repo' && npx --no-install next typegen" >"$LOG/typegen.log" 2>&1 && note "typegen=ok" || note "typegen=FAIL(log $LOG/typegen.log)"

# 6) 관리 설정 적용 여부(파일 존재·해시만 확인)
if [ -f /etc/claude-code/managed-settings.json ]; then note "managed=$(sha256sum /etc/claude-code/managed-settings.json | cut -c1-12)"; else note "managed=missing"; fi
if [ -f /opt/mju/permission-guard.mjs ]; then note "guard=$(sha256sum /opt/mju/permission-guard.mjs | cut -c1-12)"; else note "guard=missing"; fi

# 7) 설치된 정책이 vercel 최신과 같은지(2026-12-16, YachtLab 시작 브리핑처럼 불일치를 세션 시작 때 드러낸다). 저장소 코드는
#    실행하지 않고 vercel의 env-setup.sh 머리말 해시와 설치 파일 해시만 비교한다(bootstrap.mjs status와 같은 기준).
hdr=$(git show origin/vercel:scripts/cloud/env-setup.sh 2>/dev/null | grep -m1 '^# managed-settings sha256(12)=')
if [ -n "$hdr" ]; then
  stale=()
  for pair in managed-settings:/etc/claude-code/managed-settings.json session-init:/opt/mju/session-init.sh permission-guard:/opt/mju/permission-guard.mjs mju-run:/opt/mju/mju-run.mjs mju-broker:/opt/mju/mju-broker.mjs mju-sandbox:/opt/mju/mju-sandbox.sh mju-shell:/opt/mju/mju-shell.sh; do
    k=${pair%%:*}; f=${pair#*:}
    want=$(printf '%s\n' "$hdr" | grep -o "$k sha256(12)=[0-9a-f]\{12\}" | cut -d= -f2)
    have=""; [ -f "$f" ] && have=$(sha256sum "$f" | cut -c1-12)
    if [ -n "$want" ] && [ "$want" != "$have" ]; then stale+=("$k"); fi
  done
  if [ ${#stale[@]} -eq 0 ]; then note "policy=latest"; else note "policy=behind(${stale[*]})"; fi
else note "policy=unknown"; fi

echo "MJU-INIT ${res[*]}"
case " ${res[*]} " in *" policy=behind("*) echo "정책 설치본이 vercel보다 뒤처짐: 판정은 설치본 기준으로 계속된다. 갱신은 node scripts/cloud/bootstrap.mjs loader 출력으로 환경 Setup script 교체(PERMISSIONS.md 9장)";; esac
echo "다음: bash scripts/ci/verify.sh --skip-install [--skip-build] | 인수인계: docs/operations/handover.md"
exit 0
