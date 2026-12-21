# AI 자원 관리 영구 정책

2026-12-08 소유자 지시로 제정. YachtLab `docs/operations/AI-RESOURCE-POLICY.md`(DEVOPS-4)를 MJU Find에 맞게 이식했다. 새 스레드·재개·컨텍스트 압축·사용량 초기화·총괄 교체 뒤에도 항상 적용한다. 핵심 규칙은 [AGENTS.md](../../AGENTS.md) "AI 자원·전달 정책", 토큰 절약은 [TOKEN-EFFICIENCY.md](TOKEN-EFFICIENCY.md), 위험도·검증·병합은 [DELIVERY-POLICY.md](DELIVERY-POLICY.md). 목표는 같은 품질 기준에서 **완료한 작업 대비 AI 자원 소비**를 줄이는 것이며, 보안 검증·통합 회귀·배포 안전장치는 줄이지 않는다.

## 1. 모델·Effort 배정 (역할 기준, 2026-12-21)

지침은 **역할**만 말한다. 모델 이름·등급·상태·Effort·대체 후보는 [model-registry.json](model-registry.json) 한 곳에 있고, 선택은 `scripts/context/model-policy.mjs`가 계산한다. 새 모델이 나오면 레지스트리만 고친다.

| 명령 | 용도 |
| --- | --- |
| `node scripts/context/model-policy.mjs show` | 역할별 현재 모델·Effort·대체 순서·인계 기준 |
| `… select --role <역할> [--risk] [--difficulty simple\|normal\|hard] [--retry N] [--context 토큰] [--usage ok\|warning\|limit] [--exclude id]` | 스레드 하나에 쓸 모델과 이유 |
| `… report` | 모델·역할별 결과, 시험 적용 현황 |

- 기본 역할은 `implementation`이다. 선택 순서는 요구를 만족하는 가장 가벼운 등급(`light` → `standard` → `frontier`)이 먼저이고, 같은 등급에서는 시험 중인 모델(위험도 high 제외), 그다음 레지스트리 순서다.
- **보호 역할**(`operations`·`verify`·`verify-deep`·`security`)의 최소 등급·Effort와 **여기에 쓸 수 있는 모델 목록**은 [guarded-models.mjs](../../scripts/ci/guarded-models.mjs)에 있고 소유자만 병합한다. 레지스트리는 모델이 자기 등급을 스스로 적는 파일이라, 이것만 고쳐서는 하한을 낮추거나 다른 모델을 넣을 수 없다. 쓸 모델이 없으면 낮추지 않고 보류한다. 모델 성능이 좋아졌다는 이유로 위험도별 검증·승인을 줄이지 않는다.
- 도구의 답은 권장값이다. 총괄은 난이도·위험도·컨텍스트·사용량을 보고 바꿀 수 있고, 바꾼 이유를 `rationale`에 적는다(보호 역할 하한 제외).
- 총괄은 새 스레드를 만들 때마다 **모델·Effort·근거**를 명시한다. 부족하면 상향(`model_assignment.escalations`), 고난도 부분이 끝나면 단순 후속은 하향한다.
- 확인할 수 없는 설정을 적용되었다고 보고하지 않는다.

## 2. 실제로 적용되는 방법 (2026-12-08 클라우드 스레드에서 확인, 2026-12-21 갱신)

| 대상 | 결과 | 근거 |
| --- | --- | --- |
| 스레드 세션의 실제 모델·Effort | **확인 가능**: `get_session`의 `session_context.model`·`effort_level`·`external_metadata.last_served_model` | 실측. 모델 ID에는 컨텍스트 표시(`[1m]`)가 붙을 수 있다 |
| 새 스레드의 모델 지정 | 총괄(프로젝트 채팅)이 스레드를 만들 때 지정(생략하면 프로젝트 기본 모델). 실행 중 스레드의 모델은 총괄이 바꿀 수 없다. 스레드 안의 모델 변경 도구는 사용자가 직접 요청했을 때만 쓴다 | 2026-12-21 총괄 확인: 모델 칸은 허용 목록 없는 문자열, Effort는 low·medium·high·xhigh·max. 응답에 Effort가 없어 적용 여부는 스레드가 `get_session`으로 확인 |
| 사용 가능한 모델 목록 | **자동 탐지 불가**. 세션에 모델 목록을 돌려주는 수단이 없다. 지정해서 시작한 뒤 `last_served_model`로만 확인 | 도구 목록 확인(2026-12-21) |
| 예약 작업(하트비트)의 모델 | 지정 불가. 프로젝트 기본 모델로 돈다 | `create_trigger`에 모델 항목 없음 |
| 프로젝트 기본 모델 | claude.ai 프로젝트 설정(소유자가 UI에서, 또는 소유자 요청 때 총괄이 변경). 이미 도는 스레드에는 적용되지 않고 저장소에서는 바꿀 수 없다 | 2026-12-21 총괄 확인 |
| 저장소 `.claude/settings.json`의 `model`·`effortLevel` | 저장소 루트에서 시작한 `claude` 프로세스에만 적용. **프로젝트 스레드는 저장소 밖(`/home/claude`)에서 시작하므로 이 파일을 읽지 않는다** | 2장 아래 참고 |
| 사용량 | `get_session`의 `rate_limit_info`(5시간 한도의 `status`: `allowed`/`allowed_warning`, 재설정 시각)와 `context_usage`(최대 토큰)만. 백분율·주간 한도·모델별 사용량은 조회 수단 없음 | 이 스레드 실측: `five_hour` `allowed` |
| 컨텍스트 창 | 이 스레드 최대 500k 토큰(`context_usage.max_tokens`). 400k 자동 압축 설정은 플랫폼 설정이며 저장소에서 확인·변경 불가 → **미확인** | `get_session` |

프로젝트 스레드에서는 저장소의 `.claude/settings.json`(SessionStart 훅, 자동 승인·deny 규칙)이 적용되지 않는다(2026-12-08 실측: deny 패턴 문자열을 포함한 무해한 명령이 차단되지 않았고 훅이 실행되지 않음). 이 환경의 보호는 플랫폼 Auto 모드와 저장소 밖 장치(Ruleset, Environments 승인, 시크릿 분리)가 담당한다. 스레드는 시작 때 `bash scripts/cloud/session-start.sh`를 직접 실행한다([CLOUD_DEVELOPMENT.md](../CLOUD_DEVELOPMENT.md) 3장).

## 3. 스레드 시작·재개 절차 (총괄·하위 모두)

시작, 재개, 컨텍스트 압축 뒤, 사용량 초기화 뒤:

1. `node scripts/context/task-state.mjs resume <ID>`로 작업 기록을 복원한다(없으면 `docs/tasks/<ID>.json`을 만든다, [docs/tasks/README.md](../tasks/README.md)).
2. `get_session`으로 실제 실행 모델·Effort를 확인해 `model_assignment.verified`를 `confirmed`(일치)·`mismatch`(불일치)로 적는다. 확인 수단이 없으면 `unverifiable`.
3. 불일치(예: 일반 작업이 `frontier` 등급으로 실행, 플랫폼이 다른 모델로 대체)면 총괄에 알린다. 실행 중 모델은 바꿀 수 없으므로 새 스레드로 인계하거나 사용자가 바꿀 스레드 목록을 한 번에 정리한다.
4. 사용량 상태(`ok`/`warning`/`limit`/`unknown`)와 체크포인트를 기록한다.

정책 원문은 프로젝트 상시 지침(핵심 규칙과 문서 위치) + AGENTS.md + 이 문서 + 작업 기록에 나눠 둔다. 한 곳이 유실돼도 나머지로 복원된다.

## 4. 사용량 구간 (확인 가능할 때만)

| 사용량 | 운영 |
| --- | --- |
| 50% 미만 | 정상 개발·병렬 실행 |
| 50~70% | 신규 고비용 작업 최소화 |
| 70~85% | P0·주요 작업 우선 |
| 85~95% | 비긴급 신규 보류, 체크포인트 저장 |
| 95% 이상 | 안전한 마무리, 재개 준비 |

- 5시간 한도와 주간 한도를 모두 고려한다. 실제 비율을 조회할 수 없으면 `allowed_warning` 같은 확인 가능한 신호와 활성 작업량으로 판단하고 **미확인**으로 기록한다.
- 사용량 확인을 위한 반복 조회는 금지한다. 추가 유료 API·과금 서비스·유료 Runner는 승인 없이 도입하지 않는다.

## 5. 컨텍스트 관리

- 상시 지침은 짧게, 장기 맥락은 저장소 문서·작업 기록에. 상세 정책을 프롬프트에 복제하지 않는다.
- 작업에 필요한 문서·코드 구간만 읽는다(Grep/Glob으로 위치를 찾고 범위 지정 Read). 긴 로그·전체 diff·전체 로드맵을 컨텍스트에 넣지 않는다.
- 최초 인수인계 뒤에는 시작 문서 전체를 매번 다시 읽지 않는다. `handover.md`의 해당 장과 작업 기록만 본다.
- 인계 시점은 [TOKEN-EFFICIENCY](TOKEN-EFFICIENCY.md) 6장(작업 유형별 ~100k·150k·200k 추정, PR 1개 완료 시)을 따른다(2026-12-17에 종전 50~60%·70~80% 기준을 대체). 완료된 스레드는 이유 없이 재개하지 않는다.

## 6. 병렬 처리

- 활성 스레드는 **4~6개 내외**를 초기 기준으로 하되 고정 상한이 아니다. 작업 독립성, 사용량, 변경 파일 겹침(`merge-watch.mjs plan`의 겹침 표시), 검증 대기, 소유자 병합 처리량에 따라 조절한다.
- MJU Find의 병목은 소유자 병합(수동)이다. 병합 가능한 PR이 쌓이면 새 구현 스레드를 늘리지 않고 검증·병합 요청을 먼저 정리한다.
- 에이전트 수·PR 수 자체를 생산성 지표로 삼지 않는다.

## 7. 측정

| 무엇 | 출처 | 명령 |
| --- | --- | --- |
| 모델별 PR 수, 첫 독립 검증 통과율, PR당 blocker·재작업 커밋, 병합까지 시간 | GitHub 사실(커밋 트레일러의 모델 이름) | `node scripts/ci/delivery-metrics.mjs --limit 100` |
| 모델·역할별 성공/부분/실패, 재작업, 찾은 결함, 시간, 출력 토큰 | 작업 기록 `model_assignment.outcome` | `node scripts/context/model-policy.mjs report` |
| 토큰·호출 수(현재 세션만) | transcript | `token-usage.mjs` |

기준선(2026-12-21, 최근 병합 PR 100건 실측): 기존 `frontier` 모델 구현 66건은 첫 검증 통과 70%·첫 검증 blocker 0.51/PR, 기존 `standard` 모델 구현 32건은 84%·0.19. **어려운 작업이 `frontier`에 몰린 결과라 모델 우열이 아니다.** 비교는 같은 등급의 이전 모델과 새 모델 사이에서만 한다. 재지 않은 값은 `null`(미측정)로 두고 0으로 적지 않는다. 토큰 수, 한도 소진률, 비용은 서로 다른 값이다.

## 8. 새 모델 도입

최신이라는 이유만으로 바꾸지 않는다. 별도 벤치마크도 돌리지 않는다. 어차피 할 실제 작업으로 비교한다.

| 상태 | 뜻 | 다음 단계 조건 |
| --- | --- | --- |
| `candidate` | 알려졌지만 쓰지 않음 | 쓸 이유(성능·토큰·기능)가 있으면 `canary` |
| `canary` | 위험도 low·medium의 비보호 역할 3건에 먼저 배정(`canary.target`) | `report`가 `review-for-active`이고, 같은 역할의 기준 모델보다 재작업·blocker·토큰이 뚜렷이 나쁘지 않음 |
| `active` | 비보호 역할의 정식 후보 | 보호 역할은 별도로: 실제 검증 1건을 기준 모델과 같은 SHA에서 나란히 하고, 기준 모델이 찾은 blocker를 놓치지 않으면 `guarded-models.mjs`에 추가하는 PR(소유자 병합)을 낸다 |
| `suspended` | 반복 실패·성능 저하로 중단 | 원인이 풀리면 `canary`부터 다시 |
| `retired` | 제공 종료 | — |

1. `availability`: 공식 문서·소유자 안내만 있으면 `declared`, 이 프로젝트에서 실제로 응답하면 `confirmed`, 시작이 거부되면 `unavailable`.
2. 승격하면 새 모델을 같은 등급의 기존 모델보다 **앞에** 둔다. 이전 모델은 대체 후보로 남긴다.
3. 레지스트리 변경(비보호 역할의 시험·승격·중단)은 medium 독립 검증이면 된다. 보호 역할의 모델 목록·하한과 게이트가 받는 계열은 소유자 병합이다.
4. 같은 Effort 이름도 모델마다 생각하는 깊이가 다르다. 시험 적용에서 토큰·결과를 보고 역할의 Effort를 다시 정한다.

보호 역할의 기준 모델이 갑자기 제공 중단되면 해당 역할은 보류된다. 이때는 나란히 비교할 수 없으므로, 서로 다른 두 세션의 후속 모델 검증이 일치한다는 근거를 붙여 `guarded-models.mjs` 추가를 소유자에게 요청한다.

## 9. 실패와 대체

| 상황 | 확인 | 조치 |
| --- | --- | --- |
| 시작 거부·미지원 모델 | 생성 오류, `last_served_model` 불일치 | `select --exclude <id>`의 다음 후보. 레지스트리 `availability` 갱신 |
| 미지원 Effort·컨텍스트 부족 | 레지스트리 `efforts`·`context_tokens` | 도구가 지원하는 값이나 다른 모델을 고른다. 컨텍스트는 큰 모델보다 인계가 먼저 |
| 사용량 경고·한도 | `rate_limit_info.status` | 경고: 신규 설계·구현을 미루고 검증·병합 먼저. 한도: 체크포인트를 남기고 초기화 뒤 재개 |
| 같은 작업 실패 | 같은 원인 1회 / 2회 | `--retry 1`(Effort 상향) / `--retry 2`(등급 상향). 그래도 실패하면 작업을 나누거나 보류 |
| 성능 저하·반복 오류 | `report` `suspend`, 재작업·blocker 증가 | `suspended`로 바꾸고 기준 모델로 복귀 |

- **진행 중인 작업은 모델을 바꾸려고 끊지 않는다.** 레지스트리 변경은 새 스레드부터 적용한다. 꼭 바꿔야 하면 작업 기록을 갱신하고 새 스레드가 `task-state.mjs resume <ID>`로 잇는다. 기록은 모델과 무관한 형식이라 그대로 읽힌다.
- 플랫폼이 스스로 다른 모델로 대체한 경우(과부하 등)는 막을 수 없다. 보호 역할이 하한보다 낮은 모델로 응답했다면 그 결과로 기록을 게시하지 않는다.
- 소유자만 바꿀 수 있는 것: 프로젝트 기본 모델, 총괄 채팅의 모델, 프로젝트 상시 지침 문구, 운영 결정 게이트가 받는 모델 계열.
