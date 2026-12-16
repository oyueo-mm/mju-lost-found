# 출시 전 검증 절차 (E2E 하네스 + 실제 Preview + 실기기)

2026-12-13 단계 3 출시 전 검증에서 만들었다. 다음 출시에도 같은 순서로 쓴다. 각 결과는 **어디서 확인했는지**(로컬 에뮬레이션 / 실제 Preview 브라우저 / 실기기)를 구분해서 적는다.

## 1. 로컬 자동 검증 (클라우드 세션에서 무개입)

```bash
npm run build
node scripts/e2e/release-check.mjs            # 전체
node scripts/e2e/release-check.mjs --only search-text-private,admin-stats-sections
```

- 하는 일: 프로덕션 빌드(`next start`)를 로컬 임시 DB(PGlite+pgvector, `scripts/db/local-test-db.mjs`, 실행마다 초기화)에 붙이고 Playwright Chromium으로 확인한다. 스크립트가 스스로 `local-test-db.mjs run --reset` 안에서 다시 실행된다.
- 뷰포트·모드: `desktop-1440`, `mobile-390`, `mobile-320`, `dark-390`, `dark-1440` (전부 **에뮬레이션**, 실기기 아님).
- 로그인: 실행마다 새로 만든 임시 `AUTH_SECRET`으로 테스트 회원·관리자 세션 쿠키를 만든다. 실제 Google OAuth는 거치지 않는다.
- 테스트 데이터: 로컬 DB에만 만들고 끝나면 지운다(DB 자체도 다음 실행에서 초기화).
- 결과: `.e2e-artifacts/release-check/<시각>/report.md`·`report.json`, 화면 캡처, `server.log` (gitignore). 실패가 하나라도 있으면 종료 코드 1.
- 하지 않는 것: Supabase Storage 사진 업로드, Realtime 채팅, 실제 Google 로그인, iOS Safari 실기기. 이것들은 2·3장.
- WebKit(Safari 엔진) 에뮬레이션: `--browser webkit`. 같은 프로필 이름이 Playwright 기기 설명(`iPhone 13`, `iPhone SE`, `Desktop Safari`)으로 바뀐다. 리눅스 WebKit이라 iOS Safari 실기기와 같지 않다(사진 선택 시트·Web Share·키보드·주소창은 3장).
  - 준비(1회): 클라우드 세션은 Playwright 다운로드 주소(`cdn.playwright.dev`)가 막혀 있다. 공식 이미지 `mcr.microsoft.com/playwright:v<설치된 playwright 버전>-noble`의 매니페스트에서 `ms-playwright/webkit-<번호>`가 든 레이어를 받아 **sha256이 매니페스트 다이제스트와 같은지 확인**한 뒤 스크래치 폴더에 풀고, `node <playwright>/cli.js install-deps webkit`(Ubuntu apt)으로 시스템 라이브러리를 깐다. 실행: `PLAYWRIGHT_BROWSERS_PATH=<풀어 둔 폴더> node scripts/e2e/release-check.mjs --browser webkit`. 로컬 PC는 `npx playwright install webkit`.
- 제약: PGlite는 백엔드 세션이 하나라서 로컬 테스트 DB일 때만 앱 pg 풀을 1개 연결로 줄인다(`src/lib/db/tls.ts`, `MJU_LOCAL_TEST_DB=1`일 때만). 동시성 시험이 아니다.

| ID | 확인 내용 |
| --- | --- |
| regression-pages | 홈·분실·습득·검색·게시글·처리방침·로그인·작성 화면 × 5개 프로필: 상태 < 400, 가로 넘침 없음, 페이지 오류 없음, 다크 모드 배경. `/me`, `/admin` 로그인 접근 |
| deferred-auth-draft | 비로그인 작성 → 사진 포함 초안 새로고침 복원(평문 미보관) → 등록 시 로그인 요구 → 로그인 뒤 복원, 자동 등록 없음 → 1회 등록 → 삭제(DELETE 200, 이후 404) |
| campus-recommend | 학과 선택 → 캠퍼스 추천, 수동 변경 유지, 다음 작성 화면에서 기기 저장값으로 추천, 어떤 요청에도 학과가 실리지 않음 |
| search-text-private | 서로 다른 클라이언트의 검색 7회: 이름·학번 형태 숫자가 저장된 지표 이름에 없음, 허용 낱말(지갑)만 6회 집계, 같은 클라이언트 반복은 미집계 |
| admin-stats-sections | 관리자 운영 탭의 화면 이동·게시글 등록 전환·검색 낱말 섹션(320/390/1440/다크), 원문 비노출, 표 칸이 글자 단위로 줄바꿈되지 않음 |
| share-metadata | 공개 글 OG는 제목·종류·캠퍼스만, 임시 숨김 글은 안내 화면(200)·정리된 글은 404, 둘 다 noindex·제목 없음, 공유 버튼 |
| link-preview-crawlers | 쿠키·JS 없는 단순 GET(카카오톡 스크랩 UA, 일반 앱 UA): 200, `og:title`이 `<head>` 안에 있음(Next는 봇 목록 밖 UA에 메타를 `<body>`로 스트리밍할 수 있음), 본문이 메타에 없음. 에브리타임 크롤러 UA는 공개돼 있지 않아 일반 UA로 대신 확인 |
| privacy-notice | 처리방침의 검색어 통계·정한 낱말·90일 고지, 시행일, 홈 변경 안내 |
| mobile-perf | 모바일 성능 예산(단계 4 X-3, 아래 1-1) |
| everytime-arrival | 단계 4 E-3. 에브리타임 유입(UTM `everytime`·`et` 또는 에브리타임 referrer)일 때만 홈·분실물·습득물 첫 화면에 "검색·알림 받기" 안내, 다른 유입·직접 방문은 없음. 320·다크 390·1440, 버튼 44px. 인앱 브라우저가 referrer를 지우면 UTM 없는 유입은 잡히지 않는다 |
| a11y | 단계 4 X-5. axe-core(WCAG 2.0~2.2 A·AA, 2.2 target-size 포함)로 공개 14개 화면(홈·분실·습득·검색·상세·안내·로그인·작성 2·보관·기관·처리방침·약관·운영정책) + 회원 8개(`/me`·알림 키워드·내 글·알림·채팅·의견·감사·댓글) + 관리자 9개(`/admin`, 통계 운영·회원·관리자·개발 탭, UTM, 게시글, 신고, 회원) × `mobile-390`·`dark-390`·`desktop-1440`(93개 화면). critical·serious는 실패, moderate·minor는 `a11y.json`에 기록만. 모션 줄이기로 실행(스크롤 등장 애니메이션의 투명 상태를 대비 위반으로 세지 않도록). 자동 검사는 문제의 일부만 찾으므로 화면 낭독기 확인은 3장 |

### 1-1. 모바일 성능 예산 (mobile-perf)

- 화면: 홈, 분실물, 습득물, 검색(`지갑`), 게시글 상세, 분실물 작성. 각 화면을 빈 캐시의 새 컨텍스트로 연다(처음 들어온 사람).
- 조건: 390×844 모바일 에뮬레이션, Chromium CDP로 CPU 4배 감속, RTT 150ms, 내려받기 1.6Mbps, 올리기 675kbps(Lighthouse 모바일 기본값 수준). 값은 `scripts/e2e/mobilePerf.mjs`.
- 측정: LCP는 첫 입력 전 마지막 `largest-contentful-paint`. INP는 첫 글상자를 터치하고 영문 6글자를 친 뒤(글상자가 없으면 Tab 2번) 상호작용별 최대 지속 시간의 최댓값(상호작용 50개 미만이면 web-vitals도 최댓값을 쓴다). 8ms 단위. 16ms 미만 event는 보고되지 않아 `first-input`(길이와 무관하게 보고)을 함께 넣는다. 그래서 입력이 모두 빨라도 값이 비지 않는다.
- 예산: LCP ≤ 2500ms, INP ≤ 200ms(web.dev "좋음" 기준). 기본 실행은 수치와 **초과 화면 수**를 기록만 하고, `--perf-strict`를 주면 초과 시 실패한다. 측정하지 못한 값(null)은 항상 실패다.
- 결과: `report.md`의 mobile-perf 줄과 `mobile-perf.json`(예산·감속 조건·화면별 수치).
- 한계: 클라우드 컨테이너 에뮬레이션 수치라 실제 저사양 휴대폰과 같지 않다. 같은 기계에서 화면끼리, 릴리스끼리 비교하는 용도다. 서버도 같은 기계의 로컬이라 RTT 150ms 감속은 실제 모바일망·Vercel 왕복보다 낙관적일 수 있다. WebKit 실행에서는 건너뛴다(skip). 사진 업로드·Realtime 같은 외부 의존 구간은 측정하지 않는다.
- 기준 수치(2026-12-16, 클라우드 컨테이너): 홈 LCP 1552ms/INP 32ms, 분실물 1044/56, 습득물 944/32, 검색 844/32, 상세 1028/24, 작성 840/40. 초과 0/6. 다른 실행에서는 홈 검색창 터치 한 번이 INP 120ms, 홈 LCP가 1372ms로 실행마다 수백 ms 흔들린다. 예산 근처 값은 두세 번 재서 본다.

## 2. 실제 Preview (Claude in Chrome, 소유자 Chrome)

- 주소는 **고정 별칭 `https://mju-lost-found-preview.vercel.app`**만 쓴다. 배포별 주소(`mju-find-preview-<hash>-oyueo.vercel.app`)는 Google OAuth 리디렉션 URI에 없어 `redirect_uri_mismatch`로 막힌다(2026-12-13 실측). 먼저 `/api/version`의 `gitSha`가 검증 대상 커밋인지 확인한다.
- 에이전트가 하는 것: 새 탭에서 비로그인 작성·사진 첨부·새로고침 복원·학과 추천·등록 클릭 → 로그인 화면까지, 로그인 뒤 복원 확인·실제 등록(사진이 Storage에 올라감)·OG 메타 확인·메뉴로 삭제 → 404 확인·처리방침 확인.
- 소유자가 하는 것: Google 계정 선택과 로그인(에이전트는 계정 입력을 하지 않는다).
- 테스트 글 제목은 `[E2E-테스트]`로 시작하고 검증 직후 삭제한다. 삭제 확인 창(`confirm`)은 그 탭에서만 자동 수락으로 바꾼다.
- 관리자 화면은 로그인한 계정이 Preview 관리자일 때만 확인할 수 있다.
- 링크 미리보기: Preview는 Vercel 배포 보호 때문에 쿠키 없는 요청이 로그인으로 리디렉션된다(2026-12-13 실측). 그래서 카카오톡·에브리타임의 실제 크롤러는 Preview를 볼 수 없다. Preview에서는 로그인된 브라우저로 받은 HTML의 OG만 확인하고, 실제 크롤러 미리보기는 Production 반영 뒤 공개 글로만 확인할 수 있다(메시지 발송·공개 게시 없이 하려면 카카오 개발자 공유 디버거처럼 소유자 계정이 필요한 도구가 필요함).

## 3. 소유자 실기기 확인 (자동화 불가)

- iOS Safari 실기기: 비로그인 작성 → 사진(카메라·앨범) → 로그인 → 복원 → 등록, 공유하기(Web Share) 시트, 다크 모드.
- Android Chrome 실기기(선택): 같은 흐름.
- Preview 관리자 계정으로 통계 운영 탭(320/390 실제 화면).
- 카카오톡·에브리타임에 공개 글 링크를 붙였을 때 미리보기(외부 서비스의 실제 크롤러).
- 화면 낭독기(iOS VoiceOver, Android TalkBack) 실제 흐름: 홈 → 검색 → 게시글 → 작성. 자동 `a11y` 검사로 대신할 수 없다(미확인이면 미확인으로 기록).

### 3-1. 실기기 회귀 목록 (X-2, 기기 확보 시 실행)

핵심 7개 흐름을 기기마다 한 줄씩 기록한다. 결과는 `pass`·`fail`·`미확인` 중 하나이며, 실행하지 않은 칸은 `미확인`으로 둔다(에뮬레이션·자동 검사 결과로 채우지 않는다). `fail`은 화면·기기·OS·브라우저 버전과 재현 단계를 비고에 적고 이슈로 옮긴다. 대상은 Preview(테스트 계정)이며 테스트 글은 `[E2E-테스트]`로 시작해 확인 직후 삭제한다.

| # | 흐름 | 확인 내용 | iPhone Safari | Android Chrome | 날짜·기기·비고 |
|---|---|---|---|---|---|
| 1 | 비로그인 작성 → 로그인 → 등록 | 사진 먼저 흐름(X-1, 휴대폰), 카메라·앨범 선택, 로그인 뒤 초안·사진 복원, 등록 완료 | 미확인 | 미확인 | |
| 2 | 검색 | 자동 완성(S-3), 0건일 때 조건 빼고 다시 보기(S-5), 결과 → 상세 이동, 키보드가 입력란을 가리지 않음 | 미확인 | 미확인 | |
| 3 | 상세 → 채팅 | 하단 고정 채팅 버튼(X-4)이 주 버튼이 화면 밖일 때만 보임, 하단 안전 영역 간격, 채팅 시작·사진 전송·실시간 수신 | 미확인 | 미확인 | |
| 4 | 공유 | 공유 메뉴 하나(Web Share 시트), 에브리타임 원본 글 버튼, 에브리타임 글 복사(E-1) 붙여넣기 결과 | 미확인 | 미확인 | |
| 5 | 키워드 알림·설치 | 알림 조건 만들기(캠퍼스·분류·기간), 직후 설치 안내 1회(U-2), 홈 화면에 추가 뒤 실행 | 미확인 | 미확인 | |
| 6 | 완료 처리 | 내 글 완료 → 반환 경로 질문 1회(R-2), 터치로 답하기, 건너뛰기 | 미확인 | 미확인 | |
| 7 | 표시·보조 기술 | 다크 모드, 고대비, 글자 크기 200%(가로 넘침 없음), VoiceOver/TalkBack으로 홈 → 검색 → 게시글 → 작성 | 미확인 | 미확인 | |

자동으로 확인된 부분(에뮬레이션 `release-check` 22개, `a11y` 93개 화면 위반 0, `mobile-perf`)은 위 칸의 근거가 아니다. 실기기 결과만 적는다.

## 4. 2026-12-13 단계 3 결과 요약

- 로컬 WebKit 에뮬레이션(WebKit 26.6, iPhone 13·iPhone SE·Desktop Safari 기기 설명, 레이어 sha256 확인): 7개 항목 모두 pass. 관리자 통계 320px 화면이 32767px 넘게 길어 전체 캡처가 거부돼, 아주 긴 화면은 보이는 영역만 캡처하도록 하네스를 고쳤다(판정은 그대로). **실제 iPhone 실기기는 미확인.**
- 링크 미리보기(로컬): 카카오톡 스크랩 UA·일반 앱 UA 모두 쿠키 없이 200, `og:title`이 `<head>` 안, 본문 없음 → pass. Preview(`862edb0`, 로그인 브라우저): 게시글 287의 `og:title=[습득물] …`, `og:description=습득물 · 인문캠퍼스 · 서비스명`, `twitter:card=summary`, `og:image` 없음(의도), canonical은 Production 주소. 쿠키 없는 요청은 배포 보호로 리디렉션 → **실제 카카오톡·에브리타임 미리보기는 미확인**(Production 공개 글에서만 가능).
- 실제 Preview 회귀(`1c5cbc5`, `dpl_7wnJW9WbM92hUVWpmeqxA7XGnpHW`, PR #44 병합 뒤): 자동 Preview는 하루 상한(24시간 6회)으로 gate가 건너뛰어 소유자 권한 수동 실행(`workflow_dispatch`, alias=true)으로 배포. 로그인 브라우저(Preview 테스트 계정)에서 공개·로그인 화면 17개 200(없는 글 404), 등록 화면에서 기기 저장 학과로 자연캠퍼스 추천·분류 제안, 사진 포함 실제 등록(게시글 398, Storage 업로드 표시), 공유 버튼 3개, OG(`[분실물] 제목`·`분실물 · 자연캠퍼스 · 서비스명`, `<head>` 안, 본문 없음), API 삭제 200 → 404·목록/내 글에서 사라짐 → pass. 테스트 글 398 삭제함.
- Preview 관리자 통계: 소유자 Chrome의 Preview 세션이 관리자 계정이 아니라 `/admin/stats`가 홈으로 리디렉션됨 → **미확인**(로컬 에뮬레이션 결과만 있음).
- 로컬 Chromium 에뮬레이션: 7개 항목 모두 pass. 처음 실행에서 관리자 통계 표가 320px에서 글자 단위로 줄바꿈되는 문제를 찾아 표를 가로 스크롤로 고쳤다(`PostFunnelStats`·`PathAnalysisStats`·`SearchDemandStats`), 재실행 pass.
- 실제 Preview(`862edb0`, 소유자 Windows Chrome): 비로그인 초안·사진 복원, 학과 추천·수동 변경, 실제 Google 로그인 뒤 복원, 사진 포함 실제 등록(게시글 397), OG(`[분실물] 제목`, `분실물 · 자연캠퍼스 · 서비스명`), 메뉴 삭제 → 404, 처리방침 고지 확인. 테스트 글 397은 삭제함. 로그인 계정이 Preview 관리자가 아니어서 관리자 화면은 로컬 결과만 있다.
