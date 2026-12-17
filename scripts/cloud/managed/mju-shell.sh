#!/usr/bin/env bash
# MJU Find 셸 접두어(고정본, Setup script가 /opt/mju/mju-shell.sh로 설치). 관리 설정 env의 CLAUDE_CODE_SHELL_PREFIX.
# Claude Code는 세션이 실행하는 모든 셸 명령(Bash 도구, 백그라운드 작업, 훅)을 문자열 하나로 이 스크립트에 넘긴다.
#   · 관리 설정의 고정 훅 두 개(세션 초기화, 권한 가드)는 문자열이 정확히 같을 때만 격리 없이 실행한다. 둘 다 /opt/mju의
#     잠긴 파일이고, 초기화는 의존성 설치·중개자 시작에, 가드는 감사 기록·중개자 살리기에 바깥 권한이 필요하다.
#     Bash 도구 명령은 Claude Code가 셸 준비 문장으로 감싸서 넘기므로 같은 글자가 될 수 없다.
#   · 나머지는 모두 mju-sandbox.sh(오프라인·읽기 전용 정책 파일·바깥 권한 없음)에서 실행한다.
# 끄기: 환경 Setup script가 /etc/mju/sandbox-off를 만들면(소유자 결정) 종전처럼 격리 없이 실행한다. 세션은 /etc를 쓸 수 없다.
cmd=${1-}
case "$cmd" in
  "bash /opt/mju/session-init.sh"|"node /opt/mju/permission-guard.mjs") exec /bin/bash -c "$cmd" ;;
esac
if [ -e /etc/mju/sandbox-off ]; then exec /bin/bash -c "$cmd"; fi
exec /bin/bash /opt/mju/mju-sandbox.sh "$cmd"
