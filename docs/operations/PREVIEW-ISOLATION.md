# Preview·Production 분리 (PREVIEW-ISOLATION)

2026-12-12 설계. 소유자 지시(2026-12-12): **Preview는 자유로운 개발·실험·검증 환경**이고 Production에 영향을 주지 않는 한 개별 승인 없이 진행한다. **Production은 검증된 Preview 변경을 통합 보고한 뒤 소유자 승인으로만** 반영한다. 기존 보안 규칙을 무작정 없애거나 토큰 권한을 넓히지 않고, Production 차단을 기술적으로 보장한다.

이 문서는 설계, 소유자 1회 설정 절차, 적용 후 운영 규칙을 함께 담는다. 적용 전에는 [CI_CD.md](../CI_CD.md)와 [AUTO-MERGE.md](AUTO-MERGE.md)의 현재 규칙이 그대로 유효하다. 저장소 쪽 변경은 모두 **휴면 상태**로 들어가고, 소유자 설정 도구가 경계 증명을 통과한 뒤 마지막에 저장소 변수 `MJU_PREVIEW_ISOLATION=on`을 켜야 동작한다.

## 1. 지금 구조의 문제

| 문제 | 근거 | 결과 |
| --- | --- | --- |
| Preview와 Production이 **같은 Vercel 프로젝트** | `mju-lost-found-vercel` 하나에 Production(`mju-find.vercel.app`)과 Preview 배포 | 프로젝트 한정 Preview 토큰도 **Production 배포·롤백·별칭 이동이 가능**하다([CI_CD.md](../CI_CD.md) 3장 전제) |
| 그 토큰이 GitHub `preview` 환경에 있고 승인자가 없다 | 2026-12-10 `preview` 승인자 해제, `MJU_AUTO_PREVIEW=on` | `vercel` 브랜치의 워크플로 코드가 곧 Production 배포 권한에 닿는다. 그래서 워크플로·high PR을 모두 소유자가 병합해야 했다 |
| 에이전트의 GitHub 권한 = 소유자 계정 | 클라우드 세션 `gh api` | GitHub 안의 승인(환경 승인, Ruleset 우회 병합)은 에이전트도 기술적으로 할 수 있다. 막는 것은 권한 가드(소프트 통제)뿐이다 |
| Preview 개발이 소유자 병합을 기다림 | high(인증·관리자·DB) PR은 소유자 병합 | 단계 3에서 소유자 병합 대기 PR이 계속 쌓였다 |
| 로컬 임시 DB가 확인 창을 띄움 | `initdb`·`pg_ctl`·`psql -c`·인라인 env 조합, 시스템 Postgres에 pgvector 없음 | 스레드가 확인 창에서 멈췄다 |

## 2. 목표 구조

```text
작업 브랜치 claude/* ──PR──▶ vercel (통합·Preview 계보, 에이전트 자동 병합)
                               │ CI 성공 + 앱 변경
                               ▼
                    Deploy Preview (GitHub 환경 preview)
                      Preview DB 마이그레이션 → Vercel 프로젝트 mju-find-preview에 배포
                      → 커밋 확인 → 고정 주소 mju-lost-found-preview.vercel.app 이동 → 오래된 배포 정리
                               │
             에이전트: 릴리스 PR vercel → production (통합 보고)
                               │ 소유자 검토·병합 = 승인
                               ▼
                    production (운영 계보, 소유자만 병합)
                               │ 소유자 PC: (필요 시) 승인 실행기로 마이그레이션 → deploy.mjs production
                               ▼
                    Vercel 프로젝트 mju-lost-found-vercel (Production 전용) → mju-find.vercel.app
```

| 자원 | Preview | Production |
| --- | --- | --- |
| Git 브랜치 | `vercel`(기존, 기본 브랜치, PR 대상 그대로) | `production`(신규, 현재 Production 커밋 `109545e`에서 시작) |
| Vercel 프로젝트 | **`mju-find-preview`(신규)**, Git 미연동, Standard Protection | `mju-lost-found-vercel`(기존). 이후 Preview 배포를 만들지 않는다 |
| 고정 주소 | `mju-lost-found-preview.vercel.app`(기존 별칭을 새 프로젝트로 옮김: Google OAuth 리디렉트 재등록 불필요) | `mju-find.vercel.app` |
| Supabase | 기존 Preview 프로젝트(`swqv…`) | 기존 Production 프로젝트(`tmif…`) |
| Google OAuth | 지금 Preview 환경 변수의 클라이언트 그대로(옛 프로젝트 Preview 값 복사) | 지금 Production 클라이언트 그대로 |
| 배포 자격증명 | GitHub `preview` 환경의 **새 프로젝트 한정 토큰**(`mju-find-preview`만) | **소유자 PC의 Vercel 로그인만.** GitHub·클라우드 세션에는 두지 않는다 |
| DB 자격증명 | GitHub `preview` 환경 `PREVIEW_DATABASE_URL`·`PREVIEW_DIRECT_URL`(기존), Vercel `mju-find-preview` 환경 변수 | 소유자 PC와 Vercel Production 환경 변수만 |
| 병합 | 에이전트 자동 병합(아래 4장 조건) | 소유자 |

브랜치 이름을 바꾸지 않은 이유: `vercel`은 기본 브랜치이자 모든 PR 대상, Ruleset·merge-guard·merge-watch·Dependabot·문서가 전제한다. 통합 계보를 새로 만드는 대신 **운영 계보 `production`을 새로 만들어** 바꿀 곳을 Production 쪽 3개 워크플로로 줄였다.

## 3. 기술적 보장 (무엇이 무엇을 막는가)

| 경로 | 막는 장치 | 강도 |
| --- | --- | --- |
| Preview 워크플로·에이전트 코드가 Production에 배포 | Preview 토큰은 `mju-find-preview` 한정. 설정 도구가 등록 전에 **Production 프로젝트 조회·배포 목록·별칭 이동이 거부됨을 실측**하고 하나라도 허용되면 저장하지 않는다(8장 V4) | 기술(Vercel 서버) |
| GitHub에서 Production 배포·롤백 워크플로 실행 | GitHub `production` 환경에 시크릿을 **등록하지 않는다**. 워크플로는 남지만 토큰이 없어 아무것도 못 한다. 실행 ref도 `production`만 | 기술(자격증명 부재) |
| 에이전트가 소유자 권한으로 승인·우회 병합 | `production`에 들어가도 배포는 소유자 PC에서만 일어난다. `deploy.mjs production`은 체크아웃이 `origin/production` 끝과 같고 작업 트리가 깨끗해야 배포한다 | 기술(배포 위치) + 가드(병합) |
| Preview 코드가 운영 비밀값을 읽음 | `mju-find-preview`의 환경 변수는 Preview 값만, `VERCEL_API_TOKEN`·`GITHUB_TOKEN`은 넣지 않고 서명·암호 키(`AUTH_SECRET`, `CRON_SECRET`, `WITHDRAWN_IDENTITY_SECRET`, VAPID)는 새로 만든다. Production 데이터에 닿는 값은 **값 자체로 Preview 소유를 증명해야 쓴다**(Production 값과 비교하지 않는다. Sensitive라 읽을 수 없고 읽지도 않는다): DB URL·Supabase URL은 호스트, Supabase JWT 키는 안의 `ref`, `sb_*` 키는 Preview 프로젝트가 받아들이고 같은 호출의 가짜 키는 거부하는지(공개 `/auth/v1/settings`), Realtime 서명 키는 Preview 공개 JWKS에 있고 Production 공개 JWKS에 없는지. 확인할 수 없으면 거부(dry-run에도 표시). Google OAuth 값은 지금 Preview 환경의 값을 그대로 쓰며, 두 환경이 같은 클라이언트를 쓰더라도 그 값으로 Production 데이터에 접근할 수는 없어 같은 값을 허용한다 | 기술(값 분리) |
| Preview 앱이 Production DB에 접속 | `accessPolicy.mjs`: Preview 런타임은 Preview DB만(기존). Preview 프로젝트에는 Production URL이 없다 | 기술(기존) |
| 로컬 테스트가 원격 DB에 접속 | `local-test-db.mjs`는 상속받은 DB 변수를 지우고 127.0.0.1 URL만 넘긴다(6장). 실수 방지 장치이지 보안 경계는 아니다(`node`·`npm`·`npx`는 임의 코드를 돌릴 수 있다) | 실수 방지 |
| Preview 토큰 유출 | 피해 범위 = Preview 프로젝트·Preview DB(테스트 데이터). 90일 만료, 갱신 시 같은 증명. 매 Preview 실행의 `preview-alias.mjs check`도 그 토큰으로 Production 프로젝트 조회가 거부되는지 다시 확인한다 | 범위 제한 |
| 저장소 변수만 켜짐(설정 없이) | merge-guard는 `MJU_PREVIEW_ISOLATION=on`**과** `production` 브랜치 규칙(삭제·강제 Push 금지·PR 필수)이 실제로 걸려 있을 때만 high 앱 변경을 자동 병합한다(`GET rules/branches/production`). 아니면 이전 규칙 | 기술(조건 2개) |
| 설정 전에 누가 `production` 브랜치를 만들어 둠 | 설정 도구는 이미 있는 브랜치를 끝 커밋이 현재 Production이거나, 그 후손이면서 `vercel`에 이미 들어 있을 때만 채택한다. 아니면 중단 | 기술(설정 도구) |

남은 위험(받아들이고 기록):
- `production` 브랜치 병합은 에이전트도 기술적으로 할 수 있다(소유자 계정 권한). 막는 것은 권한 가드와 Ruleset 소유자 우회 전용 설정뿐이다. 다만 그렇게 병합돼도 소유자가 PC에서 배포하지 않으면 Production은 바뀌지 않는다. 배포 전 소유자는 릴리스 PR과 `production` 끝 커밋이 같은지 본다(`deploy.mjs`가 출력).
- Hobby 사용량(Active CPU 4시간/30일, 배포 저장 10GB, 동시 빌드 1)은 **계정 단위라 두 프로젝트가 나눠 쓴다**. Preview가 많이 쓰면 Production 함수가 멈출 수 있다 → 7장의 상한·정리로 묶는다.
- Preview DB는 자유 실험 대상이다. **실제 이용자 개인정보를 Preview DB에 복사하지 않는다**(테스트 계정·가짜 데이터만). 이 전제가 깨지면 이 설계의 개인정보 보장도 깨진다.

## 4. Preview 자율 흐름

1. 작업 → PR(대상 `vercel`) → CI `verify`.
2. 위험도별 검증은 그대로: low=CI, medium=CI+독립 검증, high=CI+심층 독립 검증(`MJU-FIND-VERIFY`, 현재 HEAD).
3. **`MJU_PREVIEW_ISOLATION=on`이면 high 앱 변경도 자동 병합 대상**이다(merge-guard). 인증·관리자·DB 스키마·마이그레이션 코드가 여기에 든다. 여전히 소유자 병합인 것:
   - 인프라·정책 파일: `.github/**`, `.claude/**`, `scripts/{ci,deployments,cloud,backup,db,dev,context}/**`, `package.json`·잠금 파일·`node_modules`·`.npmrc`·`.vercelignore`·`vercel.*`·`next.config.ts`·`prisma*.config.ts`·`.env*`·`certs/**`, `src/lib/devstats/vercelDeployment.mjs`, `src/lib/db/{accessPolicy.mjs,tls.ts}`, `AGENTS.md`·`CLAUDE.md`·전달 정책 문서(`OWNER_MERGE_PATHS`). 배포 경계 자체를 바꾸는 파일이라 Preview 안에서도 에이전트가 스스로 넓힐 수 없게 한다.
   - 작성자가 `oyueo-mm`이 아닌 PR, 작업 기록의 승인 변경.
4. 병합 → `vercel` push CI 성공 → Deploy Preview(앱 변경이 있고 24시간 상한 이내):
   - **Preview DB 마이그레이션 적용**(`prisma migrate deploy`, Preview 직접 연결 5432). 원격 DB에 `migrate dev/reset`·`db push`는 계속 금지.
   - `deploy.mjs preview` → 커밋 확인 → **고정 주소 이동**(`scripts/deployments/preview-alias.mjs`, REST. CLI `alias set`은 계정 조회 때문에 프로젝트 토큰으로 실패한다) → **오래된 Preview 배포 정리**(최근 READY 3개와 고정 주소 배포만 유지).
5. 실패하면 에이전트가 고쳐 다시 PR. 사용자 호출 없음.

Preview DB 마이그레이션이 실패해 일부만 적용되면 에이전트가 후속 마이그레이션으로 고친다. Preview DB에는 테스트 데이터만 있으므로 백업 단계를 두지 않는다(Production 마이그레이션은 백업 → 승인 순서 그대로).

## 5. Production 승인 흐름

1. 에이전트가 릴리스 PR `vercel → production`을 연다. 본문은 통합 보고: 포함 PR·위험도·검증 기록, 마이그레이션 목록, 검증한 Preview 배포 ID와 커밋, 남은 위험, 롤백 대상. 마이그레이션이 있으면 PR 하나에 하나의 릴리스만 담는다.
2. **소유자가 검토하고 "Create a merge commit"으로 병합한다**(squash 금지: `vercel`과 이력이 갈라져 다음 릴리스 PR이 충돌한다). 병합이 승인이다.
3. 소유자 PC:
   - 마이그레이션이 있으면 백업·복원 검증 → `scripts/db/approved-operation.mjs`로 적용(기존 절차, [deployment.md](deployment.md)).
   - `git switch production && git pull --ff-only` → `node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference <REF>`. `deploy.mjs`는 HEAD가 `origin/production` 끝이 아니거나 작업 트리가 깨끗하지 않으면(추적하지 않는 파일 포함) 거부한다. 이 확인은 설정 전에도 적용된다: `production` 배포는 이 PR 병합 뒤부터 작업 트리가 깨끗해야 하고 `git ls-remote origin`이 성공해야 한다(브랜치가 아직 없으면 경고만 하고 이전처럼 현재 체크아웃을 배포).
4. 배포 뒤 확인은 에이전트가 공개 주소로 한다(`/api/version` 커밋 대조, 공개 페이지).
5. 긴급 수정: `vercel`에 먼저 병합하고 같은 방식으로 릴리스 PR. `production`에 직접 PR한 경우 바로 `production → vercel` 역병합 PR을 연다.

> 2026-12-22: PC 없는 릴리스 경로(휴면)와 자격증명 등록의 새 전제·남은 위험은 [PRODUCTION-OPS](PRODUCTION-OPS.md) 1·7장에 있다. 소유자가 활성화를 결정하기 전에는 이 장이 그대로 유효하다.

GitHub의 `deploy-production.yml`·`rollback-production.yml`은 `production` 브랜치 전용으로 바꿔 남긴다. 시크릿을 등록하면 위 3장의 "자격증명 부재" 보장이 "환경 승인(소프트)"으로 약해진다. 등록은 두 번째 승인자 계정을 둔 뒤 별도 승인으로만 검토한다.

## 6. 로컬 테스트 DB (사용자 개입 없는 전용 경로)

```bash
node scripts/db/local-test-db.mjs run --reset -- node scripts/어떤-검증.mjs   # 시작 → 마이그레이션 → 명령 → 종료
node scripts/db/local-test-db.mjs up            # 계속 띄워 둘 때(백그라운드 실행), Ctrl+C로 종료
node scripts/db/local-test-db.mjs reset         # 데이터 폴더 삭제
```

- 엔진: PGlite(Postgres 17 + pgvector, prisma 의존성으로 잠금 파일에 고정). 시스템 Postgres 16에는 pgvector가 없다.
- 경계: 127.0.0.1만, 포트 `MJU_LOCAL_DB_PORT`(기본 54329), 데이터 `.local-db/pglite`(gitignore), 상속된 `DATABASE_URL`·`DIRECT_URL`·`PREVIEW_*`·`PRODUCTION_DB_GATE_URL`·`PG*`·승인 변수는 지우고 로컬 URL만 넘긴다(`accessPolicy`가 `local`로 판정). `run`은 `node`·`npm`·`npx`·`psql`만 실행한다.
- 실행 표식(2026-12-15): 시작할 때마다 새 토큰을 이 DB의 `mju_local_test.instance`에 쓰고 자식에게 `MJU_LOCAL_TEST_DB_TOKEN`으로 넘긴다. 쓰기를 하는 검증 스크립트는 `assertLocalTestDatabase(db)`로 연결한 DB에 같은 토큰이 있는지 먼저 본다. localhost 주소만으로는 로컬 임시 DB라고 단정할 수 없기 때문이다(원격 DB로 가는 터널). 이것도 실수 방지 장치다.
- Supabase 전용 객체(`extensions`·`realtime` 스키마, `realtime.topic()`, `anon`·`authenticated`·`service_role` 역할)는 빈 대역으로 먼저 만든다. 이름만 맞춘 것이며 Realtime 인가·Storage·Auth 동작은 흉내 내지 않는다.
- 실측(2026-12-12, 이 컨테이너): 빈 DB에 마이그레이션 83개 전부 적용, `vector` 0.8.1.
- 단위 테스트(`vitest`)는 여전히 DB에 접속하지 않는다(`accessPolicy`의 test 문맥). 이 DB는 스크립트·개발 서버·통합 확인용이다.

## 7. 비용·한도 (Hobby 무료 유지)

| 항목 | 한도(계정 공유) | 설계 |
| --- | --- | --- |
| 프로젝트 수 | 200 | +1 |
| 배포 | 하루 100, 동시 빌드 1 | 자동 Preview 24시간 **6건**(기존 3, `MJU_AUTO_PREVIEW_DAILY_MAX`). Production 배포와 빌드가 겹치면 하나가 기다린다 |
| 배포 저장(Function Storage) | 10GB(배포당 약 0.31GB). 초과 시 Vercel이 롤백 대상까지 정리한 전례 | Preview 프로젝트는 **최근 READY 3개 + 고정 주소 배포**만 유지(약 1.2GB 이하). 옛 프로젝트의 Preview 배포 4개는 소유자가 정리 가능(선택) |
| Active CPU | 4시간/30일 이동 기간 | Preview 배포는 target=preview라 **cron이 돌지 않는다**. 트래픽은 소유자·자동 확인뿐. 무거운 E2E를 Preview 주소에 반복하지 않는다 |
| Supabase | Free 활성 프로젝트 2개 | 새 프로젝트 없음(기존 Preview 재사용). 1주 비활성 일시정지는 자동 Preview의 마이그레이션 접속이 줄여 준다 |
| GitHub Actions | 공개 저장소 무료 | 변화 없음 |

추가 비용 0원. 유료 기능(Password Protection, Custom Environments, 두 번째 팀)은 쓰지 않는다.

## 8. 이전 절차 (소유자 1회)

모든 조작은 소유자 PC에서 **도구 하나**로 한다. 에이전트는 dry-run 결과만 읽는다.

```bash
git switch vercel && git pull --ff-only          # 이 설계 PR 병합 뒤
npm ci --ignore-scripts --prefix .github/tools/secrets
node .github/tools/setup/preview-isolation-setup.mjs            # dry-run: 할 일과 현재 상태(GET만)
node .github/tools/setup/preview-isolation-setup.mjs --confirm=ISOLATE-PREVIEW
```

무입력 실행(Remote Control 등): `--confirm=ISOLATE-PREVIEW --yes --token-from=clipboard`. Sensitive라 옛 프로젝트에서 읽을 수 없는 Preview 값은 `.env.preview.local` → `.env.development.local` → `.vercel/regression-preview.env` → 옛 프로젝트의 development 값(읽기 가능) → (Realtime 키) `.vercel/realtime-preview-manual.dpapi` 순으로 찾고, 3장 증명과 Google 클라이언트 쌍 확인(잘못된 code로 토큰 요청 → `invalid_grant`면 쌍 일치)을 통과한 값만 쓴다. dry-run은 이름별로 어느 출처가 증명됐는지만 보여 준다. `ADMIN_ACTIVITY_VIEWER_IDS`는 현재 코드가 읽지 않아(권한 `stats.admins`로 대체) 없으면 건너뛴다. `--yes`에서는 증명된 값이 없으면 숨김 입력 대신 중단한다. 토큰은 대시보드에서만 만들 수 있다(Vercel CLI 59.11.7: OAuth `vercel login`으로는 토큰 생성 API가 거부됨). 도구가 이름 `gha-preview-isolated-<UTC 날짜-시각>`을 출력하고, 대시보드에서 Create → Copy 하면 클립보드에서 한 번 읽고 비운다. 설정이 끝나면 `finish`가 Deploy Preview를 실행해 **새 토큰으로 배포·고정 주소 이동이 성공한 것을 확인한 뒤에만** 옛 `gha-preview-<날짜>` 토큰을 소유자 로그인으로 폐기한다. 저장한 토큰이 이름으로 정확히 하나 확인될 때만 폐기하고, 저장 1시간 전 이후에 만든 토큰은 이름과 상관없이 남긴다(대시보드에서 이름을 잘못 입력해도 새 토큰이 지워지지 않게). 그 밖에는 폐기하지 않고 대시보드 Revoke를 안내한다. 90일 갱신은 `rotate-token --confirm=ISOLATE-PREVIEW`(같은 증명, 저장, 확인 뒤 다른 isolated 토큰 폐기). 저장한 토큰 이름은 `preview` 환경 변수 `VERCEL_TOKEN_NAME`에 남긴다.

준비물: `gh auth login`(oyueo-mm, `delivery-setup.mjs` 때와 같음), Vercel CLI 소유자 로그인(`vercel login`, 도구는 잠금 파일로 고정한 CLI를 `.github/tools/vercel-cli`에 설치해 그 로그인을 쓴다), Production 프로젝트에 링크된 체크아웃(`.vercel/project.json`)과 `.env.preview.local`(기존). 숨김 입력이 있으므로 PowerShell·Windows Terminal에서 실행한다. 도구 순서(각 단계는 다시 실행해도 안전, 실패 시 그 자리에서 멈춤):

| 단계 | 내용 | 사람 손 |
| --- | --- | --- |
| V1 | Vercel 프로젝트 `mju-find-preview` 생성(없을 때만), 빌드 설정을 Production 프로젝트에서 복사, Standard Protection | 없음 |
| V2 | 환경 변수(Preview 대상)를 분류표(`.github/tools/setup/previewIsolation.mjs` `ENV_RULES`)대로 설정: Preview 값 복사(옛 프로젝트 Preview 환경 → `.env.preview.local` 순), `AUTH_SECRET`·`CRON_SECRET`·`WITHDRAWN_IDENTITY_SECRET`·VAPID 키쌍은 새로 생성(그래서 Preview DB의 기존 탈퇴 해시·푸시 구독은 새 값과 맞지 않는다. Preview에만 영향), `VERCEL_API_TOKEN`·`GITHUB_TOKEN` 등 토큰류는 제외, 목록에 없는 이름은 건너뛰고 출력. 옛 프로젝트에서는 Preview 대상 변수만 하나씩 읽는다(Production 전용 값은 읽지 않음). Supabase 키·Realtime 서명 키·DB URL은 3장 방식으로 Preview 소유를 증명하지 못하면 거부(숨김 입력 값은 입력 즉시). dry-run이 복사·생성·입력·제외 목록과 소유 확인 결과를 보여 준다. 값은 화면에 출력하지 않는다 | Sensitive라 읽을 수 없는 값(예: `GOOGLE_CLIENT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `MJU_REALTIME_PRIVATE_JWK`)만 숨김 입력 |
| V4 | 새 토큰: 대시보드에서 `mju-find-preview` 하나로 발급(90일) → 숨김 입력 → **경계 증명**. 도구가 소유자 로그인으로 Preview 프로젝트에 정적 시험 배포 1개와 Production 배포에 시험 별칭(`mju-boundary-…`)을 만든 뒤 새 토큰으로: 자기 프로젝트·배포 목록 읽기와 **자기 배포에 별칭 지정은 성공**해야 하고, 계정(`/v2/user`)·Production 프로젝트 조회·Production 배포 목록·Production 환경 변수 목록·Production 프로젝트 PATCH·Production 배포에 새 별칭·**시험 별칭을 Production 배포에서 빼앗아 오기**는 모두 거부돼야 하며, 고정 CLI가 토큰을 받아야 한다. 시험 객체는 끝나면 지운다. 하나라도 아니면 아무것도 저장하지 않는다 | 대시보드 토큰 발급 1회 |
| V3 | (V4 통과 뒤) 고정 주소 `mju-lost-found-preview.vercel.app`를 옛 프로젝트 배포에서 해제. 다음 Preview 배포가 새 프로젝트로 지정한다 | 없음 |
| G1 | GitHub `preview` 환경: `VERCEL_TOKEN` 교체, `VERCEL_PROJECT_ID` 변경(DB 시크릿 유지) | 없음 |
| G2 | `production` 브랜치 생성(현재 Production `/api/version` 커밋, `vercel` 조상인지 확인. 이미 있으면 3장 조건을 만족할 때만 채택) + Ruleset `production: 소유자 병합만`(PR·`verify` 필수, 코드 소유자 승인 필수, 삭제·강제 Push 금지, 우회=관리자 PR 병합만) | 없음 |
| G3 | `production` 환경 배포 브랜치 `vercel` → `production`. 시크릿은 비운 채 유지 | 없음 |
| G4 | 저장소 변수 `MJU_AUTO_PREVIEW_DAILY_MAX=6`, 마지막에 `MJU_PREVIEW_ISOLATION=on` | 없음 |
| 끝 | 옛 Preview 토큰(옛 프로젝트 한정) 대시보드에서 Revoke | 대시보드 1회 |

되돌리기: `MJU_PREVIEW_ISOLATION`을 지우면 merge-guard·워크플로가 이전 규칙(high 소유자 병합, 별칭 이동·마이그레이션·정리 없음)으로 돌아간다. 도구는 GitHub 쪽 변경(변수·Ruleset·브랜치·환경 배포 브랜치)의 되돌리기 기록을 소유자 PC `~/.mju-find/preview-isolation/<시각>/undo.json`에 남기고 `restore <폴더>`를 제공한다. Vercel 프로젝트·환경 변수와 새 `VERCEL_TOKEN`은 되돌리지 않는다(남겨도 Production에 영향 없음, 옛 방식으로 돌아가려면 `register-preview-secrets.mjs`로 옛 프로젝트 토큰을 다시 등록). `production` 브랜치는 설정 때 만든 커밋 그대로일 때만 지운다(릴리스가 병합된 뒤면 남긴다). 단계 중간에 실패하면 그 실행의 GitHub 변경을 즉시 되돌리고, 다시 실행하면 끝난 단계는 건너뛴다. 단 이미 `preview` 환경이 새 프로젝트를 가리키면 V4 경계 증명도 건너뛴다(토큰 값은 GitHub에서 다시 읽을 수 없다). 90일 토큰 갱신 때 같은 증명을 거치는 절차는 첫 만료 전에 별도 PR로 도구에 넣는다(그 전까지는 매 실행의 `check`가 Production 조회 거부를 확인한다). 되돌린 뒤 이미 success를 받고 auto-merge가 켜진 high PR은 다음 이벤트까지 남으므로 `merge-watch.mjs plan`으로 확인한다.

적용 후 에이전트 첫 확인(사용자 호출 없음): 앱 변경 low PR 1건으로 PR → CI → 자동 병합 → Deploy Preview(마이그레이션 no-op → 배포 → 커밋 확인 → 별칭 이동 → 정리) 성공, 고정 주소 `/api/version` 커밋 일치, `production` 환경·Ruleset 상태 읽기.

## 9. 대안 검토

| 대안 | 판단 |
| --- | --- |
| 같은 프로젝트 유지 + 토큰 범위 축소 | Vercel 토큰은 Preview/Production을 나눌 수 없다. 기각 |
| Preview 프로젝트에서 `--prod` 배포(자동 도메인으로 고정 주소) | `VERCEL_ENV=production`이 되어 `accessPolicy`가 Preview DB를 거부(앱 전체 정지)하고, cron이 돌고, Hobby에서 Production 도메인은 보호되지 않아 공개된다. 보안 코드를 고쳐야 한다. 별칭 REST가 거부될 때만 재검토 |
| Vercel Git 연동 Preview | 토큰은 필요 없지만 DB 호환 게이트를 우회하고 GitHub 미연동 정책과 충돌. 기각 |
| Preview를 별도 Vercel 계정·팀으로 | 경계는 가장 강하지만 Hobby 팀 추가는 유료이고 계정 분리는 약관 해석 문제. 기각 |
| GitHub에서 Production 배포(환경 승인) | 승인자가 소유자 한 명이고 에이전트가 같은 계정이라 소프트 통제. 두 번째 승인자 계정 뒤 별도 검토 |
| 통합 브랜치를 새로 만들고 `vercel`을 운영 계보로 | 바꿀 곳(기본 브랜치·PR 대상·Ruleset·가드·문서)이 많다. `production` 신설로 대체 |

## 10. 확인하지 못한 가정 (적용 때 도구가 실측)

- 프로젝트 한정 토큰으로 `POST /v2/deployments/{id}/aliases`가 **자기 프로젝트 배포에는 허용**되고 다른 프로젝트 배포에는 거부된다(공개 사례: CLI는 실패, REST는 성공). 이 세션은 vercel.com이 차단돼 문서를 못 읽었다. V4가 Production 쪽 거부를 증명하지 못하면 토큰을 저장하지 않는다. 자기 프로젝트 별칭이 거부되면 첫 Preview 실행이 "고정 주소 미이동"으로 실패를 보고하고, 대안은 9장 두 번째 줄(별도 설계·승인).
- 고정 주소(사용자 지정 별칭)는 Standard Protection으로 보호된다(현재 Preview 별칭과 같은 상태). Google 로그인 시험은 지금처럼 소유자의 Vercel 로그인 또는 보호 우회 토큰으로 한다.
- 배포 작업은 `npm ci --ignore-scripts`라 Prisma 스키마 엔진이 설치 단계에서 받아지지 않는다. `prisma migrate deploy`는 없으면 실행 시 받는다(이 컨테이너에서 node_modules의 엔진을 치운 뒤 캐시로 통과 확인, 새 러너에서의 다운로드는 첫 실행에서 확정). 실패하면 Preview 배포 전에 멈추고(DB 변경 없음) 엔진 고정 방식을 별도 PR로 정한다.
- GitHub `production` Ruleset의 코드 소유자 승인 + 관리자 PR 우회 조합은 기존 `vercel` Ruleset(2026-12-07)과 같은 형식이다.
- 옛 프로젝트 변수 하나의 복호화 조회(`GET /v1/projects/{id}/env/{envId}`)가 값을 돌려준다. 돌려주지 않으면 그 값은 `.env.preview.local` 또는 숨김 입력으로 받는다(안전 쪽).
- Supabase `GET /auth/v1/settings`가 그 프로젝트의 유효한 API 키(`sb_publishable_*`·`sb_secret_*`)에 200, 다른 키에 401을 준다. 아니면 그 키는 거부되고 dry-run에 보인다. 그때는 키를 JWT 형식(legacy)으로 넣거나 이 확인을 별도 PR로 고친다.
- 경계 증명은 Production 프로젝트로의 배포 생성·환경 변수 쓰기·프로젝트 도메인 이동을 직접 시험하지 않는다(시험 자체가 Production을 바꿀 위험). 프로젝트 조회·PATCH·환경 변수 목록·배포 목록·별칭 탈취가 모두 거부되는 토큰이 그 쓰기만 허용받는 경우는 없다고 보고, 실제 거부는 매 실행의 `check`가 조회 거부로 다시 확인한다.
