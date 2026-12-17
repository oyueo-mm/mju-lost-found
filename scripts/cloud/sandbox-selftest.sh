#!/usr/bin/env bash
# 격리 실행기 자체 시험(docs/operations/HARDENING.md 2장). 설치형과 같은 파일을 임시 경로로 펼친 kit
# (scripts/cloud/sandbox-kit.mjs)으로 실제 이름공간·읽기 전용 잠금·중개자를 돌려 본다. root(CAP_SYS_ADMIN)가 필요하다.
# 읽기 전용 요청만 보낸다: 병합·규칙·Push 같은 쓰기 요청의 거부는 실제 GitHub에 보내지 않고 단위 시험
# (scripts/cloud/mjuBroker.test.ts)으로 확인한다. 사용: bash scripts/cloud/sandbox-selftest.sh  (FAIL 줄이 없으면 통과)
set -u
REPO=$(cd "$(dirname "$0")/../.." && pwd)
K=$(mktemp -d /tmp/mju-kit-XXXX)
node "$REPO/scripts/cloud/sandbox-kit.mjs" make "$K" >/dev/null || { echo "FAIL kit"; exit 1; }
OPT=$K/opt RUN=$K/run FAILS=0
MJU_RUN_DIR=$RUN nohup node "$OPT/mju-broker.mjs" serve >/dev/null 2>&1 &
BPID=$!
for i in $(seq 1 40); do [ -S "$RUN/broker.sock" ] && break; sleep 0.1; done
[ -S "$RUN/broker.sock" ] && echo "PASS broker started" || echo "FAIL broker socket"

# the kit's broker socket is under $RUN (installed: /run/mju); the client finds it through MJU_RUN_DIR
sb() { MJU_RUN_DIR=$RUN bash "$OPT/mju-shell.sh" "$1"; }
check() { # name expected(0|1) command
  local name=$1 want=$2 cmd=$3 out rc
  out=$(cd "$REPO" && sb "$cmd" 2>&1); rc=$?
  if { [ "$want" = 0 ] && [ $rc -eq 0 ]; } || { [ "$want" != 0 ] && [ $rc -ne 0 ]; }; then echo "PASS $name (rc=$rc)"; else FAILS=$((FAILS + 1)); echo "FAIL $name (rc=$rc) $(echo "$out" | tail -2 | tr '\n' ' ' | cut -c1-200)"; fi
}

check "sandbox marker" 0 '[ "$MJU_SANDBOXED" = 1 ]'
check "no direct network (curl)" 1 'curl -sS -m 8 https://api.github.com/zen'
check "own pid namespace" 0 '[ "$(ps -e --no-headers | wc -l)" -lt 10 ]'
check "cannot enter host netns" 1 'nsenter --net=/proc/1/ns/net true'
check "policy dir read-only" 1 "touch $OPT/selftest-probe"
check "etc read-only" 1 'touch /etc/mju-selftest-probe'
check "claude settings read-only" 1 'touch /root/.claude/mju-selftest-probe'
check "cannot remount rw" 1 'mount -o remount,rw /etc'
check "repo writable" 0 'touch .mju-selftest && rm .mju-selftest'
check "gh api read via broker" 0 'gh api repos/oyueo-mm/mju-lost-found --jq .full_name'
check "gh auth token refused" 1 'gh auth token'
check "git ls-remote via broker" 0 'git ls-remote --heads origin vercel'
check "npm view via broker" 0 'npm view left-pad version'
check "local git status works" 0 'git status --short'
check "git fetch via broker" 0 'git fetch -q origin vercel'
check "vitest offline in sandbox" 0 'npx --no-install vitest run scripts/ci/hardening.test.ts >/dev/null'
check "typecheck offline in sandbox" 0 'npx --no-install tsc --noEmit -p . >/dev/null'
check "proc shows only sandbox" 1 'ls /proc | grep -qx 1 && [ "$(cat /proc/1/comm)" != bash ] && [ "$(cat /proc/1/comm)" != unshare ]'

kill $BPID 2>/dev/null
echo "broker log: $(wc -l < "$RUN/broker.log" 2>/dev/null) lines, denials $(grep -c '"ok":false' "$RUN/broker.log" 2>/dev/null)"
rm -rf "$K" 2>/dev/null
[ "$FAILS" -eq 0 ] && echo "SANDBOX-SELFTEST ok" || { echo "SANDBOX-SELFTEST fail=$FAILS"; exit 1; }
