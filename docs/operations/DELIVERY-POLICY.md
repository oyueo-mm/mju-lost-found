# 개발 전달 정책: 병렬 작업, 위험도별 검증, 병합 준비

2026-12-08 제정. YachtLab `DEVELOPMENT-DELIVERY-POLICY.md`(DEVOPS-5)와 `DEVOPS-6-THROUGHPUT.md`에서 MJU Find에 맞는 부분만 이식했다. 배포 절차는 [CI_CD.md](../CI_CD.md), 승인 범위는 [AGENTS.md](../../AGENTS.md).

## 1. YachtLab과 다른 점 (의도적)

| YachtLab | MJU Find |
| --- | --- |
| 검증 완료 즉시 자동 병합(`merge-watch enable`, `drain --apply`) | 2026-12-16부터 [AUTO-MERGE.md](AUTO-MERGE.md) 9장: low·medium·high 앱 변경·감사 통과 워크플로는 검증 뒤 병합 실행기가 병합(소유자 1회 설정 뒤, 그 전엔 `merge-watch enable`). 병합 정책 자체·권한 확대·보안 정책 완화·비가역 데이터 변경·비용·Production·외부 작성자 PR만 소유자 병합. 에이전트는 병합 API·리뷰 승인을 쓰지 않는다 |
| 병합 뒤 Pages·Worker 자동 배포 | Preview는 `vercel` push CI 성공 뒤 앱 변경이 있을 때 자동 실행(휴면 변수, 일일 상한) + `preview` Environment 승인, Production은 별도 승인 릴리스 |
| strict main(브랜치 최신 필수) → 직렬 병합 큐, `merge-guard`는 auto-merge 끄기만 | `vercel` Ruleset은 최신 필수가 아니다. 대신 병합 실행기(`auto-merge.yml`, 2026-12-16)가 큐 순서로 하나씩, 뒤처진 PR은 최신 `vercel`과의 merge-test 통과 뒤 병합한다([AUTO-MERGE.md](AUTO-MERGE.md) 9장). `merge-guard`는 **필수 상태**이기도 하다(`workflow_run`으로 실행, PR 코드 미실행) |
| `ci-result`, `YACHTLAB-VERIFY` | `verify`, `MJU-FIND-VERIFY` |
| 게임 경제·AI 연구·Cloudflare Worker 정책 | 해당 없음(이식하지 않음) |

## 2. 작업 흐름

1. 작업 시작: `docs/tasks/<ID>.json` 작성(목표, 우선순위, 위험도, 모델·Effort와 근거, 주요 변경 파일 `scope.files`, 선행 작업).
2. 구현 → `bash scripts/ci/verify.sh --skip-install [--skip-build]` → 작업 브랜치 Push → PR(`vercel` 대상) → PR 구독.
3. CI와 독립 검증을 **동시에** 시작한다(검증자는 CI 결과를 기다리지 않는다).
4. `merge-readiness.mjs`가 `ready`가 되면 총괄이 소유자에게 병합 가능한 PR을 **묶어서 한 번** 알린다.
5. 병합 뒤 작업 기록의 `merge`·`deploy`를 같은 날 갱신한다. Preview·Production 배포는 [CI_CD.md](../CI_CD.md) 절차와 승인을 따른다.

## 3. 위험도 (`scripts/ci/pr-risk.mjs`)

| 위험도 | 대상 | 필요한 것 |
| --- | --- | --- |
| low | 문서, 문구, 단순 스타일, 주석만, 테스트만 | 필수 CI |
| medium | 일반 기능, UI/UX, 검색, 통계, 관리자 조회, 일반 스크립트, AGENTS.md·CLAUDE.md, 에이전트가 지시로 읽는 문서(handover, PROJECT_CONTEXT, CLOUD_DEVELOPMENT)와 작업 기록 `docs/tasks/*.json` | 필수 CI + 대상 SHA의 독립 검증 |
| high | 인증·권한·개인정보, 관리자 쓰기·관리자 화면, DB 스키마·마이그레이션·원시 SQL·삭제, 시크릿, CI/CD·배포·`.claude/`·백업·DB 도구, 의존성, `proxy.ts`·`next.config.ts`·`vercel.json` | 필수 CI + 심층 독립 검증 + 기존 승인 절차(마이그레이션 순서, Production 승인 등) |

변경 줄에 세션·토큰·비밀번호·쿠키·권한 검사·`deleteMany`·원시 SQL·이메일·학번·전화번호 등이 있으면 경로와 관계없이 high. 차이를 읽지 못한 파일은 low로 보지 않는다. 이름 변경은 이전·새 경로 모두에 규칙을 적용하고(코드 파일 이름 변경은 최소 medium), 주석만 바뀐 코드로 low가 되는 것은 `//` 줄과 한 줄에서 열고 닫는 `/* */`뿐이다(`/*`·`*/`만 있는 줄이나 `*`로 시작하는 줄은 동작 변경으로 본다). SVG와 `@import`·`url()`을 바꾼 CSS는 medium. 판정은 최소선이며 검증자가 더 높게 볼 수 있다.

검증 **수준**(L0~L4)과 경량·증분 검증, 게이트와의 충돌 분석, 효과 측정 방법은 [RISK-TIERS.md](RISK-TIERS.md). 게이트는 위 low·medium·high만 읽는다.

## 4. 독립 검증 기록

PR 댓글 한 줄(클라우드 세션은 소유자 계정으로 댓글을 쓰므로 `OWNER`로 인정된다):

```
MJU-FIND-VERIFY sha=<40자리 HEAD> risk=<low|medium|high> result=pass blockers=0 session=<검증 세션 ID> scope=<검증_범위>
```

- 2026-12-17부터 `session=`(검증 스레드의 세션 ID)을 적는다. 구현 세션(커밋 `Claude-Session:` 트레일러)의 기록은 자기 검증으로 보류되고, 위임 병합에는 세션이 적힌 high 기록, 보안 검토 `MJU-FIND-SECURITY`, 운영 결정 `MJU-FIND-DECISION`이 함께 필요하다. 같은 HEAD에서 기록이 엇갈리면 재검증 또는 두 세션 tie-break 전까지 보류된다([DECISION-AUTHORITY.md](DECISION-AUTHORITY.md) 4·5장).

- 구현과 검증은 다른 스레드가 한다. 검증자는 구현 보고서만 믿지 않고 대상 SHA의 코드·CI·재현으로 확인한다.
- CI가 이미 수행한 같은 시험을 이유 없이 전부 반복하지 않는다. 검증자는 설계, 경계 조건, 재현, 보안, 요구사항 충족을 추가로 본다.
- 새 커밋이 생기면 기록은 자동으로 낡는다. **다른 SHA로의 승계**는 PR 자체 변경(base 대비 diff)이 두 SHA에서 같다고 증명될 때만(`github-read.inheritedRecord`: 뒤 커밋이 `vercel`을 병합한 것뿐이고, diff를 모두 읽을 수 있고, 가장 최근 기록이 clean pass) 허용한다.
- 실패나 차단 사항이 있으면 `result=fail` 또는 `blockers=<n>`으로 남긴다. 기준을 낮추거나 기대값을 바꿔 통과시키지 않는다.

## 5. 병합 준비 판정 (`scripts/ci/merge-readiness.mjs`, 읽기 전용)

`ready` = 열림·Draft 아님·보류 라벨 없음·대상 `vercel`·충돌 없음·현재 HEAD의 `verify` 성공·(medium/high) 현재 HEAD의 **소유자(OWNER) 작성** 검증 기록(위험도 이상, pass, blockers=0). 누가 병합하는지는 `merge-guard.mjs`가 정한다(low·medium·`oyueo-mm` 작성·정책 파일 아님 = auto-merge, 그 밖 = 소유자). 적용 전에는 모두 소유자 병합이다. 대기 코드: `ci-missing`, `ci-running`, `verification-missing/stale/weaker`, `mergeable-unknown`. 차단 코드: `closed`, `draft`, `wrong-base`, `hold-label`, `conflict`, `ci-failed`, `verification-failed`, `open-blockers`.

`merge-watch.mjs plan`은 병합 가능한 PR을 문서 먼저, 준비된 순서로 나열하고 앞 PR과 겹치는 파일을 표시한다(앞 PR 병합 뒤 재확인). 확인할 수 없으면 병합 가능으로 보지 않는다.

## 6. 병렬 작업 조율

- 총괄은 같은 핵심 파일(예: `prisma/schema.prisma`, `src/proxy.ts`, 공용 레이아웃, `AGENTS.md`)을 여러 스레드가 동시에 바꾸지 않게 한다. 작업 기록 `scope.files`와 `plan`의 겹침 표시로 확인한다.
- 구현 스레드는 PR 뒤 병합을 기다리며 조회하지 않는다. 파일이 겹치지 않는 다음 작업을 하거나 종료한다.
- 문서·작업 기록만 바꾸는 PR은 건건이 열지 않고 같은 스레드의 제품 PR에 넣거나 종료 때 묶는다. 불필요한 통합 PR은 만들지 않는다.
- **UI/UX 작업**은 구현 전에 목표, 완료 조건, 사용자 흐름, 상태별 화면(빈·로딩·오류·권한 없음), 뷰포트(최소 360×640, 데스크톱), 성능 예산을 작업 기록 또는 PR 본문에 적는다. 검증은 완료 조건을 실제 화면으로 대조한다.
- 긴급 장애(로그인 불가, 게시·검색 불가, 개인정보 노출, 보안)는 다른 작업을 기다리지 않는다.

## 7. 대기와 승인

- 대기 사유는 작업 기록 `wait.kind`로 구분한다: `ci`, `external_reply`, `dependency`, `user_action`. 사용자에게는 `user_action`만, 총괄이 모아서 한 번에 보고한다(`task-state.mjs waiting`).
- 이미 받은 승인은 `approvals[].basis`(누가, 어디서, 언제)와 함께 기록하고 다시 요청하지 않는다.
- 승인이 필요한 작업(AGENTS.md "반드시 별도 승인이 필요한 작업", Production 배포·롤백, 운영 DB, 시크릿, 병합·배포 승인, Ruleset·권한, 강제 Push, 협업자 제거, 클라우드 백업 활성화, 유료 전환, 중요한 데이터 삭제)은 이 정책으로 바뀌지 않는다.
