#!/bin/bash -p
# MJU Find 세션 격리 실행기(고정본, Setup script가 /opt/mju/mju-sandbox.sh로 설치). 사용: mju-sandbox.sh '<셸 명령>'
# 관리 설정의 CLAUDE_CODE_SHELL_PREFIX(/opt/mju/mju-shell.sh)가 세션의 모든 Bash 명령을 이 스크립트로 넘긴다.
#
# 격리(docs/operations/SESSION-SANDBOX.md):
#   네트워크  모든 명령이 공유 오프라인 네트워크 네임스페이스(/run/mju/net, loopback만)에서 돈다. 클라우드 프록시가
#             소유자 GitHub 자격 증명을 넣어 주는 바깥 네트워크에는 닿지 않는다. 네트워크가 필요한 gh·git·npm은
#             PATH 앞의 /opt/mju/netbin 대행 명령이 중개자(/run/mju/broker.sock, mju-broker.mjs)에 요청하고, 중개자가
#             권한 가드의 허용 판정을 받은 명령만 바깥에서 실행한다.
#   권한      새 사용자 네임스페이스(바깥 root 권한 없음)라 다른 네임스페이스로 돌아가거나(setns) 마운트를 풀 수 없다.
#   파일      정책·실행 파일(/etc /usr /opt /bin /lib* /run/mju, 감사 기록, ~/.claude, gh·git·npm 설정, 프록시 설정)은
#             읽기 전용으로 잠긴다. 저장소·/tmp·/mnt/project-files·~/.npm 캐시는 그대로 쓴다.
#   프로세스  새 PID 네임스페이스(바깥 프로세스를 보거나 ptrace할 수 없다). 셸 스냅숏 폴더만 쓰기 허용.
# 네임스페이스를 만들 수 없으면 실행하지 않는다(실패 닫힘, 종료 코드 125).
# 격리 전 단계는 바깥 root로 돈다: PATH는 잠긴 고정 폴더만, 파이썬은 -I -S, 위험 변수는 비운다(mju-shell.sh 머리말,
# 2026-12-17 최종 검증 B1). 격리 안 명령에는 mju-shell.sh가 넘긴 원래 PATH(MJU_USER_PATH)와 변수(MJU_KEEP_ENV)를 돌려준다.
set -u
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
unset BASH_ENV ENV LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT NODE_OPTIONS NODE_PATH PYTHONPATH PYTHONHOME PYTHONSTARTUP PYTHONUSERBASE PERL5LIB PERL5OPT RUBYOPT RUBYLIB
cmd=${1-}
RUN=/run/mju
NET=$RUN/net
LOUP=/opt/mju/lo-up.py
PY=/usr/bin/python3; [ -x "$PY" ] || PY=/usr/local/bin/python3

fail() { echo "MJU-SANDBOX: $1" >&2; exit 125; }
[ -n "$cmd" ] || fail "실행할 명령이 없다"
command -v unshare >/dev/null && command -v nsenter >/dev/null || fail "unshare·nsenter가 없어 격리할 수 없다"

# 격리 안 명령 앞에 붙는 준비 문장: fd 8 닫기, 원래 PATH(앞에 대행 명령)와 변수 복원, 바깥이 받아 둔 Prisma 스키마 엔진
# (격리는 오프라인이라 prisma CLI가 엔진을 내려받지 못한다: session-init.sh 4-1). 값은 환경 변수로만 넘긴다.
# shellcheck disable=SC2016
PRE='exec 8<&-; export PATH="/opt/mju/netbin:${MJU_USER_PATH:-/opt/node24/bin:/usr/local/bin:/usr/bin:/bin}"; eval "${MJU_KEEP_ENV:-}"; unset MJU_USER_PATH MJU_KEEP_ENV; if [ -z "${PRISMA_SCHEMA_ENGINE_BINARY:-}" ] && [ -x /run/mju/prisma/schema-engine ]; then export PRISMA_SCHEMA_ENGINE_BINARY=/run/mju/prisma/schema-engine; fi; '

# 이미 격리 안이면(격리된 명령이 mju-shell.sh·mju-sandbox.sh를 다시 부른 경우: 자체 시험, 잘못 설정된 초기화) 겹쳐 만들지
# 않고 그대로 실행한다. 겹쳐 만들면 잠긴 마운트를 다시 붙이지 못해 모든 명령이 125로 멈췄다(2026-12-17 새 컨테이너 실측).
# 세 조건이 모두 맞아야 한다: 격리 표시, 바깥 root가 아닌 사용자 이름공간(uid_map이 전체 범위가 아님), 이 네트워크
# 이름공간에 루프백만 있음. 바깥(자격 증명이 닿는 곳)에서는 셋째 조건이 맞지 않으므로 격리를 건너뛰지 않는다.
if [ "${MJU_SANDBOXED:-}" = 1 ] && ! grep -qE '^ *0 +0 +4294967295 *$' /proc/self/uid_map 2>/dev/null \
   && [ "$(awk -F: 'NR>2 { gsub(/ /, "", $1); print $1 }' /proc/net/dev 2>/dev/null | grep -vx lo | wc -l)" = 0 ]; then
  exec /bin/bash -c "$PRE$cmd"
fi

# 공유 오프라인 네트워크 네임스페이스(처음 한 번). 백그라운드 서버(localhost)를 다음 명령이 쓸 수 있게 공유한다.
if ! mountpoint -q "$NET" 2>/dev/null; then
  install -d -m 700 "$RUN" 2>/dev/null
  exec 9>"$RUN/net.lock" || fail "$RUN/net.lock을 열 수 없다"
  flock 9
  if ! mountpoint -q "$NET" 2>/dev/null; then
    : > "$NET" && unshare --net="$NET" true || fail "오프라인 네트워크 네임스페이스를 만들지 못했다"
    if [ -f "$LOUP" ]; then nsenter --net="$NET" "$PY" -I -S "$LOUP" >/dev/null 2>&1 || echo "MJU-SANDBOX: loopback을 켜지 못했다(localhost 서버 불가)" >&2; fi
  fi
  exec 9>&-
fi

# 읽기 전용으로 잠글 경로. 새 마운트 네임스페이스에서 바깥 권한으로 잠근 뒤 사용자 네임스페이스로 들어가므로
# 안에서는 다시 쓰기 가능으로 바꾸거나(remount) 풀(umount) 수 없다(MNT_LOCK_READONLY).
# 맨 앞의 "/"가 파일 시스템 전체를 읽기 전용으로 잠근다(2026-12-17 재검증 B1: 경로 단위로만 잠그면 격리 안 코드가 잠긴 경로의
# 부모 폴더 이름을 바꾸고 같은 이름으로 새 폴더를 만들어 바깥에서 보이는 ~/.claude·~/.gitconfig·~/.local/bin 내용을 바꿀 수
# 있었다). 그 뒤의 개별 경로는 이중 잠금이다(마운트 지점이 되어 이름을 바꿀 수 없다).
RO="/ /etc /usr /opt /bin /sbin /lib /lib32 /lib64 /libx32 /boot /run/mju /var/log/mju-guard /root/.claude /root/.claude.json \
/root/.config/gh /root/.config/git /root/.gitconfig /root/.npmrc /root/.ccr /root/.ssh /root/.netrc /root/.git-credentials \
/root/.bashrc /root/.profile /root/.bash_profile /usr/local/bin \
/root/.local/bin /root/.cargo/bin /root/.bun/bin /nix /home/user/.claude /home/user/.mcp.json"
# /home/user/.claude는 프로젝트 설정(settings.local.json의 env·hooks·helper)이 격리 안 쓰기로 바뀌지 않게 잠근다(없으면 만든다).
[ -e /home/user/.claude ] || install -d -m 755 /home/user/.claude 2>/dev/null
# 쓰기를 다시 여는 경로(그 밖은 모두 읽기 전용): 임시 폴더, 프로젝트 공유 폴더, 저장소(/home/user 아래 점으로 시작하지 않는
# 폴더: 붙인 저장소들), npm 캐시(무결성 해시로 검사됨), 셸 스냅숏. 각각 마운트 지점이 되어 이름을 바꿀 수 없고, 부모는 읽기 전용이다.
# /dev·/proc는 잠그지 않는다(/proc는 격리 안에서 새로 붙인다).
[ -d /root/.npm ] || install -d -m 755 /root/.npm 2>/dev/null
RW="/tmp /var/tmp /mnt/project-files /root/.npm /root/.claude/shell-snapshots"
for d in /home/user/*; do case "$d" in *[[:space:]]*) continue ;; esac; [ -d "$d" ] && [ ! -L "$d" ] && RW="$RW $d"; done
# 격리 안에서 쓸 대행 명령용 폴더는 / 를 잠그기 전에 만든다(잠근 뒤에는 /run이 읽기 전용).
install -d -m 755 /run/mju-real 2>/dev/null

# 시스템 호출 필터(vsock·io_uring 차단, mju-seccomp.py). 없으면 실행하지 않는다(실패 닫힘).
SECCOMP=/opt/mju/mju-seccomp.py
[ -f "$SECCOMP" ] && [ -x "$PY" ] || fail "시스템 호출 필터($SECCOMP)나 python3가 없다"
export MJU_SANDBOXED=1 MJU_SANDBOX_CMD="$cmd" MJU_SANDBOX_RO="$RO" MJU_SANDBOX_RW="$RW" MJU_SANDBOX_PRE="$PRE" MJU_SANDBOX_PY="$PY" MJU_SANDBOX_SECCOMP="$SECCOMP"
# 네트워크 네임스페이스 파일은 $RUN 안의 마운트라, 아래에서 $RUN을 (재귀 없이) 다시 붙이면 가려진다(자체 시험 2026-12-17:
# nsenter EINVAL). 잠그기 전에 열어 둔 fd로 들어간다. fd는 격리 명령을 실행하기 직전에 닫는다.
exec 8<"$NET" || fail "$NET을 열 수 없다"
# shellcheck disable=SC2016
exec unshare -m --propagation private -- /bin/bash -p -c '
set -u
# 경로가 지금 보이는 마운트의 id(열린 fd의 mnt_id = mountinfo의 id)
mid() { sed -n "s/^mnt_id:[[:space:]]*//p" /proc/self/fdinfo/7 7<"$1" 2>/dev/null; }
for p in $MJU_SANDBOX_RO; do
  [ -e "$p" ] || continue
  r=$(readlink -f -- "$p") || continue
  # 재귀(--rbind): 비재귀 bind는 (1) /opt/claude-code 같은 하위 마운트를 가리고(실측 2026-12-17: 격리 안에서 claude CLI가
  # 사라져 권한 하네스가 ENOENT), (2) 하위 마운트가 있는 /usr를 다시 붙일 때 EINVAL로 실패할 수 있다.
  # /run/mju만 재귀 없이 붙여 오프라인 네트워크 이름공간 파일 마운트를 가린다.
  # "/"는 다시 붙이지 않고 이 마운트 이름공간의 사본을 읽기 전용으로 바꾼다(위에 붙이면 프로세스 루트에서 보이지 않는다).
  case "$r" in
    /) true ;;
    /run/mju) mount --bind "$r" "$r" 2>/dev/null ;;
    *) mount --rbind "$r" "$r" 2>/dev/null ;;
  esac && mount -o remount,bind,ro "$r" 2>/dev/null || { echo "MJU-SANDBOX: $p 잠금 실패" >&2; exit 125; }
  [ "$r" = /run/mju ] && continue
  # 하위 마운트도 모두 읽기 전용으로(쓰기 가능한 하위 마운트가 잠금을 우회하지 못하게). 못 잠그면 실행하지 않는다(실패 닫힘).
  # 대상은 방금 붙인 마운트(그 경로를 연 fd의 mnt_id: 재사용될 수 있는 id의 크기 순서에 기대지 않는다)의 자손뿐이다.
  # 다른 마운트에 덮여 경로로 닿지 않는 마운트(옛 마운트 아래 가려진 것)는 격리 안에서도 닿지 않으므로 건너뛴다.
  top=$(mid "$r"); [ -n "$top" ] || { echo "MJU-SANDBOX: $p 마운트 확인 실패" >&2; exit 125; }
  declare -A P M
  while read -r id par _ _ mp _; do P[$id]=$par; M[$id]=$(printf "%b" "$mp"); done < /proc/self/mountinfo
  for id in "${!P[@]}"; do
    [ "$id" = "$top" ] && continue
    a=$id n=0
    while [ -n "${P[$a]:-}" ] && [ "$a" != "$top" ] && [ "${P[$a]}" != "$a" ] && [ $n -lt 200 ]; do a=${P[$a]}; n=$((n + 1)); done
    [ "$a" = "$top" ] || continue
    mp=${M[$id]}
    # /proc(격리 안에서 새로 붙임)·/dev(장치·공유 메모리)는 잠그지 않고, /sys는 가능한 만큼만 읽기 전용으로 바꾼다.
    case "$mp" in
      /proc|/proc/*|/dev|/dev/*) continue ;;
      /sys|/sys/*) mount -o remount,bind,ro "$mp" 2>/dev/null; continue ;;
    esac
    if [ -d "$mp" ] || [ -f "$mp" ]; then [ "$(mid "$mp")" = "$id" ] || continue; fi
    mount -o remount,bind,ro "$mp" 2>/dev/null || { echo "MJU-SANDBOX: $mp 하위 마운트 잠금 실패" >&2; exit 125; }
  done
  unset P M top
done
# 쓰기를 다시 연다: 재귀로 붙여 그 아래의 잠긴 마운트는 읽기 전용 그대로 두고, 맨 위 마운트만 쓰기 가능으로 바꾼다.
for p in $MJU_SANDBOX_RW; do
  [ -d "$p" ] || continue
  r=$(readlink -f -- "$p") || continue
  mount --rbind "$r" "$r" 2>/dev/null && mount -o remount,bind,rw "$r" 2>/dev/null || echo "MJU-SANDBOX: $p 쓰기 열기 실패(읽기 전용으로 남음)" >&2
done
# 대행 명령 덧씌우기(2026-12-17 실측): Claude Code의 셸 스냅숏이 명령 앞에서 PATH를 되돌려 PATH 앞의 /opt/mju/netbin이 사라진다
# (격리 안 gh·git fetch가 프록시 loopback ECONNREFUSED). PATH와 무관하게 진짜 gh·git 자리에서 대행 명령이 실행되도록 그 파일
# 위에 덧씌운다. 진짜 git은 /run/mju-real/git(읽기 전용 tmpfs)로 옮겨 대행 명령이 호출한다. 실패하면 알리고 계속한다(기능만 잃음).
ov_fail() { echo "MJU-SANDBOX: 대행 명령 덧씌우기 실패($1): gh·git 네트워크 명령이 동작하지 않는다" >&2; }
if [ -x /opt/mju/netbin/git ] && [ -x /opt/mju/netbin/gh ]; then
  g=$(readlink -f -- /usr/bin/git)
  if [ -d /run/mju-real ] && mount -t tmpfs -o mode=755,nosuid,nodev tmpfs /run/mju-real 2>/dev/null \
     && : > /run/mju-real/git && mount --bind "$g" /run/mju-real/git 2>/dev/null && mount -o remount,bind,ro /run/mju-real/git 2>/dev/null \
     && mount -o remount,ro /run/mju-real 2>/dev/null; then
    mount --bind /opt/mju/netbin/git "$g" 2>/dev/null || ov_fail git
  else ov_fail git-real; fi
  for gh in /usr/local/bin/gh /usr/bin/gh /opt/node24/bin/gh; do
    [ -f "$gh" ] && { mount --bind /opt/mju/netbin/gh "$(readlink -f -- "$gh")" 2>/dev/null || ov_fail "$gh"; }
  done
fi
# 커밋 서명 도구(중개자가 처음 고정한 경로, /run/mju/signer) 위에 서명 대행 명령을 덧씌운다: 서명 도구는 바깥 네트워크의 로컬
# 서버가 필요해 격리 안에서는 실패한다. 덧씌운 마운트도 잠긴 원본의 읽기 전용을 물려받는다.
s=$(head -n 1 /run/mju/signer 2>/dev/null)
if [ -n "$s" ] && [ -f "$s" ] && [ -x /opt/mju/netbin/code-sign ]; then mount --bind /opt/mju/netbin/code-sign "$s" 2>/dev/null || ov_fail code-sign; fi
# 작업 폴더를 새 마운트 위에서 다시 찾는다(이전 작업 폴더는 붙이기 전의, 이제 읽기 전용인 마운트를 가리킨다).
cd -- "$PWD" 2>/dev/null || cd /
# 유닉스 소켓 가리기(2026-12-17 재검증 B1: 공유 /tmp에 바깥 Claude Code 제어 소켓 /tmp/cc-socks/<pid>.sock이 보이고 연결됐다).
# 경로 소켓은 읽기 전용 마운트 위에서도 연결된다(쓰기 권한 검사가 소켓에는 읽기 전용 파일 시스템을 따지지 않는다). 그래서
# (1) 바깥 서비스가 소켓을 두는 폴더(/tmp/cc-socks, /run/sandbox-telemetry)는 빈 읽기 전용 tmpfs로 덮어 나중에 생기는 소켓도
# 가리고, (2) 그 밖에 지금 보이는 소켓 파일은 /dev/null을 덮어 연결할 수 없게 한다. 중개자 소켓(/run/mju/broker.sock)만 남긴다.
# 추상 이름공간 소켓은 네트워크 이름공간별이라 오프라인 이름공간에서 바깥 것에 닿지 않는다. 명령마다 새 격리라 매번 다시 찾는다.
# 못 가리면 실행하지 않는다(실패 닫힘).
for d in /tmp/cc-socks /run/sandbox-telemetry; do
  [ -d "$d" ] || continue
  mount -t tmpfs -o ro,nosuid,nodev,noexec,mode=0755 tmpfs "$d" 2>/dev/null || { echo "MJU-SANDBOX: $d 가리기 실패" >&2; exit 125; }
done
keep=$(readlink -f /run/mju/broker.sock 2>/dev/null)
while IFS= read -r -d "" s; do
  [ "$s" = "$keep" ] && continue
  mount --bind /dev/null "$s" 2>/dev/null || { echo "MJU-SANDBOX: 소켓 $s 가리기 실패" >&2; exit 125; }
done < <( { find /tmp /var/tmp /run -maxdepth 4 -type s -print0; find /root /mnt /dev -maxdepth 3 -type s -print0; find /home -maxdepth 3 -path "*/node_modules" -prune -o -type s -print0; } 2>/dev/null )
# /dev/shm은 바깥과 공유하지 않는다(격리마다 새 tmpfs). 못 붙이면 실행하지 않는다.
if [ -d /dev/shm ]; then mount -t tmpfs -o nosuid,nodev,mode=1777 tmpfs /dev/shm 2>/dev/null || { echo "MJU-SANDBOX: /dev/shm 분리 실패" >&2; exit 125; }; fi
c=$MJU_SANDBOX_PRE$MJU_SANDBOX_CMD
py=$MJU_SANDBOX_PY sc=$MJU_SANDBOX_SECCOMP
unset MJU_SANDBOX_CMD MJU_SANDBOX_RO MJU_SANDBOX_RW MJU_SANDBOX_PRE MJU_SANDBOX_PY MJU_SANDBOX_SECCOMP
exec nsenter --net=/proc/self/fd/8 -- unshare -r -p -f --kill-child --mount-proc -- "$py" -I -S "$sc" /bin/bash -c "$c"
'
