# PC 없는 Production 운영 (백업·릴리스·롤백·점검)

2026-12-22 작성. 소유자 PC가 꺼져 있어도 Production을 백업·릴리스·롤백·점검하기 위한 설계와 절차다. **휴면 상태다**: 저장소 변수 `MJU_PRODUCTION_OPS=on`과 5장의 소유자 설정 전에는 아무 것도 실행되지 않고, 지금까지처럼 소유자 PC 절차([release-2026-12-23.md](release-2026-12-23.md), [deployment.md](deployment.md))를 쓴다. 12-23 출시는 PC 절차로 끝났다.

## 1. 구성과 신뢰 경계

| 하는 일 | 워크플로 | 자격증명(환경) | 사람 승인 |
| --- | --- | --- | --- |
| 릴리스 PR 만들기 | `release-pr.yml` | 자동 병합 App, PR 쓰기만(`automerge`) | 없음(열기만 함) |
| 릴리스 병합 | 기존 `owner-approval.yml`(승인 기록) 뒤 PR 화면 | 없음(App은 `production`에 병합할 수 없음) | **소유자 ①**(승인과 병합) |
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
- **GitHub 러너는 운영 데이터를 받지 않는다.** 백업의 덤프·복원 검증·암호화·보관은 Vercel Sandbox(서울 `icn1`)에서 돌고, 러너는 단계를 시작시키고 정해진 결과(이름·해시·개수)만 돌려받는다(3장).
- 저장소와 Actions 로그는 공개다. 스크립트는 판정·ID·마이그레이션 이름만 출력하고 행 수·DB 오류 문구를 숨긴다. 산출물 업로드는 없다.
- 승인 경로·필수 검사·게이트는 그대로다. 새 워크플로는 보호 목록(`PROTECTED_WORKFLOWS`)에 있어 바꾸려면 소유자 병합이 필요하다.

비공개 저장소 `mju-find-backup`의 기존 백업 워크플로를 쓰지 않는 이유: GitHub Free의 비공개 저장소에는 환경 보호와 Ruleset이 없어서(2026-12-21 API 응답과 공식 문서) 그곳의 시크릿은 Push 권한이 있는 세션에 노출된다. 공개 저장소에서는 무료로 쓸 수 있어 실행은 이 저장소에서 하고, 그 저장소는 쓰더라도 **암호문 보관소**로만 쓴다(3장).

## 2. 릴리스 순서

1. 세션이 `vercel`에 있는 커밋으로 `claude/release-YYYY-MM-DD` 브랜치를 Push한다. `release-pr.yml`이 실행 요청 또는 예약으로 PR을 연다(포함 PR, 마이그레이션, 롤백 대상 자동 기재).
2. 소유자 승인 ① → 소유자가 PR 화면에서 merge commit으로 병합 → `deploy-production.yml` 시작. `production`은 관리자만 바꿀 수 있는 Ruleset이라 App 병합은 거부된다(12-23 출시 때 405 실측). 승인과 병합을 잇는 처리는 PR #170이 고치며, 그 PR이 먼저 병합되어야 한다.
3. plan이 확인하는 것(하나라도 어긋나면 중단): CI·품질 게이트, `production` 트리 = 릴리스 커밋 트리, 그 커밋이 `vercel` 이력에 있고 Preview 배포(`deploy-preview.yml` 실행의 deploy 작업 성공 기준) 뒤 앱 파일이 바뀌지 않음, 기존 마이그레이션 불변, 새 마이그레이션이 추가형이고 이전 버전 앱과 함께 돌 수 있음(DO 블록은 저장소의 REVOKE 관례 형태와 전체가 같을 때만), 승인 환경 보호 상태. 요약에 승인할 내용을 적는다.
4. backup: 새 백업 → 임시 DB 복원 검증 → 이번 마이그레이션 리허설 → 암호화 보관. 실패하면 여기서 멈춘다.
5. 승인 ② → `release-migrate.mjs`: 승인 목록 밖의 대기 마이그레이션, 체크섬 불일치, 미완료 행이 있으면 거부. 적용 뒤 RLS·클라이언트 권한을 확인한다.
6. 승인 ③ → 계획 때의 운영 버전이 그대로인지 확인 → `deploy.mjs`(기존 게이트 전부, 직전 운영 배포를 새 배포의 메타데이터로 기록) → `release-finish.mjs`: 도메인이 새 배포인지, 공개 화면 7개와 로그아웃 API 2개가 정상인지 확인한다. **실패하면 직전 배포로 자동 복귀**한다(DB는 되돌리지 않는다. 그래서 3에서 호환되는 마이그레이션만 통과시킨다). 도메인 승격은 배포가 모두 통과하고 도메인만 옮겨지지 않은 경우(종료 코드 3)에만 한다. 이어 40분 로그를 관찰하고 이상은 경고로 알린다.

추가형이 아닌 마이그레이션은 이 경로로 가지 않는다. 별도 계획과 기존 수동 절차를 쓴다. 승인 대기 중 `production`이 바뀌면 옛 실행은 스스로 실패하므로 새 실행을 승인한다.

## 3. 백업

- 원본: `backup_reader`(읽기 전용, 세션 풀러, TLS 검증)의 한 스냅샷과 Storage 전용 S3 키. 소유자 역할·service_role은 받지 않는다. public 스키마 전체와 사진이 대상이고 Supabase 내부 스키마(auth 등)는 없다.
- 실행 위치: `sandbox.mjs`가 실행마다 Vercel Sandbox를 서울(`icn1`)에 새로 만들고(저장 안 함, 최대 30분), 이 실행의 커밋을 받아 도구를 설치한 뒤 단계별 명령에 그 단계의 자격증명만 넘긴다. 실제 실행 지역이 서울이 아니면 아무 자격증명도 보내지 않고 멈춘다. 끝나면 성공·실패와 관계없이 지운다. 처음에 GitHub 러너에서 돌리던 설계는 GitHub이 평문 개인정보를 처리하게 되어 바꿨다(검증 B1, 2026-12-23 소유자 결정).
- 순서: 덤프 → 체크섬·복원 검증(PostgreSQL 18 + pgvector 임시 DB, 기존 `verify-restore.mjs`) → age 암호화 → 평문 삭제 → 보관소에 올리고 다시 받아 대조 → 오래된 것과 올리다 만 것 정리.
- 복호화 키는 소유자만 오프라인으로 가진다. GitHub에는 공개키만 있어 보관소나 시크릿이 새도 내용을 읽을 수 없다. **키를 잃으면 백업도 읽을 수 없으므로 키 2개를 서로 다른 곳에 둔다.**
- 보관: 노트북 자동 백업과 같은 규칙(최근 7일분, 주별 최근 4개, 월별 최근 3개), 최장 93일(처리방침의 "약 3개월"). 배포 전 백업은 2주 동안 따로 남기고 그 뒤 같은 규칙을 따른다. 새 백업을 확인한 뒤에만 지우고, 3개 미만이 남게 되면 지우지 않는다. 잠금 규칙이 삭제를 거부하면 백업은 성공으로 두고 다음 실행에서 다시 지운다. 93일이 지났는데도 지우지 못하면 매일 백업 실행을 실패로 끝내고 "지우지 못함"으로 따로 알린다. 새 백업은 이미 저장됐으므로 저장된 것으로 세고 다시 백업하지 않는다.
- 주기: `production-watch.yml`이 마지막 성공 뒤 20시간이 지나면 시작하고 30시간이 지나면 알린다. 이 저장소의 예약 실행은 하루 4~7회만 실제로 돈다(2026-12 실측). 그래서 시각이 아니라 경과 시간으로 판단한다.

보관소 선택(소유자 결정, 변수 `BACKUP_STORE` 하나로 바꾼다). 둘 다 구현돼 있고 실제 계정으로는 아직 돌려 보지 않았다.

| 안 | 비용 | 장점 | 한계 |
| --- | --- | --- | --- |
| **A. Cloudflare R2(선택, 2026-12-23)** `r2:<계정 ID>.us/<버킷>` | 매달 10GB까지 무료(백업 1개 약 25MB × 최대 20개 안팎). 결제 수단 등록이 필요할 수 있음 | GitHub과 다른 회사라 한쪽 계정을 잃어도 남음. 처리 위탁 계약(DPA)이 셀프서비스 약관에 포함됨. 버킷 잠금으로 며칠간 삭제를 막을 수 있음 | 새 계정·결제 수단, 무료 범위 초과 시 과금 |
| B. 비공개 저장소 Releases `github:oyueo-mm/mju-find-backup` | 무료, 결제 수단 없음 | 새 계약 없음 | GitHub 계정을 잃으면 함께 잃음, 삭제 잠금 없음. **무료 개인 계정에 GitHub의 DPA가 적용되는지 확인되지 않아** 개인정보 처리 위탁의 근거가 약함 |

소유자는 2026-12-23에 A와 "재동의 없이 고지"를 골랐다. 버킷은 **US 관할(jurisdiction)**로 만든다: 위치 힌트(아시아·태평양)는 저장 국가를 보장하지 않아 처리방침에 국가를 적을 수 없고, US 관할만 저장 국가를 보장한다([Cloudflare 변경 기록](https://developers.cloudflare.com/changelog/post/2026-08-17-r2-us-jurisdiction/), 만든 뒤에는 바꿀 수 없음). US 관할 버킷의 무료 범위 적용 여부는 확인하지 못했다(유료여도 저장량이 1GB 미만이라 월 1센트 미만으로 추정).

2026-12-22에 권장안을 B에서 A로 바꿨다. 암호화돼 있어도 회원 정보의 사본이므로 위탁 계약의 근거가 분명한 쪽을 택한다. 노트북 백업은 켤 수 있을 때 두 번째 사본으로 유지한다.

## 4. 점검·장애 대응

`production-watch.yml`은 공개 화면(버전·홈·분실물 목록), 백업 나이, 병합했지만 6시간 넘게 운영에 없는 릴리스를 확인한다. 문제는 이슈 하나(`mju-ops-alert`, 소유자 담당 지정)에 모으고, 내용이 바뀔 때만 댓글을 달고, 정상이 되면 닫는다.

| 상황 | 할 일 |
| --- | --- |
| 배포 직후 점검 실패 | 자동 복귀됨. 실행 요약 확인 |
| 배포 뒤 오류 | [Rollback Production](https://github.com/oyueo-mm/mju-lost-found/actions/workflows/rollback-production.yml) → Run workflow → 브랜치 `production`, target 비움(직전 배포), dry_run 해제 → Review deployments 승인 |
| 마이그레이션 실패 | 앱은 배포되지 않음. `_prisma_migrations` 미완료 행을 확인할 때까지 재실행 금지, 원인 조사 요청 |
| 백업 지연 알림 | [Production backup](https://github.com/oyueo-mm/mju-lost-found/actions/workflows/production-backup.yml) 실패 단계 확인. 복원 검증 실패는 데이터 문제일 수 있어 우선 조사 |
| 기한 지난 백업을 지우지 못함 | 백업 자체는 정상. 보관소 토큰의 삭제 권한과 버킷 잠금 기간(7일)을 확인. 처리방침의 보관기간 약속이 걸려 있으므로 미루지 않는다 |
| 데이터 복구 | 6장 복원. 운영 DB에 되돌리는 일은 자동화하지 않는다(소유자 결정). 다시 열기 전에 [삭제 재적용](restore-erasure.md)을 한다 |

target을 비우면 **현재 배포 직전에 실제로 운영되던 배포**로 간다(새 배포를 만들 때 기록한 값). 배포 뒤 되돌린 버전은 고르지 않고, 사이트가 응답하지 않아도 Vercel에서 현재 배포를 읽는다. 기록이 없으면(이 구현 이전 배포) 추측하지 않고 후보 목록을 요약에 적으니, 그중 하나를 target에 넣어 다시 실행한다. 대상을 먼저 보려면 dry_run으로 실행한다.

**배포가 진행 중이면 그 Deploy Production 실행을 먼저 취소한 뒤 롤백한다.** 두 실행은 서로 기다리지 않으므로 배포의 승격·자동 복귀가 롤백과 겹칠 수 있다. 사이트가 응답하지 않는 동안에는 새 릴리스의 plan이 멈추므로 롤백을 먼저 한다.

롤백 뒤에는 Vercel이 새 배포에 도메인을 자동으로 붙이지 않는다. 다음 릴리스에서 `release-finish.mjs`가 승격까지 한다.

## 5. 활성화(소유자)

브라우저만으로 할 수 있다. 값은 GitHub 설정 화면에만 입력하고 대화·이슈에 붙여 넣지 않는다.

먼저 결정할 것: ① 운영 자격증명을 GitHub 환경에 등록(보안 경계 변경, PREVIEW-ISOLATION 5장의 "소유자 PC에만 둔다"를 대체) ② 백업 보관소(권장 A, 3장) ③ 개인정보처리방침 개정안과 알리는 방법(8장, 권장 고지). **③의 개정본이 Production에 게시되고 고지 기간이 끝나기 전에는 백업을 켜지 않는다.** 앱 배포·롤백만 먼저 켤 수는 없다(배포 전 백업이 필수라서).

백업 처리 위치는 Vercel Sandbox(서울)로 정했다(2026-12-23 소유자 결정, 시험 결과는 9장). 운영 자격증명 등록과 `MJU_PRODUCTION_OPS=on`은 이 구현과 처리방침 개정이 운영에 반영된 뒤에 한다.

1. 이 구현 PR과 처리방침 개정 PR의 병합을 승인하고, 둘을 포함한 릴리스를 PC 절차로 한 번 배포한다(DB 변경 없음). `production` 브랜치에 이 파일들이 있어야 다음이 동작한다.
2. [Environments](https://github.com/oyueo-mm/mju-lost-found/settings/environments)에서 환경 3개를 만든다(`production`은 이미 있으면 수정). 공통: Deployment branches = Selected branches, `production` 하나. `production-db`와 `production`은 Required reviewers = 본인, "Allow administrators to bypass" 해제, "Prevent self-review" 해제.
3. 값 준비:
   - 보관소 A: [Cloudflare R2](https://dash.cloudflare.com/?to=/:account/r2)에서 버킷 하나(공개 접근 끔, **관할 United States (US)**), 잠금 규칙 7일(보관 규칙보다 짧아야 정리가 된다), 그 버킷만의 Object Read & Write API 토큰.
   - 보관소 B를 고른 경우: [세분화 토큰](https://github.com/settings/personal-access-tokens/new), 저장소 `mju-find-backup`만, Contents 읽기·쓰기만, 만료 1년.
   - [Vercel 토큰](https://vercel.com/account/settings/tokens): Production 프로젝트 한정, 만료 지정.
   - 백업 실행용 Vercel: [빈 프로젝트](https://vercel.com/new) 하나(예: `mju-find-backup`, 저장소 연결·배포·환경 변수 없음)를 만들고, **그 프로젝트 한정** 토큰을 따로 만든다. 운영 앱 프로젝트의 토큰·환경 변수와 섞지 않는다. 팀 ID와 프로젝트 ID는 프로젝트 설정 화면에서 복사한다.
   - Supabase [Production 프로젝트](https://supabase.com/dashboard/project/tmifqtyxojtuoejxjrng): Storage S3 액세스 키, 세션 풀러(5432) 주소. **DB 비밀번호를 재설정하지 않는다**(운영 앱이 끊긴다). 기존 값을 쓴다.
   - 복구 키 2개: 개인 기기에서 `node .github/tools/production-backup/cli.mjs keygen <파일>` 또는 `age-keygen`. 공개키(`age1…`)만 등록한다.
4. 등록:

   | 환경 | Secrets | Variables |
   | --- | --- | --- |
   | `production-backup` | `BACKUP_DATABASE_URL`(backup_reader), `SUPABASE_S3_ACCESS_KEY_ID`, `SUPABASE_S3_SECRET_ACCESS_KEY`, `BACKUP_STORE_TOKEN`(A는 `액세스 키 ID:비밀 키`, B는 토큰), `VERCEL_SANDBOX_TOKEN` | `AGE_RECIPIENTS`(쉼표로 2개), `BACKUP_STORE`(3장 표의 값), `VERCEL_SANDBOX_TEAM_ID`, `VERCEL_SANDBOX_PROJECT_ID` |
   | `production-db` | `PRODUCTION_DIRECT_URL` | 없음 |
   | `production` | `VERCEL_TOKEN`, `PRODUCTION_DB_GATE_URL`(backup_reader 주소와 같음) | `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `PRODUCTION_SUPABASE_URL` |

5. [저장소 변수](https://github.com/oyueo-mm/mju-lost-found/settings/variables/actions) `MJU_PRODUCTION_OPS`=`on`. 끄려면 다른 값으로 바꾼다(즉시 휴면).
6. 6장의 첫 확인을 한다. 통과하기 전에는 PC 절차를 유지한다.

켜진 뒤 릴리스마다 할 일은 승인 2~3번과 릴리스 PR 병합 1번이다. GitHub 앱 알림 → Review deployments → Approve.

## 6. 확인과 복원 훈련

- 비밀값 없는 자체 시험: `production-backup-selftest.yml`(PR마다). 이 저장소의 실제 마이그레이션으로 만든 임시 DB에서 덤프 → 복원 → 리허설 → 암호화 → 보관 → 복호화 → 재복원 → 마이그레이션 적용을 돌리고, 손상 백업·다른 키·미승인 마이그레이션 거부, 잠긴 표에서 멈추지 않는지, 로그에 행 데이터가 없는지를 본다.
- 활성화 직후(에이전트가 결과 확인): Production backup 수동 실행 성공(SDK로 Sandbox를 만들어 단계를 돌리는 경로는 토큰이 없어 **여기서 처음 실측**. 9장의 시험은 Vercel CLI로 만들었다), Rollback Production dry_run 성공(프로젝트 한정 토큰으로 REST API가 되는지 **여기서 처음 실측**), 첫 배포의 40분 로그 관찰 단계(`vercel logs`가 이 토큰으로 되는지 미실측, 실패해도 배포에는 영향 없음), watch 1회 정상.
- 복원 훈련(활성화 때와 매년, 소유자 개인 기기): 보관소에서 최신 백업의 두 파일을 받아 `AGE_IDENTITY_FILE=<키 파일> node .github/tools/production-backup/cli.mjs open backup.tar.age <빈 폴더>` → `PG_BIN=… bash scripts/backup/restore-check.sh <폴더>`. 키 2개를 각각 확인하고, 끝나면 평문을 지운다.

## 7. 남은 위험

- 자격증명이 GitHub 환경에 들어간다. 지키는 것은 브랜치 제한 + 소유자 승인 + 관리자 전용 `production` Ruleset이다. **소유자 GitHub 계정을 잃으면 모두 잃으므로** 2단계 인증(패스키)이 전제다. 두 번째 승인자를 두려면 환경 설정과 `releasePolicy.mjs`의 `APPROVERS`를 함께 바꾼다(목록 밖 승인자가 있으면 plan이 멈춘다).
- 승인은 소유자 계정으로 이뤄진다. 소유자 브라우저를 쓰는 에이전트는 기술적으로 승인 버튼에 닿을 수 있고, 규칙으로만 금지된다(AGENTS.md).
- 클라우드 세션의 GitHub 권한도 소유자 계정과 같다. 세션이 환경 승인 API(`pending_deployments`)를 부르지 못하게 막는 것은 GitHub가 아니라 세션의 권한 가드와 중개자 규칙이다. 그 장치가 뚫리면 승인 ②·③도 뚫린다. `production`에 직접 Push하는 것도 같은 장치가 막으며, 뚫리면 승인자가 없는 `production-backup`의 읽기 전용 자격증명이 먼저 노출된다(무결성 감시는 사후 탐지다).
- 같은 권한으로 GitHub 배포 기록과 상태를 만들 수 있다. 그래서 Preview 증거는 배포 기록이 아니라 `vercel` 브랜치의 `deploy-preview.yml` 실행에서 읽는다.
- Vercel이 백업 처리를 맡으면서 운영 DB 읽기 전용 주소·Storage 키·보관소 토큰이 단계마다 Vercel의 API를 거쳐 Sandbox로 전달된다. 앱 자체가 이미 같은 회사에서 운영 데이터를 처리하지만, 백업 전용 프로젝트와 토큰이 새면 그 시점의 Sandbox에 접근할 수 있다. Vercel의 처리 위탁 약정(DPA)이 Hobby 요금제에 적용되는지는 원문으로 확인하지 못했다(현재 운영 앱에도 같은 문제).
- Sandbox는 Hobby 무료 범위(월 Active CPU 5시간, 메모리 420GB·시간, 생성 5,000회. [가격표](https://vercel.com/docs/sandbox/pricing), 2026-12-24 검색 결과로 확인)를 넘으면 과금 없이 다음 주기까지 만들 수 없다. 그러면 백업이 실패하고 배포도 멈춘다. 시험 1회는 CPU 48.6초였다.
- 의존성(prisma, pg, aws-sdk, age-encryption, vercel, @vercel/sandbox)은 자격증명이 있는 작업에서 실행된다. 잠금 파일·무결성 해시·설치 스크립트 금지로 줄이지만 없애지는 못한다.
- 보관소 토큰은 삭제도 할 수 있다. R2는 잠금 규칙으로 최근 백업의 삭제를 막고, GitHub 보관소는 막을 수 없다.
- 로그인한 사용자의 오류는 공개 점검으로 잡지 못한다. 배포 뒤 40분 로그 관찰과 사용자 신고로 보완한다.

## 8. 개인정보처리방침 개정안(활성화용, 미게시)

2026-12-23에 시행한 방침(PR #157, 3항: 자동 백업 매일, 일 7·주 4·월 3, 최장 약 3개월. 수동 백업과 예외 사본은 늦어도 6개월)을 기준으로 한다. 클라우드 사본은 배포 전 백업까지 모두 자동 정리되어 약 3개월을 넘지 않으므로 **바뀌는 것은 사본을 두는 곳뿐**이다. 게시는 활성화 직전 릴리스에서 별도 PR로 한다.

- 3항 백업 문단 끝에 추가: "암호화한 백업 사본은 4항의 클라우드 저장소에도 같은 기간 보관하며, 복호화 키는 운영자만 가집니다."
- 4항 Vercel Inc. 항목의 업무에 추가: "매일 및 서비스 변경 전에 국내(서울) 서버에서 백업 작성·복원 검증·암호화를 처리하고, 처리한 서버는 작업이 끝나면 삭제합니다."
- 4항 수탁자 목록에 추가(보관소 A): "Cloudflare, Inc.(101 Townsend St., San Francisco, CA 94107, USA, 개인정보 보호책임자. [공식 처리방침](https://www.cloudflare.com/privacypolicy/)): 복구용 백업을 보관합니다. 이전 항목은 3항 백업에 포함된 회원·작성·이용 기록과 이미지이며, 운영자가 암호화한 파일을 매일, 그리고 서비스 변경 전에 암호화된 통신으로 전송합니다. 이전 국가는 미국(US 관할 버킷)이며, 보관기간은 3항과 같습니다." 게시 문안의 원본은 처리방침 개정 PR(브랜치 `claude/privacy-backup-store`)이다.
- 4항에 이전 근거 추가: "국외 처리 위탁·보관은 개인정보 보호법 제28조의8제1항제3호에 따라 서비스 제공에 필요한 범위에서 이 방침에 공개하고 합니다." 거부 방법·효과는 기존 문장(7항 이메일, 필수 처리 중단 시 이용 제한)에 "백업 사본만 따로 제외할 수 없어 탈퇴로 처리하며, 사본은 보관기간이 끝나면 삭제됩니다"를 더한다.
- 덤프와 평문 복원 검증은 서울의 Sandbox에서만 하므로 GitHub은 수탁자가 아니다(러너에는 운영 데이터가 가지 않는다).
- 2항·3항의 수집 항목, 이용 목적, 보관기간은 바뀌지 않는다. 동의 화면의 백업 안내(`consentText.ts` `BACKUP_NOTICE`)도 보관 장소를 적지 않으므로 그대로다.

재동의와 고지(2026-12-22 검토, 12-23 #157 재동의 결정 뒤 재확인):

- #157은 이용자가 동의 화면에서 확인하는 백업 보관기간이 달라져 소유자가 재동의로 정했다. 이번에는 동의 화면의 내용이 바뀌지 않아 **고지를 권장**하되, 소유자 결정 ③에서 재동의를 고를 수 있다(기존 재동의 기능을 그대로 쓴다).

- 법 제28조의8제1항제3호가목은 계약 이행에 필요한 처리 위탁·보관이면 같은 조 제2항의 사항(이전 항목, 국가·시기·방법, 이전받는 자, 이용 목적·보유 기간, 거부 방법·절차·효과)을 처리방침에 공개하는 것으로 국외 이전을 허용한다. 시행령 제31조제1항제2호는 이전 근거와 그 사항을 처리방침에 적게 한다. 따라서 **재동의 없이 고지로 처리한다**(`consent: "notice"`).
- 근거는 [개인정보보호위원회 국외 이전 안내](https://pipc.go.kr/np/default/page.do?mCode=D060040010)와 [제28조의8 조문](https://casenote.kr/법령/개인정보_보호법/제28조의8)의 검색 결과로 확인했다. 이 세션은 해당 사이트에 직접 접속할 수 없어 **조문 원문 대조는 게시 전 확인 항목**이다. 시행령은 2026년 11월, 법은 2027년 3월 시행 개정이 있어 게시 시점의 조문을 다시 본다.
- 남은 판단: 복구용 백업이 "계약 이행에 필요한 보관"에 해당한다는 것은 합리적인 해석이지만 공식 확답은 아니다. 불확실성을 줄이려면 같은 항 나목(전자우편 등으로 알림)도 함께 쓸 수 있다.
- 고지: 개정본을 게시하고 서비스 안 변경 안내를 띄운 뒤 **7일 지나서 백업을 켠다**(법정 기간이 아니라 운영 판단). 그동안 변경 전 전문을 보존한다(`service-copy` 규칙과 동일).

## 9. 백업을 Vercel에서 돌리는 시험(2026-12-24 통과)

소유자 결정(2026-12-23)에 따라, 지어낸 행만 쓰는 기존 자체 점검(`selftest.sh`)을 Vercel Sandbox 안에서 그대로 돌렸다(자격증명 없음, 소유자 노트북의 Vercel CLI).

- 지역 `icn1`로 생성됨. 도구 설치 37초, 덤프·암호화·보관·복원·마이그레이션 점검 52초 통과, 전체 126초(CPU 48.6초, 수신 433MiB).
- 세션 풀러(5432)까지 연결됨(자격증명 없이 `pg_isready`). 과금·업그레이드 안내 없음. 끝난 뒤 Sandbox 삭제, 프로젝트 설정 변경 없음.
- 확인하지 않은 것: SDK(`@vercel/sandbox`)와 프로젝트 한정 토큰으로 만드는 경로, 실제 운영 데이터 크기, R2 저장. 모두 활성화 직후 첫 실행에서 확인한다(6장).
