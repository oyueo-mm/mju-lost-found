#!/bin/bash -p
# MJU Find 셸 접두어(고정본, Setup script가 /opt/mju/mju-shell.sh로 설치). 관리 설정 env의 CLAUDE_CODE_SHELL_PREFIX.
# Claude Code는 세션이 실행하는 모든 셸 명령(Bash 도구, 백그라운드 작업, 훅)을 문자열 하나로 이 스크립트에 넘긴다.
#   · 관리 설정의 고정 훅 두 개(세션 초기화, 권한 가드)는 문자열이 정확히 같을 때만 격리 없이 실행한다. 둘 다 /opt/mju의
#     잠긴 파일이고, 초기화는 의존성 설치·중개자 시작에, 가드는 감사 기록·중개자 살리기에 바깥 권한이 필요하다.
#     Bash 도구 명령은 Claude Code가 셸 준비 문장으로 감싸서 넘기므로 같은 글자가 될 수 없다.
#   · 나머지는 모두 mju-sandbox.sh(오프라인·읽기 전용 정책 파일·바깥 권한 없음)에서 실행한다.
# 바깥(격리 전) 단계는 환경을 믿지 않는다(2026-12-17 최종 검증 B1: PATH 앞 ~/.local/bin·~/.cargo/bin·~/.bun/bin·/nix는
# 격리 안에서 쓸 수 있어, 같은 이름 파일을 심으면 바깥 root가 실행했다).
#   · bash -p: BASH_ENV·ENV·환경의 셸 함수·SHELLOPTS·BASHOPTS를 읽지 않는다.
#   · PATH는 잠긴 고정 폴더만, 실행 파일은 절대 경로. 실행 파일·라이브러리를 고르는 변수(LD_*·NODE_OPTIONS·PYTHON* 등)는
#     바깥에서 비우고, 격리 안 명령에만 원래 값(과 원래 PATH)을 돌려준다.
# 끄기: 환경 Setup script가 /etc/mju/sandbox-off를 만들면(소유자 결정) 종전처럼 격리 없이 실행한다. 세션은 /etc를 쓸 수 없다.
cmd=${1-}
RISKY="BASH_ENV ENV LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT NODE_OPTIONS NODE_PATH PYTHONPATH PYTHONHOME PYTHONSTARTUP PYTHONUSERBASE PERL5LIB PERL5OPT RUBYOPT RUBYLIB"
# shellcheck disable=SC2086
MJU_KEEP_ENV=$(declare -px $RISKY 2>/dev/null)
MJU_USER_PATH=${PATH-}
# shellcheck disable=SC2086
unset $RISKY
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
NODE=/opt/node24/bin/node; [ -x "$NODE" ] || NODE=/usr/local/bin/node; [ -x "$NODE" ] || NODE=/usr/bin/node
case "$cmd" in
  "bash /opt/mju/session-init.sh") exec /bin/bash -p /opt/mju/session-init.sh ;;
  "node /opt/mju/permission-guard.mjs") exec "$NODE" /opt/mju/permission-guard.mjs ;;
esac
if [ -e /etc/mju/sandbox-off ]; then export PATH="$MJU_USER_PATH"; eval "$MJU_KEEP_ENV"; unset MJU_KEEP_ENV MJU_USER_PATH; exec /bin/bash -c "$cmd"; fi
export MJU_KEEP_ENV MJU_USER_PATH
exec /bin/bash -p /opt/mju/mju-sandbox.sh "$cmd"
