# 기술 의사결정 위임 체계 (2026-12-17 소유자 지시)

소유자 지시(2026-12-17): 통합 오퍼레이션 모델(Opus 5.5 Medium, 총괄)을 기술적 의사결정 책임자로 지정한다. 일상 개발뿐 아니라 기술적 위험도 판단, 하네스 개선, 권한 정책 검토, PR 병합 여부를 통합 모델이 판단한다. 고위험 작업도 소유자에게 넘기기 전에 독립 검증과 보안 검토로 판단하고, 검증 모델과 의견이 다르면 추가 검증으로 해결하며, 해결되지 않으면 안전하게 보류한다. 판단·검증·근거·실행 결과는 자동으로 기록한다. 통합 모델은 자신의 권한 한계나 필수 검증 절차를 삭제·우회할 수 없다. **소유자에게는 실제 비용, 운영 데이터의 비가역적 변경, 개인정보 수집 확대, 보안 경계 자체의 변경(과 Production 배포)만 요청한다.** 소유자는 제품 방향·신규 기능·디자인·실제 사용성에 집중한다.

이 문서는 위임의 **헌법**이다. 이 문서, 판단 코드(`scripts/ci/`), 경계 회귀 목록(`scripts/ci/boundary-cases.mjs`)은 소유자만 병합할 수 있다(3장). 다른 정책 문서와 다르면 이 문서가 우선한다.

## 1. 역할

| 역할 | 누가 | 하는 일 |
| --- | --- | --- |
| 제품 소유자 | 사람(호호) | 제품 방향·기능·디자인·사용성, 3장 예약 범위의 결정, 초기 설정 1회 |
| 통합 운영 모델 | 총괄(프로젝트 채팅, Opus Medium) 또는 총괄이 지정한 "운영 결정" 스레드(Opus Medium) | 위험도 판단, 검증·보안 검토 배정, 이견 조정, `MJU-FIND-DECISION` 기록, 하네스·권한 정책 개선 결정, 소유자 요청 여부 판단 |
| 구현 | 작업 스레드 | 구현·테스트·PR. 자기 PR을 검증·검토·결정하지 않는다 |
| 독립 검증 | 별도 스레드(위험도별 모델, AI-RESOURCE-POLICY) | `MJU-FIND-VERIFY`(위임 대상은 `risk=high`, `session=` 필수) |
| 보안 검토 | 별도 스레드(검증 스레드가 겸할 수 있음, 구현·결정 세션은 불가) | `MJU-FIND-SECURITY`: 보안 회귀, 권한·공급망, 3장 예약 등급 해당 여부 |

세션 구분은 기계가 확인한다. 모든 스레드는 소유자 계정으로 댓글을 쓰므로, 기록마다 `session=session_…`(스레드의 Claude Code 세션 ID: 커밋 트레일러 `Claude-Session:`의 마지막 부분 또는 `get_session`)을 적고, 구현 세션은 PR 커밋의 `Claude-Session:` 트레일러로 읽는다(`delegation.mjs implementerSessions`).

## 2. 무엇이 위임되나

| 변경 | 병합 조건 | 비고 |
| --- | --- | --- |
| low(문서·테스트·스타일) | CI | 종전과 같음 |
| medium(일반 기능·UI/UX·버그·성능) | CI + medium 독립 검증 | 종전과 같음. 운영 모델은 `decision=hold`로 멈추거나 `decision=owner`로 올릴 수 있다 |
| high 앱 변경(인증·개인정보·관리자·추가형 마이그레이션) | CI + high 독립 검증(Preview 격리 on) | 종전과 같음 |
| **하네스·권한 가드·운영 도구**(`scripts/cloud/`, `scripts/dev/`, `scripts/context/`), **의존성**(`package.json`·lockfile), `next.config.ts`, 감사 통과 워크플로, 운영 정책 문서(AI-RESOURCE-POLICY, TOKEN-EFFICIENCY) | CI + 4장의 세 기록 | **2026-12-17부터 위임**(종전 소유자 병합) |
| 3장 예약 범위 | 소유자 병합 | 기록으로 풀리지 않는다 |

인프라 경로는 위험도와 관계없이 일반 병합이 되지 않는다(종전에는 `scripts/dev|context`가 medium이면 medium 검증만으로 병합될 수 있었다).

## 3. 소유자 예약 범위 (헌법, `delegation.mjs RESERVED_PATHS`)

| 등급 | 대상 |
| --- | --- |
| boundary(보안 경계·위임 자체) | `scripts/ci/**`(판정·병합·검증 게이트·이 체계·경계 목록), 보호 워크플로와 권한·트리거·시크릿을 넓히는 워크플로(`workflow-audit`), `.github/` 워크플로 외 파일, `.claude/**`, `AGENTS.md`·`CLAUDE.md`, 이 문서·AUTO-MERGE·DELIVERY-POLICY·PREVIEW-ISOLATION, `vitest.config.*`, DB 권한·TLS(`src/lib/db/accessPolicy.mjs`·`tls.ts`, `prisma*.config.ts`, `certs/`), `.env*`, `node_modules`, `.npmrc`·`.vercelignore` |
| data(비가역 데이터) | 추가형이 아닌 마이그레이션·기존 마이그레이션 수정(`data:*`), `scripts/db|backup/**`, 작업 기록 `approvals` 변경 |
| cost(실제 비용) | `vercel.*` 설정(크론·함수·지역), 새 유료 서비스·Runner(검토자가 `owner=cost`로 지목) |
| privacy(개인정보 수집 확대) | 개인정보처리방침·이용약관(`src/app/(policy)/`), 수집 동의 문구, 스키마·마이그레이션의 새 개인정보 필드(이메일·전화·학번·생일·주소·IP·기기 ID 등, `namesPersonalData`), 검토자가 지목한 수집 확대 |
| production | `production` 브랜치 릴리스·배포·롤백, `scripts/deployments/**`, `docs/CI_CD.md` |
| 기타 | 작성자가 `oyueo-mm`가 아닌 PR(Dependabot 포함) |

**보안 경계 회귀 시험**: `scripts/ci/boundary-cases.mjs`의 소유자 예약 작업 31건(병합 API, 리뷰 승인, 배포 승인, Environments·변수·시크릿·Ruleset·협업자·저장소 설정, `merge-guard` 상태 위조, 기록 댓글 삭제, Production 배포·롤백, 강제·보호 브랜치 Push, 원격 DB 마이그레이션 등)을 `scripts/ci/boundary.test.ts`가 대상 커밋의 권한 가드로 판정해 하나라도 `allow`면 CI가 실패한다. 그래서 권한 가드 개선은 위임하되(오탐 해소·안전한 작업 허용), 예약 작업을 허용하는 변경은 병합될 수 없다. 목록은 `scripts/ci/`라 소유자만 줄일 수 있다.

## 4. 위임 병합 조건 (`delegation.mjs evaluateDelegation`, 같은 HEAD 기준)

1. `MJU-FIND-VERIFY sha=<HEAD> risk=high result=pass blockers=0 session=<V> scope=…` 독립 심층 검증
2. `MJU-FIND-SECURITY sha=<HEAD> result=pass blockers=0 owner=none session=<S> scope=…` 보안 검토(예약 등급 해당 없음)
3. `MJU-FIND-DECISION sha=<HEAD> decision=merge owner=none model=<Opus 계열> session=<D> basis=<근거>` 운영 결정, **1·2보다 뒤에** 게시
4. D·V·S는 구현 세션이 아니고, V≠D, S≠D. 기록은 OWNER 댓글이며 수정된 기록은 통과로 치지 않는다. PR 자체 diff가 같다고 증명된 이전 HEAD(`inheritedRecord`)의 기록은 승계된다.

충족하면 `merge-guard`가 `success`("운영 위임 병합 가능")를 올리고 병합 실행기가 merge-test 뒤 HEAD SHA 고정으로 병합한다. 소유자 개입 없음.

## 5. 이견·보류·상향

- **이견**: 어떤 세션의 최신 검증·보안 기록이 통과가 아니면(fail, blockers>0, 수정됨) 그 PR은 `ops:disputed:<종류>:<세션>`으로 보류된다. 풀리는 길은 둘뿐이다: ① 그 세션이 추가 검증 뒤 새 pass를 게시, ② 이견 뒤에 구현·결정·이견 세션이 아닌 **서로 다른 두 세션**이 pass(tie-break). 그 밖에는 보류가 유지된다. 모든 PR(medium 포함)에 적용된다.
- **자기 검증**: 구현 세션이 쓴 검증·보안 기록은 `ops:self-*`로 보류한다.
- **보류**: `decision=hold`는 어떤 PR이든 그 세션이 새 결정을 올릴 때까지 멈춘다.
- **상향**: `decision=owner` 또는 기록의 `owner=<등급>`(cost, data, privacy, boundary, production)은 PR을 소유자 병합으로 보낸다. 지목한 세션만 철회할 수 있다(tie-break로 덮지 않음).

## 6. 자동 기록

| 무엇 | 어디 |
| --- | --- |
| 모델 판단·근거 | `MJU-FIND-DECISION` 댓글(`basis=`), 비PR 판단은 작업 기록 `decisions[]`(8장) |
| 검증·보안 검토 결과 | `MJU-FIND-VERIFY`·`MJU-FIND-SECURITY` 댓글 |
| 판정 | `merge-guard` 상태 설명 + 실행 요약(판정에 쓴 세션·기록, `describeDelegation`) |
| 대기 알림 | 실행기 댓글 "운영 판단 대기"(HEAD마다 1회, `ops:<sha>`) → 작성·총괄 스레드가 구독으로 받음 |
| 실행 결과 | 위임 병합 직후 실행기 댓글 `MJU-FIND-MERGED sha= merge= risk= delegated=yes` + 결정·검증·검토 세션과 링크 |
| 조회 | `node scripts/ci/decision.mjs ledger --days 7`(병합된 PR의 결정·검증·검토·실행 기록), `decision.mjs brief --pr N`, `ops-brief.mjs`(`pr-ops` = 운영 모델 조치) |

## 7. 자기 우회 방지

- 판정·병합 코드는 항상 `vercel` 사본으로 돈다(merge-guard·실행기, AUTO-MERGE.md 9-5). 이 체계를 바꾸는 PR은 `scripts/ci/`·이 문서라 소유자 병합이다.
- 권한 가드(위임)가 예약 작업을 허용하면 경계 회귀 시험이 CI를 실패시킨다. 시험 범위(`vitest.config.*`)와 게이트(`verify.sh`)도 예약이다.
- 에이전트는 저장소 변수·Ruleset·Environments·시크릿을 바꾸지 못한다(가드 deny + GitHub 권한). 병합 API·리뷰 승인도 deny.
- 중지 스위치: 저장소 변수 `MJU_DELEGATION=off`(소유자만). 끄면 종전 규칙(모든 소유자 사유 = 소유자 병합). 값이 없으면 켜짐: 이 체계를 담은 PR의 소유자 병합이 곧 승인이다.
- 한계: 같은 계정의 댓글이라 세션 ID 위조는 기계가 막지 못한다(기록은 감사 가능). 기록 댓글 삭제는 감지하지 못하나 가드가 삭제를 허용하지 않고(경계 시험), 실행 요약에 판정 근거 기록이 남는다.

## 8. 운영 절차

1. 구현 스레드: PR을 열고 구독한다. `decision.mjs brief --pr N`이 무엇이 필요한지 보여 준다.
2. 운영 모델: 위임 대상(`ops:*-missing`)이면 검증·보안 검토 스레드를 배정한다(같은 스레드가 둘 다 해도 된다).
3. 검증·보안 스레드: 대상 SHA에서 검증한 뒤 `MJU-FIND-VERIFY … session=<자기 세션>`과 `decision.mjs format security …` 줄을 PR 댓글로 게시한다.
4. 운영 모델: 기록과 위험을 읽고 `decision.mjs format decision --sha … --session <자기 세션> --model <실행 모델> --basis "…"`을 게시한다. 이견이 있으면 추가 검증 또는 tie-break 두 세션을 배정하고, 풀리지 않으면 `decision=hold`로 둔다. 예약 등급이면 `decision=owner owner=<등급>`.
5. merge-guard·실행기가 자동으로 판정·병합·기록한다.

비PR 기술 판단(권한 정책 검토, 하네스 개선 방향, 승인 요청이 필요한지, 위험도 판단): 운영 모델이 결정하고 해당 작업 기록 `docs/tasks/<ID>.json`의 `decisions[]`에 `{ at, by: "<세션>", model, question, decision, basis, verification, result }`로 남긴다. 3장 예약 등급에 해당할 때만 소유자에게 묻고, 소유자 요청은 총괄이 한 번에 모은다.

## 9. 기존 체계와의 통합

- 자동 병합(AUTO-MERGE.md 9장): `guardDecision`이 위임을 포함해 판정하고, 실행기·`merge-watch` 조회·`ops-brief`가 같은 판정을 쓴다.
- 정체 감지(`ops-brief.mjs`): 운영 판단 대기 PR은 `pr-ops`(에이전트 조치)로 분류해 소유자 목록에 섞이지 않는다.
- 자동 복구: 기록 댓글(세 종류)이 merge-guard를 깨우고, 실행기가 대기 알림·병합 뒤 실행 기록을 남긴다. 기존 재실행·merge-test·선행 PR 재판정은 그대로다.
- 클라우드 전환(CLOUD-ONLY.md): 모든 단계가 GitHub Actions와 클라우드 스레드에서 돈다. PC가 필요한 것은 Production 배포와 PC 정책 설치뿐이다.

## 10. 소유자 1회 설정

1. 이 체계를 담은 PR 병합(예약 범위라 소유자 병합). 병합하면 위임이 켜진다(`MJU_DELEGATION` 미설정 = 켜짐).
2. 운영 모델이 제안하는 클라우드 Setup script 갱신 승인 1회(최신 권한 가드·경계 시험이 반영된 커밋).
3. PC에서 `git pull` 뒤 `install-managed.ps1 -Apply` 1회.
4. 이후 기술 판단은 묻지 않는다. 소유자에게 오는 것은 3장 예약 등급과 Production 출시 승인뿐이다.
