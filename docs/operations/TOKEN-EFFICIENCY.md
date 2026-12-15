# 토큰 효율화와 반복 호출 제거

2026-12-08 제정. YachtLab `docs/operations/TOKEN-EFFICIENCY-1.md`를 이식했다. 모델 배정은 [AI-RESOURCE-POLICY.md](AI-RESOURCE-POLICY.md), 위험도·검증·병합은 [DELIVERY-POLICY.md](DELIVERY-POLICY.md).

## 1. 원리

모델 호출 한 번마다 그때까지의 스레드 컨텍스트 전체를 다시 읽는다(대부분 캐시 읽기). 비용 ≈ **호출 수 × 평균 컨텍스트 크기**. 레버는 두 가지다: 상태가 바뀌지 않았는데 다시 묻는 호출을 없애고, 컨텍스트에 긴 로그·diff·문서 전문을 싣지 않는다. 품질·검증·안전장치는 줄이지 않는다.

## 2. 도구 (모두 모델 호출 없음, GitHub 읽기 전용)

| 도구 | 대체하는 AI 작업 | 사용 |
| --- | --- | --- |
| PR 구독(`subscribe_pr_activity`) | CI·리뷰 대기 중 반복 조회 | 자기 PR을 만든 스레드는 구독하고 턴을 끝낸다. 이벤트가 오면 깨어난다 |
| `node scripts/ci/pr-events.mjs once` / `watch --agent-only` | 열린 PR 여러 개의 상태 반복 확인 | `watch`는 백그라운드 Monitor로 실행. 상태가 **바뀐 PR만** 한 줄 출력(ACT=수정·검증·소유자 병합 필요). 루프는 프로그램 안(최소 120초, 기본 180분 뒤 종료) |
| `node scripts/ci/ci-digest.mjs <PR>` / `--sha <커밋·브랜치>` | CI 로그 전체 열람 | 통과면 한 줄, 실패면 실패 검사와 원인 줄 최대 12개(자격 증명 형태는 가림) |
| `node scripts/ci/merge-readiness.mjs <PR>` | 병합 가능 여부 판단 | 위험도·필수 CI(`verify`)·검증 기록 대조. 병합하지 않음 |
| `node scripts/ci/merge-watch.mjs report` / `plan` / `drain --dry-run` | PR 상태 집계, 병합 순서, 다음 조치 | 읽기 전용. `drain`은 dry-run만 있다 |
| `node scripts/ci/pr-risk.mjs --pr <n>` | 검증 강도 판단 | low·medium·high와 근거 |
| `node scripts/ci/delivery-metrics.mjs` | 처리 시간 추정 | 병합 PR의 열림→병합, CI, CI 통과→병합 대기, 검증→병합, 재작업 추정 |
| `node scripts/context/task-state.mjs resume|waiting|models|remote` | 작업 상태 복원·집계 | [docs/tasks/README.md](../tasks/README.md) |
| `node scripts/context/token-usage.mjs <transcript>` | 소비 원인 추정 | 5장 |

GitHub 읽기는 모두 `scripts/ci/github-read.mjs`(GET만, `repos/oyueo-mm/...`만)를 거친다. 쓰기(병합, 브랜치 갱신, 자동 병합, 승인, 워크플로 실행) 기능은 이식하지 않았다.

## 3. 스레드 운영 규칙 (영구)

- **기다리면서 조회하지 않는다.** `sleep`, 반복 `gh api`, "CI 끝났나" 재확인 금지. PR 구독 또는 `pr-events watch`로 이벤트를 받고 턴을 끝낸다. 사용자 조작 대기도 같다.
- **성공 로그를 읽지 않는다.** `verify.sh`·CI는 결과 줄(`ok:`/`verify.sh: all checks passed`)만 보고, 실패하면 `ci-digest.mjs`나 해당 단계의 원인 구간만 읽는다.
- **판단이 필요 없는 일은 프로그램이 한다.** CI 판정, PR 상태, 작업 상태 집계, 병합 가능 여부, 병합 순서, 테스트 요약은 위 도구로. 상태 변화나 사용자 조치가 필요할 때만 AI가 개입한다.
- **같은 SHA·같은 범위의 결과만 재사용한다.** 바뀐 부분은 다시 검증한다([DELIVERY-POLICY.md](DELIVERY-POLICY.md) 4장).
- **진행 보고를 반복하지 않는다.** 변화가 없으면 보고하지 않는다. 보고 형식: 완료 / 검증 결과 / 차단 요소 / 사용자가 할 일.

## 4. 줄이지 않는 것

필수 CI(`verify`), 위험도별 독립 검증, Ruleset·CODEOWNERS·Environments 승인, 배포 게이트, 백업·롤백 절차, 보안 감사. YachtLab의 자동 병합(`merge-watch enable`, `drain --apply`, `merge-guard.yml`)은 **이식하지 않았다**: MJU Find는 소유자가 병합하고 에이전트는 병합·승인하지 않는다(AGENTS.md).

## 5. 측정 (가능 / 불가 구분)

| 항목 | 상태 | 방법 |
| --- | --- | --- |
| 한 세션의 호출 수·입력·출력·캐시 읽기/쓰기·평균/최대 컨텍스트·반복 호출(휴리스틱)·모델·Effort | transcript가 있을 때만 측정 | `token-usage.mjs <파일 또는 폴더>`. 2026-12-08 프로젝트 스레드 컨테이너에는 transcript 파일이 없었다(`~/.claude/projects` 없음) → 이 환경에서는 **미측정** |
| 프로젝트 누적·다른 스레드 토큰·실제 비용 | **미측정** | 조회 수단 없음. 사용자가 사용량 화면 수치를 주면 "사용자 제공"으로 표기 |
| 5시간 한도 상태 | 상태만 확인 가능 | `get_session` `rate_limit_info.status` |
| 컨텍스트 최대 크기 | 확인 가능 | `get_session` `context_usage.max_tokens` |
| 모델별·Effort별 배정, 상향 | 기록 기준 추정 | `task-state.mjs models` |
| 처리 시간·CI·병합 대기·재작업·CI 실패율 | 측정 가능(GitHub 사실) | `delivery-metrics.mjs` |
| 사용자 승인·개입 횟수 | 작업 기록 `metrics.owner_questions`·`manual_interventions` | 스레드가 기록 |

적용 전후 비교는 같은 길이의 구간, 같은 종류의 작업으로 한다. 기준선은 아직 없다(**미측정**). 토큰이 줄어도 `delivery-metrics`의 처리 시간·CI 실패율·재작업이 나빠지지 않았는지 함께 본다.
