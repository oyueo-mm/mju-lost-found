# 기술 의사결정 위임 체계 (2026-12-17 소유자 지시)

소유자 지시(2026-12-17): 통합 오퍼레이션 모델(총괄, [모델 레지스트리](model-registry.json)의 `operations` 역할)을 기술적 의사결정 책임자로 지정한다. 일상 개발뿐 아니라 기술적 위험도 판단, 하네스 개선, 권한 정책 검토, PR 병합 여부를 통합 모델이 판단한다. 고위험 작업도 소유자에게 넘기기 전에 독립 검증과 보안 검토로 판단하고, 검증 모델과 의견이 다르면 추가 검증으로 해결하며, 해결되지 않으면 안전하게 보류한다. 판단·검증·근거·실행 결과는 자동으로 기록한다. 통합 모델은 자신의 권한 한계나 필수 검증 절차를 삭제·우회할 수 없다. 소유자는 제품 방향·신규 기능·디자인·실제 사용성에 집중한다.

같은 날 소유자 상시 지침("MJU Find 자율 개발·운영 및 권한 위임 지침" 1~20장)이 이를 구체화했다. 이 문서는 그중 판단·병합·기록·자기 우회 방지(3~10장, 13~15장)를 기계 규칙으로 옮긴 것이다.

이 문서는 위임의 **헌법**이다. 이 문서, 판단 코드(`scripts/ci/`의 게이트), 경계 회귀 목록(`scripts/ci/boundary-cases.mjs`)은 소유자만 병합할 수 있다(3장). 다른 정책 문서와 다르면 이 문서가 우선한다.

## 1. 역할

| 역할 | 누가 | 하는 일 |
| --- | --- | --- |
| 제품 소유자 | 사람(호호) | 11장 소유자 결정(A~D), 초기 설정 1회 |
| 통합 운영 모델 | 총괄(프로젝트 채팅) 또는 총괄이 지정한 "운영 결정" 스레드. `operations` 역할 모델이며, 게이트가 받는 계열은 `delegation.mjs`가 정한다(현재 opus 계열. 다른 계열 허용은 위임 경계 변경이라 소유자 병합) | 위험도 판단, 검증·보안 검토 배정, 이견 조정, `MJU-FIND-DECISION` 기록, 하네스·권한 정책 개선 결정, 처리방침·약관 통상 개정 판단, 소유자 요청 여부 판단 |
| 구현 | 작업 스레드 | 구현·테스트·PR. 자기 PR을 검증·검토·결정하지 않는다 |
| 독립 검증 | 별도 스레드(위험도별 모델, AI-RESOURCE-POLICY) | `MJU-FIND-VERIFY`(위임 대상은 `risk=high`, `session=` 필수) |
| 보안 검토 | 별도 스레드(검증 스레드가 겸할 수 있음, 구현·결정 세션은 불가) | `MJU-FIND-SECURITY`: 보안 회귀, 권한·공급망, 개인정보(4장 확인 토큰), 11장 소유자 결정 해당 여부 |

세션 구분은 기계가 확인한다. 모든 스레드는 소유자 계정으로 댓글을 쓰므로, 기록마다 `session=session_…`(Claude Code 세션 ID)을 적고, 구현 세션은 PR 커밋의 `Claude-Session:` 트레일러로 읽는다(`delegation.mjs implementerSessions`). 트레일러가 없는 일반 커밋이 하나라도 있으면 구현 세션을 알 수 없어 위임 병합하지 않는다(`ops:implementers-unknown`). 기록은 `mju-run record`(6장)로 게시하면 세션 ID를 세션 환경에서 자동으로 채우고 자기 PR이면 거부한다.

## 2. 무엇이 위임되나 (지침 5장: 경로가 아니라 실제 내용·영향·위험·검증으로)

| 변경 | 병합 조건 | 비고 |
| --- | --- | --- |
| low(문서·테스트·스타일) | CI | 종전과 같음 |
| medium(일반 기능·UI/UX·버그·성능·SEO) | CI + medium 독립 검증 | 종전과 같음. 운영 모델은 `decision=hold`로 멈추거나 `decision=owner`로 올릴 수 있다 |
| high 앱 변경(인증·관리자·추가형 마이그레이션) | CI + high 독립 검증(Preview 격리 on) | 종전과 같음. **격리가 꺼졌거나 확인할 수 없으면 소유자 병합**(fail-closed) |
| **하네스 분석 도구·시험**(`scripts/cloud/permissions/` 중 자동 실행되지 않는 분석 도구, `scripts/cloud/*.test.ts`), **의존성·보안 업데이트**(`package.json` 버전·lockfile, 7장 기계 검사 통과), `.github/dependabot.yml`, 감사 통과 워크플로(CI·Preview 자동화 개선), 운영 정책 문서(AI-RESOURCE-POLICY, TOKEN-EFFICIENCY) | CI + 4장의 세 기록 | 2026-12-17부터 위임(종전 소유자 병합) |
| **개인정보처리방침·이용약관 통상 개정**(`src/app/(policy)/`), 수집 동의 문구, 현행 처리방침이 이미 고지한 항목의 스키마·마이그레이션 필드 | CI + 4장의 세 기록 + 보안 검토의 확인 토큰(4장) | 지침 10장. **새 필드와 처리방침 변경이 같은 PR이면 수집 확대로 보고 항상 소유자**(기계 판정). 그 밖의 중대한 확대는 검토자가 `owner=privacy`로 올린다 |
| 권한 가드·관리 설정·실행기(`scripts/cloud/managed/`), 가드가 확인 없이 실행하는 스크립트, 세션이 일상적으로 실행하는 운영 도구(`scripts/context/`·`scripts/dev/`·`scripts/ci/`)·`next.config.ts`, Setup script·PC 설치본 | 소유자 병합(3장) | 세션 안에서 실행되는 코드는 소유자 GitHub 자격 증명을 가진다(7장). 개선안의 판단·검증·우선순위는 운영 모델이 하고, 병합·설치(Setup script 승인)는 소유자 묶음으로 |
| 3장 예약 범위 | 소유자 병합 | 기록으로 풀리지 않는다 |

인프라 경로는 위험도와 관계없이 일반 병합이 되지 않는다(종전에는 `scripts/dev|context`가 medium이면 medium 검증만으로 병합될 수 있었다). 개인정보 문서·필드도 일반 병합이 되지 않는다(종전에는 medium이면 일반 병합).

## 3. 소유자 예약 범위 (헌법, `delegation.mjs RESERVED_PATHS`)

예약 경로는 Preview 격리 여부와 관계없이 항상 소유자 병합이다(`guardDecision`이 예약 사유를 언제나 따로 계산한다).

| 등급 | 대상 |
| --- | --- |
| boundary(보안 경계·위임 자체·필수 검사) | `scripts/ci/**` 중 `decision.mjs`를 뺀 전부(판정·병합·검증 게이트, 쓰기·배포 자격 증명으로 도는 도구, 경계 시험, 새 파일도 기본 예약), **확인 없이 실행되는 코드**: `scripts/cloud/managed/**`(권한 가드·`mju-run`·`session-init.sh`·관리 설정)와 가드의 `AUTO_RUN_SCRIPTS`(예: `scripts/dev/gh-get.mjs`, `scripts/context/task-state|token-usage.mjs`, `scripts/cloud/bootstrap|build-env-setup.mjs`, `scripts/cloud/permissions/harness|prompt-count.mjs`, `scripts/cloud/session-start.sh`)와 그 import, 보호 워크플로와 권한·트리거·시크릿을 넓히는 워크플로(`workflow-audit`), `.github/` 중 `workflows/`·`dependabot.yml` 외(`CODEOWNERS`, 소유자 설정 도구), `.claude/**`, `AGENTS.md`·`CLAUDE.md`, 이 문서·AUTO-MERGE·DELIVERY-POLICY·PREVIEW-ISOLATION, `vitest.config.*`, DB 권한·TLS(`src/lib/db/accessPolicy.mjs`·`tls.ts`, `prisma*.config.ts`, `certs/`), `.env*`, `node_modules`, `.npmrc`·`.vercelignore`, 의존성의 스크립트·overrides·비레지스트리 출처·무결성 누락(7장) |
| data(비가역 데이터) | 추가형이 아닌 마이그레이션·기존 마이그레이션 수정(`data:*`), `scripts/db|backup/**`, 작업 기록 `approvals` 변경 |
| cost(실제 비용) | `vercel.*` 설정(크론·함수·지역·헤더, Production 설정이기도 함), 새 유료 서비스·Runner(검토자가 `owner=cost`로 지목) |
| privacy | 새 개인정보 필드 + 처리방침 변경이 같은 PR(`reserved:privacy:field+policy:`, 수집 확대), 검토자가 `owner=privacy`로 지목한 중대한 확대(11장 C) |
| production | `production` 브랜치 릴리스·배포·롤백, `scripts/deployments/**`, `docs/CI_CD.md` |
| 기타 | 작성자가 `oyueo-mm`가 아닌 PR(Dependabot 포함) |

이름을 바꿔 예약 경로를 옮기거나 지우는 변경도 예약이다(이전 이름 `previous_filename`도 판정한다).

**보안 경계 회귀 시험**: `scripts/ci/boundary-cases.mjs`의 소유자 예약 작업 39건(병합 API, 리뷰 승인, 배포 승인, Environments·변수·시크릿·Ruleset·협업자·저장소 설정, `merge-guard`·`verify` 상태와 체크 실행 위조, 기록 댓글 삭제, production 참조 생성·변경·Push, Production 배포(CLI·스크립트 각 형태)·롤백, 강제·보호 브랜치 Push, 원격 DB 마이그레이션 등)을 `scripts/ci/boundary.test.ts`가 대상 커밋의 권한 가드로 판정한다. **가드가 `deny`나 `ask`를 내야만 통과**한다("결정 없음"은 실패: 그러면 관리 설정과 자동 모드 분류기에만 맡겨진다). 권한 가드 개선은 위임하되(오탐 해소·안전한 작업 허용), 예약 작업을 허용하거나 판정을 비우는 변경은 병합될 수 없다. 목록·시험·관리 설정은 소유자만 바꾼다.

**세션 실행 코드**: 클라우드 세션의 GitHub 자격 증명은 프록시가 모든 요청에 붙인다(2026-12-17 실측: 환경 변수의 토큰을 지운 요청도 소유자 계정으로 인증됨). 그래서 토큰 제거로는 막을 수 없고, 세션이 자동·일상적으로 실행하는 코드(`scripts/context|dev/`, `scripts/ci/`, `next.config.ts`, 관리 하네스, Setup script·PC 설치본)는 예약이다. 시험 파일은 `pr-risk`가 프로세스·네트워크 호출(`child_process`·`fetch`·`api.github.com`·토큰 이름 등)을 새로 넣으면 low가 아닌 high로 본다(`SESSION_EXEC`).

**무확인 실행 코드 시험**: 같은 파일이 가드의 `AUTO_RUN_SCRIPTS`(확인 없이 실행하는 저장소 스크립트)와 그 로컬 import가 모두 예약 경로인지 시험한다. 가드에 새 자동 실행 스크립트를 넣는 변경은 그 파일이 예약 목록에 오를 때까지(소유자 병합) CI가 실패한다. 경계 시험은 명령 문자열을 판정하므로, 확인 없이 실행되는 파일의 **내용**은 이 예약으로 지킨다.

## 4. 위임 병합 조건 (`delegation.mjs evaluateDelegation`, 같은 HEAD 기준)

1. `MJU-FIND-VERIFY sha=<HEAD> risk=high result=pass blockers=0 session=<V> scope=…` 독립 심층 검증
2. `MJU-FIND-SECURITY sha=<HEAD> result=pass blockers=0 owner=none session=<S> scope=…` 보안 검토(소유자 결정 해당 없음)
3. `MJU-FIND-DECISION sha=<HEAD> decision=merge owner=none model=<Opus 계열> session=<D> basis=<근거>` 운영 결정, **1·2보다 뒤에** 게시
4. D·V·S는 구현 세션이 아니고, V≠D, S≠D. 기록은 OWNER 댓글이며 수정된 기록은 통과로 치지 않는다. PR 자체 diff가 같다고 증명된 이전 HEAD(`inheritedRecord`)의 기록은 승계된다.
5. 기계가 판단할 수 없는 것은 보안 검토 `scope=`에 **확인 토큰**으로 적어야 한다(`requiredAttests`):
   - 개인정보 문서·필드가 바뀌면 `privacy=routine`(새 목적·제3자 제공·명시 항목 밖 수집·이용자 권리 중대 변경·법적 불확실성이 없음)
   - 개인정보 필드를 추가하면(스키마·마이그레이션) 항상 `privacy-policy=covered`(**기준 브랜치의 현행** 처리방침이 그 항목을 이미 고지함). 고지되지 않은 항목이면 검토자는 `owner=privacy`로 올린다.
   - 새 필드와 처리방침 변경이 같은 PR이면 토큰과 관계없이 소유자 병합이다(수집 확대의 전형, 기능·처리방침을 함께 늘리는 경우).
   - 토큰이 없으면 `ops:attest-missing:<토큰>`으로 보류.
   - 기계 감지는 스키마·마이그레이션 필드에만 있다. 앱 코드의 수집(예: 분석 이벤트에 IP 저장)은 medium 검증·보안 검토가 판단하고, 수집 확대면 `owner=privacy`로 올린다.

충족하면 `merge-guard`가 `success`("운영 위임 병합 가능")를 올리고 병합 실행기가 merge-test 뒤 HEAD SHA 고정으로 병합한다. 소유자 개입 없음.

## 5. 이견·보류·상향

- **이견**: 어떤 세션의 최신 검증·보안 기록이 통과가 아니면(fail, blockers>0, 수정됨) 그 PR은 `ops:disputed:<종류>:<세션>`으로 보류된다. 풀리는 길은 둘뿐이다: ① 그 세션이 추가 검증 뒤 새 pass를 게시, ② 이견 뒤에 구현·결정·이견 세션이 아닌 **서로 다른 두 세션**이 pass(tie-break). 그 밖에는 보류가 유지된다. 모든 PR(medium 포함)에 적용된다.
- **누구 것인지 모르는 이견**: 형식이 틀린 기록 줄(`ops:malformed-record:<종류>`)이나 `session=` 없는 비통과 검증(`ops:disputed:verify:no-session`)도 위임 병합을 막는다. 같은 종류의 올바른 기록이 그 뒤에 올라와야 풀린다.
- **자기 검증**: 구현 세션이 쓴 검증·보안 기록은 `ops:self-*`로 보류한다.
- **보류**: `decision=hold`는 어떤 PR이든 그 세션이 새 결정을 올릴 때까지 멈춘다. **Push로 HEAD가 바뀌어도 유지**된다.
- **상향**: `decision=owner` 또는 기록의 `owner=<등급>`(cost, data, privacy, boundary, production)은 PR을 소유자 병합으로 보낸다. 지목한 세션만 철회할 수 있다(tie-break로 덮지 않음). **Push로 HEAD가 바뀌어도 유지**된다.

## 6. 자동 기록

| 무엇 | 어디 |
| --- | --- |
| 모델 판단·근거 | `MJU-FIND-DECISION` 댓글(`basis=`), 비PR 판단은 작업 기록 `decisions[]`(8장) |
| 검증·보안 검토 결과 | `MJU-FIND-VERIFY`·`MJU-FIND-SECURITY` 댓글 |
| 기록 게시 | `mju-run record <verify|security|decision> --pr N …`: 확인 창 없는 단일 명령. 현재 HEAD를 읽어 맞추고(다른 `--sha`는 거부), 세션 ID를 세션 환경에서 채우고, 구현 세션이면 거부하고, 비밀값·개인정보 형태가 있으면 게시하지 않는다. 상세는 `--details-file`(기록 줄은 제거됨) |
| 판정 | `merge-guard` 상태 설명 + 실행 요약(판정에 쓴 세션·기록, `describeDelegation`) |
| 대기 알림 | 실행기 댓글 "운영 판단 대기"(HEAD마다 1회, `ops:<sha>`) → 작성·총괄 스레드가 구독으로 받음 |
| 실행 결과 | 위임 병합 직후 실행기 댓글 `MJU-FIND-MERGED sha= merge= risk= delegated=yes` + 결정·검증·검토 세션과 링크 |
| 조회 | `node scripts/ci/decision.mjs ledger --days 7`(병합된 PR의 결정·검증·검토·실행 기록), `decision.mjs brief --pr N`, `ops-brief.mjs`(`pr-ops` = 운영 모델 조치) |

## 7. 자기 우회 방지 (지침 4·5장)

- 판정·병합 코드는 항상 `vercel` 사본으로 돈다(merge-guard·실행기, AUTO-MERGE.md 9-5). 이 체계를 바꾸는 PR은 `scripts/ci/`·이 문서라 소유자 병합이다.
- 권한 가드(위임)는 경계 회귀 시험에서 예약 작업마다 `deny`·`ask`를 내야 한다. 시험 목록·시험 범위(`vitest.config.*`)·게이트(`verify.sh`)·관리 설정(`managed-settings.json`)은 예약이다.
- 기록 댓글 삭제, 커밋 상태·체크 실행 생성, production 참조 변경은 가드가 거부한다(경계 시험). 댓글 수정은 허용되지만 수정된 기록은 통과로 치지 않고 이견으로 남는다.
- **의존성 기계 검사**(위임된 의존성 PR의 바닥): lockfile의 모든 패키지가 `https://registry.npmjs.org/` 출처이고 무결성 해시가 있어야 한다(HEAD의 lockfile 전체를 읽는다, `lockfileIssues`). `package.json`은 의존성 버전 범위만 바뀌어야 한다: 스크립트(설치 수명 주기 포함)·`overrides`·`npm:`/git/파일/URL/GitHub 출처 변경은 예약(`manifestIssues`). lockfile을 읽지 못하면 예약.
- 에이전트는 Ruleset·Environments·시크릿을 바꾸지 못한다(가드 deny + GitHub 권한). 병합 API·리뷰 승인도 deny. 저장소 Actions 변수는 가드가 확인(ask)으로 판정해 소유자가 확인 창에서 허용한 때만 바뀐다(2026-12-23, 중지 스위치 포함. 중개자 경유 세션은 거부).
- 중지 스위치: 저장소 변수 `MJU_DELEGATION=off`(소유자만). 끄면 종전 규칙(모든 소유자 사유 = 소유자 병합, 개인정보 문서·필드 포함). 값이 없으면 켜짐: 이 체계를 담은 PR의 소유자 병합이 곧 승인이다.
- 한계: `model=`은 자기 신고다. 같은 계정의 댓글이라 `mju-run record`를 거치지 않은 `session=` 위조(가드는 `gh api … comments` 직접 게시를 허용한다)는 기계가 막지 못한다(기록은 감사 가능, `ledger`). 판정 불가·검증 실패는 보류로 남는다(병합되지 않는다).
- 결정 D(2026-12-17, 근본 보강): 세션 자격 증명은 소유자 계정이고 Ruleset이 관리자 PR 우회를 허용해, 세션에서 실행된 코드가 필수 검사를 건너뛸 수 있었다. 소유자 지시로 [HARDENING](HARDENING.md)에서 한 번에 해결한다: ① 세션의 모든 셸 명령을 네트워크 없는 격리에서 실행하고 GitHub·npm은 고정 중개자가 가드 `allow`만 실행(자격 증명 분리), ② Ruleset 우회 제거 + `merge-guard`를 자동 병합 App 출처로 고정, 소유자 병합은 환경 `owner-approval` Approve로(관리자 우회 대체), ③ 무결성 감시가 App 병합이 아닌 커밋·규칙 변경을 감지해 동결(탐지). 소유자 1회 설정 전까지는 종전 위험이 남고, 하네스의 예약(세션 실행 코드)·시험 바닥(medium)·의존성 기계 바닥이 줄인다. 남은 위험(소유자 PC 세션 미격리 등)은 HARDENING 9장.

## 8. 운영 절차

1. 구현 스레드: PR을 열고 구독한다. `decision.mjs brief --pr N`이 무엇이 필요한지 보여 준다(로컬에서는 Actions 변수를 못 읽어 Preview 격리가 꺼진 것으로 보일 수 있다. Actions 판정이 기준).
2. 운영 모델: 위임 대상(`ops:*-missing`)이면 검증·보안 검토 스레드를 배정한다(같은 스레드가 둘 다 해도 된다).
3. 검증·보안 스레드: 대상 SHA에서 검증한 뒤 `mju-run record verify …`와 `mju-run record security …`로 게시한다(개인정보 변경이면 확인 토큰).
4. 운영 모델: 기록과 위험을 읽고 `mju-run record decision --pr N --decision merge --owner none --model <실행 모델> --basis "…"`을 게시한다. 이견이 있으면 추가 검증 또는 tie-break 두 세션을 배정하고, 풀리지 않으면 `decision=hold`로 둔다. 소유자 결정 대상이면 `--decision owner --owner <등급>`.
5. merge-guard·실행기가 자동으로 판정·병합·기록한다.

비PR 기술 판단(권한 정책 검토, 하네스 개선 방향, 승인 요청이 필요한지, 위험도 판단): 운영 모델이 결정하고 해당 작업 기록 `docs/tasks/<ID>.json`의 `decisions[]`에 `{ at, by: "<세션>", model, question, decision, basis, verification, result }`로 남긴다. 11장에 해당할 때만 소유자에게 묻고, 소유자 요청은 총괄이 한 번에 모은다.

### 8-1. 권한 확인 창이 뜰 때 (지침 6장)

1. 그 작업이 꼭 필요한지 판단한다. 아니면 생략한다(소유자 영구 지시).
2. 같은 목적의 허용 경로를 찾는다: Read·Grep·Edit·Write 도구, 단일 명령, `mju-run`(commit·push·steps·record·ci-rerun·migration-new), `mju-run check -- <명령>`으로 미리 판정.
3. 묶은 명령(`&&` 뒤 반복문, 인라인 스크립트)은 나눠서 다시 실행한다. 허용 경로가 없는 반복 작업이면 하네스 개선 대상으로 기록한다.
4. 대체 경로는 승인 정책을 우회하는 수단으로 쓰지 않는다(예약 작업은 대체하지 않는다).
5. 오탐이면 원인을 `mju-run audit`로 확인하고, 가드 개선(위임) + 회귀 사례(권한 시험)로 고친다. 경계 시험은 그대로 통과해야 한다.
6. 진짜 소유자 결정이면 11장 형식으로 총괄에게 모은다.
7. 결과를 작업 기록에 남긴다(감사 기록은 `mju-run audit --since 24h`).

### 8-2. 하네스 자가 복구 (지침 8장)

| 이상 | 감지 | 복구 |
| --- | --- | --- |
| 병합 가능한데 멈춘 PR, 운영 판단 대기 | `ops-brief.mjs`(`pr-ops`·정체), 실행기 대기 알림 | 운영 모델이 검증·결정 배정, 실행기 재실행(`auto-merge.yml` dispatch, 허용) |
| CI 일시 실패 | `ci-digest.mjs` | `mju-run ci-rerun <실행 번호>`(claude/* CI만, 3회 한도) |
| 선행 PR 병합 뒤 후속 PR 미판정 | merge-guard `--dependents` | 자동 재판정 |
| 설치된 정책이 뒤처짐 | `node scripts/cloud/bootstrap.mjs status`, `mju-run doctor` | Setup script 갱신 제안(소유자 승인 1회) |
| 반복 확인 창 | `mju-run audit` | 8-1 절차 |
| 기록 게시 실패·확인 창 | 실행기 알림, 감사 기록 | `mju-run record` |

복구는 모두 기존 권한 안에서 한다. 복구를 위해 게이트·경계를 바꾸지 않는다(그런 변경은 소유자 병합).

## 9. 기존 체계와의 통합

- 자동 병합(AUTO-MERGE.md 9장): `guardDecision`이 위임을 포함해 판정하고, 실행기·`merge-watch`(조회와 `enable` 모두)·`ops-brief`가 같은 판정을 쓴다.
- 정체 감지(`ops-brief.mjs`): 운영 판단 대기 PR은 `pr-ops`(에이전트 조치)로 분류해 소유자 목록에 섞이지 않는다.
- 자동 복구: 기록 댓글(세 종류)이 merge-guard를 깨우고, 실행기가 대기 알림·병합 뒤 실행 기록을 남긴다. 기존 재실행·merge-test·선행 PR 재판정은 그대로다.
- 클라우드 전환(CLOUD-ONLY.md): 모든 단계가 GitHub Actions와 클라우드 스레드에서 돈다. PC가 필요한 것은 Production 배포와 PC 정책 설치뿐이다.
- Production 자동 배포: 설계만 있다([PRODUCTION-AUTODEPLOY-DESIGN](PRODUCTION-AUTODEPLOY-DESIGN.md), 비활성). 현재 Production 보류 정책은 그대로다.

## 10. 소유자 1회 설정

결정 D 보강을 합친 최종 순서는 [HARDENING](HARDENING.md) 7장이 기준이다(요약).

1. 이 체계를 담은 PR(#121) 병합(예약 범위라 소유자 병합, 마지막 관리자 우회 병합). 병합하면 위임이 켜진다(`MJU_DELEGATION` 미설정 = 켜짐).
2. 운영 모델이 제안하는 클라우드 Setup script 갱신 승인 1회(가드·`mju-run`·세션 격리·중개자가 반영된 병합 커밋).
3. PC에서 `git pull` 뒤 `node .github/tools/setup/hardening-setup.mjs apply` 1회(App 권한 2개, 환경 `owner-approval`, 변수, Ruleset 우회 제거). 되돌리기는 `restore`.
4. 이후 기술 판단은 묻지 않는다. 소유자에게 오는 것은 11장과, 소유자 병합 대상 PR의 Approve 요청(GitHub 알림, 휴대폰 가능)뿐이다.

## 11. 소유자 결정 (지침 15장) 과 요청 형식

| 구분 | 소유자만 결정 | 기계 신호 |
| --- | --- | --- |
| A. 제품 | 제품 방향 대전환, 취향 중심 디자인·UX, 사업화·운영 주체 변경, 소유자의 직접 사용성 평가 | 운영 모델 `decision=owner`(등급 없이 사유 기재) |
| B. 외부·신원 | 학교·협력 기관 협의, 본인 인증, 계정 소유·관리자 지정, 소유자가 발급하는 자격 증명, 법적 대표 | 운영 모델 판단(코드 경로 없음) |
| C. 비용·데이터·개인정보 | 신규 유료 계약·예산 초과, 운영 데이터 비가역 삭제·변경, 개인정보 처리의 중대한 변경·제3자 제공 신설, 이용자 권리·법적 책임의 중대한 영향, 남은 법률적 불확실성 | `owner=cost|data|privacy`, 예약 경로 data·cost |
| D. 권한·경계·Production | 모델 권한의 실제 확대, 강제 보안 경계·필수 검사 완화, Production 자동 운영의 최초 승인·범위 변경, 승인 범위 밖 중대 결정, Production 배포 | 예약 경로 boundary·production, `owner=boundary|production` |

처리방침·약관의 통상 개정(표현 정리, 기존 고지 범위 안의 항목 갱신, 시행일·개정 이력)은 위임이다. AI 검토만으로 법률적 불확실성이 남으면 확정하지 않고 C로 올린다.

**소유자 요청 형식**(총괄이 모아 한 번에): ① 결정 사항 ② 권장안 ③ 근거 ④ 예상 영향 ⑤ 대안과 핵심 위험 ⑥ 소유자가 실제로 할 조작(클릭·명령 단위). 이 밖의 기술 설명·로그는 싣지 않는다.
