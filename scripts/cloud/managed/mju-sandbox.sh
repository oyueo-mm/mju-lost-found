#!/usr/bin/env bash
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
set -u
cmd=${1-}
RUN=/run/mju
NET=$RUN/net
LOUP=/opt/mju/lo-up.py

fail() { echo "MJU-SANDBOX: $1" >&2; exit 125; }
[ -n "$cmd" ] || fail "실행할 명령이 없다"
command -v unshare >/dev/null && command -v nsenter >/dev/null || fail "unshare·nsenter가 없어 격리할 수 없다"

# 공유 오프라인 네트워크 네임스페이스(처음 한 번). 백그라운드 서버(localhost)를 다음 명령이 쓸 수 있게 공유한다.
if ! mountpoint -q "$NET" 2>/dev/null; then
  install -d -m 700 "$RUN" 2>/dev/null
  exec 9>"$RUN/net.lock" || fail "$RUN/net.lock을 열 수 없다"
  flock 9
  if ! mountpoint -q "$NET" 2>/dev/null; then
    : > "$NET" && unshare --net="$NET" true || fail "오프라인 네트워크 네임스페이스를 만들지 못했다"
    if [ -f "$LOUP" ]; then nsenter --net="$NET" python3 "$LOUP" >/dev/null 2>&1 || echo "MJU-SANDBOX: loopback을 켜지 못했다(localhost 서버 불가)" >&2; fi
  fi
  exec 9>&-
fi

# 읽기 전용으로 잠글 경로. 새 마운트 네임스페이스에서 바깥 권한으로 잠근 뒤 사용자 네임스페이스로 들어가므로
# 안에서는 다시 쓰기 가능으로 바꾸거나(remount) 풀(umount) 수 없다(MNT_LOCK_READONLY).
RO="/etc /usr /opt /bin /sbin /lib /lib32 /lib64 /libx32 /boot /run/mju /var/log/mju-guard /root/.claude /root/.claude.json \
/root/.config/gh /root/.config/git /root/.gitconfig /root/.npmrc /root/.ccr /root/.ssh /root/.netrc /root/.git-credentials \
/root/.bashrc /root/.profile /root/.bash_profile /usr/local/bin"
RW="/root/.claude/shell-snapshots"

export MJU_SANDBOXED=1 MJU_SANDBOX_CMD="$cmd" MJU_SANDBOX_RO="$RO" MJU_SANDBOX_RW="$RW"
# 네트워크 네임스페이스 파일은 $RUN 안의 마운트라, 아래에서 $RUN을 (재귀 없이) 다시 붙이면 가려진다(자체 시험 2026-12-17:
# nsenter EINVAL). 잠그기 전에 열어 둔 fd로 들어간다. fd는 격리 명령을 실행하기 직전에 닫는다.
exec 8<"$NET" || fail "$NET을 열 수 없다"
# shellcheck disable=SC2016
exec unshare -m --propagation private -- /bin/bash -c '
set -u
for p in $MJU_SANDBOX_RO; do
  [ -e "$p" ] || continue
  r=$(readlink -f -- "$p") || continue
  mount --bind "$r" "$r" 2>/dev/null && mount -o remount,bind,ro "$r" 2>/dev/null || { echo "MJU-SANDBOX: $p 잠금 실패" >&2; exit 125; }
done
for p in $MJU_SANDBOX_RW; do
  [ -d "$p" ] || continue
  mount --bind "$p" "$p" 2>/dev/null && mount -o remount,bind,rw "$p" 2>/dev/null || true
done
c=$MJU_SANDBOX_CMD
unset MJU_SANDBOX_CMD MJU_SANDBOX_RO MJU_SANDBOX_RW
export PATH="/opt/mju/netbin:${PATH:-/usr/bin:/bin}"
exec nsenter --net=/proc/self/fd/8 -- unshare -r -p -f --kill-child --mount-proc -- /bin/bash -c "exec 8<&-; $c"
'
