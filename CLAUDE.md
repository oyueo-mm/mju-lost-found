@AGENTS.md

# Claude Code 전용 메모

운영 안전 정책과 프로젝트 규칙의 원본은 위에서 불러온 `AGENTS.md`다(Codex와 공용). 여기에는 Claude Code에만 해당하는 내용만 둔다.

- 모든 설명·질문·진행 보고·최종 보고는 한국어로 한다. 보고 형식은 `AGENTS.md` "보고 정책"(일반 작업은 완료·검증 결과·차단 요소·사용자가 할 일)을 따른다.
- Claude Code Web(클라우드) 세션: `.claude/settings.json`의 SessionStart 훅이 Node 24·`npm ci`·`prisma generate`·`next typegen`을 준비한다. 세션에는 운영 비밀값과 Vercel 토큰이 없으며 배포는 GitHub Actions가 한다. 절차는 `docs/CLOUD_DEVELOPMENT.md`.
- 클라우드 세션에서 PR은 Create PR 버튼 또는 `gh api`(REST)로 만든다. `gh pr`은 프록시가 막는다. PR 대상 브랜치는 `vercel`이며 `main`은 쓰지 않는다.
- 권한: 클라우드는 Setup script가 설치한 관리 설정과 권한 가드(`/opt/mju/permission-guard.mjs`)가, 로컬은 `.claude/settings.json`과 PC 관리 훅이 적용된다. 조회·검색, 코드 수정, 테스트·빌드·린트, 의존성 설치, `claude/*` 커밋·Push, `gh api` 조회, 이 저장소의 PR 생성·댓글, dry-run은 확인 없이 진행된다(판정은 단어가 아니라 동작 기준). 판정표·설치·최신 여부·한계: `docs/operations/PERMISSIONS.md`(8-9장), 시험: `node scripts/cloud/permissions/harness.mjs`, 최신 여부: `node scripts/cloud/bootstrap.mjs status`.
  - 확인 창을 줄이는 습관: 파일 수정은 Edit·Write, 읽기·검색은 Read·Grep·Glob 또는 단일 명령. `sed -i`·heredoc 쓰기·긴 복합 명령으로 편집하지 않는다. 저장소로는 `cd /home/user/mju-lost-found`를 따로 한 번 실행한다. Push는 대상을 적는다(`git push -u origin claude/<이름>`).
  - 계속 확인·거부되는 것: 강제 Push·원격 브랜치 삭제·Production 배포·롤백·운영 DB·마이그레이션 적용(확인), `vercel`·`main` 직접 Push·PR 병합·리뷰 승인 API·배포 승인·GitHub 보안 설정·시크릿(거부). 확인 창이 뜨면 우회하지 말고 사용자 조작 목록에 모은다. 10분 동안 답이 없으면 가드가 그 호출만 거부한다(`MJU-GUARD hold`): 재시도하지 말고 작업 기록 `user_action`에 적은 뒤 다른 작업을 계속한다(PERMISSIONS.md 12장).
  - 세션 격리([HARDENING](docs/operations/HARDENING.md) 2장): 셸은 오프라인 격리에서 돌고 `gh api`·`git push|fetch`·`npm install`은 중개자가 대신 실행한다(쓰는 법은 같다, `curl` 직접 네트워크는 안 된다). `MJU-BROKER 거부`는 우회하지 않는다. `MJU-INIT`에 `sandbox=FAIL`이 보이면 총괄에게 알린다.
  - 명령 하네스: 커밋 `mju-run commit -F <메시지파일> -- <파일…>`, Push `mju-run push`, PR 생성 `mju-run pr-create --title "<제목>" --body-file <파일>`, 위임 기록 `mju-run record <verify|security|decision> --pr N …`, 판정만 `mju-run check -- <명령>`. 적용 전·로컬이면 `node scripts/cloud/managed/mju-run.mjs …`. `git add -A`·`git commit -a`·`node -e`는 거부된다. 상세는 PERMISSIONS.md 8장.
- 프로젝트 스레드는 저장소 밖(`/home/user`)에서 시작하지만, Setup script가 적용된 환경에서는 관리 설정의 SessionStart 훅이 저장소를 찾아 Node 24·의존성·생성물을 준비한다(`MJU-INIT … managed=… guard=…`). `export PATH`는 필요 없다. 훅 출력이 없을 때만 `CLAUDE_PROJECT_DIR=$PWD bash scripts/cloud/session-start.sh`를 저장소에서 한 번 실행한다.
- 실제 모델·Effort·5시간 한도 상태는 `get_session`(`session_context.model`, `effort_level`, `last_served_model`, `rate_limit_info`)으로 확인한다. PR을 만들면 `subscribe_pr_activity`로 구독하고 턴을 끝낸다(폴링 금지).
- 로컬 Windows 세션: Vitest는 PowerShell에서 실행한다. Git Bash에서 `vercel curl /경로`, `vercel api /경로`는 `MSYS_NO_PATHCONV=1`이 필요하다.
