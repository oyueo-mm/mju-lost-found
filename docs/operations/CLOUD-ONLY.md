# PC 없이 도는 개발·운영 (클라우드 단독 운영)

2026-12-16 작성(작업 기록 [CLOUD-ONLY](../tasks/CLOUD-ONLY.json)). 목표는 **소유자 PC가 꺼져 있어도 코드 수정 → 테스트·빌드 → 독립 검증 → PR → 충돌 해결 → 자동 병합 → Preview 배포가 이어지는 것**이다. 이 문서는 무엇이 이미 클라우드에서 되는지(실측 근거), 무엇이 아직 PC나 소유자에게 묶여 있는지, 그 대안과 남은 결정을 한곳에 모은다. 세부 절차는 기존 문서를 가리키고 복제하지 않는다: 세션 환경 [CLOUD_DEVELOPMENT.md](../CLOUD_DEVELOPMENT.md), 배포 [CI_CD.md](../CI_CD.md), 병합 [AUTO-MERGE.md](AUTO-MERGE.md), 권한 [PERMISSIONS.md](PERMISSIONS.md), Preview 분리 [PREVIEW-ISOLATION.md](PREVIEW-ISOLATION.md).

지원되지 않는 기능을 된 것으로 적지 않는다. 각 행의 상태는 아래 넷 중 하나다.

- **클라우드**: PC 없이 실제로 돌았다(근거 표시).
- **대체 준비**: 클라우드 경로를 만들었지만 소유자 병합·설정이 남았다.
- **소유자**: 소유자만 할 수 있다(승인·비용·시크릿·실기기). PC가 아니어도 되는지 따로 적는다.
- **PC 필수**: 정책상 또는 기술상 PC에서만 한다.

## 1. 완료 기준과 현재 상태 (2026-12-16 20시 UTC)

| 기준 | 상태 | 근거·남은 것 |
| --- | --- | --- |
| 로컬 PC에 의존하지 않는 개발 사이클 | 클라우드 | 2장 표. 개발·테스트·빌드·PR·검증·병합·Preview 모두 클라우드 세션과 GitHub Actions에서 돈다 |
| 클라우드에서 수정부터 독립 검증·병합·Preview까지 성공 | 클라우드 | PR #102(브랜치 `claude/project-thread-3xm048-u4`, 클라우드 스레드 작성) → CI → 클라우드 독립 검증 기록 → 병합 실행기(GitHub App `mju-find-automerge`)가 2026-12-16 19:40Z 병합(`c3e3df7`) → Deploy Preview run 49888134983(workflow_run) → GitHub deployment 8611427872 success. 같은 날 #101·#103·#104도 같은 경로로 병합 |
| 세션 종료 뒤 상태 복원·재개 | 클라우드 | 상태는 저장소에 있다: 작업 기록 `docs/tasks/*.json`(`task-state.mjs resume <ID>`, `remote`), [handover.md](handover.md), PR·검증 댓글. 컨테이너가 회수돼도 원격 브랜치·PR·작업 기록이 남는다. 정체한 기록은 `ops-brief.mjs`가 찾는다(4장) |
| 불필요한 승인 요청 최소화 | 클라우드(설치본 갱신 대기) | PR #96 병합(`81eee58`): 독립 측정 안전 33건 확인 24→6, 강제 확인 7→0, 위험 34건 허용 0([PERMISSIONS.md](PERMISSIONS.md) 10-5). 클라우드 설치본은 아직 이전 판(3장) |
| 위험 명령·Production 보호 유지 | 클라우드 | 관리 설정 deny·가드 ask, Ruleset, `production` 브랜치·환경 분리, Production 자격증명은 소유자 PC만([PREVIEW-ISOLATION.md](PREVIEW-ISOLATION.md)) |
| 일부 작업이 정체돼도 다른 작업 지속 | 클라우드(감지 도구 추가) | 병합은 세션과 무관한 Actions 실행기, PR마다 merge-guard 독립 판정, 스레드별 작업 기록. 정체 감지는 이 문서 4장 |
| 추가 유료 서비스 없이 운영 | 클라우드 | 공개 저장소 Actions(무료), Vercel Hobby, Supabase Free, 기존 Claude 구독. 비용·한도는 7장. **클라우드 백업만 유료 가능성(R2)이 있어 소유자 결정**(6장) |

## 2. PC 의존 목록과 처리

| 절차 | 이전 | 지금 | 상태 |
| --- | --- | --- | --- |
| 코드 수정·단위 테스트·타입·린트·빌드 | PC(VS Code·WSL) | 클라우드 세션 `verify.sh`(빌드 포함, Hugging Face 허용 환경) | 클라우드 |
| 로컬 DB가 필요한 테스트 | PC Postgres | `scripts/db/local-test-db.mjs`(세션 안 임시 DB, 원격 DB 변수 제거) | 클라우드 |
| 브라우저 E2E(로컬 서버) | PC Playwright | `scripts/e2e/release-check.mjs`·`mobilePerf.mjs`(세션의 Chromium, WebKit은 공식 이미지 레이어) | 클라우드 |
| PR 생성·리뷰 댓글·검증 기록 | PC `gh` | `gh api`(REST). GraphQL·`gh pr`은 프록시가 막음 | 클라우드 |
| 충돌 해결 | PC git | `claude/*` 브랜치에서 `git merge`, merge-test(ci.yml dispatch) | 클라우드 |
| 병합 | 소유자 클릭 | 적격 PR은 `auto-merge.yml` 실행기(App 토큰). 소유자 병합 대상만 소유자 | 클라우드 / 소유자(정책 경로, 휴대폰 GitHub 앱 가능) |
| Preview 배포 | PC `deploy.mjs` | `deploy-preview.yml`(병합 뒤 workflow_run, 하루 상한) | 클라우드 |
| Preview 실제 브라우저 확인·스크린샷 | 소유자 Chrome(Claude in Chrome·Remote Control) | 세션은 `*.vercel.app`에 닿지 않게 둔다(비밀 없는 세션 원칙). 로그인 없는 화면은 Actions에서 우회 키로 확인하는 방안(5장) | 대체 준비 |
| 로그인한 Preview 확인(Google 계정·관리자 화면) | 소유자 Chrome | 로컬 에뮬레이션(`release-check.mjs`, 합성 세션)으로 기능 검증. 실제 Google 로그인은 소유자 | 소유자(PC 또는 휴대폰 브라우저) |
| 정책 설치본 갱신(클라우드) | 소유자가 웹 UI에 로더 붙여 넣기 | 에이전트가 `bootstrap.mjs loader`로 만든 로더를 `update_environment`로 제안 → 소유자 승인 1회(3장) | 소유자(승인만) |
| 정책 설치본 갱신(PC) | 소유자 PowerShell·UAC | PC에서 Claude Code를 쓸 때만 필요. 클라우드 개발에는 영향 없음 | PC 필수(PC 세션 한정) |
| Production 배포·롤백·운영 DB 마이그레이션 | 소유자 PC | 그대로. Production 자격증명은 GitHub·클라우드에 두지 않는다(PREVIEW-ISOLATION 결정) | PC 필수(정책) |
| 일일 Production 백업·복원 검증 | 노트북 작업 스케줄러 | 클라우드 백업(Actions + R2) 코드·Runbook 완료, 활성화는 비용·시크릿 결정 | 소유자(6장) |
| Vercel 사용량(Active CPU) 확인 | 소유자 대시보드 | Hobby는 CLI 조회 404. 대시보드는 휴대폰 브라우저로도 가능 | 소유자(PC 불필요) |
| iOS Safari·Android 실기기 확인 | 소유자 기기 | WebKit 에뮬레이션은 클라우드. 실기기는 대체 불가 | 소유자(실기기) |
| Realtime 서명 키 재등록 | PC DPAPI 스크립트 | 시크릿 변경이라 승인 작업. 필요할 때 Linux 절차 설계 | 소유자(드묾) |

## 3. 정책 설치본 갱신을 붙여 넣기 없이

클라우드 세션의 권한 정책(관리 설정·가드·`mju-run`)은 환경 Setup script가 **고정 커밋과 SHA-256**으로 설치한다. 저장소에 병합됐다고 곧바로 환경 정책이 되지 않게 하는 장치라 유지한다(자동 추종은 병합 경로 하나가 곧 root 실행 권한이 되므로 소유자 승인 경계 변경이다).

바뀐 것은 갱신 방법이다.

1. 감지: 새 세션의 `MJU-INIT … policy=behind(…)`(설치 뒤 `session-init`), `node scripts/cloud/bootstrap.mjs status`(종료 코드 10), `ops-brief.mjs`의 `policy-drift`.
2. 생성: `node scripts/cloud/bootstrap.mjs loader --out <스크래치>/loader.sh`(병합된 `vercel` 끝 기준, 사람이 해시를 옮겨 적지 않음). `git show <COMMIT>:scripts/cloud/env-setup.sh | sha256sum`으로 SHA256 일치를 확인한다.
3. 적용: 에이전트가 `update_environment`(Setup script 교체)를 호출한다. 이 호출이 곧 소유자 승인 창이며, 소유자가 승인해야만 저장된다. 웹 UI 복사·붙여 넣기가 없어진다. 새 컨테이너부터 적용되고 다음 세션의 `MJU-INIT managed=… guard=…`로 확인한다.

한계: 승인 창이 휴대폰 앱에서도 뜨는지는 아직 실측하지 않았다(미확인). 소유자 부재 중에는 승인 창이 대기하므로, 그동안 세션은 이전 설치본으로 판정된다(PR #96 뒤 가드는 불일치 중에도 읽기·검색·일반 쓰기를 막지 않는다, PERMISSIONS.md 10-3).

## 4. 정체 감지와 자동 복구 (`ops-brief.mjs`)

모든 스레드가 이벤트(PR 구독, 사용자 메시지)를 기다리는 동안에는 "아무 일도 안 일어나는 것"과 "걸려서 멈춘 것"을 구분할 주체가 없었다(2026-12-16 프로젝트 예약 작업 0개). 새 도구는 기존 판독기를 묶은 **읽기 전용 한 번 조회**다. 병합·승인·재실행을 직접 하지 않고, 누가 무엇을 할지와 이미 있는 안전한 도구를 알려 준다.

```bash
node scripts/context/ops-brief.mjs            # 요약(한국어, 조치 필요 건수)
MJU_PREVIEW_CAP=6 node scripts/context/ops-brief.mjs --json
```

| 감지 | 원천(재사용) | 분류 | 안전한 자동 대응 → 안 되면 대체 경로 |
| --- | --- | --- | --- |
| PR 수정 필요(CI 실패·충돌·검증 실패) | `merge-watch.loadOpen`·`merge-queue.primaryCause` | 에이전트 | `ci-digest.mjs`로 실패 줄만 → 작성 스레드 수정. 작성 스레드가 없으면 총괄이 새 스레드에 `task-state.mjs resume` |
| 검증 미배정(90분 넘게 기록 없음) | 같은 원천 | 에이전트 | 총괄이 독립 검증 배정(DELIVERY-POLICY) |
| 병합 가능한데 60분 넘게 미병합 | 같은 원천 + merge-guard | 에이전트 | 실행기 결과 확인, 같은 head에 한해 `mju-run ci-rerun`(재시도 한도), merge-test 재요청 |
| CI·GitHub 계산 90분 넘게 정지 | 같은 원천 | 에이전트 | 실행 목록 확인 → `mju-run ci-rerun` |
| `vercel`의 워크플로 실패(이후 성공이 없는 것만) | Actions runs 24시간 | 에이전트 | `ci-digest.mjs --sha`로 원인 분류: 네트워크·외부 서비스 일시 오류면 재실행, 코드면 수정 PR |
| 앱 변경이 Preview에 없음 | GitHub `preview` deployments + compare + `auto-preview.isAppChange` | 에이전트/대기 | 하루 상한이면 대기(다음 앱 변경 병합 때 함께 배포, 수동 실행으로 상한을 넘기지 않는다), 아니면 gate 사유 확인 |
| 작업 기록의 PR이 모두 닫혔는데 기록은 진행 중(24시간+) | `task-state.readDir` + PR 상태 | 에이전트 | 기록 상태를 실제와 맞춤(승인 항목은 바꾸지 않음 → 바꾸면 소유자 병합) |
| 작업 기록 72시간 무변화 | 같은 원천 | 에이전트 | 담당 스레드 확인, 끊겼으면 새 스레드에서 `task-state.mjs resume` |
| 클라우드 정책 설치본 뒤처짐 | `bootstrap.status` | 소유자(승인) | 3장. 상태를 못 읽으면(`policy-unreadable`) 시스템 오류라 에이전트 |
| 소유자 병합 PR의 승인 요청 상태 | `owner-approval.yml` runs + jobs(`withApprovalState`) | 승인 가능하면 소유자, 아니면 에이전트 | 4-2장 |
| 옛 head용 승인 요청이 대기 중 | 같은 원천(`staleApprovals`) | 대기 | 소유자에게 안내하지 않는다(승인해도 head 불일치로 무효) |
| 무결성 동결 | 경보 이슈(`frozenState`·`recheckableFreeze`) | 조회형은 에이전트(실행기 재조회), 그 밖은 대기 중 clear run이 있으면 소유자 | HARDENING.md |
| 소유자 조작 대기 | `task-state.waitingView` user_action | 소유자 | 총괄이 한 번에 모아 보고 |

첫 실행(2026-12-16)에서 실제로 찾은 것: 작업 기록 5개(`PERMISSIONS-1`, `PREVIEW-ISOLATION`, `S3-DATA`, `VERCEL-TOKEN-DASHBOARD`, `AUTOMERGE-EXPAND`)가 PR 병합·설정이 끝났는데도 진행 중·소유자 조작 대기로 남아 있었다. 그대로면 총괄의 "소유자 할 일" 취합에 이미 끝난 조작 4건이 섞인다. 상태만 실제와 맞췄다(이 PR). 끝난 기록에 남은 미해소 승인 표기(`AUTO-MERGE-CD` 협업자 제외 등)는 승인 기록이라 소유자 판단으로 남겼다.

### 4-2. 소유자 승인 안내와 작업 종료 조건 (2026-12-21 소유자 원칙, 영구)

실측: #149는 CI·독립 검증을 마친 뒤 3시간 넘게 `merge-guard` pending으로 남았다. 고장이 아니라 소유자 병합 대상의 의도된 대기였다. 실행기는 12:49Z에 승인 요청 run을 만들었고, 그 run은 사전 검사를 통과해 승인 단계에서 기다렸다. 그런데 구현 스레드는 "PR을 병합해 주세요"라고 안내했고(PR 페이지에서는 필수 상태 때문에 병합할 수 없다), 스레드는 그 뒤 깨어날 이벤트가 없어 멈췄다. 하트비트가 없었고, `ops-brief.mjs`는 세션 중개자가 compare 조회를 막아 실행 자체가 실패했다.

- 소유자에게 승인을 청하기 전에 실제로 승인할 수 있는 상태인지 확인한다: 현재 head용 `소유자 승인 merge #N@<head>` run이 있고, `review` 잡이 성공했고, `approve` 잡이 `waiting`일 것. 안내는 PR 페이지가 아니라 **그 Actions run 링크**와 "Review deployments → owner-approval → Approve"다. `ops-brief.mjs`의 맨 위 "소유자 승인" 목록이 이것을 모아 준다.
- 승인 대기와 시스템 오류를 구분한다. 요청 run이 없거나, 사전 검사가 실패했거나, 승인 뒤에도 병합되지 않거나, 상태를 읽지 못한 것은 에이전트 일이다(`pr-owner-unrequested`·`pr-owner-review-failed`·`pr-merge-stall`·`*-unreadable`). 옛 head용 요청은 안내하지 않는다.
- 승인 요청 생성은 소유자 일이 아니다. 요청이 있어야 하는데 없으면 하트비트의 `ops-brief.mjs`가 찾는다. 소유자 외의 것이 PR을 잡고 있으면(`ops:*`·대기·차단) 그 사유와 함께 `pr-owner-blocked`, 아무것도 없는데 요청이 없으면 `pr-owner-unrequested`(실행기 dispatch)다. 실행기 로그도 `소유자 승인 요청 안 함: <사유>` 줄을 남긴다(2026-12-22 #157: 소유자에게 넘긴 PR에 위임 기록 누락 코드가 남아 요청이 없었다, PR #158).
- 승인 요청이 여러 개면 한 번에 모아 안내한다. 승인을 기다리는 동안에도 독립 작업은 계속한다.
- 작업 종료는 CI·독립 검증 통과가 아니다. **병합 → `vercel` CI → Preview 배포 → Preview smoke 통과**까지 확인해야 끝난다(Production 대상은 출시 절차까지). 소유자 승인이 남으면 스레드는 그 run 링크를 남기고 열어 둔다. 하트비트(4-1)가 다음 확인을 맡는다.

### 4-1. 하트비트

스레드 자체의 정체(확인 창·질문 대기, 중단, 실패)는 `ops-brief.mjs`가 볼 수 없다. 예약 점검("MJU Find 운영 점검(3시간)")과 총괄이 프로젝트 스레드 목록을 `blocked`·`stopped`·`failed` 상태로 **한 번** 조회해 다음처럼 나눈다: 소유자 결정 대기면 보류 목록에 두고 다시 묻지 않는다, 기술 질문이면 총괄이 답한다, 중단·실패면 작업 기록으로 새 스레드에서 재개한다, 확인 창이면 대신 답하지 않는다(10분 뒤 자동 보류, PERMISSIONS 12장). 새 예약 작업은 만들지 않는다.

감지 도구만으로는 아무도 실행하지 않으면 소용이 없다. 이 저장소의 GitHub `schedule`은 실행이 크게 늦거나 빠진다(AUTO-MERGE 실측) — 예약 Actions는 믿을 수 없다. 대안은 Claude 예약 작업(claude.ai 프로젝트의 scheduled task)이 총괄 세션을 몇 시간마다 깨워 `ops-brief.mjs`를 돌리고, 에이전트 조치가 있을 때만 움직이며 없으면 말없이 끝내는 것이다. 2026-12-21 확인 시 이 예약 작업은 만들어지지 않은 상태였다(프로젝트 예약 작업은 일회성 재개 하나뿐). 4-2장 개선이 병합되면 총괄이 만든다: 소유자 승인 목록이 전과 같으면 다시 알리지 않고, 새로 승인 가능해진 건과 에이전트 조치만 움직인다. 비용은 한 번에 짧은 조회와 판단이므로, 간격은 3~4시간에서 시작해 변화가 없으면 늘린다(7장).

2026-12-23 변경: 이 AI 하트비트(3시간 예약 작업)는 껐다. 대신 GitHub Actions `ops-watch.yml`이 AI 없이 ops-brief를 돌리고, 재확인·쿨다운 뒤 새 이상만 이슈로 알리며, AI 판단이 필요한 것만 대기열 라벨로 넘긴다. 예약이 빠지는 문제는 실패한 vercel 실행의 workflow_run 이벤트와 시간 기준 판정으로 보완한다. 상세: [OPS-WATCH.md](OPS-WATCH.md).

## 5. Preview 실제 화면 확인을 PC 밖으로 (소유자 병합 PR)

현재 실제 Preview 화면 확인은 소유자 Chrome(인증된 Claude in Chrome 또는 Remote Control)에 의존한다. Preview 배포는 Vercel 배포 보호가 걸려 있고, 클라우드 세션은 비밀값 없는 원칙에 따라 `*.vercel.app`과 우회 키를 갖지 않는다.

대안(보호 워크플로 변경이라 high 독립 검증 뒤 소유자 병합): `deploy-preview.yml`의 배포 작업 끝에서, 방금 배포·커밋 확인을 마친 그 배포 URL을 `scripts/e2e/preview-smoke.mjs`가 Chromium으로 연다. 로그인 없는 화면 7개(홈·분실·습득·검색·안내·처리방침·약관)를 휴대폰 320·다크 390·데스크톱 1440에서 열어 상태 코드, 페이지 예외, 콘솔 오류 수, 가로 넘침, `/api/version` 커밋 일치를 확인한다.

- 우회 키는 그 Preview 프로젝트 한정 토큰으로 프로젝트 정보에서 읽는다(기존 hosted 회귀 스크립트와 같은 원천). 키를 읽은 **뒤에** Playwright를 설치하고, 그 뒤 단계에는 시크릿을 환경 변수로 주지 않는다(키 파일은 디스크에 있고 마지막 단계가 지운다).
- 키는 **브라우저에 넣지 않는다.** Node가 검사한 Preview 호스트(`checkBase`)의 `/api/version`에 한 번만 키와 `x-vercel-set-bypass-cookie`를 보내고(리디렉션 따라가지 않음), 받은 `_vercel*` 쿠키만 쓴다. `/api/version` 커밋 확인은 그 쿠키만으로 다시 요청하고(쿠키가 실제로 열리는지 함께 확인), Chromium에는 그 호스트 전용(`url` 지정, `domain` 없음)으로 넣는다. 처음 안(브라우저 전체 `extraHTTPHeaders`)은 다른 출처 하위 자원(Supabase 원본 이미지 대체 경로 등)에도 키를 붙였다(#115 독립 검증 B1, 로컬 Chromium 실측). 라우트별 헤더도 리디렉션을 따라가므로 쓰지 않는다. 고친 뒤 로컬 실측: 다른 출처 css·js·img와 같은 출처에서 바깥으로 302된 요청 5건 모두 헤더·쿠키 없음, 같은 출처 요청 3건은 쿠키만. 회귀 시험 `previewSmoke.test.ts`.
- 배포는 이미 끝났으므로 확인 단계는 `continue-on-error`다(배포 기록이 실패로 바뀌지 않게). 실패는 `ops-brief.mjs`가 마지막 Deploy Preview 실행의 단계 결과로 찾는다(`preview-smoke-failed`).
- 스크린샷·화면 글은 올리지 않는다. 공개 저장소라 Actions 로그·아티팩트를 누구나 볼 수 있고, Preview에는 테스트 게시글이 있다. 로그에는 상태와 개수만 남긴다. 눈으로 보는 화면 비교는 지금처럼 클라우드 세션의 로컬 에뮬레이션 캡처(`release-check.mjs`, 프로젝트 파일)로 한다.
- 비용: 배포마다 21회 렌더(Vercel Active CPU, Production과 같은 계정 한도). 그래서 저장소 변수 `MJU_PREVIEW_SMOKE=on`을 소유자가 켜기 전에는 돌지 않는다. 첫 실행에서 오탐(외부 스크립트 콘솔 오류 등)을 보정한다.
- 검증하지 못한 가정: 프로젝트 한정 토큰의 프로젝트 조회에 `protectionBypass`가 들어 있는지. 없으면 단계가 안내만 남기고 건너뛴다(소유자가 Vercel에서 Protection Bypass for Automation 생성). 또 하나, 키를 담은 API 요청에 Vercel이 우회 쿠키를 주는지. 주지 않으면 브라우저를 열지 않고 FAIL로 끝난다(키를 브라우저로 넘기는 쪽으로 물러서지 않는다).

로그인한 화면(Google OAuth)은 이 방법으로도 대체하지 않는다(실제 계정 세션을 Actions에 두지 않는다).

같은 PR에서 고친 기존 결함: `node scripts/ci/pr-risk.mjs --pr N`이 순환 import(`github-read` → `merge-readiness` → `pr-risk`) 때문에 최상위 await가 풀리지 않아(exit 13) 아무것도 출력하지 않았다. AGENTS.md가 위험도 판정 도구로 가리키는 명령이다. 회귀 시험 `entryPoint.test.ts`.

## 6. 반드시 소유자에게 남는 것

| 항목 | PC 필요 | 비고 |
| --- | --- | --- |
| 정책 설치본 갱신 승인(3장) | 아니오(승인 창) | 휴대폰 표시 여부 미확인 |
| 소유자 병합 대상 PR(정책·워크플로·의존성 등) | 아니오 | GitHub 웹·앱 |
| Production 배포·롤백, M-3 등 Production 마이그레이션 | **예** | 정책상 PC. 이번 자율 범위 밖 |
| 클라우드 백업 활성화 | 일부 | Cloudflare R2 결제 수단 등록(비용 결정), `wrangler login`, 복구 키 오프라인 보관, 백업 저장소 시크릿. 활성화 전까지 **PC가 꺼져 있으면 일일 Production 백업이 멈춘다** |
| Preview 토큰 재발급 | 아니오(대시보드) | 2026-12-12 발급 90일 → 2027-03 초 만료 전 |
| Supabase Preview 일시정지 복구 | 아니오(대시보드) | Free는 1주 비활성 시 정지. 자동 Preview가 돌면(앱 변경 병합) DB에 닿아 활동이 유지된다 |
| 실기기(iOS Safari 등)·실제 Google 로그인 확인 | 기기 | 미확인으로 기록하고 통과로 적지 않는다 |

## 7. 비용·자원

- GitHub Actions: 공개 저장소라 표준 러너 무료. 중복 실행은 concurrency와 auto-merge의 workflow_run 체인으로 줄인다. CI 재실행은 `mju-run ci-rerun`(같은 head·한도)만.
- Vercel Hobby: Active CPU 월 4시간(초과 시 다음 주기까지 함수 중단), Preview는 하루 상한(운영 변수 `MJU_AUTO_PREVIEW_DAILY_MAX`, 현재 6으로 운영 중 — 에이전트는 변수를 읽을 수 없어 상한 도달은 배포 기록으로 판단). 상한에 걸리면 배포를 미루고 개발·검증은 계속한다.
- Claude: 모델 배정은 AI-RESOURCE-POLICY. 하트비트는 짧은 조회만 하고 조치가 없으면 바로 끝내며, 변화가 없으면 간격을 늘린다.
- 새 유료 서비스는 없다. R2(백업)만 소유자 결정.

## 8. PC를 완전히 꺼도 되는 시점

- **개발·검증·병합·Preview**: 지금도 PC 없이 돈다(1장 근거). 소유자 병합 대상 PR과 승인 창은 휴대폰으로 처리할 수 있다.
- **꺼 두면 멈추는 것**: 노트북 일일 Production 백업(클라우드 백업 활성화 전까지), Production 배포(이번 범위 밖), PC Claude Code 세션의 설치본 갱신(PC를 쓰지 않으면 무관).
- 따라서 "백업 공백을 감수한다" 또는 "클라우드 백업을 활성화한다" 중 하나를 소유자가 정하면 PC를 꺼도 된다. 그 전에는 PC를 끄는 기간만큼 Production 백업이 없다.

## 9. 다른 프로젝트와의 공통화 (분석만)

권한 판단·감사·실행기·감소율 측정은 [PERMISSIONS.md](PERMISSIONS.md) 10-7·10-8에 정리돼 있다. 운영(오케스트레이션) 쪽 공통 요소는 아래와 같다. YachtLab·AgentDock·SnapPrompt의 코드·정책은 바꾸지 않았다.

| 요소 | MJU | YachtLab | 공통 하네스로 뽑을 때 |
| --- | --- | --- | --- |
| 작업 기록·재개 | `task-state.mjs`(YachtLab 포트, `mju-find-task-v1`) | 원본 `task-state.mjs` | 스키마 이름·배포 대상 열거만 설정으로. 이미 거의 같은 코드 |
| 시작 브리핑 | `MJU-INIT`(환경·정책 해시·`policy=`) + `task-state resume` | `scripts/harness/start.mjs`(원칙·진행 작업·열린 사건) | 환경 준비(MJU)와 원칙·사건(YachtLab)을 한 출력으로 |
| 정체 감지 | `ops-brief.mjs`(PR·실패 run·Preview 지연·기록 정체·정책 불일치, 읽기 전용) | `stall-watch.mjs check/recover`(병합 큐), `ops-status.mjs`(공개 상태) | 판독(읽기)과 복구(한 단계, 한도)를 나누는 YachtLab 구조가 공통 틀. MJU는 병합이 Actions 실행기라 복구 단계가 거의 필요 없다 |
| 병합 실행 | Actions + GitHub App, merge-guard 필수 상태 | 채팅 세션 + `send_later` 예약 쌍(`merge-rearm`) | 세션과 무관한 Actions 실행기가 더 견고(PERMISSIONS 10-7). YachtLab 이전은 strict 브랜치·수동 승인 검토 필요(소유자 결정) |
| 위험도·검증 기록 | `pr-risk.mjs`, `MJU-FIND-VERIFY`, 승계 규칙 | 원본 `pr-risk.mjs`, 검증 기록 | 기록 접두어와 경로 규칙만 프로젝트 설정으로 |
| 사건 기록 | 가드 감사 기록·`mju-run audit`(자동) | `incident.mjs`(수동, `docs/harness/incidents.jsonl`) | 자동 집계 + 사람이 쓰는 근본 원인 기록을 같은 형식으로 |
| 모델 배정·비용 | AI-RESOURCE-POLICY, 작업 기록 `model_assignment` | 같은 정책 원본 | 이미 공통 |

공통 하네스를 별도 저장소로 뽑는 일은 세 프로젝트 이상에서 같은 코드가 안정된 뒤 소유자 결정으로 한다. 지금 뽑으면 프로젝트별 보안 경계(MJU의 명령 시점 가드, YachtLab의 분류기 중심)가 섞인다.
