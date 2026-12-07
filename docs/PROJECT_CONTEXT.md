# MJU Find 프로젝트 맥락 (새 세션 진입점)

2026-12-07 작성. 기존 대화 없이 이 저장소만으로 작업을 이어가기 위한 **첫 번째 문서**다. 세부 내용은 중복하지 않고 원문 문서를 연결한다. 현재 배포·브랜치·미결 상태는 [운영 인수인계](operations/handover.md), 다음 작업은 [로드맵·백로그](ROADMAP.md), 클라우드 개발 방법은 [CLOUD_DEVELOPMENT.md](CLOUD_DEVELOPMENT.md), 배포 자동화는 [CI_CD.md](CI_CD.md)를 본다.

비밀값·세션 쿠키·실사용자 개인정보는 이 저장소(공개 저장소)에 기록하지 않는다.

## 1. 서비스 목적

명지대학교 구성원을 위한 분실물·습득물 통합 서비스(https://mju-find.vercel.app). 학생회·커뮤니티·경비실 등에 흩어진 정보를 한곳에 모으고, 키워드뿐 아니라 자연어 의미 검색·이미지 유사도 검색·AI 추천으로 분실자와 습득자를 연결한다. 2026학년도 교내 바이브코딩 경진대회 장려상 이후 실제 운영 서비스로 전환했다(운영 시작 2026-10-03, 태그 `v1.0-production-launch`). 학교 공식 서비스가 아니며 비상업 개인 운영(Vercel Hobby 약관 조건)이다.

## 2. 아키텍처

```text
브라우저(PWA, 7개 언어) ─▶ Vercel (Next.js 16 App Router, Fluid Functions, 리전 icn1)
                              ├─ Auth.js v5 (Google OAuth, JWT 세션 + 서버측 폐기 검사)
                              ├─ Prisma 7 + @prisma/adapter-pg ─▶ Supabase PostgreSQL + pgvector (CA 고정 TLS)
                              ├─ transformers.js + onnxruntime-node (함수 내 자체 임베딩, 외부 AI API 없음)
                              ├─ Supabase Storage (post-images 공개 / chat-images·report-evidence 비공개)
                              └─ Supabase Realtime (private 채널, 앱이 서명한 JWT) + 폴링 폴백
Vercel Cron: 02:00 KST 임베딩 유지보수, 03:00 KST 보유기간 정리·용량 기록·업로드 정리(vercel.json)
```

- Production과 Preview는 **서로 다른 Supabase 프로젝트**(DB·Storage·Realtime)와 별도 Vercel 환경변수를 쓴다.
- Vercel 프로젝트는 GitHub와 **연동되어 있지 않다**. 배포는 CLI(`scripts/deployments/deploy.mjs`)로만 하며 Push는 배포를 일으키지 않는다. GitHub Actions 전환 계획은 [CI_CD.md](CI_CD.md).
- AI: 텍스트 `jhgan/ko-sroberta-multitask`, 이미지 모델을 빌드 시 Hugging Face에서 고정 리비전·SHA-256으로 내려받아(`scripts/downloadModel.mjs`) 함수에 포함한다. 설계 [AI_MATCHING_ARCHITECTURE.md](AI_MATCHING_ARCHITECTURE.md), [AI_SEMANTIC_SEARCH_DESIGN.md](AI_SEMANTIC_SEARCH_DESIGN.md), [UNIFIED_SEARCH.md](UNIFIED_SEARCH.md).

## 3. 구현된 기능

| 영역 | 내용 | 참고 |
| --- | --- | --- |
| 게시글 | 분실/습득 등록·수정·삭제, 카테고리·캠퍼스·건물·보관 상태, 다중 사진, 상태 이력, 반환 완료 | [ITEM_OPERATIONS.md](ITEM_OPERATIONS.md) |
| 검색·추천 | 키워드·자연어·이미지·혼합 검색, 게시글별 추천(텍스트+이미지 벡터), 임베딩 작업 큐 | [UNIFIED_SEARCH.md](UNIFIED_SEARCH.md) |
| 소통 | 댓글·답글, 1:1 채팅(사진, private Realtime, 15초 폴링 타임아웃), 단체 문의, 감사 쪽지·칭찬 태그 | [THANK_NOTES.md](THANK_NOTES.md), [CHAT_PUSH.md](CHAT_PUSH.md) |
| 알림 | 채팅·댓글·신고 처리·키워드 알림·공지. 웹 푸시 코드는 있으나 Production은 VAPID 미설정으로 **비활성** | [CHAT_PUSH.md](CHAT_PUSH.md) |
| 단체·기관 | 학생회·동아리 단체, 단체 명의 글/문의, 기관 담당자(경비실 등) 인계 | [INSTITUTION_OFFICER_REPORT.md](INSTITUTION_OFFICER_REPORT.md) |
| 계정 | Google 로그인(@mju.ac.kr, 승인된 외부 관계자, 테스트 모드), 동의 버전 관리, 닉네임·이름/소속, 비활성화·탈퇴·재가입 보류, 모든 기기 로그아웃 | [operations.md](operations.md) 7장 |
| 신고·제재 | 게시글/댓글/메시지/사용자 신고, 임시 숨김, 정지·이의신청, 신고 시점 스냅샷·증거 사본 | [operations.md](operations.md) 8-1장 |
| 관리자 | 19개 키의 사용자별 권한, 권한 부여 제안·승인, 통계 센터, 공지, 외부 접근 승인, 접근 기록 | [ADMIN_PERMISSIONS.md](ADMIN_PERMISSIONS.md) |
| 운영 통계 | MetricDaily·ActivityDay·ApiMetricHourly, UTM v1.0·QR 등록부, 개발 통계(DeploymentRecord) | [operations/utm-standard.md](operations/utm-standard.md) |
| 정책 | 개인정보처리방침·이용약관·운영정책 페이지와 개정 이력 | [PRIVACY_RELEASE_REVIEW.md](PRIVACY_RELEASE_REVIEW.md) |

Preview에만 있는 기능(Production 보류): 게시글 지연 인증(비로그인 작성 → 로그인 후 복원)과 등록 퍼널 통계 — 브랜치 `feat/deferred-post-auth`, 기록 `docs/operations/deferred-auth.md`(해당 브랜치).

## 4. 기술 스택과 디렉터리

Next.js 16.4(App Router, Turbopack, `AGENTS.md`의 경고대로 학습 데이터와 API가 다름 — `node_modules/next/dist/docs/` 확인), React 19.2, TypeScript 5, Tailwind 4, Auth.js v5 beta, Prisma 7.10(`prisma7.config.ts`, 생성 클라이언트 `src/generated/prisma`는 gitignore), PostgreSQL + pgvector, Supabase JS 2.115, transformers.js 4.3, sharp, zod 4, Vitest 5, ESLint 9. 런타임 Node 24.x.

```text
src/app/(main|auth|policy)  화면(라우트 그룹)      src/app/api/*         Route Handler
src/lib/<도메인>            서비스·권한·DB 로직     src/components/<도메인> UI
src/lib/db                  Prisma, 접근 가드(accessPolicy.mjs), TLS(tls.ts)
prisma/schema.prisma, prisma/migrations  수기 SQL 마이그레이션(83개)
scripts/deployments         deploy/rollback/record + 배포 게이트
scripts/db                  승인 실행기(approved-operation.mjs), pg 가드, 읽기 전용 설정
scripts/operations          운영 점검·릴리스 도구(대부분 읽기 전용, --apply 필요)
scripts/regression          Preview/로컬 회귀 스크립트(Node, 일부 Python+Playwright)
scripts/backup              노트북 백업(PowerShell+Node), scripts/ci, scripts/cloud  CI·클라우드 세션
docs/                       설계·운영 문서, docs/operations/ 릴리스별 기록
```

## 5. 주요 의사결정과 배경

| 결정 | 배경 |
| --- | --- |
| Vercel Hobby + Supabase Free 유지 | 비상업 학생 운영. 유료 전환 기준은 [operations.md](operations.md) 13장(한도 70%). 유료 전환은 사용자 승인 사항 |
| 외부 AI API 대신 함수 내 임베딩 | 비용 0, 개인정보 외부 전송 없음. 대신 함수 크기·CPU를 관리해야 함(아래 7장) |
| Supabase Auth 미사용, Auth.js + Google | 학교 계정 도메인 판정과 외부 관계자 승인을 서버에서 직접 통제. Supabase Auth 가입은 막아야 함(A-2) |
| 수기 SQL 마이그레이션, Preview → Production 순 | 데이터 보존. Prisma는 마이그레이션을 트랜잭션으로 감싸지 않음(부분 적용 가능) |
| CLI 배포, Git 연동 없음 | Push로 Production이 바뀌는 사고 방지. Actions 전환 후에도 수동 승인 유지 |
| DB 접근 가드 | 개발 PC·테스트가 Production DB에 닿지 않도록 호스트·사용자 식별자로 차단, Production 작업은 승인 참조 필요 |
| CSP Report-Only | Enforce는 위반 보고 관찰 후 별도 승인 |
| 백업을 노트북에서 클라우드로 | 운영자 장기 부재 대비. GitHub Actions + Cloudflare R2 설계 완료, 활성화 대기 |

## 6. DB와 마이그레이션 정책

- 적용 순서: 백업 → Preview 적용·검증 → (승인) Production 적용 → 앱 배포. 스키마를 먼저 읽는 코드를 먼저 배포하면 로그인 요청이 깨진다(2026-11-22 사고).
- `prisma migrate reset/dev`, `db push`를 원격 DB에 쓰지 않는다. 실패 시 [operations.md](operations.md) 4장과 부분 적용 복구 절차(생성된 DDL만 되돌린 뒤 `migrate resolve --rolled-back`).
- 롤백은 앱만 되돌린다. 역마이그레이션은 하지 않고 추가 테이블·컬럼은 남긴다.
- 원격 DB 세션에 `SET SESSION`을 쓰지 않는다(트랜잭션 풀러가 앱 연결에 상태를 남김). 읽기 확인은 `BEGIN READ ONLY … COMMIT`.
- 타임스탬프는 UTC로 저장(time zone 없는 컬럼). Supabase Table Editor는 9시간 이르게 보인다.
- 2026-11-03 이전 통계 행의 `activity_audience`는 NULL이며 읽을 때 분류한다(`legacyAudience.ts`). `'member'`로 필터하지 않는다.
- 상세: [operations/database-safety.md](operations/database-safety.md), [operations.md](operations.md) 4·5장.

## 7. 인증·보안·개인정보

- 세션: Auth.js JWT 30일 + 서버측 폐기(`User.sessions_valid_after`, 모든 기기 로그아웃, 관리자 세션 폐기).
- 보호: CSRF Origin 검사, Rate Limit(AI 검색 전역 한도 포함), 공개 읽기 제동(A-5), 미첨부 업로드 상한과 정리(A-3, 정리는 dry-run 기본), 업로드 서명 URL, 이미지 형식·메타데이터 제거, SSRF 허용 목록, 숨김 글의 댓글 차단, 비공개 Storage + 60초 서명 URL, 관리자 개인정보 열람 기록.
- DB 권한: 클라이언트 역할 권한 축소 적용(2026-11-21), Supabase Data API OFF, 앱 DB 연결은 CA 고정 TLS. Supabase "Enforce SSL"은 미적용(별도 승인).
- 감사 결과와 남은 항목: [operations/security-audit-comprehensive-2026-11-21.md](operations/security-audit-comprehensive-2026-11-21.md), [operations/security-hardening-2026-11-22.md](operations/security-hardening-2026-11-22.md), [operations/security-followups.md](operations/security-followups.md).
- 개인정보: 동의 버전, 탈퇴 보류 HMAC(`WITHDRAWN_IDENTITY_SECRET`은 교체 금지), 보유기간 자동 정리, 삭제 사진의 이미지 변환 캐시 삭제.

## 8. 환경 분리

| 구분 | 앱 | DB/Storage | 환경변수 | 로컬 접근 |
| --- | --- | --- | --- | --- |
| Production | mju-find.vercel.app | Production Supabase | Vercel production(Sensitive) | `.env.operations-production` + 승인 실행기만 |
| Preview | mju-lost-found-preview.vercel.app(고정 별칭, Vercel Authentication 보호) | Preview Supabase(Free, 7일 비활성 시 일시정지) | Vercel preview | `.env.development.local`/`.env.preview.local` |
| 단위 테스트 | - | DB 연결 금지(mock) | 상속 DB 변수 제거 | - |

Preview Google 로그인은 고정 별칭에서만 된다(고유 배포 URL은 `redirect_uri_mismatch`). 보호된 Preview는 `vercel curl`로 확인한다.

## 9. 배포와 롤백

현행 절차는 [operations/deployment.md](operations/deployment.md), [operations/deploy-gates-2026-11-22.md](operations/deploy-gates-2026-11-22.md).

- Preview: `node scripts/deployments/deploy.mjs preview --csp-mode=report-only [--alias]`
- Production(승인된 릴리스만): `node scripts/deployments/deploy.mjs production --csp-mode=report-only --approval-reference <REF>` — Prisma 재생성, 클라이언트 일치, Production 스키마 호환(읽기 전용) 게이트, CSP·도메인 확인. 이후 `post-deploy-watch.mjs --watch 8 5`.
- 롤백: `node scripts/deployments/rollback.mjs <dpl_…> --confirm-production [--dry-run]`. 금지 대상: `dpl_HbJbyTZF…`(오래된 Prisma 클라이언트), `dpl_JBZN…`. `vercel rollback` 뒤의 새 Production 배포는 자동 승격되지 않아 `vercel promote`가 필요하다.
- Function Storage 10GB: 배포당 약 0.31GB. 초과하면 Vercel이 오래된 배포(롤백 대상 포함)를 정리한다. 배포 수를 20개 미만으로 유지.

## 10. 장애 사례와 교훈

| 일자 | 사례 | 해결·교훈 |
| --- | --- | --- |
| 2026-10-14 | 마이그레이션이 마지막 문장에서 실패, 앞 문장은 커밋됨 | 부분 적용 복구 절차, 새 마이그레이션은 명시적 BEGIN/COMMIT 검토 |
| 2026-10-17 | Preview 풀러 연결에 `SET SESSION` 읽기 전용이 남음 | `BEGIN READ ONLY`만 사용, `scripts/dbReadOnly.test.ts`로 고정 |
| 2026-10-20 | Function Storage 10GB 초과로 배포가 5개로 자동 정리(롤백 대상 소실) | 배포 수 관리, C-1/C-2로 배포 크기 539→309MB |
| 2026-11-08 | 이미지 변환 5,018/5,000 초과 | 너비 4종, 캐시 31일, Preview 최적화 끔 |
| 2026-11-15 | 주간 백업 실패(.env 경로, Smart App Control, 실행기 Windows 경로 버그) | 매일 백업 재구축, 서명된 EDB 도구, WSL 복원 검증 |
| 2026-11-19 | `deploy.mjs production --dry-run`이 실제 배포를 수행하던 의미 | `--dry-run`은 계획만, 기록 생략은 `--record-dry-run` |
| 2026-11-22 | 다른 브랜치에서 생성된 Prisma 클라이언트가 업로드되어 로그인 요청 500 | 롤백, 배포 전 `prisma generate`·클라이언트·DB 호환 게이트, 롤백 금지 목록 |
| 2026-12-01 | 고정 날짜 픽스처가 실제 날짜를 지나 단위 테스트 1건 실패 | 테스트 시계 고정(aec52f8). 날짜 픽스처는 테스트 시계와 함께 쓴다 |
| 2026-12-03 | Vercel Fluid Active CPU 75% 경고 | 조사 중 — [handover](operations/handover.md) "운영 이슈" |
| 2026-12-07 | Supabase Preview 프로젝트 일시정지 | 대시보드 Restore 필요 — 같은 절 |

## 11. 서버 사용량 최적화 이력

- 2026-10-15 비로그인 목록 1회 조회의 서버 요청 65→25(메뉴 prefetch 정리), 상세 29→17.
- 2026-11-08 이미지 변환 축소(위 표). 확인은 로컬 `next build && next start`로.
- 2026-11-16 D-1 자원 한도, D-2 임베딩 작업 큐(구버전 CPU 작업 차단), D-3 private Realtime + 폴링(2026-11-19 완료).
- 2026-11-20~21 C-1/C-2 함수 크기 축소(모델이 필요한 함수만 모델 포함, `bundleTracing.test.ts`로 고정).
- 2026-11-22 A-4 AI 검색 전역 한도, A-5 공개 읽기 제동.
- 남은 후보: 홈의 카테고리 `/search` 링크 prefetch 끄기, 모델 콜드 스타트 비용 측정(CPU 75% 경고 조사와 함께).

## 12. 테스트와 검증

- 공통 품질 게이트: `bash scripts/ci/verify.sh` (npm ci → prisma generate → QR 등록부 → `next typegen` → tsc → ESLint(소스 범위) → Vitest → build). 2026-12-07 Linux(WSL Ubuntu 26.04, Node 24) 새 클론에서 통과 확인. Windows에서는 Vitest를 PowerShell에서 실행한다(Git Bash에서 멈춤).
- 단위 테스트 약 3,230개(289 파일). 기존 테스트를 지우거나 기대값을 바꿔 통과시키지 않는다.
- Preview 회귀: `scripts/regression/*` (보안 헤더, CSRF, 숨김 글 댓글, Realtime, 하드닝 등). 로그인 E2E는 Preview 합성 계정과 로컬 서버 테스트 세션을 쓰고, 실제 Google 왕복·iOS Safari는 사용자 확인 항목이다.
- 테스트 데이터: Preview 전용, 생성 시 ID 기록, 끝나면 ID로 한정해 정리. 실사용자 계정·동의 기록은 건드리지 않는다(테스트 사용자 1, 2만).

## 13. 관리자 운영

- 첫 관리자 이후의 관리자 추가는 앱의 제안·승인으로만 한다(DB 직접 수정 금지). 권한 키는 [ADMIN_PERMISSIONS.md](ADMIN_PERMISSIONS.md).
- 운영 점검 주기, 장애 체크리스트, 인수인계 체크리스트: [operations.md](operations.md) 12~15장.
- QR·UTM·포스터 운영: [operations/README.md](operations/README.md).

## 14. 미완료 작업과 방향

[ROADMAP.md](ROADMAP.md)에 우선순위와 함께 정리했다. 환경 이전이 끝나기 전에는 신규 기능(UI/UX, 캠퍼스 개인화, 지연 로그인 배포, 에브리타임 연계, 게시글 공유, 검색어·행동 분석, 관리자 분석 센터 개편)을 시작하지 않는다.
