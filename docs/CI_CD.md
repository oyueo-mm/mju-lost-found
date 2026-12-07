# CI/CD와 배포 체계

2026-12-07 작성. 로컬 Vercel CLI 배포를 GitHub Actions 기반으로 옮기는 계획과 현재 준비 상태다. **새 체계가 실제 배포로 검증될 때까지 기존 CLI 절차([operations/deployment.md](operations/deployment.md))가 비상 복구 수단으로 그대로 유효하다.**

## 1. 목표 흐름

```text
Claude Code Web 세션(개발·테스트, 운영 권한 없음)
   └─ 브랜치 Push → PR (대상: vercel)
        ├─ CI: scripts/ci/verify.sh (비밀값 없음, 자동)
        ├─ Preview 배포: 수동 실행(vercel 또는 claude/* 브랜치, environment: preview)
        └─ 사용자 검토 후 병합 → vercel
              └─ Production 배포: 수동 실행 + environment: production 승인자 승인
                   + 승인 참조 + 이 커밋으로 검증된 Preview 배포 ID
                   └─ 문제 시 Rollback Production (같은 승인)
```

## 2. 워크플로 (`.github/workflows/`)

| 파일 | 트리거 | 시크릿 | 하는 일 | 상태 |
| --- | --- | --- | --- | --- |
| `ci.yml` | 모든 PR, `vercel` Push, 수동 | 없음 | `verify.sh` 전체(빌드 포함, 모델 캐시, 전체 이력 checkout) | 동작 중. PR #1에서 첫 실행(얕은 클론 실패 → `fetch-depth: 0`으로 수정) |
| `deploy-preview.yml` | 수동만(`vercel`, `claude/*`) | `preview` 환경 | 품질 게이트 → Function Storage 가드(보관 배포 20개 미만) → `deploy.mjs preview --csp-mode=<선택>` (Prisma 재생성·클라이언트·Preview DB 호환 게이트, DeploymentRecord) → `/api/version` 커밋 대조 | 시크릿 등록 후 1회 검증 필요 |
| `deploy-production.yml` | 수동(`vercel` 브랜치만) | `production` 환경(승인자 필수) | 입력 검증(승인 참조, Preview `dpl_`, `DEPLOY PRODUCTION`) → 품질 게이트 → Preview 배포가 같은 커밋인지 확인 → 직전 Production 기록 → `deploy.mjs production --csp-mode=report-only --approval-reference` → 40분 로그 감시 | **준비만 됨. 활성화 전 사용자 승인** |
| `rollback-production.yml` | 수동(`vercel` 브랜치만) | `production` 환경 | `rollback.mjs`(금지 대상 차단, 도메인 확인), 기본 dry-run | 준비만 됨 |

설계 결정:
- **자동 Preview 배포를 하지 않는다**: 배포마다 Function Storage 약 0.31GB를 쓰고, 10GB 초과 시 Vercel이 롤백 대상까지 정리한 전례가 있다(2026-10-20). Fluid Active CPU 경고(2026-12-03) 중이기도 하다.
- **DB 마이그레이션을 워크플로에 넣지 않는다**: 마이그레이션은 트랜잭션으로 묶이지 않아 부분 적용될 수 있고, 백업·순서(마이그레이션 → 앱)가 릴리스마다 다르다. 운영자가 별도 승인으로 적용하고, 배포 워크플로의 DB 호환 게이트가 스키마 불일치 배포를 막는다.
- **Production 게이트는 읽기 전용 자격증명**: `deploy.mjs`의 DB 게이트는 메타데이터만 읽으므로 쓰기 권한이 있는 운영 자격증명 대신 `backup_reader`(접근 정책 `accessPolicy.mjs`가 인정) URL을 `PRODUCTION_DB_GATE_URL`로 둔다.
- 기존 스크립트를 재사용하고 우회하지 않는다. 워크플로는 자격증명 파일을 실행 중에만 만들고(umask 077) 끝나면 지운다. `.vercelignore`가 `.env.*` 업로드를 막는다.
- 공개 저장소·쓰기 협업자 대비 시크릿 격리(2026-12-07 적용):
  - 포크 PR에는 시크릿이 전달되지 않고, 외부 기여자의 워크플로 실행은 모두 승인이 필요하다(fork PR approval = all external contributors).
  - 쓰기 권한 협업자는 아무 브랜치나 Push하고 워크플로를 고칠 수 있다. 그래서 시크릿이 있는 환경은 **브랜치 정책**으로 묶고, 그 브랜치는 **Ruleset**으로 관리자만 만들거나 갱신하게 했다.
  - `VERCEL_TOKEN`은 환경(Preview/Production)별로 범위를 줄 수 없어 Preview 시크릿도 Production 배포 권한과 같다. 따라서 PR 라벨 트리거를 없앴다(쓰기 권한자 누구나 라벨을 붙일 수 있음).
  - 워크플로 입력은 모두 `env:`로 전달하고 `run:`에 직접 넣지 않는다(스크립트 주입 방지). `pull_request_target`은 쓰지 않는다.
  - Production 워크플로는 `vercel` 브랜치에서만 실행되며, `vercel`은 코드 소유자 승인 없이 바뀌지 않는다. 승인자는 소유자뿐이고 관리자 우회도 꺼 두었다.

## 3. 시크릿·변수 (사용자 등록, 값은 문서에 남기지 않음)

Settings → Environments:

| 환경 | 보호 규칙 | secrets | vars |
| --- | --- | --- | --- |
| `preview` | Deployment branches = `vercel`, `claude/*`(적용됨) | `VERCEL_TOKEN`, `PREVIEW_DATABASE_URL`(6543 풀러), `PREVIEW_DIRECT_URL`(5432) | `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `PREVIEW_SUPABASE_URL`, (선택) `MAX_DEPLOYMENTS` |
| `production` | Required reviewers = `oyueo-mm`, Deployment branches = `vercel`만, 관리자 우회 금지(적용됨) | `VERCEL_TOKEN`, `PRODUCTION_DB_GATE_URL`(backup_reader, 5432), `PREVIEW_DATABASE_URL`, `PREVIEW_DIRECT_URL` | `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `PRODUCTION_SUPABASE_URL`, `PREVIEW_SUPABASE_URL` |

- **vars는 2026-12-07 API로 등록 완료**(값은 `.vercel/project.json`과 로컬 env의 공개 Supabase URL). **secrets는 비어 있다** — 사용자가 등록한다.
- `VERCEL_TOKEN`: Vercel → Account Settings → Tokens에서 팀 `oyueo` 범위, 만료 기간을 두고 발급. 환경별로 다른 토큰을 쓰면 회수 범위가 좁아진다. 로컬 CLI 로그인은 비상 수단으로 유지.
- Supabase URL은 공개 값이지만 변수로 관리한다. 프로젝트 ID는 `.vercel/project.json`(로컬, gitignore)과 같다.

## 4. 전환 단계

1. ✅ `chore/cloud-dev-migration` PR #1 생성, CI 실행.
2. ✅ Ruleset 적용(아래 5장), Environments `preview`·`production` 생성(시크릿 없음).
3. `preview` 시크릿 등록(사용자) → Deploy Preview 수동 1회(별칭 이동 없이) → 결과를 handover에 기록.
4. `production` 환경·시크릿 등록(승인 필요: Production 읽기 전용 자격증명을 GitHub에 등록).
5. 다음 승인된 Production 릴리스에서 워크플로로 배포하고, 같은 날 CLI 롤백 경로가 여전히 동작함을 dry-run으로 확인.
6. 두 번 연속 정상 배포 후 이 문서의 상태를 "기본 경로"로 바꾼다. CLI는 비상 수단으로 계속 문서화한다.

## 5. 브랜치 정책

- `vercel` = 배포 계보이자 PR 대상. Ruleset `vercel: PR + CI 필수`(id 28936456): 직접 Push·삭제·강제 Push 금지, PR 필수, CI `verify` 통과 필수, 코드 소유자(`.github/CODEOWNERS`) 승인 필수, 최종 Push 후 재승인. 저장소 관리자(소유자)는 **PR 병합에서만** 규칙을 우회할 수 있어 자기 PR을 병합할 수 있지만 직접 Push는 못 한다. 클라우드 세션도 소유자 계정으로 Push하므로 같은 규칙을 받는다.
- `claude/*` = Ruleset `claude/*: 관리자만 생성·갱신`(id 28936459). 협업자는 만들거나 갱신할 수 없고, Preview 환경은 이 브랜치와 `vercel`만 받는다. Claude Code Web 기본 브랜치 이름이 `claude/`이므로 웹 세션은 그대로 Preview 배포를 실행할 수 있다.
- 쓰기 권한 협업자 3명(`unttle`, `jihwan26`, `junbro07`, 2026-08~09 팀 프로젝트 시기)이 남아 있다. 위 장치로 시크릿과 배포 계보는 보호되지만, 더 필요 없으면 Settings → Collaborators에서 제거하거나 Read로 낮추는 것이 가장 단순하다(사용자 결정).
- 작업 브랜치: `feat/*`, `fix/*`, `chore/*`, `ops/*`, 클라우드 세션의 `claude/*`. 독립 작업은 브랜치를 나눠 병렬 진행하고, 마이그레이션이 있는 작업은 동시에 하나만 Production에 올린다.
- `main`은 무관한 과거 이력이다. PR·병합 대상이 아니다.

## 6. 범위 밖(별도 설계·승인)

- Production 마이그레이션 자동화(백업 → 적용 → 권한 검사 → 배포 순서를 Actions로).
- 로그인 상태 자동 스모크(전용 스모크 계정과 짧은 세션).
- Preview DB keep-alive(주 1회 `SELECT 1`).
- 액션 SHA 고정, Dependabot.
