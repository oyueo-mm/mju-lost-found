# CI/CD와 배포 체계

> **Preview·Production 분리(2026-12-12 설계, 소유자 설정 전까지 휴면)**: Preview는 별도 Vercel 프로젝트 `mju-find-preview`와 그 프로젝트 한정 토큰, 운영 계보는 `production` 브랜치(소유자 병합), Production 자격증명은 GitHub에 두지 않는다. 적용되면(`MJU_PREVIEW_ISOLATION=on`) 아래 3·4장의 "Preview 토큰도 Production 권한을 가진다" 전제와 Production 워크플로 브랜치(`vercel` → `production`)가 바뀐다. 설계·절차: [operations/PREVIEW-ISOLATION.md](operations/PREVIEW-ISOLATION.md).

2026-12-07 작성, 2026-12-08 보안 보완. 로컬 Vercel CLI 배포를 GitHub Actions로 옮기는 설계와 현재 상태다. **새 체계가 실제 배포로 검증될 때까지 기존 CLI 절차([operations/deployment.md](operations/deployment.md))가 비상 복구 수단으로 그대로 유효하다.**

## 1. 목표 흐름

```text
Claude Code Web 세션(개발·테스트, 운영 시크릿 없음)
   └─ 작업 브랜치 Push → PR (대상: vercel)
        ├─ CI: scripts/ci/verify.sh (시크릿 없음, 자동, 빌드 포함)
        └─ 소유자 검토·병합 → vercel (CI는 병합 커밋에서 다시 실행)
              ├─ Deploy Preview: vercel에서 수동 실행 → 소유자 승인(environment preview)
              └─ Deploy Production: vercel에서 수동 실행 + 승인 참조 + 검증된 Preview ID
                   → 소유자 승인(environment production)
                   └─ 문제 시 Rollback Production (같은 승인)
```

## 2. 워크플로 (`.github/workflows/`)

| 파일 | 트리거 | 작업 구성 | 상태 |
| --- | --- | --- | --- |
| `ci.yml` | 모든 PR, `vercel` Push, 수동 | `verify` 1개. 시크릿 없음, `contents: read` | 동작 중(PR #1에서 통과) |
| `deploy-preview.yml` | 수동, `vercel`만. 자동: `vercel` push CI 성공 + 변수 `MJU_AUTO_PREVIEW=on`(휴면) | `gate`(시크릿 없음): 신뢰된 커밋 검사 + (자동일 때) 앱 변경·일일 상한 판정 + 품질 게이트 → `deploy`(environment `preview`, 소유자 승인 — 해제는 [AUTO-MERGE.md](operations/AUTO-MERGE.md) 5장 끝): Storage 가드 → `deploy.mjs preview` → `/api/version` 커밋 대조. 토큰 작업은 자동 실행의 첫 시도이거나 저장소 소유자가 시작한 실행(재실행 포함)일 때만(`gate`·`deploy` 모두 확인) | 첫 CI Preview 성공(run 48556456427) |
| `deploy-production.yml` | 수동, `vercel`만 | `gate`(시크릿 없음): 입력 검증 + 신뢰된 커밋 + 품질 게이트 → `deploy`(environment `production`, 소유자 승인): Preview 커밋 일치 → 직전 Production 기록 → `deploy.mjs production --csp-mode=report-only --approval-reference` → 40분 로그 감시 | **준비만 됨. 활성화는 별도 승인** |
| `rollback-production.yml` | 수동, `vercel`만 | `rollback`(environment `production`, 소유자 승인): `rollback.mjs`(금지 대상 차단, 도메인 확인), 기본 dry-run. 비상용이라 CI·최신 커밋 조건은 두지 않는다 | 준비만 됨 |
| `.github/dependabot.yml` | 매월 | GitHub Actions SHA 고정값 갱신, **그룹 PR 1개**(CI만 실행, high = 소유자 병합) | |
| `merge-guard.yml` | PR 이벤트(`pull_request_target`), CI 완료, 검증 댓글 | 상태 `merge-guard` 판정·게시, 부적격 시 auto-merge 끔. PR 코드 실행·시크릿 없음 | 휴면(`MJU_MERGE_GUARD`) [AUTO-MERGE.md](operations/AUTO-MERGE.md) |
| `dependabot-cleanup.yml` | `vercel` 워크플로 변경, 매주, 수동 | `vercel`에 이미 반영된 Dependabot PR 닫기 | 휴면(`MJU_DEPENDABOT_CLEANUP`) |

설계 결정:
- **Push마다 Preview 배포를 하지 않는다.** 자동 Preview(2026-12-08 설계, 휴면)는 앱 파일이 바뀐 `vercel` 커밋만, 24시간 3건까지 배포한다([AUTO-MERGE.md](operations/AUTO-MERGE.md) 3-6). 배포마다 Function Storage 약 0.31GB를 쓴다. 10GB를 넘었을 때 Vercel이 롤백 대상까지 정리한 전례가 있다(2026-10-20). Hobby Active CPU도 30일 이동 기간 기준으로 관리 중이다.
- **DB 마이그레이션을 워크플로에 넣지 않는다.** 마이그레이션은 트랜잭션으로 묶이지 않아 부분 적용될 수 있다. 운영자가 별도 승인으로 적용하고, 배포의 DB 호환 게이트가 스키마 불일치 배포를 막는다.
- **Production DB 게이트는 읽기 전용 자격증명을 쓴다.** `backup_reader` URL(`PRODUCTION_DB_GATE_URL`)이며, `accessPolicy.mjs`가 이 역할만 인정한다.
- **기존 스크립트를 재사용하고 우회하지 않는다.** 자격증명 파일은 실행 중에만 만들고(umask 077) 끝나면 지운다. `.vercelignore`가 `.env.*` 업로드를 막는다.

## 3. 시크릿 격리와 보안 검토 (2026-12-08)

전제: `VERCEL_TOKEN`은 Preview·Production 범위로 나눌 수 없어 **Preview 토큰도 Production 배포·롤백 권한을 가진다**. 저장소는 공개이고, 쓰기 권한 협업자 3명이 있다(5장).

### 3-1. 시크릿을 쓰는 작업과 일반 작업의 분리
- `ci.yml`과 각 배포 워크플로의 `gate` 작업에는 시크릿이 없다. 의존성 설치(설치 스크립트 포함), 테스트, 린트, 타입 검사는 모두 여기서 한다.
- 시크릿은 environment가 걸린 `deploy`·`rollback` 작업에만 있다.
  - 이 작업들은 `scripts/ci/install-deploy-tools.sh`로 **시크릿이 환경에 없는 상태에서** `npm ci --ignore-scripts`(패키지 설치 스크립트 실행 안 함)와 고정된 Vercel CLI를 설치한다. 스크립트는 시크릿이 환경에 있으면 실행을 거부한다.
  - npm 캐시도 쓰지 않는다. 다른 실행이 만든 캐시를 시크릿 작업이 복원하지 않기 위해서다.
- `VERCEL_TOKEN`은 작업 전체 `env`가 아니라 **토큰을 쓰는 단계에만** 준다: Storage 가드, 배포, 커밋 확인, Preview 확인, 로그 감시, 롤백. DB URL도 자격증명 파일을 쓰는 단계에만 준다.
- 워크플로 최상위 권한은 `permissions: {}`이고, 작업별로 `contents: read`만 준다(`gate`는 CI 결과 조회용 `actions: read` 추가).
- `deploy.mjs`·`record.mjs`의 `npx vercel` 호출에 `--no-install`을 넣었다. 이전에는 CLI를 찾지 못하면 npm에서 **버전 고정 없는 최신판**을 내려받아 토큰과 함께 실행할 수 있었다.

### 3-2. 신뢰된 커밋
`scripts/ci/trusted-commit.sh`(Preview·Production의 `gate`)는 아래를 모두 만족해야 시크릿 작업으로 넘어간다.
1. 실행 ref가 `refs/heads/vercel`이다. environment 배포 브랜치 정책도 `vercel`만 허용한다.
2. 실행 커밋이 **지금의 `vercel` 끝**이다. 승인 대기 중에 다른 커밋이 끼어들 수 없다.
3. 그 커밋에서 `ci.yml`(빌드 포함)이 성공했다.

`vercel`은 Ruleset으로 PR, CI, 코드 소유자 승인 없이 바뀌지 않는다. 따라서 시크릿 작업에서 실행되는 워크플로·스크립트 코드는 소유자가 검토한 것뿐이다.

### 3-3. 공급망
- 외부 Actions는 `actions/checkout`·`setup-node`·`cache`뿐이며 모두 **커밋 SHA로 고정**했다(Dependabot이 매월 갱신 PR).
  - 현재 checkout v7.0.1, setup-node v7.2.0, cache v6.1.0. setup-node v5+는 `package.json`의 `packageManager`가 npm이면 캐시를 자동으로 켠다(현재 저장소는 해당 필드가 없어 비활성). 그래도 시크릿을 받는 job(deploy-preview/production의 deploy job, rollback)에는 `package-manager-cache: false`를 명시해 앞으로 필드가 생겨도 캐시 복원·저장이 일어나지 않게 한다. 게이트 job은 시크릿이 없어 `cache: npm`을 유지한다.
- 앱 의존성은 `package-lock.json`의 무결성 해시로 고정(`npm ci`)한다. Vercel CLI는 `.github/tools/vercel-cli/package-lock.json`이 하위 의존성 387개까지 무결성 해시로 고정한다. 전역 `npm install -g vercel@…`(하위 의존성 비고정)은 없앴다.
- 시크릿 작업에서는 설치 스크립트를 실행하지 않는다. 남은 위험: 배포 단계에서 `deploy.mjs`가 고정된 의존성(Prisma, pg, Vercel CLI)의 코드를 토큰과 함께 실행한다. lockfile 변경은 PR 검토 대상이다.

### 3-4. 승인 우회 검토

| 경로 | 막는 장치 | 결과 |
| --- | --- | --- |
| 포크 PR로 시크릿 획득 | 포크에는 시크릿 미전달, 외부 기여자 워크플로는 모두 승인 필요 | 차단 |
| 협업자가 브랜치에서 워크플로를 고쳐 시크릿 획득 | environment 브랜치 정책 = `vercel`만, 소유자 승인 필요 | 차단 |
| 협업자가 `vercel`을 직접 변경 | Ruleset: 직접 Push 금지, PR·CI·코드 소유자 승인 필요 | 차단 |
| 협업자 간 상호 승인으로 병합 | CODEOWNERS = 소유자, 코드 소유자 승인 필수, 최종 Push 후 재승인 | 차단 |
| 협업자가 배포·롤백 워크플로를 실행 | 실행은 가능하지만 environment 승인자는 소유자뿐 | 소유자 승인 없이는 진행 불가 |
| 승인 대기 중 `vercel`에 새 커밋 | 배포는 실행 시점 SHA로 고정, `gate`가 최신 커밋인지 확인 | 차단 |
| 관리자 우회 | environment `can_admins_bypass=false`. Ruleset 우회는 PR 병합에서만 | 직접 Push 불가 |
| **에이전트가 소유자 권한으로 직접 승인** | 클라우드 세션의 `gh api`는 소유자 계정으로 동작한다. 승인자가 한 명이라 GitHub의 "본인 승인 금지"를 켤 수 없다. 대신 `.claude/settings.json`의 `deny`로 배포 승인 API(`pending_deployments`), Production 배포·롤백 실행, PR 병합·리뷰, 환경·Ruleset·시크릿·협업자 변경 호출을 막는다. Preview 배포 실행은 `ask` | **소프트 통제(남은 위험)**. 완전 차단에는 두 번째 승인자 계정이 필요하다 |
| 스크립트 주입 | 입력은 모두 `env:`로 전달. `pull_request_target`은 쓰지 않는다(GitHub가 공개 저장소에서 기본 차단, 2026-12-16부터 `merge-guard.yml`도 `workflow_run` 중계로 대체, `scripts/ci/workflowPolicy.test.ts`) | 차단 |

## 4. 시크릿·변수

Settings → Environments. 보호 규칙과 vars는 2026-12-07~08 API로 적용했고, **secrets는 비어 있다**(사용자가 등록).

| 환경 | 보호 규칙(적용됨) | secrets(사용자 등록) | vars(등록됨) |
| --- | --- | --- | --- |
| `preview` | 승인자 `oyueo-mm`, 관리자 우회 금지, 배포 브랜치 `vercel` | `VERCEL_TOKEN`, `PREVIEW_DATABASE_URL`(6543 풀러), `PREVIEW_DIRECT_URL`(5432) | `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `PREVIEW_SUPABASE_URL`, (선택) `MAX_DEPLOYMENTS` |
| `production` | 승인자 `oyueo-mm`, 관리자 우회 금지, 배포 브랜치 `vercel` | `VERCEL_TOKEN`, `PRODUCTION_DB_GATE_URL`(backup_reader, 5432), `PREVIEW_DATABASE_URL`, `PREVIEW_DIRECT_URL` | `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `PRODUCTION_SUPABASE_URL`, `PREVIEW_SUPABASE_URL` |

- `VERCEL_TOKEN`: **환경별로 따로**, 만료 기간을 두고 발급한다(회수 범위 축소). 토큰은 **소유자가 Vercel 대시보드(Account → Settings → Tokens)에서 Scope = 팀 → 이 프로젝트 하나**로 만든다(Vercel changelog "Project-scoped Tokens"). API `POST /v3/user/tokens`는 classic 전체 계정 토큰만 쓸 수 있고 `vercel login`(OAuth) 세션은 `HTTP 403 Cannot create tokens for this app`으로 거부된다(Vercel CLI 59.11.7 `tokens add` 안내문, 2026-12-08 소유자 실행에서 실측). 프로젝트 한정 토큰도 같은 프로젝트의 Preview와 Production을 나누지는 못한다. 로컬 CLI 로그인은 비상 수단으로 유지한다.

### 4-1. 시크릿 등록 도구 (소유자 실행 전용)

`.github/tools/secrets/register-preview-secrets.mjs`. 에이전트는 dry-run만 실행한다. 실제 등록은 `.claude/settings.json`의 deny(Environment·시크릿 API)를 에이전트가 우회하지 않도록 **소유자가 직접** 실행한다.

```bash
npm ci --ignore-scripts --prefix .github/tools/secrets          # libsodium-wrappers 0.8.4 (lockfile 고정)
node .github/tools/secrets/register-preview-secrets.mjs --dry-run
node .github/tools/secrets/register-preview-secrets.mjs --confirm=REGISTER-PREVIEW   # 대시보드 토큰을 숨김 입력으로 받음
```

- dry-run: **GET 요청만** 보낸다(GitHub 저장소·`preview` vars·공개키·시크릿 이름 목록). Vercel에는 요청하지 않고 로컬 Vercel CLI 로그인도 읽지 않는다. 대시보드 발급 절차를 출력한다. `--dry-run`이 있으면 `--confirm`이 있어도 실제 등록은 하지 않는다.
- 확인: `.env.preview.local`의 두 URL이 Preview 프로젝트의 풀러(6543/5432)이고 Production ref가 섞이지 않았는지, GitHub `preview` vars가 `.vercel/project.json`과 같은지(dry-run에서도 확인), GitHub 자격증명이 저장소 관리자인지.
- 토큰 발급(소유자, 대시보드): https://vercel.com/account/settings/tokens → Create Token → 이름 `gha-preview-<날짜>`, **Scope: 팀 선택 뒤 이 프로젝트 하나**(All Projects·Full Account 금지), Expiration 90 days. 표시된 값을 복사만 하고 파일·메모장에 붙이지 않는다.
- 실행: 도구가 토큰을 **숨김 입력**으로 받는다(화면·스크롤백 미표시, 인자·환경변수·파일 미사용, TTY가 아니면 거부, Ctrl+C면 아무것도 저장하지 않음). 그 뒤 범위를 증명한다: 이 프로젝트와 배포 목록은 읽히고(200), 계정 `/v2/user`와 다른 프로젝트는 **거부**돼야 하며(401/403/404, 목록이 200이면 이 프로젝트만), 워크플로가 쓰는 **고정 버전 Vercel CLI**(`.github/tools/vercel-cli`, 임시 폴더에 `npm ci --ignore-scripts`, 별도 `--global-config`라 로컬 로그인은 읽지도 바꾸지도 않음)가 이 토큰으로 `vercel api`를 실행해야 한다. 하나라도 아니거나 판정 불가면 fail-closed로 **아무것도 저장하지 않고** 중단한다. 통과하면 `PREVIEW_DATABASE_URL`, `PREVIEW_DIRECT_URL`, 마지막에 `VERCEL_TOKEN`을 Environment 공개키로 봉인(libsodium sealed box)해 저장한다.
- 중간 실패 시 정리: `VERCEL_TOKEN`은 마지막 요청에서만 바뀌므로 그 이전 실패에서는 기존 값(있다면)이 그대로 유효하다. 먼저 저장된 `PREVIEW_*`는 로컬 파일과 같은 값이라 남겨도 무해하며 저장된 이름이 출력된다. 대시보드 토큰은 도구가 지울 수 없으므로(프로젝트 한정 토큰은 계정 토큰 목록에 접근 못 함) 거부·실패 시 대시보드에서 직접 삭제(Revoke)하라고 안내한다. `VERCEL_TOKEN` 요청 자체가 실패하면 같은 토큰으로 도구를 다시 실행해 상태를 확정한다. 값은 출력·기록·파일 저장하지 않는다(오류 메시지의 토큰 문자열은 `***`로 가린다).
- 갱신: 만료 전에 대시보드에서 새 프로젝트 토큰을 만들어 같은 명령을 다시 실행하고, 이전 토큰을 삭제한다.
- 가정(첫 실행 전 미확인, 이 세션은 vercel.com 문서에 접근 불가): 대시보드가 단일 프로젝트 Scope를 제공하고 그 토큰은 `/v2/user`에서 거부된다(changelog "Project-scoped Tokens" 검색 결과 기준). 틀리면 도구가 모든 토큰을 거부(fail-closed)하므로 아래 대안으로 간다. 도구는 고정 CLI의 `vercel api`(팀 고정, 응답이 이 프로젝트인지 비교)까지 실측하지만 `vercel deploy`·`vercel curl` 성공은 첫 Preview 배포에서 확정된다. `--alias`(고정 별칭 이동)는 자동 실행에서 쓰지 않는다.
- 첫 Preview(2026-12-10, run 48538935293)에서 확인된 것: 토큰은 `/v2/user`에서 404(`User not found`)로 거부되는 프로젝트 한정 토큰이 맞았다. 그런데 `deploy.mjs`가 붙이던 `--scope <팀>`은 Vercel CLI가 명령 전에 **사용자 조회(`/v2/user`)를 먼저 하게** 만들어 배포가 시작도 못 했다(CLI 59.11.7 `dist/index.js`). CLI는 프로젝트 한정 토큰을 `--scope` 없는 링크 배포에서만 지원한다(vercel/vercel#16999, 56.3.1부터: 팀 조회가 거부되면 API가 토큰에서 팀을 추론). 토큰이 환경 변수(`VERCEL_TOKEN`)로 오면 CLI가 로그인의 기본 팀을 쓰지 않으므로 `--scope`는 필요 없다. 그래서 `deploy.mjs`는 `VERCEL_TOKEN`이 있으면 `--scope`를 빼고, 소유자 로컬 로그인에서만 붙인다(`scripts/deployments/vercelScope.mjs`). 토큰 권한은 넓히지 않는다.
  - `vercel curl "/" --deployment <url>`도 `--scope`와 무관하게 먼저 계정(`getScope` → `/v2/user`)을 조회해 실패한다. 전체 URL 형식 `vercel curl "https://<배포>/경로"`는 계정 조회 없이 배포(`/v13/deployments/<호스트>`)와 프로젝트(`/v9/projects/<id>?teamId=`)에서 보호 우회 토큰을 찾으므로, `deploy.mjs`의 CSP 확인과 `deploy-preview.yml`의 커밋 확인을 이 형식으로 바꿨다.
  - 남은 위험(실측 전): 배포는 팀 조회가 `403 team_unauthorized`일 때만 계속된다(업스트림 테스트 기준, 404면 `Project not found`로 업로드 전에 멈춤). 전체 URL `curl`은 프로젝트의 "Protection Bypass for Automation" 토큰으로 보호된 배포를 읽는다(2026-12-10 재배포에서 CSP·커밋 확인 통과로 확인). 프로젝트에 우회 토큰이 하나도 없으면 CLI가 `PATCH /v1/projects/<id>/protection-bypass`로 만든다(이전 `--deployment` 형식도 같음). `vercel alias set`(`--alias`)은 계정 조회가 필수라 CI에서 실패한다(비치명, 자동 실행은 쓰지 않음).
  - 첫 CI Preview(run 48556456427, `32c4d2c`) 성공: 팀 조회 거부 뒤에도 배포가 진행됐고 커밋·CSP 확인 통과.
  - `deploy.mjs`는 Production과 공용이라 `deploy.mjs production`의 CSP 확인도 전체 URL 형식이다(로컬 로그인은 `--scope` 유지, CI 토큰 경로는 미실측이며 실패하면 확인 실패로 멈춤).
  - Production 워크플로 파일은 바꾸지 않았다: `rollback.mjs`의 `--scope`와 `deploy-production.yml`의 `vercel curl --deployment`는 Production 토큰이 프로젝트 한정이면 같은 이유로 실패한다(Production 시크릿 등록 전에 별도 작업).
  - 오프라인 재현: `node scripts/deployments/cli-scope-check.mjs <고정 CLI의 vercel bin>`(모의 API, 토큰·네트워크 불필요, deploy·curl 각 두 형식).
- Windows: 숨김 입력은 터미널(TTY)이 필요하다. PowerShell 또는 Windows Terminal에서 실행한다(Git Bash/mintty는 명령 앞에 `winpty`).
- 대안(프로젝트 한정이 불가능하거나 배포가 거부될 때, **임의로 팀·전체 계정 토큰을 쓰지 않는다**): ① Preview 전용 Vercel 프로젝트를 분리해 그 프로젝트 한정 토큰 사용(Production 배포 권한까지 분리, 환경 변수·도메인 재설정 필요), ② 이 프로젝트만 있는 별도 Hobby 팀으로 이전 후 팀 범위 토큰(팀 이전은 도메인·환경 변수 영향 큼), ③ Vercel Git 연동 Preview(토큰 불필요하지만 현재 GitHub 미연동 정책과 게이트(`deploy.mjs` DB 호환성 검사) 우회 문제), ④ 현행 유지: Preview는 소유자 로컬 `deploy.mjs`로만. 선택은 소유자 승인 사항이다.

## 5. 브랜치 정책

- `vercel` = 배포 계보이자 PR 대상. Ruleset `vercel: PR + CI 필수`(id 28936456):
  - 직접 Push·삭제·강제 Push 금지
  - PR 필수, CI `verify` 통과 필수
  - 코드 소유자 승인 필수, 최종 Push 후 재승인
  - 소유자는 **PR 병합에서만** 규칙을 우회한다. 자기 PR은 "bypass rules" 체크로 병합할 수 있지만 직접 Push는 못 한다.
- `claude/*` = Ruleset `claude/*: 관리자만 생성·갱신`(id 28936459). 지금은 Preview 배포 브랜치가 아니다. 개발 브랜치 Preview 허용 시 쓸 준비로 남긴다. 허용 조건은 권한 분리 검증이며, 예를 들어 두 번째 승인자 계정이나 Preview 전용 Vercel 프로젝트 분리 후 `preview` 배포 브랜치에 `claude/*`를 추가한다.
- 쓰기 권한 협업자 3명(`unttle`, `jihwan26`, `junbro07`, 2026-08~09 팀 프로젝트 시기)이 남아 있다. 정리는 보류 중이다(사용자 결정, 2026-12-08). 3장의 장치로 시크릿과 배포 계보는 보호된다. 개인 저장소라 읽기로 낮출 수 없어(공식 문서), 자동 병합 활성화 때 vercel 외 모든 브랜치·태그의 생성·Push를 Admin만 하도록 Ruleset을 추가한다([AUTO-MERGE.md](operations/AUTO-MERGE.md) 4-1, 5장).
- 자동 병합 설계와 초기 설정 스크립트(브랜치·태그 잠금 Ruleset, 승인 1→0, 코드 소유자 필수 해제, 필수 상태 `merge-guard` 추가): [AUTO-MERGE.md](operations/AUTO-MERGE.md) 5장. 소유자가 실행하기 전까지는 위 규칙이 그대로다.
- 작업 브랜치: `feat/*`, `fix/*`, `chore/*`, `ops/*`, 클라우드 세션의 `claude/*`. 마이그레이션이 있는 작업은 동시에 하나만 Production에 올린다.
- `main`은 무관한 과거 이력이다. PR·병합 대상이 아니다.

## 6. 전환 단계

1. ✅ PR #1 생성, CI 통과, Ruleset·Environments·vars 적용, 보안 보완(2026-12-08).
2. 소유자: PR #1 병합 → `preview` secrets 등록(4-1 도구, 명령 1개). 에이전트의 병합 API 호출은 deny 규칙에 막히는 것을 2026-12-08에 확인했다(의도된 동작).
3. Deploy Preview를 `vercel`에서 1회 실행(별칭 이동 없이) → 소유자 승인 → 결과를 handover에 기록.
4. `production` secrets 등록(별도 승인: Production 읽기 전용 자격증명을 GitHub에 등록).
5. 다음 승인된 Production 릴리스를 워크플로로 배포하고, 같은 날 롤백 워크플로 dry-run을 확인한다.
6. 두 번 연속 정상 배포 후 이 문서를 "기본 경로"로 바꾼다. CLI는 비상 수단으로 계속 문서화한다.

## 7. 범위 밖(별도 설계·승인)

- ~~Production 마이그레이션 자동화~~: [PRODUCTION-OPS](operations/PRODUCTION-OPS.md)에 구현(2026-12-22, `MJU_PRODUCTION_OPS` 전까지 휴면). 활성화하면 2장 표의 Production 두 줄, "DB 마이그레이션을 워크플로에 넣지 않는다", 6장 4~6단계를 그 문서가 대체한다.
- 로그인 상태 자동 스모크(전용 스모크 계정과 짧은 세션).
- Preview DB keep-alive(주 1회 `SELECT 1`).
- 두 번째 승인자 계정(에이전트 자기 승인의 완전 차단), Preview 전용 Vercel 프로젝트(토큰 범위 분리).
