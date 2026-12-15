# CPU 기준선 측정 (C-1, 단계 4)

단계 3 Production 출시 뒤 1주 동안 Vercel 함수 비용의 기준선을 기록해, 이후 최적화(C-2 짧은 캐시, C-3 봇 식별, C-4 모델 경량화)의 우선순위를 숫자로 정한다. 후보 정의는 [SERVICE_IMPROVEMENT_CANDIDATES.md](../SERVICE_IMPROVEMENT_CANDIDATES.md) 4-8.

## 왜 코드가 아니라 기록인가

- Hobby 플랜에서는 CLI(`vercel usage`)가 404라 사용량을 프로그램으로 읽을 수 없다(handover 4-1). 클라우드 세션에는 Vercel 토큰도 없다.
- 관리자 통계(`/admin/stats` 7번 영역)는 API 응답 시간·오류·AI 추론 시간만 모은다. Active CPU·콜드 스타트는 수집하지 않으며, **측정하지 않은 값은 화면에 만들지 않는다.** 기준선이 생기면 이 문서의 값을 근거로 KPI 타일을 더할지 정한다.

## 언제

- 시작: 단계 3이 Production에 반영된 날(KST) 다음 날. Production 반영 전 값은 이전 코드의 비용이라 기준선으로 쓰지 않는다.
- 기간: 7일. 매일 같은 시각(예: 오전 9시)에 한 번.

## 무엇을 (Vercel 대시보드, 소유자 계정)

| 항목 | 위치 | 기록 형식 |
| --- | --- | --- |
| Fluid Active CPU 30일 이동 합계 | Usage → Fluid Active CPU | `2h 37m / 4h (65.4%)` |
| 전날 하루 Active CPU | Usage → Fluid Active CPU 일별 막대 | 분 단위(목표 8분 미만) |
| 경로별 비중 상위 5개 | Usage 또는 Observability → Functions | 경로와 % |
| 함수 호출 30일 합계 | Usage → Function Invocations | 건수와 % |
| 콜드 스타트 비율(보이면) | Observability → Functions → 해당 함수 | % 또는 "표시 없음" |
| 같은 날 관리자 통계의 API 요청·AI 추론 평균 | `/admin/stats` 7번 영역, 조회 기간 = 전날 | 회, ms |

마지막 줄은 Vercel 수치와 앱 수치를 같은 날짜로 맞춰 보기 위한 것이다. 개인정보는 없다(경로 이름과 합계만).

## 기록표

값은 실제로 본 것만 적는다. 못 본 날은 `미확인`.

| 날짜(KST) | 30일 이동 Active CPU | 전날 Active CPU | 상위 경로(%) | 호출 30일 | 콜드 스타트 | 앱 API 요청·AI 평균 | 기록자 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| (단계 3 출시 다음 날부터) | | | | | | | |

## 판단 기준

- 전날 Active CPU가 7일 중 5일 이상 8분 미만: 현 상태 유지, C-2~C-4 보류.
- 상위 경로가 게시글·목록 화면이면 C-2(짧은 캐시), 사람 아닌 요청이 의심되면 C-3, AI 경로나 콜드 스타트가 크면 C-4 평가를 다음 묶음에 올린다.
- 30일 이동 합계가 85%를 넘으면 기록 기간과 상관없이 바로 보고한다(handover 4-1 규칙).
