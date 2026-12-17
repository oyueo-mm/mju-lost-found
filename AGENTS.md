<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# MJU Find 작업 시작점

새 세션은 아래 순서로 읽고 시작한다. 기존 대화 기록 없이 작업을 이어갈 수 있도록 상태는 문서에 남긴다.

1. `docs/PROJECT_CONTEXT.md` — 서비스 목적, 아키텍처, 기능, 결정 배경, 장애 사례, 정책 요약
2. `docs/operations/handover.md` — 현재 Production/Preview 배포 ID·커밋, DB 상태, 브랜치, 진행 중 운영 이슈, 승인 대기 항목
3. `docs/ROADMAP.md` — 우선순위, 보류 릴리스, 백로그
4. `docs/CLOUD_DEVELOPMENT.md`, `docs/CI_CD.md` — 클라우드 개발·검증, GitHub Actions 배포 체계
5. 작업 영역의 상세 문서: `docs/operations.md`, `docs/operations/*.md`

반드시 지킬 사실:

- 품질 게이트: `bash scripts/ci/verify.sh` (`--skip-install`, `--skip-build` 선택). 비밀값·DB 없이 동작한다.
- 저장소는 **공개**다. 비밀값·세션 쿠키·실사용자 정보·개인 사정을 커밋·문서·PR에 쓰지 않는다.
- GitHub 기본 브랜치이자 배포 계보는 `vercel`이다. `main`은 무관한 과거 이력이므로 병합·PR 대상으로 쓰지 않는다.
- Vercel은 GitHub와 연동되어 있지 않다. 배포는 `scripts/deployments/deploy.mjs`(로컬 CLI, 비상 수단) 또는 GitHub Actions(`docs/CI_CD.md`)로만 한다. 게이트를 우회하지 않는다.
- 에이전트는 GitHub 배포 승인(environment 승인, `pending_deployments`), PR 병합·리뷰 승인, Production 배포·롤백 워크플로 실행, Environments·Ruleset·시크릿·협업자·저장소 변수 변경을 하지 않는다(적격 PR의 auto-merge 켜기는 아래 "병합" 규칙). 클라우드 세션의 GitHub 권한은 소유자 계정과 같으므로, 이것들은 소유자가 직접 한다.
- 마이그레이션은 백업 → Preview → (승인) Production → 앱 배포 순서다. 원격 DB에 `prisma migrate dev/reset`, `db push`, `SET SESSION`을 쓰지 않는다.
- 작업을 마치면 `docs/operations/handover.md`의 현재 상태와 `docs/ROADMAP.md`를 갱신한다.

# 기술 의사결정 위임 (영구, 2026-12-17)

상세·우선: [DECISION-AUTHORITY](docs/operations/DECISION-AUTHORITY.md). 아래 정책과 다르면 이 절과 그 문서가 우선한다.

- 통합 운영 모델(총괄, Opus Medium)이 기술 의사결정 책임자다: 위험도 판단, 검증·보안 검토 배정, 하네스·권한 정책 개선, PR 병합 여부, 소유자에게 물을지 여부. 기술 판단을 소유자에게 묻지 않는다.
- 소유자에게는 [DECISION-AUTHORITY](docs/operations/DECISION-AUTHORITY.md) 11장 **소유자 결정(A 제품 방향·B 외부·신원·C 비용·비가역 데이터·개인정보 중대 변경·D 권한·경계·필수 검사·Production)**만, 결정·권장안·근거·영향·대안과 위험·소유자 조작 형식으로 모아 요청한다. 예약 경로(`scripts/ci/` 게이트, 보호 워크플로, `.claude/`, 관리 설정, 이 파일·CLAUDE.md, 경계 목록, 배포·DB 도구, `vercel.*`)는 소유자 병합. Production 출시 승인은 종전대로.
- 개인정보처리방침·이용약관 통상 개정과 개인정보 필드 변경은 위임이다(지침 10장): 아래 세 기록 + 보안 검토 `scope=`의 `privacy=routine`(필드를 추가하면 현행 처리방침이 이미 고지했다는 `privacy-policy=covered`도). 새 필드와 처리방침 변경을 함께 하면 수집 확대로 소유자 병합, 그 밖의 중대한 확대는 검토자가 `owner=privacy`로 올린다.
- 하네스 분석 도구·시험(세션이 자동·일상적으로 실행하는 코드, `scripts/cloud/managed/`, `scripts/context|dev|ci/`, `next.config.ts`, Setup script·PC 설치본은 예약), 의존성(레지스트리 버전만, 스크립트·overrides·다른 출처는 예약), 감사 통과 워크플로는 같은 HEAD의 `MJU-FIND-VERIFY risk=high … session=`, `MJU-FIND-SECURITY … owner=none session=`, 그 뒤의 `MJU-FIND-DECISION decision=merge … model=<Opus> session=`이 서로 다른 세션(구현 세션 제외)에서 나오면 병합 실행기가 병합한다(`node scripts/ci/decision.mjs brief --pr N`). 기록은 `mju-run record <verify|security|decision> --pr N …` 한 명령으로 게시한다(현재 HEAD·세션 자동, 자기 PR 거부).
- 이견은 그 세션의 재검증 pass나 독립 두 세션의 tie-break로만 풀고, 아니면 보류한다. 기록이 예약 등급을 지목하면 소유자에게 간다. 기록에는 자기 세션 ID를 적고, 자기 PR을 검증·검토·결정하지 않는다.
- 비PR 기술 판단은 작업 기록 `decisions[]`에 근거와 함께 남긴다. 위임 체계·경계 목록·게이트를 스스로 바꾸거나 우회하지 않는다(그런 변경은 소유자 병합).
- 결정 D 보강([HARDENING](docs/operations/HARDENING.md)): 클라우드 세션의 셸 명령은 네트워크 없는 격리에서 돌고 GitHub·npm은 고정 중개자를 거친다. 소유자 1회 설정 뒤에는 Ruleset 우회가 없고 `merge-guard`는 자동 병합 App만 게시하며, 소유자 병합 대상은 환경 `owner-approval`의 Approve로 병합된다. 무결성 감시가 검사 없는 병합을 감지하면 실행기가 동결된다. 에이전트는 이 장치를 끄거나 피하지 않는다.

# AI 자원·전달 정책 (영구, 2026-12-08)

새 스레드·재개·컨텍스트 압축·사용량 초기화·총괄 교체 뒤에도 적용한다. 상세: [AI-RESOURCE-POLICY](docs/operations/AI-RESOURCE-POLICY.md), [TOKEN-EFFICIENCY](docs/operations/TOKEN-EFFICIENCY.md), [DELIVERY-POLICY](docs/operations/DELIVERY-POLICY.md), [작업 기록](docs/tasks/README.md).

- 모델: 기본 Sonnet Medium. Opus High~XHigh는 고난도 연구·설계·심층 보안, Opus Medium은 총괄·주요 판단·통합 검토, Sonnet Low는 단순·반복·병합 준비, Haiku Low는 로그·상태·문서 정리. 스레드 생성 시 모델·Effort·근거를 명시하고, 시작·재개·압축 뒤 실제 모델을 확인해 작업 기록에 적는다. 확인할 수 없는 설정을 적용됐다고 보고하지 않는다.
- 작업 상태: `docs/tasks/<ID>.json`(`node scripts/context/task-state.mjs resume <ID>`). 대기 사유는 `ci`·`external_reply`·`dependency`·`user_action`으로 구분하고 사용자 조작만 총괄이 모아 보고한다. 이미 받은 승인·끝난 작업은 다시 요청하지 않는다.
- 폴링 금지: CI·PR·배포·사용자 조작을 `sleep`이나 반복 GitHub 조회로 기다리지 않는다. PR 구독 또는 `node scripts/ci/pr-events.mjs watch --agent-only`(Monitor)를 쓰고 턴을 끝낸다. 판정은 프로그램으로: `ci-digest.mjs`(실패만), `merge-readiness.mjs`, `merge-watch.mjs plan`, `delivery-metrics.mjs`. 성공 로그는 결과 줄만 본다.
- 컨텍스트: 필요한 문서·코드 구간만 읽고, 긴 로그·전체 diff·전체 로드맵을 싣지 않는다. 같은 SHA·같은 범위의 결과만 재사용한다. 커진 스레드는 작업 기록을 갱신하고 새 스레드로 넘긴다.
- 검증: 위험도(`scripts/ci/pr-risk.mjs`) low=필수 CI, medium=CI+대상 SHA 독립 검증, high=CI+심층 독립 검증+기존 승인 절차. 기록은 PR 댓글 `MJU-FIND-VERIFY sha=<40자리> risk=<..> result=pass blockers=0 scope=<..>`. 다른 SHA 승계는 PR 변경이 같다고 증명된 경우만.
- 병합: 에이전트는 병합 API·리뷰 승인을 쓰지 않는다. 병합은 필수 상태 `merge-guard`(현재 HEAD 판정)를 통과한 PR만, 소유자가 [AUTO-MERGE](docs/operations/AUTO-MERGE.md) 9-7장 1회 설정을 마친 뒤에는 `auto-merge.yml` 병합 실행기(`vercel`의 코드, App 토큰, 최신 `vercel`과의 merge-test 뒤 HEAD SHA 고정 병합)가 하고, 그 전에는 `merge-watch.mjs enable|drain --apply`로 GitHub auto-merge를 켠다. 자동 병합 대상(2026-12-16 소유자 정책): low = CI, medium(일반 기능·UI/UX·버그·SEO/GEO·성능) = CI + 독립 검증, high 앱 변경(개인정보·인증·보안·관리자·추가형 마이그레이션, `MJU_PREVIEW_ISOLATION=on`) = CI + high 심층 독립 검증, 보호 대상 외 워크플로 = `workflow-audit.mjs` 통과 + high 검증. **소유자 병합은 병합 정책 자체(`OWNER_MERGE_PATHS`·`scripts/ci/`·보호 워크플로), 권한 확대(`.claude/`·워크플로 권한·시크릿·트리거 확대), 보안 정책 완화, 비가역 데이터 변경(추가형 문장이 아닌 마이그레이션·기존 마이그레이션 수정), 비용(`vercel.json`), 의존성(`package.json`, 단 위 위임 절 조건을 갖추면 위임 병합), Production 배포, 외부 작성자, 작업 기록 승인 변경만**이다. 선행 PR은 본문에 `Depends-on: #N`. 검증 기록은 수정하지 말고 새 댓글로 남긴다(수정된 기록은 통과로 치지 않음). Production은 `production` 브랜치 릴리스 PR(소유자 병합)과 소유자 PC 배포로만 반영한다.
- 병렬: 활성 스레드 4~6개 내외(고정 상한 아님). 같은 핵심 파일을 여러 스레드가 동시에 바꾸지 않게 작업 기록 `scope.files`로 조율한다. UI/UX는 구현 전 목표·완료 조건·흐름·상태별 화면·뷰포트·성능 예산을 적는다.
- 사용량: 확인 가능할 때만 구간 규칙(50/70/85/95%) 적용, 확인 불가면 미확인으로 기록. 사용량 확인용 반복 조회 금지. 유료 API·Runner·과금 서비스는 승인 없이 도입하지 않는다.
- 보고: 변화가 없으면 보고하지 않는다. 형식은 완료 / 검증 결과 / 차단 요소 / 사용자가 할 일.

# MJU Find 자율 작업 및 운영 안전 정책

아래 정책은 승인된 목표와 작업 범위 안에서 적용한다. 최신 사용자 지시와 플랫폼 권한 정책을 우선하며, 상시 허용 목록 자체가 새로운 Production 작업의 승인을 뜻하지 않는다.

## 자율 작업 원칙

- 승인된 목표와 작업 범위 내에서 독립적으로 판단하고 작업한다.
- 사소한 기술적 판단, 구현 방법, 파일 수정, 테스트 실행 등에 대해 반복적으로 사용자에게 질문하지 않는다.
- 합리적인 기본값을 선택하고 결정 사항과 근거를 최종 보고서에 기록한다.
- 계획 수립 → 구현 → 테스트 → 오류 수정 → 재검증 → Preview 배포를 중간 승인 없이 진행한다.
- 테스트가 실패하면 원인을 분석하고 수정한 뒤 다시 검증한다.
- 이미 승인된 작업에 대해 동일한 승인을 반복 요청하지 않는다.
- 일부 작업이 차단되더라도 독립적으로 수행할 수 있는 다른 작업을 계속 진행한다.
- 사용자 확인이 필요한 사항은 가능한 한 모아서 한 번에 질문한다.
- 실제로 필요한 경우가 아니라면 중간 결과만 보고하고 작업을 종료하지 않는다.
- 단순히 시간이 오래 걸린다는 이유로 작업을 중단하거나 다음 세션으로 미루지 않는다.
- 플랫폼의 권한 정책이나 기존 보안 장치를 우회하지 않는다.

## 별도 승인 없이 진행할 수 있는 작업

해당 작업의 목적과 승인 범위 내에서 다음 작업을 상시 허용한다.

- 저장소 및 운영 문서 분석
- 구현 계획 수립
- 코드 수정 및 신규 파일 생성
- 리팩터링 및 오류 수정
- 의존성 설치 및 업데이트
- 단위·통합·회귀·보안 테스트
- 로컬 서버 실행 및 빌드
- 작업 브랜치 생성 및 로컬 커밋
- 해당 작업 브랜치의 일반적인 원격 Push
- Preview DB의 하위 호환 가능한 마이그레이션
- Preview 전용 독립 테스트 계정 및 데이터 생성
- 자신이 생성한 테스트 데이터의 검증 및 정리
- Preview 배포 및 재배포
- 운영 문서 작성 및 갱신
- 기존 승인 정책에 따른 읽기 전용 백업 및 복원 검증
- 조회 범위가 이미 승인된 로그와 운영 상태 확인

테스트 데이터는 생성 시점부터 ID와 경로를 기록하고, 기존 데이터와 구분하여 안전하게 정리한다.

## Production 배포 정책

사용자가 특정 릴리스의 Production 배포를 사전에 승인했다면 다음 조건을 모두 충족하는 경우 추가 승인 없이 배포한다.

- 전체 필수 테스트 통과
- Preview 검증 통과
- 기존 기능 및 데이터와 호환
- 보안 회귀 테스트 통과
- 롤백 대상 확보
- 필요한 백업 및 실제 복원 검증 완료
- 기존 Production 접근 보호 정책 준수
- 사전에 승인된 DB 변경 범위 준수

배포 이후에도 검증을 계속 수행하며, 문제가 있으면 승인된 롤백 절차에 따라 안전하게 대응한다.

## 반드시 별도 승인이 필요한 작업

- 사전에 승인되지 않은 Production 배포
- 사전에 승인되지 않은 Production DB 마이그레이션
- 실제 Production 사용자 데이터 삭제 및 일괄 변경
- Production DB 권한, RLS, GRANT, REVOKE 변경
- 인증 체계 및 접근 보호 정책의 중대한 변경
- 비밀키 및 자격증명 변경
- 새로운 유료 서비스 도입 및 결제
- 강제 Push, Git 이력 파괴
- 백업 원본의 임의 삭제
- 복구 불가능하거나 영향 범위가 불명확한 작업
- 기존 보안 장치의 비활성화

## 수동 검증 정책

- 가능한 경우 E2E 테스트와 자동 브라우저 검증으로 대체한다.
- 로그인 상태 검증은 승인된 Preview 테스트 계정을 활용한다.
- 실제 사용자 계정이나 인증 비밀키를 무단으로 사용하지 않는다.
- 직접 수행할 수 없는 사용자 검증은 다른 검증을 모두 마친 뒤 요청한다.
- 수동 검증이 필수 배포 조건이라면 통과한 것으로 임의 판단하지 않는다.
- 수동 검증을 기다리는 동안 독립적으로 진행할 수 있는 작업을 수행한다.

## 테스트 및 인수인계 정책

- 기존 테스트를 삭제하거나 약화하지 않는다.
- 실패를 숨기기 위해 기대값이나 통과 기준을 변경하지 않는다.
- 재사용 가능한 검증 스크립트는 임시 폴더가 아닌 Git 저장소에서 관리한다.
- 실행 방법, 환경 요구사항, 검증 기준을 문서화한다.
- Claude Code와 Codex 사이에서 작업을 전환하더라도 같은 작업을 불필요하게 반복하지 않도록 한다.
- 현재 작업 상태, 미완료 항목, 커밋, 배포 상태를 운영 문서에 기록한다.

## 보고 정책

일반 작업은 간결하게 완료 / 검증 결과 / 차단 요소 / 사용자가 할 일만 보고한다(2026-12-08 소유자 지시, 할 일이 없으면 그 사실만). 전체 로그와 내부 과정은 필요할 때만 주고, 중요한 결정과 검증 근거는 저장소 문서·작업 기록에 남긴다. 배포·DB 변경 등 릴리스 작업을 마쳤을 때는 아래 항목 중 해당하는 것을 종합해 보고한다.

- 완료한 작업
- 수정 파일 및 커밋
- 테스트 및 검증 결과
- 자체적으로 결정한 사항과 근거
- 발견한 문제와 해결 결과
- Preview 및 Production 배포 상태
- 성능 변화
- 데이터 변경 여부
- 미검증 항목 및 남은 위험
- 롤백 방법
- 다음 작업
