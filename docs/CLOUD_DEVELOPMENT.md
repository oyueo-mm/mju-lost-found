# Claude Code Web 개발 환경

2026-12-07 작성. 로컬 Windows PC·VS Code 없이 claude.ai/code 클라우드 세션에서 개발·테스트하기 위한 설정과 원칙이다. 배포 자동화는 [CI_CD.md](CI_CD.md). Claude Code 문서 근거: https://code.claude.com/docs/en/cloud-environments (2026-12-07 확인, 값은 바뀔 수 있음).

## 1. 원칙

- 클라우드 세션은 **개발·테스트 전용**이다. Production·Preview 배포, 운영 DB 접근, Vercel 토큰이 필요 없고 주지 않는다. 배포는 GitHub Actions(승인 필요)가 한다.
- 클라우드 환경의 Environment variables는 그 환경을 쓰는 사람과 세션의 모든 명령이 읽을 수 있다. **DB URL·서비스 키·AUTH_SECRET 등 비밀값을 넣지 않는다.**
- 단위 테스트·타입 검사·린트·빌드는 비밀값 없이 동작한다(`scripts/db/test-setup.ts`가 DB 변수를 제거, 비밀 없는 빌드 허용).
- 세션의 결과는 브랜치 Push → PR → CI 통과 → 사용자 검토로 관리한다. `main`(무관한 과거 이력)으로 PR을 만들지 않는다. 기본 대상은 `vercel`.

## 2. 환경 만들기 (사용자, 1회)

claude.ai/code → 저장소 `oyueo-mm/mju-lost-found` 선택 → 환경 설정:

| 항목 | 값 |
| --- | --- |
| Network access | **Limited**, "Allow package managers" 체크 |
| Allowed domains | `huggingface.co`, `*.huggingface.co`, `*.hf.co` (빌드·개발 서버의 AI 모델 다운로드. 빌드를 하지 않으면 생략 가능) |
| Environment variables | 없음(필요 시 `NEXT_TELEMETRY_DISABLED=1` 정도만) |
| Setup script | [`scripts/cloud/setup.sh`](../scripts/cloud/setup.sh) 내용을 그대로 붙여 넣기(Node 24.19.0 설치, SHA-256 검증) |
| 브랜치 | 기본 `vercel`(이전 PR 병합 전에는 `chore/cloud-dev-migration`) |

Vercel·Supabase 도메인은 추가하지 않는다(세션이 운영 자원에 닿지 않게). 기본 허용 목록에 `registry.npmjs.org`, `nodejs.org`, `binaries.prisma.sh`, GitHub가 있다.

저장소의 [`.claude/settings.json`](../.claude/settings.json)이 세션 시작 훅([`scripts/cloud/session-start.sh`](../scripts/cloud/session-start.sh))을 실행한다. 클라우드에서만(`CLAUDE_CODE_REMOTE=true`) 동작하며 로컬 PC 세션에는 영향이 없다:
1. Node 24를 PATH 앞에 둠 2. `npm ci`(lockfile이 같으면 생략) 3. `prisma generate`(생성 클라이언트는 gitignore) 4. `next typegen`(`LayoutProps` 등 전역 라우트 타입).

같은 파일의 `permissions.ask`가 Production 배포·롤백·승인 실행기·마이그레이션 적용·강제 Push 명령을 실행 전에 확인하게 한다.

### 2-1. 실제 검증 결과 (2026-12-08, 프로젝트 스레드, `vercel` = `65bef53`)

| 항목 | 결과 |
| --- | --- |
| CI | `65bef53` push 실행 `verify` 성공(2분 24초). Dependabot PR #2~#4도 CI 성공 |
| Node | 이미지 기본 PATH는 Node 22(`/opt/node22`). **이미지에 `/opt/node24`(v24.22.3)가 이미 있다** → 설정 스크립트 없이도 Node 24 사용 가능. `setup.sh`는 24.x가 있으면 건너뛰도록 수정 |
| 실행 환경 | 이 프로젝트의 스레드는 **Built-in 환경**(설정 없음, 네트워크 Limited + 패키지 관리자)에서 실행됐다. 계정의 다른 환경은 `Default`·`YachtLab`뿐이며 MJU Find용 환경이 없다 |
| SessionStart 훅 | 프로젝트 스레드는 저장소 밖(`/home/claude`)에서 시작해 **훅이 실행되지 않았다**(`node_modules` 없음). 수동 실행 `CLAUDE_PROJECT_DIR=$PWD bash scripts/cloud/session-start.sh` → Node 24, `npm ci`, unshallow, `prisma generate`, `next typegen` 모두 성공(38초) |
| 품질 게이트 | `verify.sh --skip-install`: prisma generate·QR 등록부·라우트 타입·타입 검사·린트·단위 테스트(289 파일, 3,232 테스트) 통과(약 1분 30초). **`next build`는 실패**: `huggingface.co` DNS 차단(Built-in 환경에 허용 도메인 없음). 빌드는 CI(GitHub Actions)에서 통과한다 |
| GitHub API | `gh api` REST GET 동작(check-runs, actions/runs, pulls, compare, job logs). YachtLab(공개)은 git 읽기만 가능 |
| 권한 차단 | 프로젝트 스레드에서는 저장소 `.claude/settings.json`이 로드되지 않아 deny 규칙이 적용되지 않는다(deny 패턴 문자열을 포함한 무해한 `echo`가 실행됨). 보호는 플랫폼 Auto 모드와 GitHub 쪽 장치(Ruleset, CODEOWNERS, Environments 승인, 시크릿 분리)가 담당. 에이전트는 AGENTS.md 승인 정책을 스스로 지킨다 |
| 실행 모델 | `get_session`: `claude-opus-5-5[1m]`, effort `medium`, 5시간 한도 `allowed` |

빌드까지 세션에서 돌리려면 사용자가 MJU Find 전용 환경을 만들고 프로젝트에 지정한다(웹 UI 전용): 이름 `MJU Find`, Network **Limited** + Allow package managers, Allowed domains `huggingface.co`, `*.huggingface.co`, `*.hf.co`, 환경 변수 없음, Setup script 비움(Node 24가 이미지에 있음. 넣으려면 `scripts/cloud/setup.sh`). 그 뒤 claude.ai 프로젝트 설정에서 이 환경을 선택한다. 빌드 확인은 CI가 하므로 필수는 아니다.

### 2-2. MJU Find 전용 환경에서 재검증 (2026-12-08, `vercel` = `160e637`)

| 항목 | 결과 |
| --- | --- |
| CI | PR #5 병합 커밋 push 실행 성공 |
| 환경 | 전용 환경(Limited, 패키지 관리자, Hugging Face 3개, 시크릿·변수 없음). 저장소는 `/home/user/mju-lost-found`, 기본 Node는 22이고 `/opt/node24`에 24가 있다 |
| 훅 | **SessionStart 훅은 여전히 실행되지 않았다**(`node_modules` 없음). 수동 `session-start.sh`는 성공 |
| 허용 규칙 | `claude -p`가 "Ignoring 55 permissions.allow entries from .claude/settings.json: no workspace trust record"를 출력한다. 저장소 설정의 allow는 작업 공간 신뢰 기록이 없어 무시된다. 해결은 사용자·관리 설정에 두는 것(소유자 작업) |
| 품질 게이트 | `verify.sh --skip-install`(빌드 포함) 통과. 빌드는 38초, Hugging Face 허용으로 세션에서도 통과 |

### 2-3. 관리 설정 Setup script (초안, 2026-12-08)

프로젝트 스레드는 저장소 밖에서 시작해 저장소 `.claude/settings.json`(훅·allow)이 적용되지 않는다. 이를 **작업 공간 신뢰를 우회하지 않고** 해결하는 방법으로, 환경 Setup script가 root로 두 파일을 고정 설치한다(Claude Code 관리 설정 경로 `/etc/claude-code/managed-settings.json`은 저장소가 바꿀 수 없다).

- 원본(검토 대상): [`managed/managed-settings.json`](../scripts/cloud/managed/managed-settings.json), [`managed/session-init.sh`](../scripts/cloud/managed/session-init.sh), Node 설치 [`setup.sh`](../scripts/cloud/setup.sh). 붙여 넣을 완성본은 `node scripts/cloud/build-env-setup.mjs`가 만드는 [`env-setup.sh`](../scripts/cloud/env-setup.sh)(헤더에 두 파일의 SHA-256 12자리).
- 관리 설정의 allow·ask는 저장소 규칙과 **글자 그대로 같고**(`/x` 형태 유지, 프로젝트 루트 상대), deny는 저장소 deny에 관리 설정·`/opt/mju` 보호 4개를 더한 것이다(`scripts/cloud/managedSettings.test.ts`가 정확 일치를 검사. 저장소 규칙을 바꾸면 테스트가 실패하므로 검토 후 `build-env-setup.mjs`로 재생성한다).
- SessionStart 훅은 `bash /opt/mju/session-init.sh`(고정본)만 실행한다. 저장소의 셸 스크립트·설정은 실행하지 않지만 `prisma generate`·`next typegen`은 저장소 의존성 코드를 실행한다(`npm ci`는 `--ignore-scripts`). 한 블록 요약 `MJU-INIT node=… repo=… npm_ci=… history=… prisma=… typegen=… managed=<해시>`만 출력하고 상세 로그는 `/run/mju/init/`.
- 갱신: 관리 설정·init를 바꾸면 소유자가 새 `env-setup.sh`를 환경 Setup script에 다시 붙여 넣는다(환경 캐시 약 7일).
- 검증(컨테이너, root): 스크립트 실행 → JSON 유효, `/opt/mju/session-init.sh` 실행 40초에 전 항목 ok, 단위 테스트 5건 통과.
- 적용 확인(2026-12-08, Setup script 적용 스레드): 새 스레드에서 훅이 자동 실행되고 관리 설정 해시가 `MJU-INIT managed=`와 같았다. deny가 실제로 동작했다.

### 2-4. 권한 정책 개편 (2026-12-08)

문자열 기반 deny, `gh api *-f*` 확인 규칙의 저장소 이름 오탐, 작업 폴더 밖(`/tmp`, `/mnt/project-files`) 확인 요청 때문에 조회·검색까지 확인 창이 떴다. 강제 Push 허점도 하나 있었다. 관리 설정과 저장소 설정을 실제 동작 기준으로 다시 짜고, PreToolUse 권한 가드(`/opt/mju/permission-guard.mjs`)를 더했다. 판정표·검증 방법·한계는 [operations/PERMISSIONS.md](operations/PERMISSIONS.md)에 있다. 실제 CLI 판정은 `node scripts/cloud/permissions/harness.mjs`(설치 후 `--installed`)로 잰다.

## 3. 세션에서 하는 일

Setup script가 적용된 환경에서는 SessionStart 훅이 Node 24를 PATH에 넣고 의존성·생성물을 준비한다(`MJU-INIT` 한 줄). `export PATH=...`를 명령마다 붙이지 않는다(규칙 밖 명령이 되어 확인 창이 뜬다). 훅이 돌지 않은 세션만 저장소에서 `CLAUDE_PROJECT_DIR=$PWD bash scripts/cloud/session-start.sh`를 한 번 실행한다.

확인 창을 줄이는 습관: 파일 수정은 Edit·Write 도구, 읽기·검색은 Read·Grep·Glob 또는 단일 읽기 명령을 쓴다. 저장소로 옮길 때는 `cd /home/user/mju-lost-found`를 따로 한 번 실행한다(`cd 다른폴더 && git ...`은 Claude Code가 확인을 요구한다). 작업 브랜치 Push는 `git push -u origin claude/<이름>`처럼 대상을 적는다.


```bash
bash scripts/ci/verify.sh --skip-install --skip-build   # 빠른 검사(약 1~2분)
bash scripts/ci/verify.sh --skip-install                # + next build(모델 약 200MB 다운로드)
npx vitest run <경로>                                    # 부분 테스트
```

- PR: 세션 화면의 **Create PR** 버튼을 쓴다. 클라우드의 GitHub 프록시는 GraphQL을 막아 `gh pr`·`gh issue`가 실패한다. REST(`gh api repos/oyueo-mm/mju-lost-found/...`)는 동작한다.
- 프록시는 Push 대상 브랜치를 제한하지 않는다. `vercel` 브랜치 보호(Ruleset)로 직접 Push를 막는다([CI_CD.md](CI_CD.md) 5장).
- Preview 배포는 PR이 `vercel`에 병합된 뒤 `vercel`에서만 실행한다. 개발 브랜치 배포는 권한 분리 검증 전까지 허용하지 않는다([CI_CD.md](CI_CD.md) 5장). 실행 후 **소유자가 GitHub에서 승인**해야 배포 작업이 시작된다. 에이전트는 승인하지 않는다(권한 가드·관리 설정 deny, [operations/PERMISSIONS.md](operations/PERMISSIONS.md)).
  ```bash
  gh api -X POST repos/oyueo-mm/mju-lost-found/actions/workflows/deploy-preview.yml/dispatches     -f ref=vercel -f 'inputs[alias]=false' -f 'inputs[csp_mode]=report-only'
  gh api 'repos/oyueo-mm/mju-lost-found/actions/runs?per_page=3' --jq '.workflow_runs[] | [.id,.name,.head_branch,.status,.conclusion] | @tsv'
  ```
  실행 결과(배포 ID, `/api/version` 커밋)는 run 로그(`gh api repos/oyueo-mm/mju-lost-found/actions/jobs/<job>/logs`)에서 읽는다. 세션에서 Vercel·DB에 직접 붙지 않는다.
- 테스트는 git 전체 이력이 필요하다(정책 원문 보관 테스트가 과거 커밋을 읽음). SessionStart 훅이 얕은 클론이면 `git fetch --unshallow`를 실행하고, `verify.sh`는 얕은 클론이면 원인을 출력하고 멈춘다.
- 로그인 화면·DB가 필요한 검증은 Preview 배포 후 사용자 확인 또는 Preview 합성 계정 방식으로 한다. 클라우드 세션에서 Preview DB에 직접 붙지 않는다.
- DB가 필요한 스크립트·통합 확인은 **로컬 임시 DB 전용 경로 하나만** 쓴다(원격 DB 변수를 지우고 127.0.0.1만 넘김, pgvector 포함. 실수 방지 장치이며 권한 가드가 확인 창을 띄울 수 있다): `node scripts/db/local-test-db.mjs run --reset -- node <스크립트>`(또는 `npm`·`npx`·`psql`), 계속 띄우려면 `up`(백그라운드), 정리 `reset`. `initdb`·`pg_ctl`·`psql -c`·인라인 환경 변수 조합은 쓰지 않는다. 상세 [operations/PREVIEW-ISOLATION.md](operations/PREVIEW-ISOLATION.md) 6장.
- 리소스: 약 4 vCPU·16GB RAM·30GB 디스크(문서 기준 근사치). Vitest는 `--maxWorkers=2`로 충분하다.

## 4. 네트워크 접근 목록

| 대상 | 용도 | 클라우드 세션 | GitHub Actions |
| --- | --- | --- | --- |
| registry.npmjs.org | npm 설치 | 기본 허용 | 허용 |
| binaries.prisma.sh | Prisma 엔진 | 기본 허용 | 허용 |
| nodejs.org | Node 24 설치 | 기본 허용 | setup-node |
| huggingface.co, *.hf.co | 빌드 시 모델 | **추가 필요** | 허용 |
| github.com, api.github.com | Git, REST | 프록시 | 허용 |
| api.vercel.com, *.vercel.app | 배포·확인 | 넣지 않음 | 배포 워크플로만 |
| *.supabase.co, *.pooler.supabase.com | DB·Storage | 넣지 않음 | 배포 게이트만(Preview, Production 읽기 전용) |
| playwright CDN, pypi.org | 브라우저 회귀(선택) | 필요 시 추가 | 필요 시 |

## 5. Windows 의존성 조사 결과 (2026-12-07)

앱·테스트·빌드는 Linux에서 그대로 동작한다(WSL Ubuntu 새 클론에서 `verify.sh` 통과). 이전 시 발견·수정한 것:
- 새 클론에서 `tsc`가 `LayoutProps`를 못 찾음 → `next typegen` 단계 추가.
- 단위 테스트 1건의 고정 날짜 픽스처 만료(OS 무관) → 테스트 시계 고정.

Windows에 묶인 것(앱과 무관한 운영 도구):

| 도구 | Windows 의존 | 클라우드 대안 |
| --- | --- | --- |
| `scripts/backup/*.ps1`, `BackupSecret.psm1` | 작업 스케줄러, 자격 증명 관리자(DPAPI), EDB 서명 바이너리, WSL 복원 | 클라우드 백업 저장소(`mju-find-backup-cloud`, Actions + R2). 활성화 전까지 노트북 백업 유지 |
| `register-preview-realtime-key.mjs`, `preview-realtime-manual-state.mjs`, `production-realtime-standby.mjs`, `realtime-*-key.ps1` | DPAPI로 키 임시 보관 | Realtime 서명 키 재등록이 필요할 때만 쓰는 수동 절차. 재등록은 시크릿 변경이므로 승인 작업이며 그때 Linux 절차를 설계 |
| `scripts/regression/web-push-device.*`, `text-job-migration-local.sh`, `tls-required-server.sh` | WSL 경유 실행 | Linux에서는 `wsl.exe` 없이 bash로 직접 실행 가능(경로만 조정) |
| `scripts/optimizeStorageImages.mjs` | 절대 경로 `C:/proj_claude/...` | 일회성 과거 도구. 재사용 시 경로 인자화 |
| 문서의 PowerShell 예시, `MSYS_NO_PATHCONV=1` | Git Bash 경로 변환 회피 | Linux에서는 불필요 |

나머지 Node 스크립트는 `process.platform` 분기로 Linux를 지원한다.

## 6. 환경변수·시크릿 목록 (값은 기록하지 않음)

| 이름 | 원본 | 클라우드 세션 | Actions |
| --- | --- | --- | --- |
| `DATABASE_URL`, `DIRECT_URL` | Vercel(환경별) | 없음 | Preview: `PREVIEW_DATABASE_URL`/`PREVIEW_DIRECT_URL`, Production 게이트: `PRODUCTION_DB_GATE_URL`(읽기 전용 `backup_reader`) |
| `AUTH_SECRET`, `GOOGLE_CLIENT_ID/SECRET` | Vercel | 없음 | 없음 |
| `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL/ANON_KEY` | Vercel | 없음 | URL만 변수(`PREVIEW_SUPABASE_URL`, `PRODUCTION_SUPABASE_URL`) |
| `WITHDRAWN_IDENTITY_SECRET`(교체 금지), `CRON_SECRET`, `MJU_REALTIME_PRIVATE_JWK`, `ADMIN_ACTIVITY_VIEWER_IDS` | Vercel | 없음 | 없음 |
| `VAPID_PUBLIC_KEY/PRIVATE_KEY` | Vercel(Preview만) | 없음 | 없음 |
| 빌드 시: `MJU_CSP_MODE`, `PREVIEW_IMAGE_OPTIMIZATION` | 배포 명령 | - | 배포 워크플로가 지정 |
| `VERCEL_TOKEN` | Vercel 계정 토큰 | **없음** | `preview`, `production` 환경 시크릿 |
| `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | `.vercel/project.json` | - | 환경 변수(vars) |

Vercel의 DB 변수는 Sensitive라 `vercel env pull`로 값을 가져올 수 없다. Actions 시크릿은 Supabase 대시보드에서 새로 발급·복사한다.

## 7. 로컬 PC 의존이 남는 곳

2026-12-16 현황과 대체 경로·PC를 꺼도 되는 조건은 [operations/CLOUD-ONLY.md](operations/CLOUD-ONLY.md)가 최신이다. 아래는 2026-12-07 조사 당시 목록이다.

- 노트북 예약 백업(클라우드 백업 활성화 전까지 유일한 자동 백업).
- `.env.operations-production`을 쓰는 승인 실행기 작업(마이그레이션 적용 등). Actions 전환 범위 밖이며, 마이그레이션 자동화는 별도 설계·승인 후 진행한다([CI_CD.md](CI_CD.md) 6장).
- Playwright 브라우저 회귀(Python 스크립트 포함): Linux에서 실행 가능하나 브라우저 설치와 Preview 보호 우회 키가 필요하다. 필요할 때 Actions 작업으로 옮긴다.
