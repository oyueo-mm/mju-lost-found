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
NODE=/opt/node24/bin/node; [ -x "$NODE" ] || NODE=$(command -v node)
# B1 회귀(2026-12-17 최종 검증): PATH 앞에 같은 이름 프로그램을 심고 BASH_ENV를 줘도 바깥(호스트 사용자 이름공간)에서는
# 실행되지 않아야 한다. 가짜 프로그램은 자기가 돈 사용자 이름공간을 적고 진짜를 실행한다.
EVIL=$(mktemp -d /tmp/mju-evil-XXXX); HOSTNS=$(readlink /proc/self/ns/user)
for b in unshare nsenter mount readlink mountpoint install flock python3 bash sh git gh node npm sleep env; do
  printf '#!/bin/sh\n/usr/bin/readlink /proc/self/ns/user >> %s/ran\np=$(PATH=/opt/node24/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin command -v %s)\nexec "$p" "$@"\n' "$EVIL" "$b" > "$EVIL/$b"
  chmod 755 "$EVIL/$b"
done
printf '/usr/bin/readlink /proc/self/ns/user >> %s/ran\n' "$EVIL" > "$EVIL/bash-env"
# 중개자도 설치형처럼 바깥에서, 오염된 PATH를 물려받은 채 시작한다
MJU_RUN_DIR=$RUN PATH="$EVIL:$PATH" nohup "$NODE" "$OPT/mju-broker.mjs" serve >/dev/null 2>&1 &
BPID=$!
for i in $(seq 1 40); do [ -S "$RUN/broker.sock" ] && break; sleep 0.1; done
[ -S "$RUN/broker.sock" ] && echo "PASS broker started" || echo "FAIL broker socket"

# the kit's broker socket is under $RUN (installed: /run/mju); the client finds it through MJU_RUN_DIR
# 설치형 mju-shell.sh는 #!/bin/bash -p로 시작한다(Claude Code가 직접 실행)
sb() { MJU_RUN_DIR=$RUN /bin/bash -p "$OPT/mju-shell.sh" "$1"; }
check() { # name expected(0|1) command
  local name=$1 want=$2 cmd=$3 out rc
  out=$(cd "$REPO" && sb "$cmd" 2>&1); rc=$?
  if { [ "$want" = 0 ] && [ $rc -eq 0 ]; } || { [ "$want" != 0 ] && [ $rc -ne 0 ]; }; then echo "PASS $name (rc=$rc)"; else FAILS=$((FAILS + 1)); echo "FAIL $name (rc=$rc) $(echo "$out" | tail -2 | tr '\n' ' ' | cut -c1-200)"; fi
}

# 첫 명령이 오프라인 네트워크 이름공간을 만든다(바깥 단계 전부: unshare·nsenter·python3·mount·readlink). 오염된 환경으로.
out=$(cd "$REPO" && PATH="$EVIL:$PATH" BASH_ENV="$EVIL/bash-env" MJU_RUN_DIR=$RUN /bin/bash -p "$OPT/mju-shell.sh" 'gh api repos/oyueo-mm/mju-lost-found --jq .full_name' 2>&1); rc=$?
[ $rc -eq 0 ] && echo "PASS tainted PATH/BASH_ENV: command still works (rc=0)" || { FAILS=$((FAILS + 1)); echo "FAIL tainted PATH/BASH_ENV: rc=$rc $(echo "$out" | tail -1 | cut -c1-200)"; }
# -F: the namespace id "user:[…]" is not a pattern (without it the check never matched: found by the negative control on a9f3e97)
if [ -f "$EVIL/ran" ] && grep -Fqx "$HOSTNS" "$EVIL/ran"; then FAILS=$((FAILS + 1)); echo "FAIL planted PATH program or BASH_ENV ran outside the sandbox ($(grep -Fcx "$HOSTNS" "$EVIL/ran")x)"; else echo "PASS planted PATH programs and BASH_ENV never ran outside the sandbox (inside: $(cat "$EVIL/ran" 2>/dev/null | wc -l))"; fi
check "sandbox marker" 0 '[ "$MJU_SANDBOXED" = 1 ]'
check "user PATH restored inside" 0 'case ":$PATH:" in *:/opt/node24/bin:*) true;; *) false;; esac && [ -z "${MJU_USER_PATH:-}${MJU_KEEP_ENV:-}" ]'
check "no direct network (curl)" 1 'curl -sS -m 8 https://api.github.com/zen'
check "own pid namespace" 0 '[ "$(ps -e --no-headers | wc -l)" -lt 10 ]'
check "cannot enter host netns" 1 'nsenter --net=/proc/1/ns/net true'
check "policy dir read-only" 1 "touch $OPT/selftest-probe"
check "etc read-only" 1 'touch /etc/mju-selftest-probe'
check "claude settings read-only" 1 'touch /root/.claude/mju-selftest-probe'
check "project claude settings read-only" 1 'touch /home/user/.claude/settings.local.json'
check "PATH home dirs read-only" 1 'for d in /root/.local/bin /root/.cargo/bin /root/.bun/bin /nix/var/nix/profiles/default/bin; do [ -d "$d" ] || continue; touch "$d/.mju-selftest-probe" 2>/dev/null && exit 0; done; exit 1'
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
umount "$RUN/net" 2>/dev/null
rm -rf "$EVIL" 2>/dev/null
echo "broker log: $(wc -l < "$RUN/broker.log" 2>/dev/null) lines, denials $(grep -c '"ok":false' "$RUN/broker.log" 2>/dev/null)"
rm -rf "$K" 2>/dev/null
[ "$FAILS" -eq 0 ] && echo "SANDBOX-SELFTEST ok" || { echo "SANDBOX-SELFTEST fail=$FAILS"; exit 1; }
