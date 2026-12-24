# 로드맵과 백로그

2026-12-07 작성. 순서는 우선순위다. 각 항목을 시작할 때 이 문서와 [운영 인수인계](operations/handover.md)의 상태를 갱신한다. Production·운영 DB·시크릿·유료 전환이 걸린 항목은 착수 전 사용자 승인이 필요하다(AGENTS.md).

**2026-12-23 출시 완료**: `vercel` `f0719fc`(Production 계보 `68f9c61`, PR #162)가 Production에 반영됐다(`dpl_5ws8Wi3E…`, 마이그레이션 3건 적용). 단계 3·4·5·UI 묶음 중 `f0719fc`까지 병합된 항목은 이제 Production이다. 아래 표의 "Production 미반영/금지" 표기는 이 시점 이전 기준이다. 기록 [handover](operations/handover.md) 0장.

## 단계 0 — 개발 환경 이전 (2026-12-10 인프라 구축 종료, 0-7만 다음 승인된 릴리스에서)

| # | 항목 | 상태 | 비고 |
| --- | --- | --- | --- |
| 0-1 | 현재 상태 조사, 미푸시 브랜치 보존, 최신 백업·롤백 대상 확인 | 완료 2026-12-07 | handover 1~5장 |
| 0-2 | 맥락 문서(PROJECT_CONTEXT, ROADMAP, CLOUD_DEVELOPMENT, CI_CD), CLAUDE.md/AGENTS.md 정비 | 완료 2026-12-07 | |
| 0-3 | Linux 품질 게이트(`scripts/ci/verify.sh`), CI 워크플로 | 완료 2026-12-07 | GitHub Actions에서 통과(PR #1, 얕은 클론 문제 수정) |
| 0-4 | `vercel` 기본 브랜치 fast-forward, 이전 PR 병합, 브랜치 보호 | 완료 2026-12-08 | PR #1 병합 `65bef53`, push CI 성공, Ruleset 2개, CODEOWNERS |
| 0-5 | Claude Code Web 첫 세션 검증 | 완료 2026-12-08(빌드 제외) | Built-in 환경에서 빌드 외 전 단계 통과. 세션 내 빌드는 전용 환경(Hugging Face 허용) 지정 시 가능, 선택 사항. CLOUD_DEVELOPMENT.md 2-1 |
| 0-8 | AI 자원·토큰 효율·전달 정책, 작업 기록 체계, 읽기 전용 상태 도구(YachtLab 이식) | 완료 2026-12-08 (PR #5 병합) | AGENTS.md "AI 자원·전달 정책", `docs/tasks/`, `scripts/ci/*`·`scripts/context/*` |
| 0-6 | GitHub Environments(preview/production)·시크릿 등록, Preview 배포 워크플로 1회 검증 | **완료 2026-12-10**: Preview 시크릿(프로젝트 한정 토큰), 첫 CI Preview run 48556456427 성공(PR #19). Production 시크릿은 별도 승인 | CI_CD.md 4-1 |
| 0-7 | Production 배포 워크플로 검증(다음 승인된 릴리스에서 CLI와 병행) | 이후 | 기존 CLI는 비상 수단으로 유지 |
| 0-10 | 권한 확인 창 최소화(허용 목록 권한 가드, 실제 CLI 판정 하네스) | **완료 2026-12-10**: PR #13 병합 `23f3c2e`·Setup script 반영·`--installed` 통과(Auto 모드 미검증). 후속은 Vercel 토큰 발급 오류, 자동 병합·Preview 자동 배포 실환경 검증 | [PERMISSIONS.md](operations/PERMISSIONS.md) |
| 0-9 | 자동 병합·Preview 자동 배포(merge-guard 필수 상태, auto-merge 도구, Dependabot 정리, 자동 Preview, 초기 설정 스크립트) | PR #10 병합·GitHub 설정 적용(2026-12-08), low PR auto-merge 실환경 확인(PR #18, CI 진행 중 켜기), 첫 CI Preview(2026-12-10). **완료 2026-12-10**: PR #20 병합·`preview` 승인 제거·`MJU_AUTO_PREVIEW=on`(소유자), PR #21(앱 주석, low)로 PR→CI→자동 병합→자동 Preview(run 48624718390, `61c69db`)→커밋 확인까지 무개입 성공. 인프라 구축 종료, 제품 기능 개발 재개 | [AUTO-MERGE.md](operations/AUTO-MERGE.md). 고위험·정책 PR은 계속 소유자 병합 |
| 0-12 | 통합 권한 하네스(PowerShell 판정, 안전한 자동 재작성, 명령 실행 하네스 `mju-run`, 소유자 Windows PC 관리 설정·설치기, 한국어 승인 카드, 확인 창 전후 계수) | 완료: PR #40 병합(2026-12-12), Setup script·Windows 설치는 0-13 분리판으로 완료(2026-12-13) | [PERMISSIONS.md](operations/PERMISSIONS.md) 8장, 작업 기록 `PERMISSIONS-HARNESS` |
| 0-13 | 권한 인프라 Bootstrap·Self-update(병합 커밋 기준 설치·갱신, SHA256 자동 검증, 버전 불일치 감지, 백업·자체 테스트·자동 복구, 프로젝트별 정책 분리) | 완료(2026-12-13): PR #42 병합 `5cd66e1`, 클라우드 Setup script 갱신, 소유자 PC 설치(`-Status` 0). 2026-12-15 PC 재시작·Auto 모드 뒤 실측 10건과 새 클라우드 `guard=d6818cb84f6d`·하네스 280/280 확인, 권한 인프라 작업 종료 | [PERMISSIONS.md](operations/PERMISSIONS.md) 8-9장, 작업 기록 `BOOTSTRAP-HARNESS` |
| 0-14 | 자동 병합 범위 확대(검증 통과한 high 앱·감사 통과 워크플로 자동 병합, 병합 실행기, 최신 `vercel` merge-test, 선행 PR·쌓인 PR·충돌 알림·CI 재실행, 정체 복구, `pull_request_target` startup_failure 해결) | 구현·PR(2026-12-16, 작업 기록 `AUTOMERGE-EXPAND`). 소유자: PR 병합 + `automerge-setup.mjs --apply` 1회 | [AUTO-MERGE.md](operations/AUTO-MERGE.md) 9장 |
| 0-15 | 반복 권한 승인 근본 해결(불일치 중 읽기·검색 허용, CI·Preview·자동 병합 실행 자율, 복합 명령 부분별 판정, 새 마이그레이션 작성, 감사 기록, 불일치 자동 진단 `mju-run doctor`, 같은 원인 반복 집계 `mju-run audit`, auto 분류기 판단 기준) | 구현·PR #96(2026-12-16, 작업 기록 `PERMISSIONS-AUTONOMY`, YachtLab 비교 10-7 반영: 와일드카드 정리 실제 대상 판정·`mju-run ci-rerun`·세션 시작 정책 진단). 남은 것: high 독립 재검증, 소유자 병합, PC 재설치(#84는 병합·설치 완료)·클라우드 Setup script 갱신, 실제 환경 실측. 후속: 정체 원인 알림(`scripts/ci`) | [PERMISSIONS.md](operations/PERMISSIONS.md) 10장 |
| 0-16 | PC 없이 도는 클라우드 단독 개발·운영(PC 의존 목록·대체 경로, 정체 감지 `ops-brief.mjs`, Setup script 갱신을 승인 창 1회로, 하트비트 예약 작업, Preview 화면 확인의 Actions 이전) | 진행 중(2026-12-16) | [CLOUD-ONLY.md](operations/CLOUD-ONLY.md), 작업 기록 [CLOUD-ONLY](tasks/CLOUD-ONLY.json). 개발→검증→병합→Preview는 클라우드 실측 완료(#101~#104). 남은 PC 의존: Production 배포(정책), 노트북 백업(클라우드 백업 결정 전) |
| 0-17 | 기술 의사결정 위임(통합 운영 모델이 기술 판단·병합 결정, 운영 결정·독립 검증·보안 검토 기록, 이견 보류·tie-break, 예약 등급만 소유자, 보안 경계 회귀 시험, 위임 병합 실행 기록·결정 원장) | 구현·PR(2026-12-17, #113·#115·#116 포함, 소유자 병합 1회). 첫 실전: #111·#119. 결정 D 근본 보강 통합(세션 오프라인 격리·중개자, App 출처 merge-guard·우회 제거, 환경 승인 병합, 무결성 감시) → 소유자 1회 설정 `hardening-setup.mjs apply` | [DECISION-AUTHORITY.md](operations/DECISION-AUTHORITY.md), [HARDENING.md](operations/HARDENING.md), 작업 기록 [DECISION-AUTHORITY](tasks/DECISION-AUTHORITY.json) |
| 0-18 | 모델 독립 운용(역할별 요구 역량, 단일 모델 레지스트리, 선택·대체·시험 적용 규칙, 모델별 결과 측정) | 구현·PR(2026-12-21, 소유자 병합). 새 모델 2종은 시험 적용 중 | [AI-RESOURCE-POLICY.md](operations/AI-RESOURCE-POLICY.md) 1·7~9장, 작업 기록 [MODEL-POLICY](tasks/MODEL-POLICY.json) |
| 0-20 | PC 없는 Production 운영(릴리스 PR 자동 생성, 승인 기반 백업·복원 검증·마이그레이션·배포, 자동 점검·복귀, 휴대폰 롤백, 매일 백업·상태 점검) | 구현·Draft PR(2026-12-22, 휴면, 소유자 병합). 소유자 결정 뒤 소유자 설정으로 활성화. [PRODUCTION-OPS](operations/PRODUCTION-OPS.md) | 개인정보처리방침 개정(백업 보관소)이 활성화 선행 조건 |
| 0-19 | 출시 중 불필요한 승인 요청 정리(PowerShell 읽기 전용 조회·검색 문자열·DB 클라이언트 버전·dry-run·홈 폴더 경로를 동작·인자 기준 판정, Bash와 같은 정책, 검증된 읽기 전용 status `mju-run prod-status`) | 구현·Draft PR(2026-12-23, L4 소유자 병합, 출시 뒤). 남은 것: 실제 출시 사례 추가, 심층 독립 검증, #153·#159 뒤 병합, Setup script·PC 설치 갱신 | [PERMISSIONS.md](operations/PERMISSIONS.md) 13장, 작업 기록 `PERMISSIONS-RELEASE-FP` |
| 0-11 | Preview·Production 분리(Preview 전용 Vercel 프로젝트·토큰, `production` 운영 계보, Preview 자율 병합·마이그레이션·고정 주소, 로컬 임시 DB) | **적용 완료(2026-12-13)**: PR #37~#41 병합, 격리 켜짐, 새 토큰·옛 토큰 폐기, 고정 주소 이전. 남은 것 PR #43(소유자 병합)·선택 후속([handover](operations/handover.md) 6장) | [PREVIEW-ISOLATION.md](operations/PREVIEW-ISOLATION.md) |

## 단계 1 — 운영 안정성 (환경 이전과 병행 가능, 각 승인 필요)

1. Vercel Active CPU 원인 확인과 무료 범위 절감(홈 prefetch, 모델 콜드 스타트 측정). 2026-12-10: 홈 카테고리 칩 10개의 `/search` prefetch 끔(Preview 자동 배포, Production은 다음 승인 릴리스에 포함). 2026-12-11(S3-CPU): 전역 내비게이션·목록·페이지네이션·검색 빠른 링크 등 공통 `<Link>`와 `LinkButton`도 prefetch 끔(가드 테스트 `linkPrefetch.test.ts`). 모델 로딩은 이미 프로세스당 1회 promise 캐시라 코드 변경 없음, 콜드 스타트 실측은 남음. robots·cron 점검 결과 추가 변경 불필요.
2. Supabase Preview 재정지 방지(주간 keep-alive 또는 개발 재개 시 Restore). Restore는 2026-12-07 완료.
3. 클라우드 백업 활성화(비공개 저장소 `oyueo-mm/mju-find-backup` Push 완료·Actions 꺼 둠, R2, 비용 경보 → Preview 실행 → Production 실행 → 복원 훈련, 14회 연속 성공 후 노트북 백업 보조 전환).
4. 보안 설정: Supabase Auth 가입 차단(A-2), 계정 MFA 점검, 쓰기 권한 협업자 3명 정리 여부(보류), 두 번째 승인자 계정 또는 Preview 전용 Vercel 프로젝트(개발 브랜치 Preview 허용 조건), Enforce SSL, CSP Enforce 판단, A-3 정리 삭제 모드 전환.
5. 로그인 상태 자동 스모크(전용 Production 스모크 계정) 설계 승인 여부.

## 단계 2 — 보류된 릴리스

- **지연 인증 + 등록 퍼널**(`feat/deferred-post-auth`): Preview 검증 완료. 운영 도구 변경과 섞인 배포 범위 정리, 실제 Google+사진 단일 흐름, iOS Safari 확인 후 승인 배포. 결과 불명 POST 멱등성은 별도 설계.
- 웹 푸시(Production VAPID 설정, [CHAT_PUSH.md](CHAT_PUSH.md) 체크리스트).
- 관리자 이름·소속 열람(`hold/admin-identity-views`): 정책·동의 재검토 필요.

## 단계 3 — 신규 기능 (환경 이전 완료 후)

2026-12-11 사용자 확정: 아래 7개를 모두 진행한다(다음 기능 선택을 묻지 않음, high 변경·Production은 기존 승인 정책, 개인정보 최소 수집, 인프라 개편 보류). 각 항목은 개인정보 영향(수집 항목·보관 기간·동의)을 먼저 검토한다. 각 스레드는 자기 행만 갱신한다. 지연 로그인 확대는 지연 인증 릴리스(단계 2) 뒤로 둔다.

| ID | 항목 | 순서 | 상태 | 기존 구현(중복 금지) |
| --- | --- | --- | --- | --- |
| S3-UI | UI/UX·강조색 개선 | 1차 | 병합(PR #31, 강조색 AA·고대비 7:1 보정. 레이아웃은 기존 디자인 유지) | `globals.css` `--primary`, `src/lib/theme`, `docs/design/ui-pilot` |
| S3-CAMPUS | 학과별 기본 캠퍼스 추천 | 1차 | 병합(PR #30, 등록 화면 기본값·기기 로컬 선택. 검색 기본 캠퍼스는 결과를 숨길 수 있어 제외) | 게시글 `campus`(2개), 연속 등록 기본값 `nextPostDefaults.ts`. 학과는 `UserIdentityInfo`(신고 목적 동의). 2026-12-23 소유자 지시로 학과 선택란을 없애고 본인의 마지막 글 캠퍼스를 기본값으로 함([작업 기록](tasks/CAMPUS-AUTO-DEFAULT.json)). 소속 기준 자동 설정은 처리방침·동의 변경이 필요한 소유자 선택지 |
| S3-SHARE | 에브리타임 연계·게시글 공유 | 1차 | 병합(PR #26, Preview 대기) | 상세 상단 공유 아이콘 하나 → 팝오버(PC)·하단 시트(모바일)에서 기기 공유·링크 복사·에브리타임용 공유 선택, 복사 결과는 토스트(`components/post/ShareMenu.tsx`, `lib/share/postShare.ts`; 후속 E-1 본문 템플릿 복사는 이 메뉴에 항목 추가), 게시글 OG(공개 글의 제목·종류·캠퍼스만). 후속: OG 조회를 본문 조회와 cache로 합치고 A-5 요청 제한 뒤로(단계 3 통합 점검 PR) |
| S3-DATA | 검색어 수집·미충족 수요, 행동 경로 데이터 | 1차 | 화면 이동 집계·단계 간 이탈 조회 함수 병합(PR #29, `pathAnalysis.ts`). 검색어는 허용 어휘 낱말만 집계(`searchDemandReport.ts`, PR #34 병합, 처리방침 시행일은 Production 반영일로) | 유입·첫 화면·세션 이탈 분포(`inflow`·`landing`·`flow`), 등록 퍼널. 검색어·화면 전이 집계 없음 |
| S3-CPU | Vercel CPU 사용량 최적화 | 1차 | 병합(PR #23·#27 prefetch 끔, 게시글 OG·본문 조회 1회로). 남은 것: 모델 콜드 스타트 실측(Production 지표) | 홈 카테고리 prefetch 끔(PR #23). 단계 1-1과 같은 항목 |
| S3-ADMIN | 관리자 분석 센터 개편 | 2차(S3-DATA 데이터 계층 뒤) | 화면 이동·등록 전환 최대 이탈(PR #33 병합), 검색 낱말·미충족 수요 섹션(PR #35, 2026-12-13 병합 `11c3434`, Preview 반영). 320px 통계 표 글자 단위 줄바꿈 수정(PR #44) | `admin/stats/page.tsx`, `components/admin` 통계 뷰, 내보내기 |

출시 전 검증(2026-12-13): 재사용 E2E 하네스 `scripts/e2e/release-check.mjs`(Chromium, `--browser webkit`으로 Safari 기기 에뮬레이션)와 절차 [release-verification.md](operations/release-verification.md). 로컬 에뮬레이션 7개 검사 통과(두 엔진), 실제 Preview(Chrome) 확인 완료. 남은 것: 실제 iPhone 실기기(미확인), Preview 관리자 계정 통계 확인, Production 승인.

## 단계 4 — 다음 서비스 개선 후보 (조사 2026-12-15, 소유자 선택 대기)

9개 관점(매칭, 반환율, 검색 성공, 유입·재방문, 담당자 등록, 에브리타임, SEO·GEO, 비용, 모바일)의 후보 40여 개와 권장 1차 묶음: [SERVICE_IMPROVEMENT_CANDIDATES.md](SERVICE_IMPROVEMENT_CANDIDATES.md). 구현은 소유자가 고른 항목만, 단계 3 출시 PR과 분리한다.

소유자 추가 요구(2026-12-16 KST):

| ID | 항목 | 상태 |
|---|---|---|
| S4-ET-ORIGINAL | 게시글 본문의 에브리타임 원본 글 URL을 '채팅하기' 옆 '에브리타임 원본 글' 테두리 버튼으로 표시(렌더 시에만 처리, DB 원문 불변, https·정확한 호스트 everytime.kr/www.everytime.kr·`/<게시판>/v/<글번호>` 경로만 허용, 본문에서는 URL 제거) | 구현·테스트 완료, PR 검토 중(Preview 반영 후 갱신). 파일: `src/lib/posts/everytimeLink.ts`, `EverytimeOriginalLink.tsx`, 상세 화면 `post/[id]/page.tsx` |
| S4-ADMIN-DASH | 관리자 운영 통계 대시보드 전면 개편(8개 영역·2단계 목차·상태 구분)과 Preview 로그인 성공 0건 원인 조사 | 완료: PR #55·#59·#60 병합, Preview 반영·실데이터 확인, 권한별 화면·내보내기 일치 검사 통과(Production 미반영). 후속: 로컬 검증 스크립트의 임시 DB 표식 확인·합성 캡처 표시·검증 기록. 구조·정의·확장 지점·검증 기록: [admin-dashboard.md](operations/admin-dashboard.md), 공유 메뉴 검증 기록: [share-menu.md](operations/share-menu.md), 작업 기록 [S4-ADMIN-DASH](tasks/S4-ADMIN-DASH.json). R-1·S-2·C-1은 해당 영역에 붙인다 |
| S4-BUNDLE1 | 권장 1차 묶음(측정 → 전환 → 공급·노출) | 병합: #61(R-1·S-2·C-1), #64(R-2 반환 경로), #67·#69(S-1), #68(R-3 상태 확인 알림), #70(M-2 알림 이형), #72(E-1 에브리타임 글 복사), #76(작업 기록), #77(R-2 끝난 주 단위), #71(G-1 구조화 데이터·G-2 `/guide`), #75(O-2 사진 가리기, 불투명 검정 채우기), #78(O-1 담당자 빠른 등록 A안: 보관 상태 이어받기·사진 우선·이전 글 초안 차단, AI 추론 없음). 2026-12-16 전부 `vercel` 병합 완료(Production 미반영). 남음: Preview 측정 확인, C-1 기록(출시 뒤 7일), O-1 이미지 추천(이용 데이터 확보 뒤 검토). 작업 기록 [S4-BUNDLE1](tasks/S4-BUNDLE1.json) |
| S4-BUNDLE2-A | 2차 묶음 A(검색·전환) | 병합(2026-12-16): #86(S-5 0건일 때 분류·캠퍼스·기간 조건 빼고 다시 보기), #92(S-3 허용 어휘 물건·브랜드 대표 낱말 자동 완성, 브라우저에서만 맞추고 입력 미저장), #89(X-4 모바일 상세 하단 고정 채팅 버튼, 주 행동이 화면 밖일 때만 표시), #90(U-2 첫 키워드 알림 직후 설치 안내 브라우저당 1회). 새 수집·DB 변경 없음. 계획서의 "내 물건이에요"는 별도 행동이 없어 만들지 않음. 미실측: X-4 공유 시트·원본 글 버튼 겹침, iOS Safari 하단 간격(Preview 확인), S-5 완화 버튼 클릭 지표는 추가하지 않음(필요하면 고정 이름 이벤트로 후속). 다음: 묶음 C |
| S4-BUNDLE2-B | 2차 묶음 B(검색엔진 노출·GEO·서버 비용) | PR 검토 중: G-4 `/llms.txt`(Production만, Preview 404), G-3 게시글 색인 기준(진행 중·30일 이내·사진 없는 글만 허용, sitemap에 글 없음 유지), C-3 공개 페이지 요청의 접속 종류 합계(관리자 서버 상태 영역). 결정 기록 [seo-cost-bundle2.md](operations/seo-cost-bundle2.md). #87·#91 병합. C-2 공개 게시판 목록 20초 메모리 캐시(검색어·기간 없는 목록만) PR 검토 중, 효과 측정은 C-1 기준선 뒤 |
| S4-P2 | 묶음 C 뒤 남은 P2 후보(S-4 → U-4 → E-2 → X-3 → X-1)와 새 수집 없는 P3(E-3·C-5·X-5) | 병합: #101(S-4 보관 탭 "최근 7일 찾았지만 결과가 없던 물건" 상위 5개, 보관 장소 입력란 개인정보 안내), #102(U-4 가입 후 30일 재방문, 회원 단위 가명 표식), #103(E-2 `/admin/utm` 주간 습득물 요약 글·고정 UTM `everytime/weekly/weekly_found`), #104(X-3 `release-check` `mobile-perf`, 모바일 LCP≤2500ms·INP≤200ms, 기준 초과 0/6, [release-verification.md](operations/release-verification.md) 1-1장), #106(후속 정리: S-4 상위 50 절단·#103 비차단 의견), #107(E-3 에브리타임 유입 첫 화면 안내), #108(C-5 관리자 운영 탭 저장 용량 추이·70% 도달 예상), #109(X-5 `release-check` `a11y` axe WCAG 2.2 AA, 푸터 링크 24px·프로필 메뉴 이름·강조 바탕 대비), #105(X-1 휴대폰·태블릿 습득물 등록은 사진 먼저, 서버 UA 판정), #112(고대비 모드 기본 강조색 7:1), #118(a11y 대상 93개 화면으로 확대, 관리자 표 키보드 스크롤·대비·히트맵 24px, 위반 0), #110(정지 판단 시각 인자), #114(운영 문서 `.env` 예시 → 승인 실행기). 검토 중: #119(의존성 보안 업데이트, 소유자 병합), #120(X-2 실기기 회귀 목록·O-3 담당자 온보딩 문서). 남은 P3 M-5·R-5·U-5는 처리방침 개정·새 수집 동반이라 소유자 판단 대기, O-5·M-4는 AI 추론 보류. 새 수집·마이그레이션·AI 추론 없음. 작업 기록 [S4-P2](tasks/S4-P2.json) |
| S4-BUNDLE2C | 2차 묶음 C(매칭 정확도·기관 담당자 운영) | #95 병합(M-1 오프라인 평가 249건, M-6 다른 캠퍼스 −0.1·7일 내 습득 +0.03, Top-1 0.813→0.830·MRR 0.877→0.888·나빠진 쌍 0, [offline-m1-m6.md](ai-eval-seed/offline-m1-m6.md)). 병합: #97(M-3 키워드 알림 기간, 추가형 `active_until`, **Production 마이그레이션 소유자 승인 필요**), #98(R-4 장기 보관 목록 기본 14일·경찰 제출 안내, [long-term-custody.md](operations/long-term-custody.md)), #99(O-4 62×40mm 보관 라벨, 개인정보 없는 필드·Production QR), #100(캐시 식별자에 min=0.35). 실사용 의존: R-4 기본 일수·경찰 제출 뒤 처리, O-4 라벨 크기(실물 봉투·프린터), 모두 담당자 지정(O-3) 뒤. 새 AI 추론 없음 |
| S6-GROWTH | 제품 성장 1차(공유·입소문, 소유자 2026-12-21 요청) | 구현·검증 중. 공유 링크(`utm_source=share`)로 처음 들어온 사람에게 검색·키워드 알림 안내와 반환 실적(`arrival.share.*`, `components/share/ShareArrivalNotice.tsx`), 유입 통계에 "이용자 공유 링크 (입소문)" 구분(`metrics/visits.ts`), `/thanks`에 "주인을 찾은 물건" 집계(N-4 앞당김: 10건 미만 숨김·내림 표시, `thanks/publicStats.ts`), 게시글 링크 미리보기에 twitter 카드. 새 수집·DB 변경 없음. 공유 버튼 모양·에브리타임 항목은 UI/UX 스레드 담당. 남은 후보: 공유 클릭 수 지표(UI 변경 병합 뒤), 동의 후기의 홈 노출 |
| LOWRISK-1 | 저위험 후속(2026-12-21) | 구현·검증 중(PR #155, [작업 기록](tasks/LOWRISK-FOLLOWUPS.json)): 로그인 화면에 약관·처리방침 링크, 만족도 '그 밖의 분류' 표식이 실제 분류 이름과 겹치던 문제 수정. 2026-12-15·17 후보 목록에는 승인 없이 새로 만들 항목이 남지 않음(남은 것은 새 수집·AI 추론·소유자 설정·실사용 데이터 조건) |
| S5-FEATURES | 단계 5 승인 항목([작업 기록](tasks/S5-FEATURES.json)) | PR 전부 병합: #123(N-2 분실물 상세 질문), #125(N-3 건물 기준 장소·건물 통계), #126(N-1 소유 확인 질문 + 추가형 마이그레이션), #127(M-5 추천 피드백·R-5 반환 확인·N-7 만족도(별도 동의, 반환 기록 연동 가명 집계)·U-5 감사 후기 모음 + 처리방침 통합 개정, 76f2049 검증 pass), #128 N-5 학기 시기 관리자 점검표(병합). N-6은 기기 공유창으로 충분(카카오 SDK는 소유자 키 발급 뒤), N-4는 출시 뒤. Production 금지. 2026-12-23 N-1은 Production 반영 전에 제거(작성 설명란 안내 한 줄로 대체, 표는 유지) |
| UI-BUNDLE | 서비스 화면 UI/UX 개선 묶음(2026-12-21) | 모바일 줄바꿈(한국어 어절 단위, 전역), 홈 등록 건수 영역 삭제, 작성일·조회수를 제목 아래로, 공유 버튼 강조(채움 버튼), 에브리타임용 공유 제거(원본 글 링크는 유지), 추천 영역 간소화(설명·안내 제거, 3건), 채팅방 바깥 여백 제거(좁은 화면), Footer는 홈에서만, 관리자 센터 묶음 개편(지금 처리할 일 우선), 학기 점검표에 방학 기간·통계 링크 추가. **감사 후기·만족도 미표시 원인**: 글 화면에서 완료로 바꾸면 반환 기록(PostReturn)이 없어 채팅방에 반환 완료 카드가 안 나옴 → 작성자가 이미 완료된 글의 채팅방에서 '찾음 완료'로 반환 기록만 남길 수 있게 함(상태 불변, 마이그레이션 없음) |

## 백로그 (작은 개선·기술 부채)

- Windows 체크아웃 줄바꿈과 마이그레이션 체크섬(2026-12-23 출시에서 발견): `core.autocrlf=true` PC에서는 `migration.sql`이 CRLF로 풀려 `release-*.mjs`의 체크섬 대조가 멈춘다. Production 기록은 LF 84·CRLF 3(과거 PC 적용분). 대책 후보: `.gitattributes`에 `prisma/migrations/** -text`(또는 `eol=lf`)와 대조 시 두 형태 허용. 운영 정책·게이트 성격이라 독립 검증 뒤 병합. 임시 진단 `scripts/operations/migration-checksum-diag.mjs`.

- 다국어 남은 한국어(2026-12-23): 화면 문구, 서버 오류 메시지, 알림 화면의 제목·내용은 번역 완료(`src/lib/i18n/serverText*.ts`, 새 서버 오류 문장은 표에 6개 언어 추가 — `serverText.test.ts`가 확인). 남은 것: 푸시 문구(받는 사람 언어 저장 = DB 변경 필요), 채팅의 삭제·숨김 메시지 대체 문구, 담당자 물품 처리 오류. 법적 문서·동의 화면·운영자 화면은 의도적으로 한국어.

- 운영 이상 감지 전환(2026-12-23, [OPS-WATCH.md](operations/OPS-WATCH.md)): PR #161 병합, `MJU_OPS_WATCH=on`, 첫 예약 실행 확인(이슈 #181). 후속: #156 병합 뒤 production-watch에 같은 재확인·쿨다운 적용, 소유자 결정(6장).

- 스크립트의 Windows 전용 경로: `scripts/optimizeStorageImages.mjs`의 절대 경로, DPAPI 기반 키 등록 도구(`register-preview-realtime-key.mjs`, `realtime-manual-key.ps1` 등), `scripts/backup/*.ps1`. 클라우드 백업 활성화 후 노트북 백업 도구는 보조로 유지([CLOUD_DEVELOPMENT.md](CLOUD_DEVELOPMENT.md) 5장).
- Dependabot PR #2~#4(checkout 7, cache 6, setup-node 7)는 병합 없이 닫혔다(2026-12-16 확인). 워크플로의 액션은 커밋 SHA로 고정돼 있으며, 버전을 올리려면 워크플로 변경(high, 독립 검증 후 소유자 병합)으로 따로 진행한다.
- ~~의존성 보안 경고~~: `npm audit --omit=dev` 9건 중 6건을 prisma 7.10.1·전이 의존성 갱신으로 해소(PR #119, 소유자 병합 대상). 남은 `effect`(high 3건)는 `@prisma/config`가 고정한 CLI 전용 의존성이라 상류 수정 대기.
- 토큰 사용량 기준선: transcript를 얻을 수 있는 환경(로컬 CLI 등)에서 `token-usage.mjs`로 측정. 프로젝트 스레드는 transcript가 없어 미측정.
- ~~`isCurrentlySuspended()`가 실제 시계를 읽는 구조~~: 시각 인자(`now`, 기본 현재 시각) 추가, 보유기간 정리(`runRetention(now)`)가 같은 시각으로 판단(2026-12-16).
- 쓰지 않는 `imageEmbeddingDino` 컬럼·인덱스 제거(마이그레이션, 승인 필요).
- 오래된 로컬 worktree·브랜치 정리(`hotfix/callback-url-backslash` 등).
- ~~운영 문서에 남은 오래된 환경 가정(`.env` 기반 명령 예시) 정리~~: `docs/operations.md`의 Production `--env-file=.env` 예시를 승인 실행기 경로로 고침(2026-12-16). 남은 일: `.ts` 운영 도구(`grantFirstAdmin`·`ensureChatImagesBucket`·`reportChatImageOrphans`)의 Production 실행 경로는 승인 실행기 대상이 아니라 별도 설계 필요(필요해질 때).
