# 게시글 지연 인증 — 구현·검증 인수인계

2026-11-24 KST. 작업 브랜치 `feat/deferred-post-auth`. Production DB·환경 변수·배포는 변경하지 않는다. 스키마·마이그레이션·의존성 변경이 없으며 기존 Prisma 생성/클라이언트 일치/대상 DB 호환성/TLS/배포 보호 게이트를 유지한다.

## 동작과 결정

- `/lost/new`, `/found/new`는 비로그인 상태에도 기존 폼을 표시한다. 로그인 상태에는 기존 동의·닉네임·이름/소속 게이트와 계정별 단체/연속 등록 기본값을 유지한다.
- 등록 클릭 시 브라우저 저장을 완료한 뒤 서버 액션으로 **현재** 세션과 기존 작성 자격을 확인한다. 비로그인은 기존 Google 로그인 화면으로 이동한다. 복귀 URL은 게시판별 고정 상대 경로다. 기존 로그인 화면의 callback 검증도 유지한다.
- 로그인 완료 후 텍스트·장소·날짜/시간·카테고리·캠퍼스·보관 상태·선택 사진을 복원한다. 자동 게시하지 않는다. 로그인 오류에서 callback 쿼리가 사라져도 해당 탭의 복귀 링크와 Google 재시도용 고정 경로를 제공한다.
- 최종 POST는 기존 인증/동의/신원/정지/단체 권한/Rate Limit/CSRF 검증을 그대로 통과해야 한다. 사진의 전처리는 로컬 작업이며 Storage 업로드와 UploadIntent 발급은 게시글 생성 후 기존 인증 경로로만 수행한다. RLS·세션·DB TLS 설정은 변경하지 않는다.
- 중복 클릭은 동기 ref로 차단한다. 게시글 생성 후 사진 실패 시 생성된 게시글 ID와 남은 사진을 보관하고, 새로고침 후 사진 단계만 재시도한다. 브라우저 저장 실패 시 계정이 연결된 짧은 등록 영수증으로 기존 게시글 편집 페이지에 복귀한다.

## 임시 데이터와 격리

새 저장소 `mju-find-deferred-v1`(IndexedDB)에 AES-GCM ciphertext를 저장한다. 필드·사진 파일명/타입·바이트를 암호화하고, 매 암호화마다 무작위 IV를 사용한다. 무작위 키와 레코드 ID는 해당 탭의 sessionStorage에만 둔다. 서버·Storage·URL에는 초안이나 사진을 전달하지 않는다. 사진 최대 개수·파일 용량/형식 제한은 기존과 같다. 같은 File의 암호화 결과를 재사용해 타이핑할 때 사진 전체를 재암호화하지 않는다.

유효기간은 최초 저장 후 24시간이다. 동일 탭의 새로고침과 OAuth 왕복을 지원한다. 탭 종료 시 키가 사라지고, 만료된 ciphertext는 다음 저장소 접근 때 정리한다. 저장 작업을 직렬화해 완료 후 이전 저장 요청이 초안을 되살리지 않도록 한다. 최종 등록·사진 첨부 완료 시 키와 레코드를 정리한다.

익명 초안은 그 초안에서 로그인 이동을 명시적으로 시작한 경우에만 처음 인증된 계정에 연결된다. 이후 다른 계정이나 로그아웃 상태에는 복원하지 않고 삭제한다. 기존 계정별 localStorage 텍스트 초안과 DraftJanitor도 유지한다. 로그인 전에는 사용자의 신원을 알 수 없으므로 **같은 탭을 직접 공유하는 사람까지 구분하지는 못한다**. 탭 복제/브라우저 세션 복원 정책은 브라우저에 따른다. 암호화는 다른 탭/계정에서 우연히 노출되는 것을 줄이기 위한 것으로, 동일 출처 XSS나 OS 접근자에 대한 보안 경계를 대체하지 않는다.

저장소 차단·용량 초과 때 비로그인 사용자를 작성 화면에 남겨두고 짧은 오류를 표시한다. 마지막 입력 직후 브라우저 프로세스가 강제 종료되면 진행 중인 비동기 저장은 유실될 수 있다. 로그인 이동 전에는 저장 완료를 기다린다. 기존 로그인 사용자는 브라우저 임시저장 실패로 등록 자체가 차단되지 않는다.

## 전환 퍼널

관리자 `/admin/stats`의 기존 기간 선택을 따르는 ‘게시글 등록 전환’ 표를 추가했다. 기존 `MetricDaily`에 `post_funnel.v1.<lost|found>.<guest|member>.<step>`을 기록한다. 별도 스키마·환경 변수가 없다. 기존 방문·검색·가입 수치의 정의나 과거 데이터는 변경하지 않는다. 기존 CSV/XLSX 내보내기에 신규 퍼널 열을 추가하지는 않는다.

| 단계 | 정의 |
| --- | --- |
| enter | 실제 브라우저에서 작성 폼을 연 작성 시도 |
| start | 입력/선택/사진 추가 등 작성 시작 |
| submit | 브라우저 필수값 검사를 통과한 등록 클릭 |
| login_start | 해당 작성 시도에서 Google 로그인 버튼을 누름 |
| login_success | 로그인 이동을 시작한 익명 초안이 실제 서버 인증 계정에 연결되어 작성 폼으로 복귀 |
| complete | 서버에서 게시글 행 생성 성공. 사진 업로드 완료와 구분 |

작성 시도 단위는 **탭 × 게시판 × 최대 24시간**, 최초 진입 때 로그인 여부로 코호트를 고정한다. 새로고침·OAuth 복귀는 같은 시도다. 완료 후 새 작성은 새 시도다. 로그인 진입 코호트는 로그인 두 단계가 해당 없음이다.

모든 단계는 최초 진입일(KST)에 귀속한다. 각 표의 백분율 분모는 같은 게시판·최초 인증 상태·진입일 범위의 `enter`다. Google 로그인 전환율은 guest 코호트의 `login_success / login_start`, 작성 완료율은 각 코호트의 `complete / enter`다. 로그인 사용자의 완료를 `login_success`로 나누지 않는다. 최근 코호트는 24시간 동안 진행 중이므로 완료율이 아직 낮을 수 있다.

서버는 무작위 작성 시도 ID의 hash와 단계 bitmask만 기존 `RateLimitCounter`에 짧게 보관한다. 원자적 단계 전이와 `MetricDaily` 증가를 한 SQL 문으로 수행하므로 새로고침·재전송·다중 인스턴스의 같은 단계는 중복 증가하지 않는다. 선행 단계가 확인되지 않으면 이후 단계도 집계하지 않는다. 해당 dedupe 행은 기존 2일 보관 정리 대상이다. 계정 식별자·작성 내용·파일명·사진·임의 URL은 퍼널에 저장하지 않는다.

서버 인증 없이 로그인 성공/완료를 보고할 수 없으며, 완료는 클라이언트 보고를 거부한다. 관리자/내부 사용자와 기존 ‘내 방문 통계에서 제외’ 브라우저를 제외한다. 네트워크·봇·통계 차단·저장소 제한·인증 온보딩 중 이탈 때문에 수집이 누락될 수 있다. 따라서 실제 전체 사용자 수나 완전한 OAuth 성공률로 해석하지 않는다. 로그인 성공은 **작성 화면 복귀까지 성공한 수**다. 클라이언트 시작 이벤트의 악의적인 조작은 기존 통계와 마찬가지로 완전히 증명할 수 없으며 네트워크/전체 서비스 Rate Limit으로 비용과 증가량을 제한한다.

## 재현 가능한 검증

전체 단위 회귀 검사는 실제 DB 자격증명을 제거하는 기존 `scripts/db/test-setup.ts`와 접근 가드를 사용한다.

```powershell
npm run operations:validate
npm test -- --maxWorkers=2
npx tsc --noEmit
npx eslint src scripts next.config.ts vitest.config.ts
node scripts/deployments/prisma-client-check.mjs client
node scripts/regression/build-preview.mjs --confirm-preview
node --env-file=.vercel/regression-preview.env --env-file=.env.preview.local scripts/regression/deferred-auth.mjs --confirm-preview
```

브라우저 검증은 기존 Python Playwright와 Chromium이 필요하다. Preview DB/Storage 환경과 로컬 최적화 빌드를 사용한다. 런너가 생성 시점부터 합성 계정 ID와 marker를 출력하고, 해당 계정/marker에 속한 게시글·사진만 기존 삭제 서비스를 통해 정리한다. 퍼널 SQL 검증은 실제 Preview Postgres 트랜잭션에서 중복·선행 단계 조건을 검사하고 전부 롤백한다. 브라우저 트래픽은 통계 제외 설정을 사용한다. 운영 계정·운영 로그인 비밀키를 사용하지 않는다. 로컬 테스트용 AUTH_SECRET은 자식 프로세스 메모리에만 생성한다.

실제 Google 계정 인증은 자동화하지 않는다. 로그인 시작 서버 액션의 Google URL 생성까지 확인하고 외부 인증 페이지를 가로채 취소/실패를 재현한다. 로그인 복귀는 독립 Preview 합성 계정의 테스트 세션으로 검증한다. 실제 Google 동의→콜백·신규 회원 동의/닉네임/신원 입력 전체 왕복, 실제 iOS Safari는 별도 인수 조건이다. Windows WebKit은 실행 직후 프로세스가 종료되어 Chromium 모바일 모드로 대체했다.

## 배포·롤백·남은 위험

Production 반영은 별도 승인 대상이다. Preview 배포는 기존 `scripts/deployments/deploy.mjs preview --record-dry-run --csp-mode=report-only`를 사용하고, 기존 고정 Preview 별칭을 덮어쓰지 않는다. 해당 스크립트의 Prisma 재생성·클라이언트 일치·Preview DB 호환성 검사를 생략하지 않는다. 배포 URL/결과와 최종 검사 수치는 완료 보고서에 기록한다.

성능은 사진 암호화 캐시를 적용했고, 생성 완료 통계는 기존 `after()`로 응답 후 처리한다. 폼 초기 복원과 등록 전 저장/현재 인증 확인에 추가 비용이 있다. 별도의 사용자 체감 지연·메모리 벤치마크는 수행하지 않았다.

등록 요청이 DB에 커밋된 직후 **응답 자체가 유실되어 브라우저가 ID를 받지 못한 경우**까지 포괄하는 서버 멱등성 키는 이번에 추가하지 않았다. 동시 클릭과 ID를 받은 뒤 새로고침/사진 재시도는 차단하지만, 결과 불명 요청을 사용자가 재전송하면 기존 API와 같은 중복 생성 위험이 남는다. 이를 완전히 제거하려면 게시글 생성과 영수증을 같은 DB 트랜잭션으로 묶는 별도 설계가 필요하다.

롤백은 이전 검증된 앱 배포로 되돌린다. DB 역마이그레이션은 필요 없다. 이전 앱은 새 암호화 초안을 읽지 못하므로 진행 중 초안의 연속성은 보장하지 못한다. 브라우저 암호화 데이터는 키 소멸/TTL로 만료되고 새 퍼널 집계는 보존한다. 테스트 사진 원본은 Preview Storage에서 삭제하지만 기존 이미지 캐시/CDN 사본은 TTL 동안 남을 수 있다.

## 완료 결과

- 구현 커밋: `840d7e2908162c221247fce93cbae552e277498d` (`feat/deferred-post-auth`). 원격 Push는 하지 않았다.
- Preview: https://mju-lost-found-vercel-915rbdmqx-oyueo.vercel.app
- 배포 ID: `dpl_7MUgSxgoKK46QmyRbaKChQvndLr3`, Vercel inspect `READY`, target `preview`. `/api/version`의 gitSha와 위 구현 커밋 일치. 기존 고정 Preview 별칭 변경 없음.
- 배포 스크립트의 Prisma 재생성, 체크아웃 스키마 일치, Preview DB 호환성 검사 모두 통과. 누락 테이블/컬럼/enum 없음. 배포 자체 READY와 CSP report-only 확인에도 래퍼 실행은 종료 코드 1을 반환했다. 원인을 단정하지 않고 inspect/버전 API/실제 페이지 응답으로 배포 성공을 별도 확인했다. 재배포로 덮어쓰지 않았다.
- Preview `/lost/new`, `/found/new`: 기존 Deployment Protection을 유지한 `vercel curl`로 각각 HTTP 200, 제목 입력·사진 입력 폼 존재, 로그인 리다이렉트 없음 확인. 해당 호스팅 환경에서 실제 계정 OAuth 전체 왕복은 미검증.
- 전체 Vitest: **293개 파일, 3,253개 테스트 통과**. 운영 등록부 검증: 16개 정의 통과. TypeScript, 전체 소스/스크립트 ESLint, Preview 환경 최적화 빌드, `git diff --check` 통과. 기존 Vite 설정의 native-loader 예고 경고는 남아 있으나 테스트 오류는 없다.
- 실제 Preview Postgres에서 원자적 퍼널 선행 단계·중복 완료 방지 검증 통과. 검증 트랜잭션은 전체 롤백했다.
- Chromium 데스크톱/390px 모바일의 **14개 흐름 통과**: 게시판별 익명 입력/사진 새로고침/Google 로그인 시작 URL/실패 복구/인증 복귀 후 수동 등록/동시 submit 방지/실제 Storage 업로드, 게시판별 기존 회원 등록, 사진 실패 후 새로고침 재시도, 계정 격리, 저장소 차단 시 안전한 이동 중단. 모바일 가로 넘침 없음 및 화면 이미지 확인.
- 마지막 E2E fixture 사용자 `822`, `823`; 분실물 `378`–`383`, 습득물 `274`–`277` 정리 완료. marker `deferred-da28ddfa-e874-457e-9f45-3e7f2042e67b`. 앞선 스크립트 수정/엔진 실패 실행의 사용자 `816`–`821`, 분실물 `375`–`377`, 습득물 `272`–`273`도 각 실행의 finally에서 정리했다. 등록한 사진은 해당 글의 기존 Storage 삭제 경로로 정리했고, 캐시 purge를 수행할 수 없다는 기존 경고는 TTL 제한으로 기록한다.
- 재실행용 스크립트는 생성 응답 시점에 fixture 글 ID/업로드 경로를 기록하며 signed token은 출력하지 않는다. 정확히 계산 가능한 해당 실행의 ActivityDay 표식도 계정 정리 시 삭제한다. 기존 API 응답시간 등 공유 집계에는 합성 테스트 호출이 포함될 수 있어 Preview 전체 통계를 초기화하거나 일괄 차감하지 않는다.
- Production DB·환경 변수·배포 변경 없음. 다음 인수 항목은 실제 Google 계정의 동의/콜백 전체 왕복, 실제 iOS Safari, 결과 불명 POST의 서버 멱등성 설계 여부다. 성능 수치는 별도 측정하지 않았다.

주요 변경 파일은 새 등록 페이지 두 곳, `PostForm`, `DeferredLoginForm`, `DraftJanitor`, `deferredDraft`, 서버 제출 준비 액션, 로그인 페이지, 기존 게시글 API의 응답 후 완료 집계, `postFunnel*`, `PostFunnelStats`와 관리자 통계 화면, 7개 언어 사전 및 관련 단위/E2E 테스트다. 인증·업로드/RLS·CSRF·DB TLS·Prisma/배포 게이트 구현은 유지했다.

## 2026-11-24 공지 배너 후속 변경

- `65c5d10`에서 2026-11-05 시행 공지를 종료했다. 공지 선택 함수가 `null`을 반환하므로 공용 레이아웃에 배너와 배너 공간이 생기지 않는다. 정책 본문, 개정 이력, 동의 기록과 다음 시행일 공지 로직을 유지한다. 별도 성능 측정은 하지 않았으며 스키마 변경은 없다.
- 지연 인증과 함께 배포한 커밋은 `484db6b`다. Preview 배포 `dpl_GjPkJEf8G9CaADbFqkSfHk2TsvVM`은 `READY`이며 버전 API로 커밋을 확인했다. https://mju-lost-found-vercel-ug7q1wzmz-oyueo.vercel.app
- 전체 Vitest 3,254개, 변경 범위 ESLint, 타입 검사와 Preview 빌드, 기존 Prisma 클라이언트 및 Preview DB 호환성 검사를 통과했다. 배포된 홈과 두 작성 화면에서 배너가 없고, 정책 본문과 변경 이력에 11월 5일 개정이 남아 있음을 확인했다.
- `DEFERRED_CHECK_NO_POLICY_BANNER=1`로 Chromium 데스크톱·모바일 지연 인증 회귀를 실행했다. 14개 흐름이 통과했으며 로그인 전후에 배너가 없고 페이지 맨 위에서 헤더와 본문 사이에 추가 공간이 없음을 확인했다. 실제 Google 계정 인증과 iOS Safari는 앞선 검증 범위와 같다.
- Preview 테스트 계정 `824`–`827`, 분실물 `384`–`389`, 습득물 `278`–`281`을 정리했다. 합성 사진은 기존 Storage 삭제 경로로 정리했고 캐시 사본은 TTL에 따라 만료된다.
- 이 변경의 Preview 롤백 대상은 지연 인증을 포함하는 직전 검증 배포 `dpl_7MUgSxgoKK46QmyRbaKChQvndLr3`다. Production 배포, DB 및 환경 변수 변경은 없다.

## 2026-11-24 고정 Preview 도메인과 Google 로그인

- `mju-lost-found-preview.vercel.app`을 통합 Preview `dpl_GjPkJEf8G9CaADbFqkSfHk2TsvVM`에 연결했다. 고정 주소의 `/api/version`에서 `preview`와 커밋 `484db6b`를 확인했다. 변경 전 고정 주소의 배포는 `dpl_HhiFtMtTunBzmQ3axHWHSMG73ehv`였다.
- 두 주소에서 Auth.js가 생성한 Google 요청을 검사했다. 같은 Preview OAuth 클라이언트를 사용하며 콜백의 호스트는 로그인 시작 주소를 따른다. 고유 배포 주소에서는 `redirect_uri_mismatch`가 재현됐고, 고정 주소의 `https://mju-lost-found-preview.vercel.app/api/auth/callback/google`은 Google 계정 입력 화면까지 도달했다. 실제 계정 인증과 앱 복귀는 계정 소유자가 확인한다.
- Preview 범위에 Google OAuth, Auth.js 세션 및 DB 연결 변수가 별도로 설정돼 있고 `AUTH_URL`, `NEXTAUTH_URL`, `AUTH_REDIRECT_PROXY_URL`은 설정 목록에 없다. Vercel 환경 변수와 Production 도메인, 배포 및 DB를 변경하지 않았다. Google 로그인 검증은 고정 Preview 도메인에서 시작한다.
- Google 설정을 다시 확인할 때는 Google Auth Platform의 Clients에서 Preview 웹 애플리케이션 클라이언트를 열고 Authorized redirect URIs에 고정 Preview 콜백이 정확히 등록돼 있는지 확인한다. 현재 Google 응답에서 고정 URI가 수락되므로 Console 변경은 필요하지 않았다.

## 2026-11-24 실사용 인수 및 Production 배포 보류

- 운영자는 고정 Preview에서 비로그인 작성, 실제 Google OAuth, 로그인 후 입력 복원, 수동 최종 등록과 테스트 게시글 삭제까지 완료했다. 운영자의 실사용 확인에는 사진 첨부가 포함되지 않았다.
- 실제 배포를 대조했다. Production은 `109545e` (`dpl_D5ZvFNdrmo8y1ZauLekZYPWwfBtR`), 고정 Preview는 `484db6b` (`dpl_GjPkJEf8G9CaADbFqkSfHk2TsvVM`)다. 앱 차이는 지연 인증, 퍼널, 11월 5일 공지 종료다. 전체 배포 소스에는 그 밖에 `0d3fd89`의 롤백 금지 대상 추가와 `d1b0802`의 회원 성공 감시 집계 변경도 들어 있다. 운영 도구 변경이 이번 승인 범위와 섞였으므로 Production을 배포하지 않았다.
- 두 커밋 사이 Prisma 스키마·마이그레이션·DB 접근 가드·인증·CSRF·이미지 업로드 보호 및 배포 실행기의 변경은 없다. 기존 게시글 등록 API의 인증 경계와 등록 제한은 유지되고 성공 후 퍼널 기록이 추가됐다. 승인 실행기의 TLS 읽기 전용 Production 검사에서 테이블 57개, 컬럼 520개, enum 19개가 모두 호환됐으며 누락과 경고는 0이었다.
- 롤백 후보는 현재 서비스 중인 Production `dpl_D5ZvFNdrmo8y1ZauLekZYPWwfBtR`이다. 기존 롤백 실행기의 dry run에서 `READY`와 허용을 확인했다. 실행기의 TLS 계보 판정은 `false`였으나, 해당 커밋의 `PrismaPg`가 `pgPoolSettings`를 사용하고 Supabase 인증서 검증을 강제하는 코드를 직접 확인했다. 실제 롤백은 실행하지 않았다.
- 고정 Preview의 11월 24일 집계에서 습득물 비로그인 진입·작성 시작·등록 클릭·로그인 시작은 각 1이고, 로그인 성공·등록 완료는 기록이 없었다. 집계에는 계정 식별자가 없어 운영자의 실사용 시도와 연결할 수 없다. 현재 규칙은 관리자·내부 운영자·외부 테스트 계정의 인증 이후 이벤트를 제외한다. 제외 대상인지 확인되지 않아 이 숫자만으로 전체 퍼널의 정확성을 확정하지 않았다.
- Preview PostgreSQL에서 양쪽 게시판의 비로그인 6단계와 로그인 4단계를 검증했다. 순서를 건너뛴 보고는 0건, 정상 단계는 각 1건, 같은 단계를 세 번 보내도 증가는 각 1건이었다. 실험 트랜잭션은 전부 롤백했다. 이는 저장·집계 로직 검증이며 실제 브라우저가 모든 이벤트를 전송했다는 증거는 아니다.
- Preview DB/Storage를 사용하는 로컬 최적화 빌드에서 Chromium 데스크톱·모바일 14개 흐름을 다시 통과했다. 두 게시판의 사진 새로고침 복원, 테스트 세션을 통한 OAuth 복귀 모사, 사진 업로드와 실패 후 재시도, 비로그인 업로드 차단, 11월 5일 공지 및 여백 제거를 확인했다. 합성 계정 `828`–`829`, 분실물 `390`–`395`, 습득물 `283`–`286`을 정리했다. 실제 Google OAuth와 사진을 한 번의 흐름에서 검증한 결과는 아직 없다.
- Production 사후 검증은 배포가 보류되어 실행하지 않았다. 다음 릴리스는 승인 범위만 들어 있는 소스 차이를 확인하고, 통계 집계 대상 계정으로 브라우저에서 여섯 단계가 모두 기록되는지 확인한 뒤 진행한다.

### 집계 대상 계정으로 브라우저 재검증

- Preview DB/Storage에 연결된 동일 앱 빌드에서 `--check-browser-funnel`로 분실물 작성 시도를 실행했다. Chromium에서 사진을 첨부하고 새로고침 및 테스트 회원 세션 복귀 후 복원했다. 수동 등록과 사진 업로드가 성공했고, Preview DB에서 동일 시도의 진입·작성 시작·등록 클릭·로그인 시작·로그인 성공·등록 완료 여섯 단계가 모두 원자적으로 기록됐음을 확인했다. Google 인증 자체는 운영자의 고정 Preview 검증과 별개다.
- 브라우저 합성 계정 `830`, `831` 및 분실물 `396`을 정리했다. 이번 시도의 집계 증가분만 차감하고 해당 중복 방지 행을 삭제했다. 기존 Preview의 실제 사용자 집계에서 마지막 두 단계가 없던 이유는 여전히 특정할 수 없다.
- 다시 조회한 운영 버전은 Production `109545e`, 고정 Preview `484db6b`였다. 두 배포 소스에 섞인 별도 운영 도구 변경으로 Production 보류를 유지했다. Preview와 Production 배포를 변경하지 않았다.
