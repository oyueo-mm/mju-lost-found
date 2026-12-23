<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# MJU Find 작업 시작점

새 세션은 모든 문서를 읽지 않는다. 작업 기록(`docs/tasks/<ID>.json`, 있으면)과 지시문에서 시작해, 아래 표에서 **작업 유형에 해당하는 문서의 해당 장만** `Grep`으로 위치를 찾아 범위 지정 Read 한다. 상태는 대화가 아니라 문서에 남긴다.

| 작업 유형 | 읽을 곳 (필요한 장만) |
| --- | --- |
| 기능·UI·버그 | `docs/PROJECT_CONTEXT.md`의 해당 기능 절, 관련 코드·테스트 |
| 배포·DB·운영 상태 | `docs/operations/handover.md`의 해당 장, `docs/CI_CD.md` |
| 우선순위·다음 작업 | `docs/ROADMAP.md`의 해당 항목 |
| 클라우드 환경·권한·격리 | `docs/CLOUD_DEVELOPMENT.md`, `docs/operations/PERMISSIONS.md`·`HARDENING.md`의 해당 장 |
| 검증·병합 판정 | `docs/operations/DELIVERY-POLICY.md` 4~5장, `node scripts/ci/decision.mjs brief --pr N` |
| 그 밖의 영역 | `docs/operations/*.md` 중 해당 문서 |

반드시 지킬 사실:

- 품질 게이트: `bash scripts/ci/verify.sh` (`--skip-install`, `--skip-build` 선택). 비밀값·DB 없이 동작한다.
- 저장소는 **공개**다. 비밀값·세션 쿠키·실사용자 정보·개인 사정을 커밋·문서·PR에 쓰지 않는다.
- GitHub 기본 브랜치이자 배포 계보는 `vercel`이다. `main`은 무관한 과거 이력이므로 병합·PR 대상으로 쓰지 않는다.
- Vercel은 GitHub와 연동되어 있지 않다. 배포는 `scripts/deployments/deploy.mjs`(로컬 CLI, 비상 수단) 또는 GitHub Actions(`docs/CI_CD.md`)로만 한다. 게이트를 우회하지 않는다.
- 에이전트는 GitHub 배포 승인(environment 승인, `pending_deployments`), PR 병합·리뷰 승인, Production 배포·롤백 워크플로 실행, Environments·Ruleset·시크릿·협업자 변경을 하지 않는다(적격 PR의 auto-merge 켜기는 아래 "병합" 규칙). 클라우드 세션의 GitHub 권한은 소유자 계정과 같으므로, 이것들은 소유자가 직접 한다. 저장소 Actions 변수는 소유자가 확인 창에서 그 이름·값을 보고 허용한 경우에만 바꾼다(2026-12-23 소유자 지시, 클라우드 세션은 확인을 받을 수 없어 거부).
- 마이그레이션은 백업 → Preview → (승인) Production → 앱 배포 순서다. 원격 DB에 `prisma migrate dev/reset`, `db push`, `SET SESSION`을 쓰지 않는다.
- 작업을 마치면 `docs/operations/handover.md`의 현재 상태와 `docs/ROADMAP.md`를 갱신한다.

# 기술 의사결정 위임 (영구, 2026-12-17)

상세·우선: [DECISION-AUTHORITY](docs/operations/DECISION-AUTHORITY.md). 아래 정책과 다르면 이 절과 그 문서가 우선한다.

- 통합 운영 모델(총괄, `operations` 역할)이 기술 의사결정 책임자다: 위험도 판단, 검증·보안 검토 배정, 하네스·권한 정책 개선, PR 병합 여부, 소유자에게 물을지 여부. 기술 판단을 소유자에게 묻지 않는다.
- 소유자에게는 [DECISION-AUTHORITY](docs/operations/DECISION-AUTHORITY.md) 11장 **소유자 결정(A 제품 방향·B 외부·신원·C 비용·비가역 데이터·개인정보 중대 변경·D 권한·경계·필수 검사·Production)**만, 결정·권장안·근거·영향·대안과 위험·소유자 조작 형식으로 모아 요청한다. 예약 경로(`scripts/ci/` 게이트, 보호 워크플로, `.claude/`, 관리 설정, 이 파일·CLAUDE.md, 경계 목록, 배포·DB 도구, `vercel.*`)는 소유자 병합. Production 출시 승인은 종전대로.
- 개인정보처리방침·이용약관 통상 개정과 개인정보 필드 변경, 하네스 분석 도구·시험, 레지스트리 버전 의존성, 감사 통과 워크플로는 위임 대상이다(세션이 자동·일상 실행하는 코드 `scripts/cloud/managed/`·`scripts/context|dev|ci/`, `next.config.ts`, Setup script·PC 설치본과 의존성의 스크립트·overrides·다른 출처는 예약). 같은 HEAD의 `MJU-FIND-VERIFY risk=high … session=`, `MJU-FIND-SECURITY … owner=none session=`, 그 뒤의 `MJU-FIND-DECISION decision=merge … model=<Opus> session=`이 서로 다른 세션(구현 세션 제외)에서 나오면 병합 실행기가 병합한다. 범위·예약 경로·`privacy=` 조건은 DECISION-AUTHORITY 2~4장, 판정 확인은 `node scripts/ci/decision.mjs brief --pr N`, 기록 게시는 `mju-run record <verify|security|decision> --pr N …`(현재 HEAD·세션 자동, 자기 PR 거부).
- 이견은 그 세션의 재검증 pass나 독립 두 세션의 tie-break로만 풀고, 아니면 보류한다. 기록이 예약 등급을 지목하면 소유자에게 간다. 기록에는 자기 세션 ID를 적고, 자기 PR을 검증·검토·결정하지 않는다. 비PR 기술 판단은 작업 기록 `decisions[]`에 근거와 함께 남긴다. 위임 체계·경계 목록·게이트를 스스로 바꾸거나 우회하지 않는다(그런 변경은 소유자 병합).
- 결정 D([HARDENING](docs/operations/HARDENING.md)): 클라우드 세션의 셸은 네트워크 없는 격리에서 돌고 GitHub·npm은 고정 중개자를 거친다. 에이전트는 이 장치를 끄거나 피하지 않는다.

# AI 자원·전달 정책 (영구, 2026-12-08)

새 스레드·재개·컨텍스트 압축·사용량 초기화·총괄 교체 뒤에도 적용한다. 상세: [AI-RESOURCE-POLICY](docs/operations/AI-RESOURCE-POLICY.md), [TOKEN-EFFICIENCY](docs/operations/TOKEN-EFFICIENCY.md), [DELIVERY-POLICY](docs/operations/DELIVERY-POLICY.md), [작업 기록](docs/tasks/README.md).

- 모델: 지침은 **역할**만 정하고 모델 이름·Effort는 [모델 레지스트리](docs/operations/model-registry.json) 한 곳에서 정한다. 역할: `operations`(총괄·주요 판단), `design`(고난도 설계), `implementation`(일반 기능, 기본), `edit`(단순·반복·병합 준비), `light`(로그·상태·문서), `verify`·`verify-deep`·`security`(독립 검증·심층 검증·보안). 스레드 생성 전 `node scripts/context/model-policy.mjs select --role <역할>`(전체 표는 `show`)로 고르고 모델·Effort·근거를 명시하며, 난이도·재시도·사용량에 따른 조정과 대체 순서는 이 도구를 따르되 총괄이 근거를 남기고 바꿀 수 있다(검증·보안·운영 역할의 하한과 쓸 수 있는 모델은 `scripts/ci/guarded-models.mjs`, 소유자 병합). 새 모델은 시험 적용 뒤에만 기본이 된다(AI-RESOURCE-POLICY 8장, 실패·대체는 9장). 시작·재개·압축 뒤 실제 모델을 확인해 작업 기록에 적는다. 확인할 수 없는 설정을 적용됐다고 보고하지 않는다.
- 작업 상태: `docs/tasks/<ID>.json`(`node scripts/context/task-state.mjs resume <ID>`). 대기 사유는 `ci`·`external_reply`·`dependency`·`user_action`으로 구분하고 사용자 조작만 총괄이 모아 보고한다. 이미 받은 승인·끝난 작업은 다시 요청하지 않는다.
- 폴링 금지: CI·PR·배포·사용자 조작을 `sleep`이나 반복 GitHub 조회로 기다리지 않는다. PR 구독 또는 `node scripts/ci/pr-events.mjs watch --agent-only`(Monitor)를 쓰고 턴을 끝낸다. 판정은 프로그램으로: `ci-digest.mjs`(실패만), `merge-readiness.mjs`, `merge-watch.mjs plan`, `delivery-metrics.mjs`. 성공 로그는 결과 줄만 본다.
- 컨텍스트(2026-12-17 강화): 필요한 문서·코드 구간만 읽고, 긴 로그·전체 diff·전체 로드맵을 싣지 않는다. **인계 기준**: 스레드는 PR 하나(또는 조회·정리 한 건)가 끝나면 새 스레드로 넘기고, 끝나지 않았어도 컨텍스트가 조회·정리·검증 ~100k, 일반 구현 ~150k, 총괄·장기 설계 ~200k 토큰(추정 기준, `get_session`의 `context_usage`가 0이면 미확인이므로 호출 수·큰 출력으로 판단)에 이르면 작업 기록을 갱신하고 넘긴다. 상세·측정: [TOKEN-EFFICIENCY](docs/operations/TOKEN-EFFICIENCY.md) 6~7장.
- 검증 수준 L0~L4(2026-12-21, [RISK-TIERS](docs/operations/RISK-TIERS.md)): 통합 모델이 실제 diff·영향·복구 가능성·보안/개인정보로 분류하고 불확실하면 위로. L0 문서·문구=자체 확인+CI, L1 단순 UI·CSS=시험+화면 검증, L2 일반 기능=시험 우선(독립 검증은 불확실·광범위할 때만), L3 인증·개인정보·반환·무결성·통계=변경 범위 독립 검증 필수, L4 Production·DB·권한·배포·자동 병합=심층+소유자 승인. 모델은 요구를 만족하는 가장 가벼운 역할부터, `verify-deep`·`security`는 보안·경계·비가역에만. 병합 게이트는 아래 `risk`를 그대로 쓰며, 게이트 약화는 소유자 결정이다(L1·L2의 요구 기록은 경량 검증으로 채운다).
- 검증: 위험도(`scripts/ci/pr-risk.mjs`) low=필수 CI, medium=CI+대상 SHA 독립 검증, high=CI+심층 독립 검증+기존 승인 절차. 기록은 PR 댓글 `MJU-FIND-VERIFY sha=<40자리> risk=<..> result=pass blockers=0 scope=<..>`. 같은 PR의 재검증은 이전 기록 이후 달라진 diff(`git diff <이전 검증 SHA>..HEAD`)와 이전 blocker 수정만 본다. 전체 재분석은 위험도가 올랐거나 diff가 이전 범위를 넘을 때만. 다른 SHA 승계는 PR 변경이 같다고 증명된 경우만. 필수 보안·통합 검증은 줄이지 않는다.
- 병합: 에이전트는 병합 API·리뷰 승인을 쓰지 않는다. 병합은 필수 상태 `merge-guard`(현재 HEAD 판정)를 통과한 PR만, 소유자 1회 설정([AUTO-MERGE](docs/operations/AUTO-MERGE.md) 9-7장) 뒤에는 `auto-merge.yml` 병합 실행기가, 그 전에는 `merge-watch.mjs enable|drain --apply`의 GitHub auto-merge가 한다. 자동 병합 대상: low=CI, medium=CI+독립 검증, high 앱 변경(`MJU_PREVIEW_ISOLATION=on`)=CI+high 심층 독립 검증, 보호 대상 외 워크플로=`workflow-audit.mjs` 통과+high 검증. **소유자 병합은 병합 정책 자체(`OWNER_MERGE_PATHS`·`scripts/ci/`·보호 워크플로), 권한 확대(`.claude/`·워크플로 권한·시크릿·트리거 확대), 보안 정책 완화, 비가역 데이터 변경(추가형 아닌 마이그레이션·기존 마이그레이션 수정), 비용(`vercel.json`), 위임 조건을 못 갖춘 의존성(`package.json`), Production 배포, 외부 작성자, 작업 기록 승인 변경만**이다. 선행 PR은 본문에 `Depends-on: #N`. 검증 기록은 수정하지 말고 새 댓글로 남긴다. Production은 `production` 브랜치 릴리스 PR(소유자 병합)과 소유자 PC 배포로만 반영한다.
- 병렬: 활성 스레드는 4~6개 내외에서 시작해 **사용량·복잡도로 줄인다**: `get_session`의 5시간·7일 한도가 `allowed_warning`이면 신규 구현 스레드를 시작하지 않고(검증·병합·정체 복구만) 대기 PR을 먼저 정리, 한도 도달이면 진행 중 작업만 마무리. 같은 핵심 파일을 여러 스레드가 동시에 바꾸지 않게 작업 기록 `scope.files`로 조율한다. UI/UX는 구현 전 목표·완료 조건·흐름·상태별 화면·뷰포트·성능 예산을 적는다.
- 모델 배정 준수: 선택한 모델·Effort를 **스레드 생성 시 실제로 지정**한다(생략하면 프로젝트 기본 모델로 시작한다). 단순 작업을 `frontier` 등급으로 시작하지 않는다. 끝난 작업은 `model_assignment.outcome`을 적어 다음 선택에 쓴다.
- AI 호출 대체: 판단이 필요 없는 일(CI 판정, PR·작업 상태 집계, 병합 순서, 정체 진단, 테스트 요약)은 `ci-digest.mjs`·`merge-readiness.mjs`·`merge-watch.mjs`·`ops-brief.mjs`와 GitHub Actions가 한다. 이 도구로 얻는 결과를 AI가 GitHub 조회로 재현하지 않는다.
- 사용량: 확인 가능할 때만 구간 규칙(50/70/85/95%) 적용, 확인 불가면 미확인으로 기록. 사용량 확인용 반복 조회 금지. 유료 API·Runner·과금 서비스는 승인 없이 도입하지 않는다.
- 보고: 변화가 없으면 보고하지 않는다. 형식은 완료 / 검증 결과 / 차단 요소 / 사용자가 할 일.

# MJU Find 자율 작업 및 운영 안전 정책

아래 정책은 승인된 목표와 작업 범위 안에서 적용한다. 최신 사용자 지시와 플랫폼 권한 정책을 우선하며, 상시 허용 목록 자체가 새로운 Production 작업의 승인을 뜻하지 않는다.

## 자율 작업 원칙

- 승인된 목표와 범위 안에서 독립적으로 판단하고, 사소한 기술 판단·구현 방법에 대해 사용자에게 묻지 않는다. 합리적인 기본값을 고르고 결정과 근거를 보고서에 기록한다.
- 계획 → 구현 → 테스트 → 오류 수정 → 재검증 → Preview 배포를 중간 승인 없이 진행한다. 테스트가 실패하면 원인을 분석해 고치고 다시 검증한다.
- 이미 승인된 작업의 승인을 반복 요청하지 않는다. 일부가 차단돼도 독립 작업은 계속한다. 사용자 확인이 필요한 사항은 모아서 한 번에 묻는다.
- 시간이 오래 걸린다는 이유로 중단하거나 미루지 않는다. 플랫폼의 권한 정책이나 기존 보안 장치를 우회하지 않는다.

## 별도 승인 없이 진행할 수 있는 작업

해당 작업의 목적과 승인 범위 내에서 상시 허용한다: 저장소·운영 문서 분석, 구현 계획, 코드 수정·신규 파일, 리팩터링·오류 수정, 의존성 설치·업데이트, 단위·통합·회귀·보안 테스트, 로컬 서버·빌드, 작업 브랜치 생성·로컬 커밋·일반 원격 Push, Preview DB의 하위 호환 마이그레이션, Preview 전용 테스트 계정·데이터 생성과 자신이 만든 테스트 데이터의 검증·정리, Preview 배포·재배포, 운영 문서 작성·갱신, 기존 승인 정책에 따른 읽기 전용 백업·복원 검증, 승인된 범위의 로그·운영 상태 조회.

테스트 데이터는 생성 시점부터 ID와 경로를 기록하고, 기존 데이터와 구분하여 안전하게 정리한다.

## Production 배포 정책

사용자가 특정 릴리스의 Production 배포를 사전에 승인했다면 다음을 모두 충족할 때 추가 승인 없이 배포한다: 전체 필수 테스트 통과, Preview 검증 통과, 기존 기능·데이터와 호환, 보안 회귀 테스트 통과, 롤백 대상 확보, 필요한 백업·실제 복원 검증 완료, 기존 Production 접근 보호 정책 준수, 사전 승인된 DB 변경 범위 준수.

배포 이후에도 검증을 계속 수행하며, 문제가 있으면 승인된 롤백 절차에 따라 안전하게 대응한다.

## 반드시 별도 승인이 필요한 작업

- 사전 승인되지 않은 Production 배포·Production DB 마이그레이션
- 실제 Production 사용자 데이터 삭제·일괄 변경, Production DB 권한·RLS·GRANT·REVOKE 변경
- 인증 체계·접근 보호 정책의 중대한 변경, 비밀키·자격증명 변경
- 새로운 유료 서비스 도입·결제
- 강제 Push·Git 이력 파괴, 백업 원본의 임의 삭제
- 복구 불가능하거나 영향 범위가 불명확한 작업, 기존 보안 장치의 비활성화

## 수동 검증 정책

E2E·자동 브라우저 검증으로 가능한 한 대체하고, 로그인 검증은 승인된 Preview 테스트 계정을 쓴다. 실제 사용자 계정·인증 비밀키를 무단 사용하지 않는다. 직접 못 하는 사용자 검증은 다른 검증을 마친 뒤 요청하고, 필수 배포 조건이면 통과로 임의 판단하지 않으며, 기다리는 동안 독립 작업을 계속한다.

## 테스트 및 인수인계 정책

기존 테스트를 삭제·약화하거나 기대값·통과 기준을 바꿔 실패를 숨기지 않는다. 재사용 검증 스크립트는 Git 저장소에서 관리하고 실행 방법·환경·기준을 문서화한다. Claude Code와 Codex 사이에서 전환해도 같은 작업을 반복하지 않도록 작업 상태·미완료 항목·커밋·배포 상태를 문서에 기록한다.

## 보고 정책

일반 작업은 간결하게 완료 / 검증 결과 / 차단 요소 / 사용자가 할 일만 보고한다(2026-12-08 소유자 지시, 할 일이 없으면 그 사실만). 소유자 승인 요청(2026-12-21 소유자 지시, 영구): 실제 승인 가능 상태(현재 head용 요청 run, 사전 검사 통과, 승인 단계 대기)를 확인한 뒤 PR 페이지가 아니라 **Actions 승인 run 링크**를 준다. 승인 대기와 시스템 오류를 구분하고, 여러 건은 모아서 한 번에, 기다리는 동안 독립 작업은 계속한다. 작업 완료는 병합·Preview 배포·smoke 통과까지다(`node scripts/context/ops-brief.mjs`, [CLOUD-ONLY](docs/operations/CLOUD-ONLY.md) 4-2장). 전체 로그와 내부 과정은 필요할 때만 주고, 중요한 결정과 검증 근거는 저장소 문서·작업 기록에 남긴다. 배포·DB 변경 등 릴리스 작업을 마쳤을 때는 해당하는 것만 종합한다: 완료 작업, 수정 파일·커밋, 테스트·검증 결과, 자체 결정과 근거, 발견 문제와 해결, Preview·Production 상태, 성능 변화, 데이터 변경 여부, 미검증 항목·남은 위험, 롤백 방법, 다음 작업.
