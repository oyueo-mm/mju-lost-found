# 세션 연속성·자동 재개·휴대폰 운영

2026-12-17 작성(작업 기록 [CLOUD-ONLY](../tasks/CLOUD-ONLY.json)). 소유자 PC가 꺼져 있고 소유자가 응답하지 않을 때, 세션이 끊기거나 사용량 한도에 걸려도 일이 이어지는 방법과 그 한계를 적는다. 클라우드 개발 전체 그림은 [CLOUD-ONLY.md](CLOUD-ONLY.md), 재개 절차의 원칙은 [AI-RESOURCE-POLICY.md](AI-RESOURCE-POLICY.md) 3·4장이다. 여기에는 실측한 플랫폼 동작과 도구만 둔다.

## 1. 무엇이 끊기고 무엇이 이어지는가

| 상황 | 이어지는 것 | 실측·근거 | 남는 한계 |
| --- | --- | --- | --- |
| 실행 중인 턴이 API 오류·사용량 한도로 끊김 | 플랫폼이 1회용 예약 작업(`limit_wake`, 최대 4회 `auto-continue`)을 만들어 **같은 세션을 다시 깨운다** | 2026-12-16 21:03Z 총괄 세션: 끊긴 직후 21:22Z 재개 예약 작업이 생겼고, 다른 깨움이 먼저 와서 `auto_disabled_wake_superseded`로 정리됨(`list_triggers`). 예약 작업 자체가 실제로 발화한 사례는 아직 못 봤다 | 턴이 **돌던 중**에만 해당한다. 이벤트를 기다리며 쉬는 스레드는 깨우지 않는다 |
| 세션 컨텍스트 압축·교체 | 저장소 작업 기록(`docs/tasks/<ID>.json`), `handover.md`, 프로젝트 메모리 | `task-state.mjs resume <ID>`, 압축 뒤에도 이 스레드가 기록으로 이어감 | 기록하지 않은 생각은 사라진다. 턴을 끝내기 전에 체크포인트를 적는다 |
| 병합·Preview | 세션과 무관한 GitHub Actions(병합 실행기, merge-guard, deploy-preview) | AUTO-MERGE.md 9장, CLOUD-ONLY.md 1장 | 소유자 병합 대상은 소유자를 기다린다 |
| 선행 PR 병합 뒤 후속 PR | merge-guard가 `vercel` 푸시 때 `Depends-on` PR을 다시 판정 | #116(#105가 35분 멈춘 사례의 근본 수정) | — |
| 쉬고 있는 스레드가 놓친 일 | 정체 진단 `ops-brief.mjs` + 총괄의 주기 깨움(2장) | CLOUD-ONLY.md 4장 | 주기 깨움은 2장 설정 전까지 없다 |
| 같은 일을 두 스레드가 함께 함 | `task-state.mjs remote`가 경고 | 3장 | 기록이 없는 작업은 못 잡는다 |

사용량 상태는 `get_session`의 `rate_limit_info`(`status`, `rateLimitType` 5시간/7일, `resetsAt`)로 본다. 2026-12-17 07:36Z 이 스레드: `seven_day`·`allowed_warning`. 비율은 나오지 않으므로 AI-RESOURCE-POLICY 4장 구간은 "경고" 신호로만 적용하고 반복 조회하지 않는다.

## 2. 쉬는 스레드를 깨우는 주기 점검

플랫폼이 지원하는 수단은 예약 작업(`create_trigger`, `send_later`)이다. 정해진 시각에 지정한 세션을 깨운다.

- **누가**: 총괄 세션이 **자기 자신을** 깨우는 예약 작업(대상 세션을 비우면 호출한 세션). 총괄이 바뀌면 새 총괄이 다시 만든다. 다른 세션 ID를 박아 두면 총괄 교체 뒤 엉뚱한 곳을 깨운다.
- **간격**: 3~4시간. 변화가 없으면 간격을 늘린다. 각 회차는 짧은 조회만 하고 조치가 없으면 바로 끝낸다(사용량).
- **할 일**: `node scripts/context/ops-brief.mjs`(병합 전이면 `node scripts/ci/merge-watch.mjs report`)와 `node scripts/context/task-state.mjs remote`를 돌려, 담당 스레드에 알리거나 새 스레드를 만든다. 소유자 조작은 보류 목록에만 쌓는다.
- **하지 않는 것**: 병합·승인·재실행을 예약 작업이 직접 하지 않는다(그건 Actions와 각 스레드의 몫).

## 3. 중복 작업·같은 파일 동시 수정 감지 (`task-state.mjs remote`)

`git fetch origin` 뒤 `node scripts/context/task-state.mjs remote`가 모든 원격 브랜치의 작업 기록을 모아 경고한다.

- **같은 작업을 두 스레드가 실행**: 활성 기록이 **서로 다른 브랜치를 담당으로 적은 경우**만 센다. 예전에는 `vercel`을 병합해 기록 사본을 가진 브랜치까지 세어 PERMISSIONS-1 하나에 브랜치 100개가 나왔고, 진짜 중복이 묻혔다(2026-12-17 실측). 담당 브랜치 칸을 바꾸지 않고 기록을 고친 두 번째 스레드는 git 계보로 잡는다: 그 수정이 담당 브랜치에도 `vercel`에도 없으면 `possible second writer`.
- **같은 핵심 파일을 두 활성 작업이 바꿈**: `scope.files`가 같은 파일이거나 한쪽 폴더가 다른 쪽 파일을 담으면 `A ↔ B: both change …`. 모든 작업이 고치는 장부(`handover.md`, `ROADMAP.md`, `docs/tasks/`)는 제외한다. 처음 실행에서 4쌍이 나왔고, 대부분 끝났는데 `in_progress`로 남은 기록이다. 이것도 정체 신호이므로 담당 스레드가 상태를 맞춘다.
- **기록 뒤 커밋**: 가장 최근 기록 뒤에 커밋이 더 있으면 재개 전에 확인하라고 알린다(기존).

## 4. 휴대폰·태블릿만으로 하는 소유자 조작

| 조작 | 휴대폰에서 | 비고 |
| --- | --- | --- |
| 스레드 질문·결정 카드 응답, 보고 읽기 | Claude 앱 | — |
| 소유자 병합 대상 PR 병합 | GitHub 앱 또는 휴대폰 브라우저 | 병합 전 `merge-guard` 상태와 검증 댓글을 PR 화면에서 확인 |
| 저장소 변수(`MJU_PREVIEW_SMOKE` 등) 변경 | 휴대폰 브라우저의 github.com 설정 화면 | GitHub 앱에는 저장소 설정 화면이 없다 |
| 클라우드 Setup script 갱신 승인 | Claude 앱의 승인 창 | 휴대폰에서 승인 창이 뜨는지 **미실측** |
| Vercel 사용량·토큰·배포 보호 | 휴대폰 브라우저의 Vercel 대시보드 | 토큰 값은 화면에서 복사해 GitHub 시크릿에 넣어야 해서 작은 화면에서는 번거롭다 |
| Supabase 일시정지 복구 | 휴대폰 브라우저 대시보드 | — |
| Production 배포·롤백·운영 DB 마이그레이션 | **불가**(정책상 소유자 PC) | Production 자격증명을 GitHub·클라우드에 두지 않는 결정(PREVIEW-ISOLATION). 바꾸려면 소유자의 위임 범위 결정 |
| iOS Safari 등 실기기 확인 | 해당 기기 | 대체 불가, 미확인으로 기록 |

## 5. 스레드가 턴을 끝내기 전에

1. 작업 기록의 `checkpoint`·`next_steps`·`wait`를 실제와 맞춘다(끝났으면 `done`).
2. PR을 만들었으면 구독한다. 이벤트가 깨우므로 폴링하지 않는다.
3. 소유자 조작은 `wait.kind=user_action`으로 남기고 총괄이 모아 보고한다.
4. 사용량 경고면 새 고비용 작업을 시작하지 않고 위 기록을 먼저 남긴다.
