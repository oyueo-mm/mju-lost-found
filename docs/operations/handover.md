# 운영 인수인계 (현재 상태)

**기준 시각: 2026-12-23 10:50 KST — 12월 23일 출시 Production 반영 완료**(아래 0장). 이전 기준 2026-12-13 (Preview·Production 분리 적용 완료: `MJU_PREVIEW_ISOLATION=on`, Preview 전용 프로젝트 `mju-find-preview`와 그 프로젝트 한정 토큰, 옛 Preview 토큰 폐기, 고정 Preview 주소 이전. PR #35·#36 병합 `862edb0` 자동 Preview 성공. Production은 변경 없음).** 이전 기준(2026-12-10): 자동 병합·자동 Preview 무개입 검증 완료 `61c69db`, 인프라 구축 종료. 다음 담당 세션(Claude Code Web, Codex, 사람)은 작업 전에 아래 "현재 상태"를 실제 값과 다시 대조하고, 바뀐 내용을 이 문서에 갱신한다. 프로젝트 전체 맥락은 [PROJECT_CONTEXT.md](../PROJECT_CONTEXT.md), 다음 작업은 [ROADMAP.md](../ROADMAP.md).

이 문서는 계정 생성·권한 부여·설치가 완료됐다는 뜻이 아니다. 비밀값·쿠키·실사용자 정보는 적지 않는다(공개 저장소).

## 0. 2026-12-23 출시 (단계 2~5 + M-3, 실행 기록)

소유자 PC(노트북)에서 소유자 실행 순서(owner-runbook-2026-12-23, 프로젝트 파일) 단계 3~7을 실행했다. 장기 트랜잭션 조회는 대시보드 SQL 대신 같은 조건의 읽기 전용 스크립트 `scripts/operations/db-activity-check.mjs`로 했다. 승인 참조 `RELEASE-2026-12-23`, 소유자 승인(프로젝트 스레드, 2026-12-23 10:26 KST).

| 단계 | 결과 |
| --- | --- |
| 3. PC 준비 | `production` = `68f9c61`(PR #162 병합, 첫 부모 `109545e`, 둘째 부모 `f0719fc`, 트리 동일), `npm ci` |
| 사전 점검 | 최근 30분 요청 3건·5xx 0, DB 연결 9/60(직전 18/60), 10초 넘는 트랜잭션 0행(적용 직전 재조회 0행) |
| 4. 백업 | `release-2026-12-23-pre.tar.enc` 40.0MB, 체크섬 163/163, WSL 복원 `RESTORE VERIFIED`(표 58, 행 수 불일치 0, 이미지 154/154), `.verified.json` 생성. 복원본 마이그레이션 리허설 3건 통과. 같은 날 04:00 자동 백업도 검증 완료 |
| 5. 마이그레이션 | 3건 적용 `unfinished: 0`, `after.ok: true`. 재확인: `schema.ok: true`, `missingColumns: []`, `OwnershipCheck`·`RecommendationFeedback` RLS 켜짐·클라이언트 권한 없음. `_prisma_migrations` 87행 |
| 6. 배포 | dry-run → 배포 `dpl_5ws8Wi3ELw1bidH5ddrNvuLfSKzV`(`68f9c61`, 2026-12-23 01:49Z), CSP report-only 확인, 도메인 확인. 기록은 Preview DB(기본값) |
| 7. 점검 | `release-probes` 16/16, `security-headers-hosted` 12/12, `/api/version` = `68f9c61`. `post-deploy-watch --watch 8 5`(01:46~02:28Z): 8회 모두 5xx 0·오류 0, 로그인 요청 `/api/me` 2xx, 관리자 화면 2xx(한 구간은 CLI 50행 한도로 잘림, 02:00~02:30Z 재조회도 5xx 0·오류 0) |
| 8. 사람 확인 | 소유자 본인 계정 재동의 화면 표시 → 동의 후 정상 진행(2026-12-23 11:19 KST 보고). 재로그인 시 화면 미반복 여부, iOS Safari 실기기, 링크 미리보기는 소유자 확인 대기 |
| 데이터 | 마이그레이션은 추가형(열 8·표 2 추가)뿐이고 기존 행은 바꾸지 않음. 적용 전 백업 행 수 표 58개 검증 완료 |

발견·해결: 첫 `status`가 `Checksum differs for 20260916000000_add_user_public_id_drop_nickname_unique`로 멈췄다. 원인은 Windows `core.autocrlf=true` 체크아웃의 CRLF 작업 파일. 읽기 전용 대조(`scripts/operations/migration-checksum-diag.mjs`)로 적용 84행이 모두 커밋된 blob의 LF(81) 또는 CRLF(3: `20261112000000_thank_note`, `20261125000000_user_sessions_valid_after`, `20261125010000_upload_intents`) 형태와 같음(불일치 0)을 확인하고, 작업 파일 줄바꿈만 기록된 형태에 맞췄다(SQL 내용·커밋 변경 없음). 새 3건은 커밋과 바이트 동일한 LF로 적용·기록됐다. **다음 Windows 운영 실행 전**: 같은 상황이면 diag로 먼저 대조한다. 근본 대책(체크섬 비교의 줄바꿈 정규화 또는 `prisma/migrations/** -text`)은 `scripts/operations` 정책 변경이라 별도 PR로 다룬다.

롤백(앱만, DB는 되돌리지 않음): `node scripts/deployments/rollback.mjs dpl_D5ZvFNdrmo8y1ZauLekZYPWwfBtR --confirm-production [--dry-run]`.

**후속 출시(같은 날, 글쓰기 화면 단순화 #165)**: 릴리스 PR #171(`vercel` 92200d7, 소유자 병합 `52a441b`), 승인 참조 `RELEASE-2026-12-23-2`, DB 변경 없음. 배포 `dpl_A3Ah4cDAyVLeLgEx3K7QYVtJzSE2`(2026-12-23 13:01 KST), 프로브 16/16, 헤더 12/12. 감시 기록 구간(12:57~13:08, 13:19~13:25, 14:30~15:11 KST) 5xx 0·오류 0. 13:08~14:11 일부는 노트북 꺼짐으로 미감시(Hobby 로그 보관 1시간이라 재조회 불가). 롤백 대상: `dpl_5ws8Wi3ELw1bidH5ddrNvuLfSKzV`.

**후속 출시 2(같은 날, 다국어 수정 #172·#173·#175)**: 릴리스 PR #179(`vercel` 75d90b2, 소유자 병합 `dbe3f84`), 승인 참조 `RELEASE-2026-12-23-3`, DB 변경 없음. 배포 `dpl_4DgZrFiHMLcooJRDCkXNQmuHorXh`(2026-12-23 18:19 KST, 실제 배포 명령 1회), 프로브 16/16, 헤더 12/12, 감시 8회(18:25~19:07 KST, 요청 46건) 5xx 0·오류 0. 롤백 대상: `dpl_A3Ah4cDAyVLeLgEx3K7QYVtJzSE2`.

**다음 배포 절차서에 넣을 마지막 단계**: 점검이 끝나면 작업 폴더를 `vercel`로 되돌린다(`git fetch origin vercel` → `git switch vercel` → `git merge --ff-only origin/vercel`). `production` 체크아웃의 `.claude/settings.json`은 설치된 가드와 달라 사소한 편집까지 확인 창이 뜬다(2026-12-23 실측). 배포 중 추적 안 된 `hardening-undo.json`은 저장소 밖에 잠시 옮겼다가 되돌린다(배포 도구의 깨끗한 트리 검사).

## 1. 현재 배포 상태 (2026-12-23 갱신)

| 구분 | 배포 ID | 커밋 | 확인 방법 |
| --- | --- | --- | --- |
| Production (`mju-find.vercel.app`) | `dpl_4DgZrFiHMLcooJRDCkXNQmuHorXh` (2026-12-23 18:19 KST) | `dbe3f84` (= `75d90b2` 트리, 후속 출시 2 다국어) | 공개 `/api/version` |
| Production 롤백 대상 | `dpl_A3Ah4cDAyVLeLgEx3K7QYVtJzSE2` | `52a441b` (후속 출시, 글쓰기 단순화) | DB 변경 없음 |
| 그 전 롤백 대상 | `dpl_5ws8Wi3ELw1bidH5ddrNvuLfSKzV` | `68f9c61` (12월 23일 출시) | DB 변경 없음 |
| 그 전 롤백 대상 | `dpl_D5ZvFNdrmo8y1ZauLekZYPWwfBtR` | `109545e` 보안 하드닝 | 마이그레이션은 추가형이라 이전 코드와 호환 |
| 이전 롤백 대상 | `dpl_ZNj7p6cLTuiKJESDE8ZYWiWf6znD` | `dede9ce` (DB TLS) | `rollback.mjs --dry-run`: READY, TLS 코드 포함, 허용 |
| 롤백 금지 | `dpl_HbJbyTZF…`, `dpl_JBZN…` | | `scripts/deployments/rollbackPolicy.mjs` |
| Preview 고정 별칭 (`mju-lost-found-preview.vercel.app`) | `dpl_GjPkJEf8G9CaADbFqkSfHk2TsvVM` (2026-11-24) | `484db6b` 지연 인증 + 공지 종료 | `vercel curl /api/version` |
| 첫 CI Preview (GitHub Actions, 프로젝트 한정 토큰) | `dpl_2gNmdfT61DveCxaYBm8PWbwEYKtH` (2026-12-10 16:32Z, `mju-lost-found-vercel-6uz0wgdub-oyueo.vercel.app`) | `32c4d2c` (PR #19 병합) | run 48556456427: READY, 커밋 확인 일치, CSP report-only 확인. 고정 별칭은 옮기지 않음 |
| 첫 자동 Preview (무개입 검증) | `dpl_ATJ2oBb74RRgRnQHAj4PyYscyW3E` (2026-12-10 19:11Z, `mju-lost-found-vercel-q4ee5ypom-oyueo.vercel.app`) | `61c69db` (PR #21 자동 병합) | run 48624718390(workflow_run, 첫 시도): gate `app files changed: src/lib/brand.ts` → deploy 승인 대기 없이 시작, READY, 커밋 확인 일치, CSP report-only |
| 분리 후 첫 자동 Preview (Preview 전용 프로젝트 `mju-find-preview`) | `dpl_95ie9Rk1adRVGJB49Umc2rHfjYPt` (2026-12-13 00:06Z, `mju-find-preview-fekxjd3xq-oyueo.vercel.app`) | `862edb0` (PR #35·#36 병합) | run 49043758489: 격리 프로젝트 확인·Preview DB 마이그레이션·배포·커밋 확인·고정 주소 `mju-lost-found-preview.vercel.app` 이동·옛 배포 정리 모두 성공 |

- 2026-12-12부터 Preview 배포는 `mju-find-preview` 프로젝트에만 간다. 이 프로젝트의 첫 배포(`mju-find-preview-213ojxvxf`)는 Vercel 규칙상 production 슬롯에 놓였으나 Production 환경변수가 없고 실제 Production(`mju-find.vercel.app`)과 무관하다. 위 Production 행은 바뀌지 않았다.
- 보관 중인 배포 9개(Production 5, Preview 4, 2026-12-10 CI Preview 2개 포함). Function Storage 한도(10GB, 배포당 약 0.31GB) 여유 있음.
- Vercel 프로젝트는 GitHub와 연동되지 않음(Push가 배포를 일으키지 않음). Git 자동 배포 설정 `createDeployments: enabled`는 연결된 저장소가 없어 효과 없음.
- Production 공개 페이지 200 응답 확인(2026-12-07 20:10 KST).

## 2. DB·마이그레이션 상태

- **2026-12-23**: Production에 `20261216000000_keyword_alert_active_until`, `20261217000000_stage5_ownership_feedback`, `20261217100000_stage5_rating_consent` 적용 완료(0장). 저장소 마이그레이션 86개 = Production 적용 86.
- (이전) 저장소 마이그레이션 83개, 마지막 `20261125010000_upload_intents`.
- **Production**: 2026-11-22 하드닝 릴리스 때 마지막 두 마이그레이션(`…_user_sessions_valid_after`, `…_upload_intents`)까지 적용됨(릴리스 기록 [security-hardening-2026-11-22.md](security-hardening-2026-11-22.md)). 2026-11-24 승인 실행기 읽기 전용 검사에서 Preview 코드(484db6b)와 테이블 57·컬럼 520·enum 19 호환 확인. 이번 세션은 Production DB에 접속하지 않았다.
- **Preview**: 2026-12-07 사용자 Restore 후 확인. `prisma migrate status` → 83개 모두 적용("up to date"). 읽기 전용 조회(`BEGIN READ ONLY`): `_prisma_migrations` 85행 = 적용 84 + 롤백 기록 1(`20261123000000_chat_realtime_grants`의 실패 시도, 이후 재적용).
  - 적용 84 중 1개는 이 계보에 없는 `20261102000000_identity_access_purpose`(보류 브랜치 `hold/admin-identity-views`, 과거 Preview에만 적용, [THANK_NOTES.md](../THANK_NOTES.md)에 기록). `IdentityAccessLog.purpose`(기본값 `'report'`)와 `report_id` NULL 허용이 남아 있으나 현재 코드의 INSERT와 호환된다. Production에는 없다.
  - `migrate diff`(DB → `schema.prisma`)의 나머지 차이는 Prisma 스키마로 표현하지 않는 마이그레이션 SQL 항목(HNSW 벡터 인덱스 6, 부분 인덱스, 수동 FK, `imageEmbeddingDino` 컬럼, 시간대 기본값)이다. 원격 DB에 `migrate dev`·`db push`를 쓰면 이것들이 지워지므로 금지 정책을 유지한다.
  - 확장: `vector` 0.8.2, `pgcrypto` 1.3.
- 지연 인증 브랜치는 스키마·마이그레이션 변경이 없다.
- 2026-12-16 단계 4 묶음 C: PR #97이 추가형 `20261216000000_keyword_alert_active_until`(`KeywordAlert.active_until DATE NULL`, NULL=무기한)을 넣는다. 병합 뒤 Preview에 적용하고, **Production은 소유자 승인 뒤**(앱만 되돌리면 만료 알림이 다시 울릴 뿐 이전 코드와 호환). 열 삭제 롤백은 하지 않는다.

## 3. Git 저장소와 브랜치 (공개 저장소 `oyueo-mm/mju-lost-found`)

| 브랜치 | 상태 |
| --- | --- |
| `vercel` (GitHub 기본 브랜치) | 배포 계보. 2026-12-08 PR #1(환경 이전) 병합 → `65bef53`, push CI `verify` 성공. Production 소스(`7c27b60`)에 환경 이전 변경만 더한 상태(앱 동작 변경 없음). Ruleset으로 보호(아래) |
| `main` | **무관한 과거 Streamlit 이력. 병합·PR 대상으로 쓰지 않는다** |
| `security/hardening-2026-11-22` | Production 소스 + 기록 문서(`7c27b60`) |
| `chore/cloud-dev-migration` | 환경 이전 작업. PR #1로 `vercel`에 병합 완료(정리 후보) |
| `claude/project-thread-t63kf5` | 클라우드 검증 결과 + YachtLab AI 자원 정책·읽기 전용 도구 이식(작업 기록 `docs/tasks/CLOUD-MIGRATION-AI-POLICY.json`) |
| `dependabot/github_actions/*` | PR #2~#4(Actions 메이저 버전 갱신, CI 성공, 위험도 high: 워크플로 변경). 소유자 검토 대기 |
| `feat/deferred-post-auth` | 지연 인증(Preview 검증 완료, Production 보류). 2026-12-07 원격 Push로 보존 |
| `ops/backup` | 노트북 예약 백업이 실행하는 코드(`0ff6a70`). 2026-12-07 원격 동기화 |
| `hotfix/callback-url-backslash` | 수정 내용은 이미 Production에 별도 반영됨(`src/lib/auth/callbackUrl.ts`). 정리 후보 |
| `hold/admin-identity-views` | 2026-10 보류(이름·소속 관리자 열람). 재개 시 정책·동의 재검토 |
| 그 외 `feat/*`, `fix/*`, `perf/*`, `release/*` | Production에 포함 완료(조사 2026-12-07) |

로컬 PC에만 있던 자료(이전 전 확인):
- 오래된 worktree 8곳(`mju-lost-found-vercel-phase16-*`, `phase23`, `phase28-verify`)에 9월 실험(DINO 이미지 임베딩, 다중 사진 초기안)의 미커밋 변경이 있다. 해당 기능은 이후 다른 구현으로 Production에 반영됐으며 보존 가치는 낮다. 삭제하지 않았다.
- 클라우드 백업 코드(로컬 `mju-find-backup-cloud`, `36f2c69`)는 2026-12-07 비공개 저장소 `oyueo-mm/mju-find-backup`(`main`)에 Push했다(11-22에 만들어 둔 빈 저장소). 실제 시크릿 값 대조 0건. **이 저장소의 Actions는 꺼 두었다**(일정 실행 방지). 활성화 절차 때 켠다.

### GitHub 보안 설정 (2026-12-07 적용, API)

- Ruleset `vercel: PR + CI 필수`: 직접 Push·삭제·강제 Push 금지, PR 필수, CI `verify` 통과, 코드 소유자 승인(`.github/CODEOWNERS` = `oyueo-mm`), 저장소 관리자는 PR 병합에서만 우회.
- Ruleset `claude/*: 관리자만 생성·갱신`: 관리자(소유자, 클라우드 세션 포함)만 만든다. 지금은 Preview 배포 브랜치가 아니며, 개발 브랜치 Preview 허용 시를 위한 준비다.
- Environments(2026-12-08 보완): `preview`·`production` 모두 승인자 `oyueo-mm`, 관리자 우회 금지, 배포 브랜치 `vercel`만. vars 등록됨, **secrets는 아직 없다.**
- 워크플로 보안 보완(2026-12-08): 시크릿 없는 `gate` 작업 분리, 신뢰된 커밋 검사(`vercel` 끝 + CI 통과), 토큰은 사용 단계에만, `--ignore-scripts` 설치와 lockfile 고정 Vercel CLI, Actions SHA 고정, Dependabot, 에이전트의 배포 승인·Production 실행 API 호출 deny. 상세 [CI_CD.md](../CI_CD.md) 3장.
- 포크 PR 워크플로: 모든 외부 기여자 승인 필요. 기본 `GITHUB_TOKEN` 권한 read.
- **쓰기 권한 협업자 3명**(`unttle`, `jihwan26`, `junbro07`)이 있다. 정리는 보류(사용자 결정 2026-12-08). 위 장치로 시크릿·배포 계보는 보호된다.
- 공개 이력 점검(2026-12-07): 원격 브랜치 39개의 모든 blob(5,356개)과 커밋 메시지에서 로컬 `.env*`의 실제 비밀값 19개 대조 0건, 비밀 패턴은 테스트 픽스처뿐. 이메일은 공개 연락처(`src/lib/contact.ts`)와 테스트용 가짜 주소뿐.

## 4. 운영 이슈 (2026-12-07 조사)

### 4-1. Vercel Fluid Active CPU 75% 경고 (2026-12-03 메일)

- Hobby 한도는 월 4시간 Active CPU. 초과하면 Hobby는 해당 기능을 **다음 주기까지 중단**한다(초과 과금 없음) → 함수가 멈추면 서비스 전체 장애. CLI(`vercel usage`)는 Hobby에서 404로 조회 불가해 대시보드로 확인한다.
- **2026-12-07 대시보드(사용자 확인):** Fluid Active CPU 2h 37m / 4h(65.4%), Function Invocations 81,945 / 1,000,000(8.19%), Deployment Storage 15.88MB / 10GB. Hobby 사용량은 **최근 30일 이동 기간** 기준으로 본다(사용자 지시 2026-12-08). 12-03 경고 75% → 12-07 65.4%로 내려간 것은 30일 이전 사용분이 기간 밖으로 빠졌기 때문으로 해석한다. 이동 기간에서는 하루 평균 소비가 약 8분(4시간/30일)을 넘으면 비율이 올라간다. 사용자 결정(2026-12-07): 무료 플랜 유지, 본격 최적화 보류. 2~3일마다 대시보드 수치를 아래에 기록하고, 85%를 넘거나 계속 오르면 즉시 보고한다.
  - 기록: 2026-12-03 75%(경고 메일) · 2026-12-07 65.4%(2h 37m)
- 2026-12-07 최근 1시간 Production 요청은 6건(확인 요청 포함)으로 평시 트래픽은 적다. 사용량은 특정 시기의 몰림, 봇/크롤러, AI 모델 콜드 스타트(텍스트 110MB+이미지 모델 로딩), 매일 cron(임베딩 유지보수), prefetch 중 하나일 가능성이 있으나 **원인 미확인**(Hobby 로그 보관 약 1시간).
- 대시보드에서 볼 것: Usage → Fluid Active CPU의 일별 추이와 함수(경로)별 비중, 주기 시작일. Observability의 상위 경로.
- 무료 범위 대응 후보(별도 승인 작업): 홈 카테고리 링크 prefetch 끄기(2026-12-10 코드 반영, Production 미배포), 공통 내비·목록 링크 prefetch 끄기(2026-12-11 S3-CPU, PR #27 병합, Production 미배포), 게시글 OG·본문 조회 1회로 합침(2026-12-12 단계 3 통합 점검), 봇 경로 `robots` 점검, 콜드 스타트 시 불필요한 모델 로딩 여부 측정. 유료 전환은 사용자 결정.

### 4-2. Supabase Preview 프로젝트 일시정지 (2026-12-07)

- 확인: Preview DB 접속 시 `tenant/user not found`(일시정지 상태의 응답). Free 프로젝트는 1주 비활성 시 일시정지되며 Preview에는 cron이 없다(예상된 위험, [operations.md](../operations.md) 13장).
- 영향: Preview 배포의 DB 기능, 로컬 개발(Preview DB 사용), CI의 Preview 배포 DB 게이트. **Production에는 영향 없음**(별도 프로젝트, 매일 cron이 접근).
- 조치(사용자): Supabase 대시보드 → Preview 프로젝트 → Restore. 무료이며 데이터는 유지된다. 오래 방치하면 복원이 불가능해질 수 있으니 미루지 않는다.
- 재발 방지 후보: 주 1회 Preview DB에 `SELECT 1`만 하는 GitHub Actions 작업(Preview 자격증명이 Actions에 등록된 뒤, 승인 후 추가). 또는 개발 재개 시마다 Restore.

## 5. 백업

- 현재: **운영자 노트북**의 작업 스케줄러가 매일 04:00 Production 백업 + 암호화 + WSL 복원 검증(`ops/backup` worktree). 노트북이 꺼져 있거나 덮개가 닫히면 실행되지 않는다. 노트북 없이 운영하려면 클라우드 백업 활성화가 선행되어야 한다.
- 클라우드 백업(GitHub Actions + R2 + Worker): 코드·Runbook 완료, Preview 검증 완료, Production `backup_reader` 역할 생성 완료. 사용자 인프라 설정(비공개 저장소, R2, 비용 경보)과 활성화 승인이 남음. 기록 [cloud-backup-2026-11-22.md](cloud-backup-2026-11-22.md), [backup-strategy-review-2026-11-22.md](backup-strategy-review-2026-11-22.md).
- 활성화 준비(2026-12-08): 남은 것은 모두 소유자 조작 또는 비용 결정이다 — Cloudflare R2 활성화(결제 수단 등록 필요, 사용량 과금 경보 확인), 이 PC에서 `npx wrangler login`, 복구 키 2개 생성·오프라인 보관, 감시용 GitHub 토큰, Supabase S3 키, 백업 저장소 Environments 시크릿, Actions 켜기. 이후 `tools/setup-r2.sh`와 설정 대조(RUNBOOK 3-6)는 작업자가 한다. 순서는 백업 저장소 `docs/RUNBOOK.md` 3장.
- 최근 노트북 백업: `auto-2026-12-07` 복원 검증 완료(`backup-status.json` lastSuccessAt 2026-12-07 16:11 KST, 오류 없음, 코드 `ops/backup` `0ff6a70`). 이것이 이전 작업 전의 최신 백업·복원 검증 지점이다.

## 6. 미결 사항과 필요한 승인 (요약)

| 항목 | 성격 | 상태 |
| --- | --- | --- |
| Vercel Usage 확인 | 사용자 확인 | 완료 2026-12-07: Active CPU 2h37m/4h(65.4%), 호출 8.19%, 저장 15.88MB. 중단 임박 아님 |
| Supabase Preview Restore | 사용자 조작 | 완료 2026-12-07, 연결·마이그레이션 확인(2장) |
| `vercel` fast-forward, PR #1 생성·CI, Ruleset·Environments | 승인됨 | 완료 2026-12-07 |
| PR #1 병합 | 사용자 클릭 | 완료 2026-12-08(`65bef53`) |
| 클라우드 첫 세션 검증 | 작업자 | 완료 2026-12-08: CI·Node 24·의존성·타입/린트/테스트 통과, 빌드는 Built-in 환경의 Hugging Face 차단으로 세션에서만 실패(CI에서는 통과). 프로젝트 스레드는 저장소 `.claude/settings.json`(훅·deny)을 읽지 않음([CLOUD_DEVELOPMENT.md](../CLOUD_DEVELOPMENT.md) 2-1) |
| MJU Find 전용 클라우드 환경 생성·프로젝트에 지정 | 사용자 작업(웹 UI) | 완료 2026-12-08(Limited, 패키지 관리자, Hugging Face 3개, 시크릿·변수 없음). 세션에서 빌드 포함 `verify.sh` 통과([CLOUD_DEVELOPMENT.md](../CLOUD_DEVELOPMENT.md) 2-2) |
| AI 자원·전달 정책, 읽기 전용 상태 도구 | 작업자 | 완료 2026-12-08: PR #5 병합(`160e637`), push CI 성공([AI-RESOURCE-POLICY.md](AI-RESOURCE-POLICY.md), [TOKEN-EFFICIENCY.md](TOKEN-EFFICIENCY.md), [DELIVERY-POLICY.md](DELIVERY-POLICY.md)) |
| `preview` 시크릿 등록 | 시크릿 등록·토큰 발급 | 2026-12-08 소유자 실행에서 CLI 로그인 토큰 발급이 403(`Cannot create tokens for this app`, OAuth 세션은 발급 불가)으로 실패, 아무것도 저장 안 됨. 도구를 **대시보드 발급 프로젝트 한정 토큰 숨김 입력 + 범위 증명** 방식으로 변경(PR #15, 작업 기록 `VERCEL-TOKEN-DASHBOARD`). 병합 뒤 소유자: 대시보드에서 토큰 발급 → `delivery-setup.mjs resume-preview`([CI_CD.md](../CI_CD.md) 4-1). 2026-12-10 소유자가 프로젝트 한정 토큰(90일)으로 시크릿 3개 등록 완료. 첫 Preview(run 48538935293)는 `deploy.mjs`의 `--scope`가 CLI의 `/v2/user` 조회를 일으켜 404로 실패 → `VERCEL_TOKEN`이 있으면 `--scope`를 빼고 `vercel curl`은 전체 URL 형식으로(PR #19, 작업 기록 `PREVIEW-PROJECT-TOKEN-DEPLOY`). **완료 2026-12-10**: 재배포 run 48556456427 성공(1장 표) |
| `production` 시크릿 등록 | 시크릿 등록 | 보류(별도 승인) |
| 자동 병합 범위 확대·병합 실행기(AUTOMERGE-EXPAND, 2026-12-16) | 소유자 병합 + 1회 설정 | 구현 PR(병합 정책 변경이라 소유자 병합). `pull_request_target` startup_failure 원인 = 공개 저장소 기본 차단 정책 → `workflow_run` 중계(`pr-events.yml`)로 대체, 정책 완화 없음. 병합 뒤 소유자 PC에서 `node .github/tools/setup/automerge-setup.mjs --apply`(App 생성·이 저장소에만 설치·환경 `automerge`·`MJU_AUTOMERGE=on`). Ruleset·우회 주체 변경 없음. 중지: `automerge-setup.mjs off`([AUTO-MERGE.md](AUTO-MERGE.md) 9장) |
| 쓰기 권한 협업자 3명 정리 | 접근 정책 | 제외는 보류(사용자 결정 2026-12-08). 개인 저장소라 읽기 하향은 불가(공식 문서) → 브랜치·태그 잠금 Ruleset으로 대체([AUTO-MERGE.md](AUTO-MERGE.md) 4-1) |
| 자동 병합·Preview 자동 배포(AUTO-MERGE-CD) | 통합 PR 병합 + 소유자 초기 설정 스크립트 1회 | PR #10 병합(2026-12-08), 소유자 설정 스크립트로 GitHub 설정 적용 완료(`allow_auto_merge=true` 확인). 첫 Preview 완료(2026-12-10). low PR auto-merge 실환경 확인(PR #18). **완료(2026-12-10)**: PR #20(토큰 작업 실행자 제한, 토큰 작업 실행 코드 high, 독립 검증 4회차 pass) 병합 후 소유자가 옛 실행 2건 삭제·`preview` 승인자 해제·`MJU_AUTO_PREVIEW=on` 적용. PR #21(앱 주석 1줄, low)로 PR 생성 → CI → 자동 병합 → 자동 Preview → 커밋 확인이 사용자 개입 없이 성공(위 1장). 인프라 구축 작업 종료. 끄기: 변수 삭제 또는 `off` |
| Claude Code 권한 정책 개편(PERMISSIONS-1) | 완료(2026-12-10) | PR #13 병합 `23f3c2e`, 환경 Setup script 반영(소유자 승인). 새 컨테이너 시작 로그 `MJU-INIT managed=0fd749520fe8 guard=57357218282f`(이전 561d20e529b7과 다름). `harness.mjs --installed`(manual) 274건 전부 통과·MASKED 0(25건 묶음 단위 간헐 missing은 해당 묶음 재실행으로 통과). Auto 모드 판정은 이 환경에서 측정 불가라 미검증. 가드는 보안 경계가 아니며 서버 측 보호가 경계다. 상세 [PERMISSIONS.md](PERMISSIONS.md). 권한 인프라 추가 개선 없음 |
| 반복 확인 창 제거(PERMISSIONS-STALL) | 정책 파일 PR(high) → 소유자 병합 → Setup script 갱신 | 2026-12-11: auto 스레드 3개가 가드 자신의 `sed -i` ask로 멈춤(실측). 대체 가능한 명령은 ask 대신 deny+대체 방법(PERMISSIONS.md 7장). `denyInsteadOfPrompting`은 SDK 모드 실측으로 동작 확인, 마이그레이션·워크플로 편집이 막히는 영향 때문에 소유자 결정 대기. 다른 세션에서 멈춘 스레드 취소는 불가(실측). 병합 뒤 Setup script 갱신, 새 스레드 `guard=` 해시 확인 |
| 통합 권한 하네스(PERMISSIONS-HARNESS) | 2026-12-12 PR #40 병합(vercel 379fca5), 클라우드 Setup script 로더 COMMIT 379fca5·SHA256 9b13f889…a9fe 저장(새 컨테이너부터 적용). PC 설치는 아래 Bootstrap 분리판으로 | 2026-12-12 구현([PERMISSIONS.md](PERMISSIONS.md) 8장, 작업 기록 [PERMISSIONS-HARNESS](../tasks/PERMISSIONS-HARNESS.json)). 가드가 PowerShell 도구도 판정(이전에는 Windows에서 `Get-Content .env.preview.local`이 확인 없이 실행됨, 실측), 변수·반복문·인자 없는 Push를 안전하면 펼쳐 자동 실행, `git add -A`·`git commit -a`·`node -e`는 대체 안내와 거부, `mju-run`(명시 staging 커밋·비밀값 검사·강제 없는 Push·검증된 단계 실행), ask는 한국어 승인 카드. 실제 Windows·Remote Control 실측은 설치 뒤 |
| Bootstrap·Self-update(BOOTSTRAP-HARNESS) | 2026-12-13 설치 완료. PR #42 병합(vercel `5cd66e1`, 독립 검증 10차 pass `68cf7eb`, 병합 head까지 승계). 클라우드 Setup script 로더 COMMIT `5cd66e1`·`env-setup.sh` SHA256 `62b19856…667e`(새 컨테이너부터 `guard=d6818cb84f6d` 기대, 새 스레드에서 확인). 소유자 PC: PowerShell 7.7.1 설치 뒤 `install-managed.ps1 -Commit 5cd66e1` 성공(UAC 1회, 백업 `mju-backup\20261213210952`, 자체 테스트 10건 통과, `-Status` 0 최신, `projects.json`은 MJU 폴더 하나). **완료(2026-12-15)**: 소유자 PC 재시작·Auto 모드 뒤 Remote Control 실측 10건 전부 기대대로(확인 창 0회, `-Status` 0 최신 `5cd66e1`, `node -e`·Read/PowerShell `.env.preview.local`·`settings.local.json` 쓰기 deny, Grep·Glob·git 조회 실행, 강제 Push 판정 ASK). 새 클라우드 컨테이너 `guard=d6818cb84f6d`·`bootstrap.mjs status` latest·`harness.mjs --installed` 280/280. 권한 인프라 작업 종료 | 2026-12-12 구현([PERMISSIONS.md](PERMISSIONS.md) 8-9장, 작업 기록 [BOOTSTRAP-HARNESS](../tasks/BOOTSTRAP-HARNESS.json)). Windows 관리 설정은 가드 훅 등록만(다른 프로젝트 무영향, `projects.json` 등록 폴더만 판정), 파일 도구로 권한 설정 쓰기 deny, 설치기는 원격 `vercel` 끝 기준·백업·자체 테스트·자동 복구·멱등, 클라우드 로더 값 자동 계산. Windows에서 가드가 판정하지 않던 결함(`isMain`) 수정. 2026-12-13 PR #42 독립 검증을 반복 반영(검색 도구 Grep·Glob 판정을 Claude Code와 같은 ripgrep 목록 기준으로, 경로 `~`·공백 처리, CI ripgrep 설치). PC 설치 뒤 가드 직접 판정(작업 트리 `c72cff1`): Bash `git status` allow, PowerShell `Get-Content .env.preview.local`·Read `.env.preview.local`·Grep glob `*review*` deny, Grep `src`·저장소 루트 none, 다른 프로젝트(YachtLab) none. 2026-12-16: 설치기가 BOM 없는 UTF-8이라 Windows PowerShell 5.1(CP949로 읽음)에서 ParserError(185·219·220행) → UTF-8 BOM·5.1 네이티브 stderr 처리·OS 판별 수정, 회귀 검사 `powershellEncoding.test.ts`·`ps51-parse-check.ps1`(PERMISSIONS.md 8-5). 병합 뒤 5.1·7 모두 실행 가능. 2026-12-16 #84 병합(vercel `97ccfd3`) 뒤 소유자 PC 재설치 완료(설치 커밋 `97ccfd3d2197`, 자체 점검 10건 통과) |
| 반복 권한 승인 근본 해결(PERMISSIONS-AUTONOMY) | #96 병합(vercel `81eee58`, 독립 재검증 94d73cd pass), 소유자 PC 재설치 완료(2026-12-16 20:00Z 보고). 클라우드 Setup script 갱신은 스레드 "PC 없이 도는 클라우드 개발 환경 구축"이 맡음. 후속 PR(10-9: 임시 파일 정리 허용·매달린 링크·조상 와일드카드·ci-rerun 최신 커밋)는 PR #111(b4070c2 pass)을 위임 체계 PR #121에 통합(2026-12-17, Setup script·PC 재설치를 한 번에) | 2026-12-16 구현([PERMISSIONS.md](PERMISSIONS.md) 10장, 작업 기록 [PERMISSIONS-AUTONOMY](../tasks/PERMISSIONS-AUTONOMY.json)). 원인: PC 설치본 `5cd66e1`이 vercel보다 뒤처져 엄격 모드가 읽기·검색까지 확인으로 바꿈(재설치는 PS 5.1 BOM 오류 PR #84로 실패), 클라우드는 구버전 가드·새 마이그레이션 폴더 ask·파이프 뒤 `;` 파서 결함. 변경: 불일치 중에도 설치된 가드 판정·읽기·검색은 그대로, CI·Preview·자동 병합 실행 자율, 새 마이그레이션(`mju-run migration-new`), `sleep`·`local-test-db.mjs`, 감사 기록(PreToolUse·결과·확인 창·분류기 거부, 해시 연결), `mju-run doctor`(불일치 원인 진단)·`mju-run audit`(같은 원인 반복 집계), auto 분류기 기준(일상 허용·소유자 경계). YachtLab 비교(10-7): 차이의 원인은 YachtLab 프로젝트 스레드에 명령 시점 훅이 없다는 것(MJU는 보안 경계로 유지). 재사용·반영: 와일드카드 정리는 실제 대상 판정, `mju-run ci-rerun`(claude/* CI 실패만, 3회 한도), 세션 시작 정책 진단(클라우드 `policy=`, PC `SessionStart` 불일치 안내). 승인 요청 감소율(`approval-rate.mjs`, 86건, 10-5): 정책 일치 안전 사례 확인 창 5→0, 불일치(PC 재설치 전) 42→3, 위험 사례 회귀 0. YachtLab 재사용 요소 정리(10-8, YachtLab 정책은 변경 안 함). 후속(10-9): #96 전 대비 manual 모드 안전 사례 확인 창 12→1, 불일치 42→1, 회귀 0 |
| Preview·Production 분리(PREVIEW-ISOLATION) | 정책 파일 PR(high) → 소유자 병합 → 소유자 설정 도구 1회 | 2026-12-12 설계·구현([PREVIEW-ISOLATION.md](PREVIEW-ISOLATION.md), 작업 기록 [PREVIEW-ISOLATION](../tasks/PREVIEW-ISOLATION.json)). **적용 완료(2026-12-12~13)**: PR #37·#38·#39·#41 병합, 소유자 PC에서 설정 도구 실행(V1~V4·G1~G4). `MJU_PREVIEW_ISOLATION=on`, Preview 전용 Vercel 프로젝트 `mju-find-preview`(환경변수 12개 이전, 고정 주소 `mju-lost-found-preview.vercel.app` 이전), 그 프로젝트 한정 토큰(90일, 2026-12-12 발급), 운영 계보 `production` 브랜치+Ruleset, `production` 환경은 그 브랜치만·시크릿 없음. 경계 실측: 자기 프로젝트 200, Production 프로젝트·환경변수·배포·별칭 이동 403/404. 새 토큰 배포 성공(run 49039068475) 뒤 옛 Preview 토큰 폐기. Production 자격증명은 소유자 PC만. 남은 것: PR #43(PC에서 auto-merge REST 404 시 GraphQL 대체, 소유자 병합). 선택 후속: `mju-find-preview`의 production 슬롯 배포를 정적 자리표시로 교체(그 배포에서만 `vercel.json` cron이 돈다), 설정 도구 `finish`의 토큰 목록 조회가 teamId 때문에 400(이번엔 대시보드에서 폐기) |
| 단계 3 출시 전 검증(RELEASE-CHECK) | 작업자 + 소유자 실기기·Production 승인 | 2026-12-13: 재사용 하네스 `scripts/e2e/release-check.mjs`(로컬 임시 DB·`next start`·Playwright 에뮬레이션 7개 검사, 절차 [release-verification.md](release-verification.md)) 전부 통과. 실제 Preview(고정 별칭, `862edb0`)는 소유자 Chrome에서 Google 로그인·사진·초안 복원·등록·삭제·OG·처리방침 확인. 개별 배포 주소는 Google `redirect_uri_mismatch`라 고정 별칭만 쓴다. 남은 것: iOS Safari 실기기, Preview 관리자 계정 통계 화면, Production 승인 |
| 단계 4 1차 묶음(S4-BUNDLE1) | 작업자 + 소유자 검증 | 2026-12-16: 12개 항목 모두 `vercel` 병합 완료(#61·#64·#67·#68·#69·#70·#72·#76 이전 병합, #77·#71·#75·#78은 병합 실행기가 승계 검증 뒤 병합, `localeParity` 키 수 980). Production 미반영. 자동 Preview는 하루 6회 상한(12-15 17:33~19:24Z)에 걸려 #71~#78 병합 뒤 건너뜀 → 상한이 풀린 뒤 다음 앱 변경 Push 때 함께 배포. Preview 실사용 검증 18항목(관리자 지표·학생 화면·담당자 화면·검색 엔진)은 소유자에게 전달함. 남은 것: Preview 측정 확인, 처리방침 반영 판단(R-2·S-1·R-3 합계), 검색 엔진 등록(G-5, Production 뒤). 설치된 `/usr/local/bin/mju-run`이 저장소판보다 오래돼 `[id]` 경로 파일을 광범위 staging으로 거부 → `node scripts/cloud/managed/mju-run.mjs`로 커밋(Setup script 로더 갱신 때 해소). 작업 기록 [S4-BUNDLE1](../tasks/S4-BUNDLE1.json) |
| PC 없이 도는 클라우드 운영(CLOUD-ONLY) | 작업자 + 소유자 승인 1회(Setup script) | 2026-12-16: PC 의존 목록·대체 경로·PC를 꺼도 되는 조건은 [CLOUD-ONLY.md](CLOUD-ONLY.md). 개발→독립 검증→병합 실행기→자동 Preview는 PC 없이 실측(#101~#104). 정체 감지 `node scripts/context/ops-brief.mjs`(읽기 전용) 첫 실행에서 끝난 작업 기록 5개가 진행 중으로 남은 것을 찾아 정정. 클라우드 정책 설치본은 `09dbd1e`판이라 `81eee58`(#96)보다 뒤처짐 → 가드·`mju-run` PR #111 병합 뒤 그 커밋으로 에이전트가 `update_environment` 로더 교체를 한 번 제안(소유자 승인 1회). 노트북 백업은 클라우드 백업 활성화 전까지 PC가 켜져 있어야 돈다. 작업 기록 [CLOUD-ONLY](../tasks/CLOUD-ONLY.json) |
| 단계 4 묶음 C(S4-BUNDLE2C) | 작업자 + 소유자 승인(M-3 Production 마이그레이션) | 2026-12-16: #95(M-1 오프라인 평가·M-6 근접도 순위)·#97(M-3 키워드 알림 기간, 추가형 마이그레이션)·#98(R-4 장기 보관 목록, [long-term-custody.md](long-term-custody.md)) 병합, #99(O-4 보관 라벨)·#100(캐시 식별자 min=0.35, 문서) 병합(전부 독립 검증 pass). 남은 것: 담당자 지정(O-3) 뒤 R-4 기본 14일·O-4 라벨 크기를 실물 봉투·프린터로 확인, M-3 Production 마이그레이션 승인. 작업 기록 [S4-BUNDLE2C](../tasks/S4-BUNDLE2C.json) |
| 기술 의사결정 위임(DECISION-AUTHORITY) | 헌법 PR #121(소유자 병합 1회) → Setup script 승인 1회 → PC에서 `hardening-setup.mjs apply` 1회 | 2026-12-17 결정 D 근본 보강을 같은 PR에 통합([HARDENING.md](HARDENING.md)): 클라우드 세션 셸 명령 오프라인 격리 + 고정 중개자(gh api·git push/fetch·npm·record는 가드 `allow`만), `merge-guard`는 자동 병합 App 출처로 고정·Ruleset 우회 제거, 소유자 병합 대상은 환경 `owner-approval` Approve(휴대폰 가능)로 실행기가 병합, 무결성 감시(검사 없는 병합·규칙 변경 → 경보·동결), 시험 코드 PR medium, `mju-run pr-create`. 설치된 격리 실행 전체는 Setup script 적용 뒤 첫 세션 `MJU-INIT … sandbox=on broker=ok`로 확인(이 세션에서는 분류기가 실행을 막아 원형만 실측). 소유자 PC 세션은 격리되지 않음(HARDENING 9장). 이전 요약: | 2026-12-17 구현([DECISION-AUTHORITY.md](DECISION-AUTHORITY.md), 작업 기록 [DECISION-AUTHORITY](../tasks/DECISION-AUTHORITY.json)). 통합 운영 모델이 기술 판단·병합 여부를 결정. 하네스·권한 가드·운영 도구·의존성은 운영 결정 + high 독립 검증 + 보안 검토(서로 다른 세션)로 병합 실행기가 병합, 이견은 재검증·두 세션 tie-break 전까지 보류, 예약 등급(경계·데이터·비용·개인정보·Production)만 소유자. 보안 경계 회귀 시험 31건(가드가 예약 작업을 허용하면 CI 실패). 같은 PR에 #113·#115·#116을 포함(소유자 병합 1회로 통합). 첫 실전 대상 #111(권한 가드)·#119(의존성 보안). 중지: `MJU_DELEGATION=off` |
| 단계 4 남은 P2·P3(S4-P2) | 작업자(새 수집·마이그레이션 없음) | 2026-12-16: #101(S-4 미충족 수요 요약)·#102(U-4 30일 재방문)·#103(E-2 주간 습득물 요약 글)·#104(X-3 모바일 성능 예산, [release-verification.md](release-verification.md) 1-1장)·#106(후속 정리)·#107(E-3 에브리타임 유입 안내)·#108(C-5 용량 추이)·#109(X-5 접근성 자동 점검 `a11y`)·#110(정지 판단 시각 인자)·#114(운영 문서 `.env` 예시 정리)·#105(X-1 휴대폰 사진 먼저 등록)·#112(고대비 기본 강조색 7:1)·#118(a11y 93개 화면, 위반 0) 병합. 남은 것: Preview에서 `/items` 보관 탭 요약·`/admin/utm` 요약 글·휴대폰 습득물 등록 순서·에브리타임 유입 안내·용량 추이·푸터/강조 바탕 확인, 화면 낭독기 실기기 확인(미확인). M-5·R-5·U-5는 소유자 판단 대기. 작업 기록 [S4-P2](../tasks/S4-P2.json) |
| 단계 5 기능(S5-FEATURES) | 작업자 + 소유자 병합·승인 | 2026-12-19: 구현 PR 전부 병합. #123(N-2)·#125(N-3) 병합, #126(N-1, 추가형 마이그레이션 `20261217000000_stage5_ownership_feedback`: OwnershipCheck·RecommendationFeedback 표, PostReturn 확인·만족도 열, ThankNote 모음 동의 열, RLS·REVOKE) 소유자 승인 병합, #127(M-5·R-5·N-7·U-5 + 처리방침 1·2·3항 개정, 시행일 2026-12-17 잠정; N-7은 소유자 결정으로 별도 동의·반환 기록 연동 가명 집계, 추가형 마이그레이션 `20261217100000_stage5_rating_consent`) 76f2049 심층 검증 pass·소유자 승인 병합, #128 N-5 관리자 센터 학기 시기 점검표 병합. Production 마이그레이션 2개·배포는 출시 때 승인. 출시 때 처리방침 시행일 정정, 12-15판이 먼저 반영되면 그 보존본 추가(보존본 이메일 예외 경로 추가는 소유자 판단)([작업 기록](../tasks/S5-FEATURES.json)). **2026-12-23 N-1(주인 확인 질문) 제거**(소유자 지시, Production 반영 전): 화면·서버 경로·처리방침 설명을 빼고 습득물 작성 설명란 아래 안내 한 줄로 대체. 표·마이그레이션은 그대로(빈 표), 탈퇴 정리 코드 유지 |
| 모델 독립 운용(MODEL-POLICY) | 작업자 + 소유자 병합 1회 | 2026-12-21: 지침은 역할만, 모델은 [model-registry.json](model-registry.json)에. 새 스레드의 모델은 `node scripts/context/model-policy.mjs show`. 새 모델은 실제 작업 3건 시험 적용 뒤 승격 판단([AI-RESOURCE-POLICY.md](AI-RESOURCE-POLICY.md) 8장). 위험도 검증·승인·권한 경계는 그대로. **2026-12-23 소유자 결정**: 시험을 앞당겨 끝내고 5.6 세대를 일반 개발·설계 기본으로(이전 세대는 대체 순서에 남김, 되돌리기는 레지스트리 순서·상태 수정). 보호 역할도 소유자 결정으로 자체 비교 없이 공개 평가를 근거로 [guarded-models.mjs](../../scripts/ci/guarded-models.mjs)에 추가. 그 PR의 소유자 병합 전까지는 기존 모델만([작업 기록](../tasks/MODEL-56.json)) |
| 12월 출시 준비(RELEASE-2026-12-23) | 소유자 승인(DB 마이그레이션·배포) | 2026-12-21: 출시 계획 [release-2026-12-23.md](release-2026-12-23.md). Production 대기 마이그레이션 3건(전부 추가형, 빈 DB 86개 적용 통과), 도구 `scripts/operations/release-stage5.mjs`(정책 시험만 실행, Production 미실행), 법적 문서 시행일 3·1·1건·`THANK_COLLECTION_SINCE`를 출시일로 정정 필요, 초안 #48은 옛 범위라 절단 때 대체 |
| 운영 이상 감지 전환(OPS-WATCH) | 완료(PR #161 병합, `MJU_OPS_WATCH=on`) | 2026-12-23: AI 3시간 점검 중단, 규칙 기반 `ops-watch.yml` 가동(첫 예약 실행 11:43Z, 상태 이슈 #181). 소유자 결정은 [OPS-WATCH.md](OPS-WATCH.md) 6장 |
| 지연 인증 Production 배포 | Production 배포 | 보류(별도 승인) |
| 클라우드 백업 활성화 | 운영 변경 | 보류(별도 승인) |
| Supabase Auth 가입 차단(A-2), MFA 점검, Enforce SSL, CSP Enforce, A-3 삭제 모드 | 보안 설정 | 보류(별도 승인) |

## 7. 접근과 권한

- GitHub 저장소, Vercel 팀 `oyueo`, Supabase 프로젝트 2개, Google Cloud OAuth 클라이언트(Production, Preview 별도), 운영 메일함. 각 자원의 관리 주체를 최소 2명으로 둔다([operations.md](../operations.md) 15장).
- 비밀값의 원본은 Vercel Environment Variables(Sensitive)다. 로컬 사본은 개인 기기에만 두고, 클라우드 세션 환경변수에는 넣지 않는다([CLOUD_DEVELOPMENT.md](../CLOUD_DEVELOPMENT.md)).
- [권한 지침](../ADMIN_PERMISSIONS.md)에 따라 필요한 기능만 부여한다. QR 생성은 `promotion.manage`, 운영 통계는 `stats.operations`로 구분된다.
- 개인별 계정을 쓰고 공용 계정이나 실제 계정의 세션 쿠키를 공유하지 않는다.
- 권한 가드(2026-12-23, 병합 전): 출시 중 오탐 정리와 검증된 읽기 전용 status(`mju-run prod-status release-stage5`)는 [PERMISSIONS.md](PERMISSIONS.md) 13장. 병합·설치는 출시 뒤 소유자.

## 8. QR와 현장 (기존 인계 항목)

- [등록부](qr-registry.csv)와 [건물 코드](buildings.json)를 인계한다. 종합관·학생회관·미래관·국제관·행정동·방목학술정보관·MCC 통합 경비실·인문생활관의 8곳, 각 `find`/`reg` 2종이다.
- 각 QR의 발급 준비·실제 설치·회수 상태를 확인한다. 세부 위치 미확정이나 설치일 공란을 인계 시 전달한다. 설치를 추정해 완료 처리하지 않는다.
- 과거 guard01~guard08의 실물과 장소 대응 자료가 있으면 기존 기록으로 보관하되, 대응을 모르는데 새 건물 코드로 치환하지 않는다.
- 최종 인쇄 파일, 실제 QR URL, 버전·용도, 승인된 CSV와 파일 내용 일치 검증, 현장 미결 사항을 전달한다. 이미 발급된 Content를 다른 장소로 재사용하지 않는다.

## 9. 통계 읽기

- [UTM 표준](utm-standard.md)의 '첫 유입 세션' 의미와 같은 세션의 QR 재스캔이 새 유입이 아닌 점을 설명한다.
- 관리자·자동화·통계 제외 설정에 따른 제외를 확인한다. UI 복귀 성공, 비콘 전송, DB 기록, 통계 표시는 각각 별도 확인한다.
- Content 측정 전 기간은 미측정이며 기존 source/campaign 데이터와 소급 결합하지 않는다.
- 화면 이동(S3-DATA, 2026-12-11): 같은 탭의 이전 화면 종류→화면 종류 하루 합계. 이 코드가 배포된 날부터만 있고 이전 기간은 미측정이다(`loadTransitions`의 `since`). 검색어 통계는 검색 글을 저장하지 않고 허용 어휘 낱말만 집계하며(PR #34, 소유자 요구로 허용 목록 방식), 3회 이상 낱말만 조회되고 낱말 합계는 90일 뒤 삭제된다([search-demand.md](search-demand.md)). 처리방침 개정 시행일(잠정 2026-12-11)은 Production 반영일로 맞춘다. 작업 기록 [S3-DATA](../tasks/S3-DATA.json).
- 운영 통계 탭 개편(S4-ADMIN-DASH, 2026-12-15): 8개 영역 구조, 미측정·표본 부족·진행 중 구분, 새 카운터 `auth.login.unclassified`(테스트 모드 계정 로그인 횟수)와 퍼널 `login_excluded`(비로그인 작성 뒤 제외 계정 로그인). Preview "로그인 성공 0건"은 테스트 모드·관리자 계정 제외, 통계 제외 브라우저, 로그인 경로 차이 중 하나로 본다(DB 미확인). [admin-dashboard.md](admin-dashboard.md).
- 개발·운영 통계 고도화(2026-12-21): 개발 통계는 새 배포 때 캐시를 스스로 갱신하고 버전을 직접 확인하지 못하면 브랜치 끝 기준 추정으로 표시하며 "지금 갱신" 버튼이 있다. Preview에는 읽기 전용 가상 통계 모드(통계 상단 메뉴, 시나리오 6개, DB에 아무것도 저장하지 않음)가 있다. 운영 개요에 급증 감지가 추가됐다. [admin-dashboard.md](admin-dashboard.md).
- 기존 30종 제한과 등록부 1,024행 한도는 서로 다른 범위다. 한도를 피하려고 과거 행을 삭제하지 않는다.

## 10. 장애 시 기록

장애 시각(KST), 영향 화면·QR·캠페인, 개인정보를 제거한 오류, 대응·복구·추가 조치 담당 역할을 [operations.md](../operations.md) "장애 기록"에 남긴다. 실행 절차는 [배포 문서](deployment.md)와 [CI_CD.md](../CI_CD.md).

## 11. 현장 미결 사항

- 현장 세부 설치 위치·실제 설치일·점검 주기와 담당 역할.
- 실제 휴대전화 스캔 여부, 최신 OAuth/가입·집계 검증 여부.
- 향후 게시판 장소 승인과 신규 캠페인 등록, 용량 검토 일정.
