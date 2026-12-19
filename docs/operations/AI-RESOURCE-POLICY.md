# AI 자원 관리 영구 정책

2026-12-08 소유자 지시로 제정. YachtLab `docs/operations/AI-RESOURCE-POLICY.md`(DEVOPS-4)를 MJU Find에 맞게 이식했다. 새 스레드·재개·컨텍스트 압축·사용량 초기화·총괄 교체 뒤에도 항상 적용한다. 핵심 규칙은 [AGENTS.md](../../AGENTS.md) "AI 자원·전달 정책", 토큰 절약은 [TOKEN-EFFICIENCY.md](TOKEN-EFFICIENCY.md), 위험도·검증·병합은 [DELIVERY-POLICY.md](DELIVERY-POLICY.md). 목표는 같은 품질 기준에서 **완료한 작업 대비 AI 자원 소비**를 줄이는 것이며, 보안 검증·통합 회귀·배포 안전장치는 줄이지 않는다.

## 1. 모델·Effort 배정

기본은 **Sonnet Medium**. Opus를 일괄 사용하지 않는다.

| 등급 | 용도 |
| --- | --- |
| Opus High~Extra High | 고난도 연구, 어려운 시스템 설계, 심층 보안 감사, 복잡한 취약점, 일반 모델로 해결되지 않은 문제 |
| Opus Medium | 총괄, 주요 기술 판단, 중요한 통합 검토 |
| Sonnet Medium | 일반 기능, UI/UX, 모바일, 통계, 관리자, 버그 수정, 테스트, 일반 독립 검증 |
| Sonnet Low | 단순 수정, 반복 작업, 검증 완료 작업의 병합·배포 준비 |
| Haiku Low | 로그 요약, 상태 확인, 문서 정리, 단순 정보 수집 |

- 총괄은 새 스레드를 요청·생성할 때마다 **모델·Effort·근거**를 명시한다.
- 부족하면 근거를 남기고 상향(작업 기록 `model_assignment.escalations`), 고난도 부분이 끝나면 단순 후속은 하향한다.
- 확인할 수 없는 설정을 적용되었다고 보고하지 않는다.

## 2. 실제로 적용되는 방법 (2026-12-08 이 저장소의 클라우드 스레드에서 확인)

| 대상 | 결과 | 근거 |
| --- | --- | --- |
| 스레드 세션의 실제 모델·Effort | **확인 가능**: `get_session`의 `session_context.model`·`effort_level`·`external_metadata.last_served_model` | 이 스레드 실측: `claude-opus-5-5[1m]`, effort `medium`, 마지막 응답 모델 `claude-opus-5-5` |
| 새 스레드의 모델 지정 | 총괄(프로젝트 채팅)이 스레드를 만들 때 지정. 실행 중 스레드의 모델은 총괄이 바꿀 수 없다. 스레드 안의 모델 변경 도구는 사용자가 직접 요청했을 때만 쓴다 | YachtLab 실측(2026-11-30)과 같은 플랫폼 |
| 프로젝트 기본 모델 | claude.ai 프로젝트 설정(사용자 UI). 저장소·API로 바꾸는 수단 없음 | 도구 목록 확인 |
| 저장소 `.claude/settings.json`의 `model`·`effortLevel` | 저장소 루트에서 시작한 `claude` 프로세스에만 적용. **프로젝트 스레드는 저장소 밖(`/home/claude`)에서 시작하므로 이 파일을 읽지 않는다** | 2장 아래 참고 |
| 사용량 | `get_session`의 `rate_limit_info`(5시간 한도의 `status`: `allowed`/`allowed_warning`, 재설정 시각)와 `context_usage`(최대 토큰)만. 백분율·주간 한도·모델별 사용량은 조회 수단 없음 | 이 스레드 실측: `five_hour` `allowed` |
| 컨텍스트 창 | 이 스레드 최대 500k 토큰(`context_usage.max_tokens`). 400k 자동 압축 설정은 플랫폼 설정이며 저장소에서 확인·변경 불가 → **미확인** | `get_session` |

프로젝트 스레드에서는 저장소의 `.claude/settings.json`(SessionStart 훅, 자동 승인·deny 규칙)이 적용되지 않는다(2026-12-08 실측: deny 패턴 문자열을 포함한 무해한 명령이 차단되지 않았고 훅이 실행되지 않음). 이 환경의 보호는 플랫폼 Auto 모드와 저장소 밖 장치(Ruleset, Environments 승인, 시크릿 분리)가 담당한다. 스레드는 시작 때 `bash scripts/cloud/session-start.sh`를 직접 실행한다([CLOUD_DEVELOPMENT.md](../CLOUD_DEVELOPMENT.md) 3장).

## 3. 스레드 시작·재개 절차 (총괄·하위 모두)

시작, 재개, 컨텍스트 압축 뒤, 사용량 초기화 뒤:

1. `node scripts/context/task-state.mjs resume <ID>`로 작업 기록을 복원한다(없으면 `docs/tasks/<ID>.json`을 만든다, [docs/tasks/README.md](../tasks/README.md)).
2. `get_session`으로 실제 실행 모델·Effort를 확인해 `model_assignment.verified`를 `confirmed`(일치)·`mismatch`(불일치)로 적는다. 확인 수단이 없으면 `unverifiable`.
3. 불일치(예: 일반 작업이 Opus로 실행)면 총괄에 알린다. 실행 중 모델은 바꿀 수 없으므로 새 스레드로 인계하거나 사용자가 바꿀 스레드 목록을 한 번에 정리한다.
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

작업 기록에서 모델별·Effort별 배정과 상향 비율을 `task-state.mjs models`로 집계한다(기록 기준 추정). 토큰은 [TOKEN-EFFICIENCY.md](TOKEN-EFFICIENCY.md) 5장. 토큰 수, 사용량 한도 소진률, 실제 비용은 서로 다른 값이며 혼동하지 않는다.
