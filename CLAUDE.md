@AGENTS.md

# Claude Code 전용 메모

운영 안전 정책과 프로젝트 규칙의 원본은 위에서 불러온 `AGENTS.md`다(Codex와 공용). 여기에는 Claude Code에만 해당하는 내용만 둔다.

- 모든 설명·질문·진행 보고·최종 보고는 한국어로 한다. 보고 형식은 `AGENTS.md` "보고 정책"(일반 작업은 완료·검증 결과·차단 요소·사용자가 할 일)을 따른다.
- Claude Code Web(클라우드) 세션: `.claude/settings.json`의 SessionStart 훅이 Node 24·`npm ci`·`prisma generate`·`next typegen`을 준비한다. 세션에는 운영 비밀값과 Vercel 토큰이 없으며 배포는 GitHub Actions가 한다. 절차는 `docs/CLOUD_DEVELOPMENT.md`.
- 클라우드 세션에서 PR은 Create PR 버튼 또는 `gh api`(REST)로 만든다. `gh pr`은 프록시가 막는다. PR 대상 브랜치는 `vercel`이며 `main`은 쓰지 않는다.
- 권한: 클라우드는 Setup script가 고정 설치한 관리 설정과 권한 가드(`/opt/mju/permission-guard.mjs`)가, 로컬은 같은 규칙의 `.claude/settings.json`과(가드 훅은 없음) 소유자 PC에 설치한 관리 훅(`install-managed.ps1`)이 적용된다. 조회·검색, 코드 수정, 테스트·빌드·린트, 의존성 설치, `claude/*` 커밋·Push, `gh api` 조회와 이 저장소의 PR 생성·댓글, `merge-watch.mjs`, dry-run은 확인 없이 진행된다. 판정은 단어가 아니라 동작 기준이다(위험 단어가 든 파일을 읽거나 검색해도 막히지 않는다). 판정표·한계: `docs/operations/PERMISSIONS.md`.
  - 확인 창을 줄이는 습관: 파일 수정은 Edit·Write 도구, 읽기·검색은 Read·Grep·Glob 또는 단일 명령. `sed -i`·heredoc 쓰기·긴 복합 명령으로 편집하지 않는다. 저장소로는 `cd /home/user/mju-lost-found`를 따로 한 번 실행한다(`cd 다른폴더 && git ...`은 확인 대상). Push는 `git push -u origin claude/<이름>`처럼 대상을 적는다.
  - 계속 확인·거부되는 것: 강제 Push·원격 브랜치 삭제(확인), `vercel`·`main` 직접 Push·PR 병합·리뷰 승인 API·배포 승인·GitHub 보안 설정·시크릿(거부), Production 배포·롤백·운영 DB·마이그레이션 적용(확인). 확인 창이 뜨면 우회하지 말고 사용자 조작 목록에 모은다.
  - 권한 판정을 실제 CLI로 확인: `node scripts/cloud/permissions/harness.mjs`(Setup script 적용 뒤 `--installed`).
  - 설치된 정책이 최신인지: `node scripts/cloud/bootstrap.mjs status`(0 최신, 10 갱신 필요). Setup script 로더는 `node scripts/cloud/bootstrap.mjs loader`가 병합된 커밋에서 COMMIT·SHA256을 채운다(사람이 해시를 옮겨 적지 않음). Windows는 `install-managed.ps1 -Status`. `docs/operations/PERMISSIONS.md` 8-9장.
  - 세션 격리([HARDENING](docs/operations/HARDENING.md) 2장, Setup script 적용 뒤): 셸 명령은 오프라인 격리에서 돌고 `gh api`·`git push|fetch`·`npm install`은 중개자가 대신 실행한다(쓰는 법은 같다). `curl` 같은 직접 네트워크는 안 된다. `MJU-BROKER 거부`가 나오면 가드가 허용하지 않는 요청이다(우회하지 않는다). `MJU-INIT`에 `sandbox=FAIL`이 보이면 총괄에게 알린다. PR 생성은 `mju-run pr-create --title "<제목>" --body-file <파일>`.
  - 명령 실행 하네스(`docs/operations/PERMISSIONS.md` 8장): 커밋은 `mju-run commit -F <메시지파일> -- <파일…>`(명시 staging·비밀값/개인정보 검사), Push는 `mju-run push`(현재 `claude/*` 브랜치, 강제 없음, 뒤처지면 병합, 원격 일치 확인), 여러 단계는 `mju-run steps <계획.json>`(모든 단계를 가드가 미리 판정). 판정만 보려면 `mju-run check -- <명령>`. 위임 기록(검증·보안 검토·운영 결정) 게시는 `mju-run record <verify|security|decision> --pr N …`. Setup script 적용 전이거나 로컬이면 `node scripts/cloud/managed/mju-run.mjs …`. `git add -A`·`git commit -a`·`node -e`는 대체 안내와 함께 거부된다.
- 프로젝트 스레드는 저장소 밖(`/home/user`)에서 시작하지만, Setup script가 적용된 환경에서는 관리 설정의 SessionStart 훅이 저장소를 찾아 Node 24·의존성·생성물을 준비한다(`MJU-INIT … managed=… guard=…`). `export PATH`는 필요 없다. 훅 출력이 없을 때만 `CLAUDE_PROJECT_DIR=$PWD bash scripts/cloud/session-start.sh`를 저장소에서 한 번 실행한다.
- 실제 모델·Effort·5시간 한도 상태는 `get_session`(`session_context.model`, `effort_level`, `last_served_model`, `rate_limit_info`)으로 확인한다. PR을 만들면 `subscribe_pr_activity`로 구독하고 턴을 끝낸다(폴링 금지).
- 로컬 Windows 세션: Vitest는 PowerShell에서 실행한다. Git Bash에서 `vercel curl /경로`, `vercel api /경로`는 `MSYS_NO_PATHCONV=1`이 필요하다.
