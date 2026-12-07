@AGENTS.md

# Claude Code 전용 메모

운영 안전 정책과 프로젝트 규칙의 원본은 위에서 불러온 `AGENTS.md`다(Codex와 공용). 여기에는 Claude Code에만 해당하는 내용만 둔다.

- 모든 설명·질문·진행 보고·최종 보고는 한국어로 한다. 보고 형식은 `AGENTS.md` "보고 정책"(일반 작업은 완료·검증 결과·차단 요소·사용자가 할 일)을 따른다.
- Claude Code Web(클라우드) 세션: `.claude/settings.json`의 SessionStart 훅이 Node 24·`npm ci`·`prisma generate`·`next typegen`을 준비한다. 세션에는 운영 비밀값과 Vercel 토큰이 없으며 배포는 GitHub Actions가 한다. 절차는 `docs/CLOUD_DEVELOPMENT.md`.
- 클라우드 세션에서 PR은 Create PR 버튼 또는 `gh api`(REST)로 만든다. `gh pr`은 프록시가 막는다. PR 대상 브랜치는 `vercel`이며 `main`은 쓰지 않는다.
- 권한(2026-12-08 정비, `claude -p`로 실제 판정 검증): `.claude/settings.json`이 일상 작업(조회, git, 테스트·린트·빌드, `src/` `docs/` `scripts/` 편집)을 자동 승인하고, 시크릿 파일 읽기·배포 승인·병합·보안 설정 변경은 deny다. 로컬 전용 추가 규칙은 `.claude/settings.local.json`(커밋 안 함, 클라우드는 읽지 않음).
  - GitHub 조회는 `node scripts/dev/gh-get.mjs repos/oyueo-mm/...` (GET 전용, `--pick=a.b`). `gh api`는 자동 승인 대상이 아니다.
  - 자동 승인은 복합 명령(`;`, `&&`, 파이프, 반복문)의 **모든 부분**이 규칙에 맞아야 한다. 단일 명령과 Read/Grep/Glob 도구를 쓰고, `| node -e` 후처리는 피한다.
  - deny 패턴은 명령 텍스트 전체에 적용된다. 커밋 메시지나 지시문에 `/environments`, `auth.json` 같은 문자열을 넣으면 거부된다.
- **프로젝트 스레드(claude.ai 프로젝트에서 시작한 클라우드 세션)는 저장소 밖(`/home/claude`)에서 시작한다.** 이때 저장소의 `.claude/settings.json`(SessionStart 훅, 자동 승인·deny 규칙)은 적용되지 않는다(2026-12-08 실측). 시작 시 `CLAUDE_PROJECT_DIR=$PWD bash scripts/cloud/session-start.sh`를 저장소에서 한 번 실행하고, 명령마다 `export PATH=/opt/node24/bin:$PATH`(이미지에 Node 24 있음, `verify.sh`는 자동 전환). deny 규칙이 없으므로 위 승인 정책을 스스로 지킨다.
- 실제 모델·Effort·5시간 한도 상태는 `get_session`(`session_context.model`, `effort_level`, `last_served_model`, `rate_limit_info`)으로 확인한다. PR을 만들면 `subscribe_pr_activity`로 구독하고 턴을 끝낸다(폴링 금지).
- 로컬 Windows 세션: Vitest는 PowerShell에서 실행한다. Git Bash에서 `vercel curl /경로`, `vercel api /경로`는 `MSYS_NO_PATHCONV=1`이 필요하다.
