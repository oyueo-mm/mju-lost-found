# 작업 상태 기록 (docs/tasks)

세션 종료·컨텍스트 압축·사용량 초기화·총괄 교체 뒤에도 다른 스레드가 과거 대화 없이 작업을 이어받도록, 작업마다 기계가 읽는 상태 파일 하나를 둔다. YachtLab `docs/context/tasks`를 이식했다. 도구: `scripts/context/task-state.mjs`, 정책: [AI-RESOURCE-POLICY.md](../operations/AI-RESOURCE-POLICY.md), [DELIVERY-POLICY.md](../operations/DELIVERY-POLICY.md).

## 규칙

- 파일 `docs/tasks/<ID>.json`, ID는 대문자·숫자·대시(예: `CLOUD-MIGRATION-AI-POLICY`). **자기 작업 파일만** 고친다. 작업 브랜치에 함께 커밋한다.
- 의미 있는 단계(구현, 테스트, PR, CI, 검증, 병합, 배포, 대기 시작·해소)마다 갱신한다. `updated_at`은 실제 UTC 시각.
- 끝난 작업은 `status: "done"`, `remaining: []`, `wait: null`로 두고 지우지 않는다.
- **공개 저장소다.** 시크릿, 세션 쿠키, 이메일, 실사용자 정보, 개인 사정, 비공개 보고서를 적지 않는다. 검사기가 흔한 형태를 거부한다.
- 검사: `node scripts/context/task-state.mjs check` (`verify.sh`와 CI가 실행).

## 재개

1. `git fetch origin` → `node scripts/context/task-state.mjs remote`(모든 원격 브랜치의 최신 기록, 중복 진행·낡은 기록 경고).
2. `node scripts/context/task-state.mjs resume <ID>` → 우선순위·위험도·모델·범위·검증·승인·병합·배포·대기·체크포인트·다음 단계.
3. `get_session`으로 실제 모델을 확인해 `model_assignment.verified`를 갱신하고, `thread`를 자기 스레드로 바꾼 커밋을 먼저 올린다.

## 필드 (스키마 `mju-find-task-v1`)

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `id`, `goal`, `thread` | 문자열 | 작업 ID(파일명과 같음), 완료 조건이 드러나는 목표, 담당 스레드 제목 |
| `status` | `planned` `in_progress` `blocked` `review` `done` `abandoned` | `blocked`면 `wait` 또는 `blocked_by` |
| `priority`, `risk` | `P0`~`P3`, `low` `medium` `high` | 위험도는 DELIVERY-POLICY 3장 |
| `model_assignment` | `{role, model, effort, rationale, verified, usage_state?, escalations?[{from,to,why}], outcome?}` | `role`: [모델 레지스트리](../operations/model-registry.json)의 역할(2026-12-21 이전 기록의 `tier`도 유효). `model`은 실제 실행된 ID. `verified`: confirmed·unverifiable·mismatch. `outcome`(끝날 때): `{result: success/partial/failed, rework_rounds?, defects_found?, minutes?, output_tokens?, source}`, 재지 않은 값은 `null` |
| `branch`, `prs`, `head` | 문자열·null, 번호 목록, SHA·null | `head`는 마지막으로 검증한 커밋 |
| `scope.files`, `depends_on` | 문자열 목록, 작업 ID 목록 | 주요 변경 파일(병렬 조율), 선행 작업 |
| `tests` | `[{name, result: pass/fail/skipped/not_run, sha?}]` | 실제로 실행한 것만 `pass` |
| `verification` | `{scope, status: not_needed/pending/passed/failed, sha?}` | `passed`면 40자리 `sha` 필수. medium·high는 `not_needed` 불가 |
| `approvals` | `[{item, state: not_needed/pending/approved/rejected, basis?}]` | `approved`면 근거(누가·어디서·언제) 필수 |
| `merge` | `{state: not_applicable/waiting/ready/merged, blocked_by?}` | `waiting`이면 `blocked_by` |
| `deploy` | `{target: none/preview/production, state: not_applicable/pending/blocked/deployed/rolled_back, blocked_by?}` | |
| `wait` | `null` 또는 `{kind: ci/external_reply/dependency/user_action, detail, action?, on?[], since?}` | `user_action`은 사용자가 할 최소 조작 `action` 필수 |
| `checkpoint`, `remaining`, `next_steps`, `decisions[{what,why}]` | | 마지막 체크포인트, 남은 일, 다음 단계, 자율 결정과 근거. 통합 운영 모델의 기술 판단은 `{at, by: "<세션>", model, what, why, verification, result}`로 남긴다([DECISION-AUTHORITY](../operations/DECISION-AUTHORITY.md) 8장) |
| `metrics` | `{owner_questions, manual_interventions, usage?}` | 사용자 질문·개입 수, 사용량 측정 결과(실측/미측정과 출처) |
| `updated_at` | ISO UTC | 10분 넘게 미래면 검사 실패 |

예시: [CLOUD-MIGRATION-AI-POLICY.json](CLOUD-MIGRATION-AI-POLICY.json).
