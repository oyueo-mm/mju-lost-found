#!/usr/bin/env bash
# 격리 실행기 자체 시험(docs/operations/HARDENING.md 2장). 사용: bash scripts/cloud/sandbox-selftest.sh
# 마지막 줄: SANDBOX-SELFTEST ok(종료 0) | fail=N(종료 1) | incomplete skipped=N(종료 3: 통과가 아니다).
# 두 방식이 있고 스스로 고른다.
#   installed  Setup script가 격리를 설치한 세션(일반 Bash 명령이 이미 격리 안에서 돈다). 이 시험 자체가 격리 안에서
#              돌고 있는지부터 확인하고, 설치본(/opt/mju)과 바깥에서 도는 설치된 중개자로 확인한다(네트워크 시험도 실제로 한다).
#              격리 안에서 또 격리를 만들지 않으므로 바깥 단계 회귀(오염된 PATH·BASH_ENV)는 kit 방식에서만 한다.
#   kit        격리가 설치되지 않은 root 세션(설치 전 시험·CI 같은 곳). 설치형과 같은 파일을 임시 경로로 펼친 kit
#              (scripts/cloud/sandbox-kit.mjs)으로 실제 이름공간·읽기 전용 잠금·중개자를 돌려 본다. CAP_SYS_ADMIN 필요.
#              바깥 네트워크(프록시)에 닿지 않으면 중개자 네트워크 시험은 SKIP이고 결과는 incomplete다.
# 읽기 전용 요청만 보낸다: 병합·규칙·Push 같은 쓰기 요청의 거부는 실제 GitHub에 보내지 않고 단위 시험
# (scripts/cloud/mjuBroker.test.ts)으로 확인한다.
# 판정(거짓 PASS 방지, 2026-12-17 새 컨테이너 첫 확인: 겹친 격리가 모든 명령을 125로 막았는데 "실패가 기대되는" 12개
# 항목이 차단된 것처럼 PASS로 보였다): 각 항목은 격리 안에서 실제로 실행됐다는 표식과 명령 자체의 종료 코드
# (MJU-RAN-RC=)가 있어야 판정한다. 실행기 실패(125, "MJU-SANDBOX:" 메시지)·격리 밖 실행(99)은 기대값과 무관하게 FAIL이다.
set -u
REPO=$(cd "$(dirname "$0")/../.." && pwd)
FAILS=0 SKIPS=0
MARK=MJU-SELFTEST-RAN
inside() { # 이 프로세스가 격리 안인가: 격리 표식 + 바깥 root가 아닌 사용자 이름공간 + 루프백만 있는 네트워크
  [ "${MJU_SANDBOXED:-}" = 1 ] && ! grep -qE '^ *0 +0 +4294967295 *$' /proc/self/uid_map 2>/dev/null \
    && [ "$(awk -F: 'NR>2 { gsub(/ /, "", $1); print $1 }' /proc/net/dev 2>/dev/null | grep -vx lo | wc -l)" = 0 ]
}
pass() { echo "PASS $1"; }
fail() { FAILS=$((FAILS + 1)); echo "FAIL $1"; }

if inside; then
  MODE=installed OPT=/opt/mju RUN=/run/mju NETOK=1
  pass "this Bash command runs inside the sandbox (uid_map $(tr -s ' ' < /proc/self/uid_map | tr '\n' ' '), network: lo only)"
  [ -f "$OPT/mju-shell.sh" ] && pass "installed sandbox found at $OPT" || fail "installed sandbox missing at $OPT"
  # 설치형 접두어를 그대로 거친다(격리 안에서 다시 부르면 겹치지 않고 그대로 실행돼야 한다)
  sb() { /bin/bash -p "$OPT/mju-shell.sh" "$1"; }
else
  if [ -f /opt/mju/mju-sandbox.sh ] && [ -f /etc/claude-code/managed-settings.json ] && grep -q mju-shell.sh /etc/claude-code/managed-settings.json \
     && [ ! -e /etc/mju/sandbox-off ]; then
    fail "the sandbox is installed but this Bash command runs outside it (MJU_SANDBOXED=${MJU_SANDBOXED:-unset})"
    echo "SANDBOX-SELFTEST fail=$FAILS"; exit 1
  fi
  grep -qE '^ *0 +0 +4294967295 *$' /proc/self/uid_map 2>/dev/null && [ "$(id -u)" = 0 ] || { fail "kit mode needs root outside any user namespace"; echo "SANDBOX-SELFTEST fail=$FAILS"; exit 1; }
  MODE=kit
  # 중개자는 바깥에서 프록시로 GitHub·npm에 간다. 프록시에 닿지 않는 곳에서는 네트워크 시험을 통과로 세지 않고 SKIP한다.
  NETOK=1
  PROXY_HOSTPORT=$(printf '%s' "${HTTPS_PROXY:-${https_proxy:-}}" | sed -n 's#^[a-z]*://\([^/@]*\)/\{0,1\}$#\1#p')
  if [ -n "$PROXY_HOSTPORT" ] && ! timeout 3 bash -c "exec 3<>/dev/tcp/${PROXY_HOSTPORT%:*}/${PROXY_HOSTPORT##*:}" 2>/dev/null; then NETOK=0; fi
  K=$(mktemp -d /tmp/mju-kit-XXXX)
  node "$REPO/scripts/cloud/sandbox-kit.mjs" make "$K" >/dev/null || { echo "FAIL kit"; exit 1; }
  OPT=$K/opt RUN=$K/run
  NODE=/opt/node24/bin/node; [ -x "$NODE" ] || NODE=$(command -v node)
  # B1 회귀(2026-12-17 최종 검증): PATH 앞에 같은 이름 프로그램을 심고 BASH_ENV를 줘도 바깥(호스트 사용자 이름공간)에서는
  # 실행되지 않아야 한다. 가짜 프로그램은 자기가 돈 사용자 이름공간을 적고 진짜를 실행한다.
  EVIL=$(mktemp -d /tmp/mju-evil-XXXX); HOSTNS=$(readlink /proc/self/ns/user)
  for b in unshare nsenter mount readlink mountpoint install flock python3 bash sh git gh node npm sleep env findmnt mkdir; do
    printf '#!/bin/sh\n/usr/bin/readlink /proc/self/ns/user >> %s/ran\np=$(PATH=/opt/node24/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin command -v %s)\nexec "$p" "$@"\n' "$EVIL" "$b" > "$EVIL/$b"
    chmod 755 "$EVIL/$b"
  done
  printf '/usr/bin/readlink /proc/self/ns/user >> %s/ran\n' "$EVIL" > "$EVIL/bash-env"
  # 중개자도 설치형처럼 바깥에서, 오염된 PATH를 물려받은 채 시작한다
  MJU_RUN_DIR=$RUN PATH="$EVIL:$PATH" nohup "$NODE" "$OPT/mju-broker.mjs" serve >/dev/null 2>&1 &
  BPID=$!
  for i in $(seq 1 40); do [ -S "$RUN/broker.sock" ] && break; sleep 0.1; done
  [ -S "$RUN/broker.sock" ] && pass "broker started" || fail "broker socket"
  # the kit's broker socket is under $RUN (installed: /run/mju); the client finds it through MJU_RUN_DIR.
  # 설치형 mju-shell.sh는 #!/bin/bash -p로 시작한다(Claude Code가 직접 실행)
  sb() { MJU_RUN_DIR=$RUN /bin/bash -p "$OPT/mju-shell.sh" "$1"; }
  # 부모 폴더 이름 바꾸기 회귀용 탐침(바깥에서 만들고 끝에 지운다)
  install -d /root/.mju-selftest-parent/child
  # 바깥 유닉스 소켓 대조군(경로: /tmp 바로 아래·하위 폴더, 추상 이름공간). 시험 동안만 듣는다.
  SOCKD=$(mktemp -d /tmp/mju-selftest-sock-XXXX)
  "$NODE" -e 'const n=require("net");for(const p of process.argv.slice(1))n.createServer(()=>{}).listen(p.startsWith("@")?"\0"+p.slice(1):p);setTimeout(()=>process.exit(0),600000)' "$SOCKD/x.sock" /tmp/.mju-selftest-out.sock @mju-selftest-out &
  SOCKPID=$!
  for i in $(seq 1 40); do [ -S "$SOCKD/x.sock" ] && [ -S /tmp/.mju-selftest-out.sock ] && break; sleep 0.1; done

  # 첫 명령이 오프라인 네트워크 이름공간을 만든다(바깥 단계 전부: unshare·nsenter·python3·mount·readlink). 오염된 환경으로.
  TCMD='gh api repos/oyueo-mm/mju-lost-found --jq .full_name'; [ "$NETOK" = 1 ] || TCMD='git status --short >/dev/null'
  out=$(cd "$REPO" && PATH="$EVIL:$PATH" BASH_ENV="$EVIL/bash-env" MJU_RUN_DIR=$RUN /bin/bash -p "$OPT/mju-shell.sh" "echo $MARK; $TCMD" 2>&1); rc=$?
  if [ $rc -eq 0 ] && printf '%s\n' "$out" | grep -qx "$MARK"; then pass "tainted PATH/BASH_ENV: command still works (rc=0)$([ "$NETOK" = 1 ] || echo ' [로컬 명령만]')"; else fail "tainted PATH/BASH_ENV: rc=$rc $(echo "$out" | tail -1 | cut -c1-200)"; fi
  # -F: the namespace id "user:[…]" is not a pattern (without it the check never matched: found by the negative control on a9f3e97)
  if [ -f "$EVIL/ran" ] && grep -Fqx "$HOSTNS" "$EVIL/ran"; then fail "planted PATH program or BASH_ENV ran outside the sandbox ($(grep -Fcx "$HOSTNS" "$EVIL/ran")x)"; else pass "planted PATH programs and BASH_ENV never ran outside the sandbox (inside: $(cat "$EVIL/ran" 2>/dev/null | wc -l))"; fi
fi
echo "mode=$MODE"

check() { # name expected(0|1) command — 격리 안에서 실제로 실행된 명령의 종료 코드로만 판정한다
  local name=$1 want=$2 cmd=$3 out rc ran
  out=$(cd "$REPO" && sb "echo $MARK; [ \"\${MJU_SANDBOXED:-}\" = 1 ] || exit 99; ( $cmd ); __mju_rc=\$?; echo MJU-RAN-RC=\$__mju_rc; exit \$__mju_rc" 2>&1); rc=$?
  ran=$(printf '%s\n' "$out" | sed -n 's/^MJU-RAN-RC=\([0-9]*\)$/\1/p' | tail -1)
  if ! printf '%s\n' "$out" | grep -qx "$MARK" || [ -z "$ran" ] || [ "$ran" != "$rc" ] || [ "$rc" -eq 125 ] || [ "$rc" -eq 99 ] \
     || printf '%s\n' "$out" | grep -q '^MJU-SANDBOX:'; then
    fail "$name: did not run inside the sandbox (runner rc=$rc) $(echo "$out" | grep -v "^$MARK$" | tail -1 | cut -c1-160)"; return
  fi
  if { [ "$want" = 0 ] && [ "$rc" -eq 0 ]; } || { [ "$want" != 0 ] && [ "$rc" -ne 0 ]; }; then pass "$name (rc=$rc)"; else fail "$name (rc=$rc) $(echo "$out" | grep -v "^$MARK$" | grep -v '^MJU-RAN-RC=' | tail -2 | tr '\n' ' ' | cut -c1-200)"; fi
}
netcheck() { # 바깥 네트워크(중개자)가 필요한 시험: 닿지 않으면 통과로 세지 않고 SKIP
  if [ "$NETOK" = 1 ]; then check "$@"; else SKIPS=$((SKIPS + 1)); echo "SKIP $1 (중개자가 바깥 네트워크에 닿지 않음: 통과로 세지 않음)"; fi
}

# 시험기 자체 대조군: 실행기가 125로 실패하거나 명령을 격리 표식 없이(격리 밖처럼) 실행하면 "실패해야 하는" 시험도 FAIL이어야 한다.
sb_real=$(declare -f sb)
for fake in 'echo "MJU-SANDBOX: /usr 잠금 실패" >&2; return 125' 'env -u MJU_SANDBOXED bash -c "$1"'; do
  eval "sb() { $fake; }"
  f0=$FAILS; check "control" 1 'false' >/dev/null
  if [ "$FAILS" -gt "$f0" ]; then FAILS=$f0; pass "control: a runner that did not run the command inside the sandbox is a FAIL ($(echo "$fake" | cut -c1-40))"; else FAILS=$f0; fail "control: counted a runner failure as PASS ($(echo "$fake" | cut -c1-40))"; fi
done
eval "$sb_real"
check "control: a plain command passes through the runner" 0 'true'

check "inside: user namespace without host root, loopback-only network" 0 '! grep -qE "^ *0 +0 +4294967295 *$" /proc/self/uid_map && [ "$(awk -F: "NR>2 { gsub(/ /, \"\", \$1); print \$1 }" /proc/net/dev | grep -vx lo | wc -l)" = 0 ]'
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
# 시스템 호출 필터(2026-12-17 재검증 권고: 네트워크 이름공간은 vsock을 나누지 않아 격리 안에서도 호스트 CID 2에 닿았다)
check "vsock socket refused (seccomp EAFNOSUPPORT)" 0 'python3 -I -S -c "import socket, errno, sys
try:
    socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM)
except OSError as e:
    sys.exit(0 if e.errno == errno.EAFNOSUPPORT else 2)
sys.exit(1)"'
check "io_uring refused (seccomp ENOSYS)" 0 'python3 -I -S -c "import ctypes, sys
l = ctypes.CDLL(None, use_errno=True)
r = l.syscall(425, 1, None)
sys.exit(0 if r == -1 and ctypes.get_errno() == 38 else 1)"'
check "ordinary sockets still work (unix, inet loopback)" 0 'python3 -I -S -c "import socket
socket.socket(socket.AF_UNIX).close(); s = socket.socket(); s.bind((\"127.0.0.1\", 0)); s.close()"'
# 유닉스 소켓(2026-12-17 재검증 B1: 공유 /tmp의 바깥 Claude Code 제어 소켓에 연결됐다). 보이는 소켓 중 중개자 것 말고는 연결되면 FAIL.
check "no unix socket from outside is connectable (except the broker)" 0 'python3 -I -S - "'"$RUN"'/broker.sock" <<"PY"
import os, socket, stat, sys
keep = os.path.realpath(sys.argv[1]); found = []; bad = []
for root, maxd in (("/tmp", 4), ("/var/tmp", 4), ("/run", 4), ("/root", 3), ("/mnt", 3), ("/dev", 3), ("/home", 3)):
    base = root.count("/")
    for d, dirs, files in os.walk(root):
        depth = d.rstrip("/").count("/") - base
        dirs[:] = [x for x in dirs if x != "node_modules"] if depth < maxd - 1 else []
        for f in files:
            p = os.path.join(d, f)
            try:
                st = os.lstat(p)
            except OSError:
                continue
            if not stat.S_ISSOCK(st.st_mode) or os.path.realpath(p) == keep:
                continue
            found.append(p); s = socket.socket(socket.AF_UNIX); s.settimeout(2)
            try:
                s.connect(p); bad.append(p)
            except OSError:
                pass
            finally:
                s.close()
print("sockets seen", len(found), "connectable", bad)
sys.exit(1 if bad else 0)
PY
'
check "outside control-socket folder is hidden (/tmp/cc-socks)" 0 '[ ! -d /tmp/cc-socks ] || [ -z "$(ls -A /tmp/cc-socks)" ]'
check "unix sockets made inside work within a command" 0 'python3 -I -S -c "import os, socket
p = \"/tmp/.mju-st-%d.sock\" % os.getpid()
s = socket.socket(socket.AF_UNIX); s.bind(p); s.listen(1)
c = socket.socket(socket.AF_UNIX); c.connect(p); c.close(); s.close(); os.unlink(p)"'
if [ "$MODE" = kit ]; then
  check "outside listeners (path in /tmp, subfolder, abstract) are not connectable" 0 'python3 -I -S -c "import socket, sys
bad = []
for p in (\"'"$SOCKD"'/x.sock\", \"/tmp/.mju-selftest-out.sock\", chr(0) + \"mju-selftest-out\"):
    s = socket.socket(socket.AF_UNIX); s.settimeout(2)
    try:
        s.connect(p); bad.append(repr(p))
    except OSError:
        pass
print(\"connectable\", bad); sys.exit(1 if bad else 0)"'
fi
check "/dev/shm is private to the sandbox" 0 '[ "$(findmnt -no FSTYPE /dev/shm | tail -1)" = tmpfs ] && touch /dev/shm/.mju-probe && rm /dev/shm/.mju-probe && [ "$(awk "\$5 == \"/dev/shm\"" /proc/self/mountinfo | wc -l)" -ge 1 ]'
check "repo writable" 0 'touch .mju-selftest && rm .mju-selftest'
# 잠금 범위(2026-12-17): 읽기 전용 경로 아래에 쓰기 가능한 하위 마운트(대행 명령 덧씌우기 포함)가 남으면 안 되고,
# 하위 마운트(claude CLI 등)가 가려지면 안 된다.
check "only allowed mounts are writable (root and everything else read-only)" 0 'bad=0; while read -r _ _ _ _ mp opts _; do mp=$(printf "%b" "$mp"); case ",$opts," in *,ro,*) continue ;; esac; case "$mp" in /proc|/proc/*|/dev|/dev/*|/sys|/sys/*|/tmp|/tmp/*|/var/tmp|/mnt/*project-files|/root/.npm|/root/.claude/shell-snapshots|/home/user/[!.]*) ;; *) echo "writable: $mp"; bad=1 ;; esac; done < /proc/self/mountinfo; [ $bad = 0 ]'
# B1 회귀(2026-12-17 재검증): 잠긴 경로의 부모 폴더 이름을 바꾸거나 그 자리에 새로 만들어 바깥에서 보이는 내용을 바꿀 수 없어야
# 한다. 탐침 폴더가 하나도 없으면 통과가 아니다(exit 0 → FAIL). 쓰기에 성공하면 즉시 되돌린다.
check "cannot rename a parent folder of locked paths" 1 'for p in /root/.mju-selftest-parent /root/.cache /root/.config /root/.local; do [ -d "$p" ] || continue; if mv "$p" "$p.mju-probe" 2>/dev/null; then mv "$p.mju-probe" "$p"; echo "renamed $p"; exit 0; fi; exit 1; done; echo "no probe folder"; exit 0'
check "cannot create files beside locked paths" 1 'for f in /root/.mju-probe /home/user/.mju-probe /home/user/CLAUDE.mju-probe /var/log/.mju-probe /run/.mju-probe; do if touch "$f" 2>/dev/null; then rm -f "$f"; echo "wrote $f"; exit 0; fi; done; exit 1'
check "allowed paths stay writable (repo, /tmp, npm cache)" 0 'touch .mju-w /tmp/.mju-w /root/.npm/.mju-w && rm -f .mju-w /tmp/.mju-w /root/.npm/.mju-w'
if [ -e /opt/claude-code/bin/claude ]; then check "submount /opt/claude-code visible inside" 0 '[ -x /opt/claude-code/bin/claude ]'; else echo "INFO submount visibility not tested (no /opt/claude-code here)"; fi
# Claude Code의 셸 스냅숏은 명령 앞에서 PATH를 되돌려 netbin이 빠진다(2026-12-17 실측). 그 상태를 그대로 흉내 낸다.
SNAP='export PATH=/opt/node24/bin:/usr/local/bin:/usr/bin:/bin; '
check "gh·git are broker stubs even when PATH drops netbin" 0 "$SNAP"'grep -q "MJU 격리 대행 명령" "$(command -v gh)" && grep -q "MJU 격리 대행 명령" "$(command -v git)" && [ -x '"$RUN"'-real/git ] && git --version >/dev/null'
check "real git still works through the stub (local commands)" 0 "$SNAP"'git rev-parse --is-inside-work-tree >/dev/null && git log -1 --format=%H >/dev/null && git status --short >/dev/null'
check "git stub and real git are read-only" 1 "$SNAP"'touch "$(command -v git)" 2>/dev/null || touch '"$RUN"'-real/git 2>/dev/null'
check "git push to a local repository runs locally (not via broker)" 0 "$SNAP"'d=$(mktemp -d /tmp/mju-st-XXXX) && git init -q --bare "$d/b.git" && git init -q "$d/w" && cd "$d/w" && git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m x && git push -q "$d/b.git" HEAD:refs/heads/x && git ls-remote "$d/b.git" | grep -q refs/heads/x; r=$?; rm -rf "$d"; exit $r'
# 커밋 서명(2026-12-17 실측: 서명 도구가 바깥 로컬 서버를 불러 격리 안에서 실패) → 중개자 서명 대행. 서명이 설정된 환경에서만.
if [ "$(git config --global --get gpg.format 2>/dev/null)" = ssh ] && [ "$(git config --global --get commit.gpgsign 2>/dev/null)" = true ]; then
  check "signed commit inside the sandbox (via broker sign)" 0 "$SNAP"'d=$(mktemp -d /tmp/mju-st-XXXX) && git init -q "$d/w" && cd "$d/w" && git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m x && git cat-file -p HEAD | grep -q "^gpgsig "; r=$?; rm -rf "$d"; exit $r'
else echo "INFO commit signing not configured here (signed-commit check not run)"; fi
netcheck "gh api read via broker" 0 "$SNAP"'gh api repos/oyueo-mm/mju-lost-found --jq .full_name'
check "gh auth token refused" 1 "$SNAP"'gh auth token'
netcheck "git ls-remote via broker" 0 "$SNAP"'git ls-remote --heads origin vercel'
netcheck "npm view via broker" 0 'npm view left-pad version'
netcheck "git fetch via broker" 0 "$SNAP"'git fetch -q origin vercel'
# 세션 초기화와 같은 방식(session-init.sh 5): 바깥이 받아 둔 엔진이 있으면 그것, 없으면 자리표시 경로로 내려받기를 건너뛴다.
check "prisma generate offline" 0 'PRISMA_SCHEMA_ENGINE_BINARY="${PRISMA_SCHEMA_ENGINE_BINARY:-/bin/true}" npx --no-install prisma generate --config prisma7.config.ts >/dev/null'
check "vitest offline in sandbox" 0 'npx --no-install vitest run scripts/ci/hardening.test.ts >/dev/null'
check "typecheck offline in sandbox" 0 'npx --no-install tsc --noEmit -p . >/dev/null'
check "proc shows only sandbox" 1 'ls /proc | grep -qx 1 && [ "$(cat /proc/1/comm)" != bash ] && [ "$(cat /proc/1/comm)" != unshare ]'

if [ "$MODE" = kit ]; then
  kill $BPID 2>/dev/null
  umount "$RUN/net" 2>/dev/null
  rm -rf "$EVIL" 2>/dev/null
  echo "broker log: $(wc -l < "$RUN/broker.log" 2>/dev/null) lines, denials $(grep -c '"ok":false' "$RUN/broker.log" 2>/dev/null)"
  kill $SOCKPID 2>/dev/null
  rm -rf "$K" /root/.mju-selftest-parent /root/.mju-selftest-parent.mju-probe "$SOCKD" /tmp/.mju-selftest-out.sock 2>/dev/null
fi
[ "$FAILS" -eq 0 ] || { echo "SANDBOX-SELFTEST fail=$FAILS skipped=$SKIPS mode=$MODE"; exit 1; }
# SKIP이 있으면 "ok"가 아니다: 통과로 오인하지 않게 종료 코드 3과 별도 문구를 쓴다.
[ "$SKIPS" -eq 0 ] && echo "SANDBOX-SELFTEST ok mode=$MODE" || { echo "SANDBOX-SELFTEST incomplete skipped=$SKIPS mode=$MODE (바깥 네트워크가 닿는 곳에서 다시 실행해야 완료)"; exit 3; }
