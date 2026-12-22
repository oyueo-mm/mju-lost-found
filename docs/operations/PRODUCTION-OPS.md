# PC 없는 Production 운영 (백업·릴리스·롤백·점검)

2026-12-22 작성. 소유자 PC가 꺼져 있어도 Production을 백업·릴리스·롤백·점검하기 위한 설계와 절차다. **휴면 상태다**: 저장소 변수 `MJU_PRODUCTION_OPS=on`과 5장의 소유자 설정 전에는 아무 것도 실행되지 않고, 지금까지처럼 소유자 PC 절차([release-2026-12-23.md](release-2026-12-23.md), [deployment.md](deployment.md))를 쓴다. 12-23 출시에는 쓰지 않는다.

## 1. 구성과 신뢰 경계

| 하는 일 | 워크플로 | 자격증명(환경) | 사람 승인 |
| --- | --- | --- | --- |
| 릴리스 PR 만들기 | `release-pr.yml` | 자동 병합 App, PR 쓰기만(`automerge`) | 없음(열기만 함) |
| 릴리스 병합 | 기존 `owner-approval.yml` | 자동 병합 App | **소유자 ①** |
| 계획·검사 | `deploy-production.yml` plan | 없음 | 없음 |
| 배포 전 백업·복원 검증·마이그레이션 리허설 | 같은 파일 backup | 읽기 전용(`production-backup`) | 없음 |
| DB 마이그레이션 | 같은 파일 migrate | 운영 DB 쓰기(`production-db`) | **소유자 ②**(있을 때만) |
| 앱 배포·점검·자동 복귀 | 같은 파일 deploy | Vercel 프로젝트 한정 토큰(`production`) | **소유자 ③** |
| 매일 백업 | `production-backup.yml` | 읽기 전용(`production-backup`) | 없음 |
| 상태 점검·알림 | `production-watch.yml` | 없음 | 없음 |
| 롤백 | `rollback-production.yml` | `production` | **소유자** |

경계:

- **개발 세션에는 운영 자격증명이 없다.** 자격증명은 GitHub 환경에만 있고, 세 환경 모두 배포 브랜치가 `production` 하나다. `production`에는 소유자가 승인한 병합만 들어가므로(HARDENING) 세션이 고친 코드는 승인 전까지 자격증명을 받을 수 없다.
- 쓰기 자격증명 환경은 소유자 필수 승인 + 관리자 우회 꺼짐이다. plan 작업이 실행마다 이 설정을 읽어 확인하고, 빠져 있으면 멈춘다(`gateProblems`).
- 자격증명은 쓰는 단계 하나에만 환경 변수로 준다. 설치는 그 전에 잠금 파일로, 설치 스크립트 없이 한다. 운영 데이터를 받는 작업은 캐시를 복원하지 않는다.
- 저장소와 Actions 로그는 공개다. 스크립트는 판정·ID·마이그레이션 이름만 출력하고 행 수·DB 오류 문구를 숨긴다. 산출물 업로드는 없다.
- 승인 경로·필수 검사·게이트는 그대로다. 새 워크플로는 보호 목록(`PROTECTED_WORKFLOWS`)에 있어 바꾸려면 소유자 병합이 필요하다.

비공개 저장소 `mju-find-backup`의 기존 백업 워크플로를 쓰지 않는 이유: GitHub Free의 비공개 저장소에는 환경 보호와 Ruleset이 없어서(2026-12-21 API 응답과 공식 문서) 그곳의 시크릿은 Push 권한이 있는 세션에 노출된다. 공개 저장소에서는 무료로 쓸 수 있어 실행은 이 저장소에서 하고, 그 저장소는 **암호문 보관소**로만 쓴다.

## 2. 릴리스 순서

1. 세션이 `vercel`에 있는 커밋으로 `claude/release-YYYY-MM-DD` 브랜치를 Push한다. `release-pr.yml`이 실행 요청 또는 예약으로 PR을 연다(포함 PR, 마이그레이션, 롤백 대상 자동 기재).
2. 소유자 승인 ① → App이 `production`에 병합 → `deploy-production.yml` 시작.
3. plan이 확인하는 것(하나라도 어긋나면 중단): CI·품질 게이트, `production` 트리 = 릴리스 커밋 트리, 그 커밋이 `vercel` 이력에 있고 Preview 배포(`deploy-preview.yml` 실행의 deploy 작업 성공 기준) 뒤 앱 파일이 바뀌지 않음, 기존 마이그레이션 불변, 새 마이그레이션이 추가형이고 이전 버전 앱과 함께 돌 수 있음(DO 블록은 저장소의 REVOKE 관례 형태와 전체가 같을 때만), 승인 환경 보호 상태. 요약에 승인할 내용을 적는다.
4. backup: 새 백업 → 임시 DB 복원 검증 → 이번 마이그레이션 리허설 → 암호화 보관. 실패하면 여기서 멈춘다.
5. 승인 ② → `release-migrate.mjs`: 승인 목록 밖의 대기 마이그레이션, 체크섬 불일치, 미완료 행이 있으면 거부. 적용 뒤 RLS·클라이언트 권한을 확인한다.
6. 승인 ③ → 계획 때의 운영 버전이 그대로인지 확인 → `deploy.mjs`(기존 게이트 전부, 직전 운영 배포를 새 배포의 메타데이터로 기록) → `release-finish.mjs`: 도메인이 새 배포인지, 공개 화면 7개와 로그아웃 API 2개가 정상인지 확인한다. **실패하면 직전 배포로 자동 복귀**한다(DB는 되돌리지 않는다. 그래서 3에서 호환되는 마이그레이션만 통과시킨다). 도메인 승격은 배포가 모두 통과하고 도메인만 옮겨지지 않은 경우(종료 코드 3)에만 한다. 이어 40분 로그를 관찰하고 이상은 경고로 알린다.

추가형이 아닌 마이그레이션은 이 경로로 가지 않는다. 별도 계획과 기존 수동 절차를 쓴다. 승인 대기 중 `production`이 바뀌면 옛 실행은 스스로 실패하므로 새 실행을 승인한다.

## 3. 백업

- 원본: `backup_reader`(읽기 전용, 세션 풀러, TLS 검증)의 한 스냅샷과 Storage 전용 S3 키. 소유자 역할·service_role은 받지 않는다. public 스키마 전체와 사진이 대상이고 Supabase 내부 스키마(auth 등)는 없다.
- 순서: 덤프 → 체크섬·복원 검증(PostgreSQL 18 + pgvector 임시 DB, 기존 `verify-restore.mjs`) → age 암호화 → 평문 삭제 → 보관소에 올리고 다시 받아 대조 → 오래된 것 정리.
- 복호화 키는 소유자만 오프라인으로 가진다. GitHub에는 공개키만 있어 보관소나 시크릿이 새도 내용을 읽을 수 없다. **키를 잃으면 백업도 읽을 수 없으므로 키 2개를 서로 다른 곳에 둔다.**
- 보관: 최근 7일 매일분 + 최근 4주 주간분, 최장 35일(탈퇴한 사람의 정보가 백업에 오래 남지 않게), 배포 전 백업은 2주. 새 백업을 확인한 뒤에만 지우고, 3개 미만이 남게 되면 지우지 않는다.
- 주기: `production-watch.yml`이 마지막 성공 뒤 20시간이 지나면 시작하고 30시간이 지나면 알린다. 이 저장소의 예약 실행은 하루 4~7회만 실제로 돈다(2026-12 실측). 그래서 시각이 아니라 경과 시간으로 판단한다.

보관소 선택(소유자 결정):

| 안 | 비용 | 장점 | 한계 |
| --- | --- | --- | --- |
| **A. 비공개 저장소 Releases(권장 시작점, 구현됨)** | 무료, 결제 수단 불필요 | 새 계약 없음, 저장소 하나만 쓰는 토큰 | GitHub 계정을 잃으면 함께 잃음, 삭제 잠금 없음 |
| B. Cloudflare R2(2026-11-22 결정안) | 10GB까지 무료, 결제 수단 등록 | 다른 회사, 삭제 잠금 | 어댑터 추가 필요, 초과 과금 가능 |
| C. Backblaze B2 | 10GB까지 무료 | 다른 회사 | 어댑터 추가 필요, 잠금 조건 확인 필요 |

A로 시작하고, 노트북 백업은 켤 수 있을 때 두 번째 사본으로 유지한다.

## 4. 점검·장애 대응

`production-watch.yml`은 공개 화면(버전·홈·분실물 목록), 백업 나이, 병합했지만 6시간 넘게 운영에 없는 릴리스를 확인한다. 문제는 이슈 하나(`mju-ops-alert`, 소유자 담당 지정)에 모으고, 내용이 바뀔 때만 댓글을 달고, 정상이 되면 닫는다.

| 상황 | 할 일 |
| --- | --- |
| 배포 직후 점검 실패 | 자동 복귀됨. 실행 요약 확인 |
| 배포 뒤 오류 | [Rollback Production](https://github.com/oyueo-mm/mju-lost-found/actions/workflows/rollback-production.yml) → Run workflow → 브랜치 `production`, target 비움(직전 배포), dry_run 해제 → Review deployments 승인 |
| 마이그레이션 실패 | 앱은 배포되지 않음. `_prisma_migrations` 미완료 행을 확인할 때까지 재실행 금지, 원인 조사 요청 |
| 백업 지연 알림 | [Production backup](https://github.com/oyueo-mm/mju-lost-found/actions/workflows/production-backup.yml) 실패 단계 확인. 복원 검증 실패는 데이터 문제일 수 있어 우선 조사 |
| 데이터 복구 | 6장 복원. 운영 DB에 되돌리는 일은 자동화하지 않는다(소유자 결정) |

target을 비우면 **현재 배포 직전에 실제로 운영되던 배포**로 간다(새 배포를 만들 때 기록한 값). 배포 뒤 되돌린 버전은 고르지 않고, 사이트가 응답하지 않아도 Vercel에서 현재 배포를 읽는다. 기록이 없으면(이 구현 이전 배포) 추측하지 않고 후보 목록을 요약에 적으니, 그중 하나를 target에 넣어 다시 실행한다. 대상을 먼저 보려면 dry_run으로 실행한다.

**배포가 진행 중이면 그 Deploy Production 실행을 먼저 취소한 뒤 롤백한다.** 두 실행은 서로 기다리지 않으므로 배포의 승격·자동 복귀가 롤백과 겹칠 수 있다. 사이트가 응답하지 않는 동안에는 새 릴리스의 plan이 멈추므로 롤백을 먼저 한다.

롤백 뒤에는 Vercel이 새 배포에 도메인을 자동으로 붙이지 않는다. 다음 릴리스에서 `release-finish.mjs`가 승격까지 한다.

## 5. 활성화(소유자, 12-23 출시와 관찰이 끝난 뒤)

브라우저만으로 할 수 있다. 값은 GitHub 설정 화면에만 입력하고 대화·이슈에 붙여 넣지 않는다.

먼저 결정할 것: ① 운영 자격증명을 GitHub 환경에 등록(보안 경계 변경, PREVIEW-ISOLATION 5장의 "소유자 PC에만 둔다"를 대체) ② 백업 보관소(권장 A) ③ 개인정보처리방침 개정(백업을 GitHub(미국)에 암호화 보관, 매일·최장 35일). **③의 개정본을 게시하기 전에는 백업을 켜지 않는다.**

1. 이 구현 PR의 병합과, 이를 포함한 릴리스 병합을 승인한다. 그 릴리스의 배포까지는 PC 절차다. `production` 브랜치에 이 파일들이 있어야 다음이 동작한다.
2. [Environments](https://github.com/oyueo-mm/mju-lost-found/settings/environments)에서 환경 3개를 만든다(`production`은 이미 있으면 수정). 공통: Deployment branches = Selected branches, `production` 하나. `production-db`와 `production`은 Required reviewers = 본인, "Allow administrators to bypass" 해제, "Prevent self-review" 해제.
3. 값 준비:
   - 보관소 토큰: [세분화 토큰](https://github.com/settings/personal-access-tokens/new), 저장소 `mju-find-backup`만, Contents 읽기·쓰기만, 만료 1년.
   - [Vercel 토큰](https://vercel.com/account/settings/tokens): Production 프로젝트 한정, 만료 지정.
   - Supabase [Production 프로젝트](https://supabase.com/dashboard/project/tmifqtyxojtuoejxjrng): Storage S3 액세스 키, 세션 풀러(5432) 주소. **DB 비밀번호를 재설정하지 않는다**(운영 앱이 끊긴다). 기존 값을 쓴다.
   - 복구 키 2개: 개인 기기에서 `node .github/tools/production-backup/cli.mjs keygen <파일>` 또는 `age-keygen`. 공개키(`age1…`)만 등록한다.
4. 등록:

   | 환경 | Secrets | Variables |
   | --- | --- | --- |
   | `production-backup` | `BACKUP_DATABASE_URL`(backup_reader), `SUPABASE_S3_ACCESS_KEY_ID`, `SUPABASE_S3_SECRET_ACCESS_KEY`, `BACKUP_STORE_TOKEN` | `AGE_RECIPIENTS`(쉼표로 2개), `BACKUP_STORE_REPO`=`oyueo-mm/mju-find-backup` |
   | `production-db` | `PRODUCTION_DIRECT_URL` | 없음 |
   | `production` | `VERCEL_TOKEN`, `PRODUCTION_DB_GATE_URL`(backup_reader 주소와 같음) | `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `PRODUCTION_SUPABASE_URL` |

5. [저장소 변수](https://github.com/oyueo-mm/mju-lost-found/settings/variables/actions) `MJU_PRODUCTION_OPS`=`on`. 끄려면 다른 값으로 바꾼다(즉시 휴면).
6. 6장의 첫 확인을 한다. 통과하기 전에는 PC 절차를 유지한다.

켜진 뒤 릴리스마다 할 일은 승인 2~3번이다. GitHub 앱 알림 → Review deployments → Approve.

## 6. 확인과 복원 훈련

- 비밀값 없는 자체 시험: `production-backup-selftest.yml`(PR마다). 이 저장소의 실제 마이그레이션으로 만든 임시 DB에서 덤프 → 복원 → 리허설 → 암호화 → 보관 → 복호화 → 재복원 → 마이그레이션 적용을 돌리고, 손상 백업·다른 키·미승인 마이그레이션 거부, 잠긴 표에서 멈추지 않는지, 로그에 행 데이터가 없는지를 본다.
- 활성화 직후(에이전트가 결과 확인): Production backup 수동 실행 성공, Rollback Production dry_run 성공(프로젝트 한정 토큰으로 REST API가 되는지 **여기서 처음 실측**), 첫 배포의 40분 로그 관찰 단계(`vercel logs`가 이 토큰으로 되는지 미실측, 실패해도 배포에는 영향 없음), watch 1회 정상.
- 복원 훈련(활성화 때와 매년, 소유자 개인 기기): 보관소의 최신 Release에서 두 파일을 받아 `AGE_IDENTITY_FILE=<키 파일> node .github/tools/production-backup/cli.mjs open backup.tar.age <빈 폴더>` → `PG_BIN=… bash scripts/backup/restore-check.sh <폴더>`. 키 2개를 각각 확인하고, 끝나면 평문을 지운다.

## 7. 남은 위험

- 자격증명이 GitHub 환경에 들어간다. 지키는 것은 브랜치 제한 + 소유자 승인 + App 전용 병합이다. **소유자 GitHub 계정을 잃으면 모두 잃으므로** 2단계 인증(패스키)이 전제다. 두 번째 승인자를 두려면 환경 설정과 `releasePolicy.mjs`의 `APPROVERS`를 함께 바꾼다(목록 밖 승인자가 있으면 plan이 멈춘다).
- 승인은 소유자 계정으로 이뤄진다. 소유자 브라우저를 쓰는 에이전트는 기술적으로 승인 버튼에 닿을 수 있고, 규칙으로만 금지된다(AGENTS.md).
- 클라우드 세션의 GitHub 권한도 소유자 계정과 같다. 세션이 환경 승인 API(`pending_deployments`)를 부르지 못하게 막는 것은 GitHub가 아니라 세션의 권한 가드와 중개자 규칙이다. 그 장치가 뚫리면 승인 ②·③도 뚫린다.
- 같은 권한으로 GitHub 배포 기록과 상태를 만들 수 있다. 그래서 Preview 증거는 배포 기록이 아니라 `vercel` 브랜치의 `deploy-preview.yml` 실행에서 읽는다.
- 의존성(prisma, pg, aws-sdk, age-encryption, vercel)은 자격증명이 있는 작업에서 실행된다. 잠금 파일·무결성 해시·설치 스크립트 금지로 줄이지만 없애지는 못한다.
- 보관소 토큰은 삭제도 할 수 있다. 삭제 잠금이 필요하면 3장의 B로 옮긴다.
- 로그인한 사용자의 오류는 공개 점검으로 잡지 못한다. 배포 뒤 40분 로그 관찰과 사용자 신고로 보완한다.
