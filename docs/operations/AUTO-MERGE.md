# 자동 병합·지속적 Preview 배포 설계 (AUTO-MERGE-CD)

2026-12-08 작성. 소유자 지시: PR마다 소유자가 직접 병합하는 방식을 YachtLab의 자동 병합·지속적 배포 방식으로 바꾸되, Production·운영 DB·시크릿·고위험 보안 정책의 승인 절차는 유지한다. 참고: YachtLab `merge-guard.yml`, `merge-watch.mjs`, `merge-readiness.mjs`, `DEVELOPMENT-DELIVERY-POLICY.md`(DEVOPS-5).

이 문서의 코드는 **권한 변경 없이** 들어간다. 쓰기 동작은 모두 저장소 변수로 꺼져 있고(휴면), 소유자가 5장의 초기 설정 스크립트를 한 번 실행하면 켜진다. 2026-12-08 소유자 승인: 구현 방향 동의, PR #6~#10을 하나의 통합 PR로 정리, 설정은 단일 스크립트로, 협업자 제외와 `preview` 승인 제거는 보류.

> 2026-12-16: 자동 병합 범위 확대와 병합 실행기(9장). 소유자 승인은 병합 정책 자체·권한 확대·보안 정책 완화·비가역 데이터 변경·비용·Production 배포에만 남고, 병합은 GitHub auto-merge 대신 `auto-merge.yml`이 최신 `vercel`과의 merge-test 뒤 직접 한다(소유자 1회 설정 뒤). `pull_request_target` startup_failure는 원인(공개 저장소 기본 차단) 확인 후 `workflow_run` 중계로 해결(3-3).
>
> 2026-12-12: Preview 분리([PREVIEW-ISOLATION.md](PREVIEW-ISOLATION.md))가 적용돼 `MJU_PREVIEW_ISOLATION=on`이면 merge-guard는 high **앱** 변경도 high 독립 검증과 함께 자동 병합 대상으로 본다. 인프라·정책 파일(`INFRA_PATHS`, `OWNER_MERGE_PATHS`), 불완전한 파일 목록, 외부 작성자, 작업 기록 승인 변경은 계속 소유자 병합이다. 스위치가 없으면 아래 규칙 그대로다.

## 1. 요약

| 목표 | 방법 | 상태 |
| --- | --- | --- |
| 위험도별 검증 후 일반 PR 자동 병합 | GitHub 기본 auto-merge + 필수 상태 `merge-guard` | 구현(휴면), 5장 스크립트로 활성화 |
| 최신 SHA·CI 기반 적격 판정 | `merge-guard.mjs`가 **현재 HEAD**의 `verify`와 그 SHA의 `MJU-FIND-VERIFY` 기록으로 판정 | 구현 |
| 검증 안 된 커밋 자동 병합 차단 | 새 커밋엔 상태가 없음(필수 검사 미충족) + 가드가 auto-merge를 끔 | 구현(휴면) |
| 병합 대기열·충돌 관리 | `merge-watch plan`(순서·겹침), 충돌은 작성 스레드가 `vercel` 병합 → 검증 승계 | 기존 도구 + 보강 |
| Preview 배포 자동화 | `vercel` push CI 성공 → 앱 변경이 있을 때만 Deploy Preview(일일 상한) | 구현(휴면) |
| 승인 요청 묶음 | 고위험 PR 병합·Preview 승인·사용자 조작을 총괄이 한 번에. 작업 기록 `approvals` 변경은 base/head JSON 비교로 소유자 병합 | 정책 + 구현 |
| 완료된 Dependabot PR 정리 | 그룹 PR 1개로 통합 + `vercel`에 이미 반영된 PR 자동 닫기 | 구현(휴면) |
| 반복 조회·토큰 최소화 | 판정은 Actions가 이벤트로, 에이전트는 상태 1개·PR 구독만 | 구현 |

**고위험 PR은 계속 소유자가 병합한다(결정).** 이유: 구현·검증 스레드가 모두 소유자 계정으로 동작해 "다른 사람의 검증"을 기계가 강제하지 못하고(YachtLab도 관례로 둔다), 고위험 범위가 CI/CD·인증·의존성·DB·배포 도구처럼 한 번의 실수가 시크릿이나 운영 데이터로 이어지는 곳이기 때문이다. 정책 문서(AGENTS.md, CLAUDE.md, CI_CD.md, DELIVERY-POLICY 등)를 바꾸는 PR과 소유자 외 작성자 PR도 소유자 병합이다.

## 2. 현재 상태 (2026-12-08 API 조회)

- 저장소: 공개, 기본 브랜치 `vercel`, `allow_auto_merge=false`, merge·squash·rebase 허용, `delete_branch_on_merge=false`.
- Ruleset `vercel: PR + CI 필수`(28936456): 삭제·강제 Push 금지, PR 필수(승인 1명, 코드 소유자 승인, 최종 Push 후 재승인, 새 Push 시 기존 승인 무효), 필수 검사 `verify`(GitHub Actions 앱 15368, strict 아님), 병합 방식 merge·squash, 우회: Admin 역할(PR 병합에서만).
- Ruleset `claude/*`(28936459): `claude/**` 생성·갱신·삭제는 Admin만.
- CODEOWNERS: `* @oyueo-mm`.
- 쓰기 권한 협업자 3명(2026 팀 프로젝트 시기, CI_CD.md 5장). 클라우드 세션에서는 협업자·Actions 설정 API가 막혀 있어 재확인하지 못했다(설정 스크립트가 소유자 계정으로 확인해 출력한다).
- **개인 소유 저장소의 협업자는 읽기 권한으로 낮출 수 없다.** GitHub 공식 문서(github/docs `permission-levels-for-a-personal-account-repository.md`, 2026-12-07 판): "A repository owned by a personal account has two permission levels: the repository owner and collaborators", "Collaborators on a personal repository can pull (read) the contents of the repository and push (write) changes", "Collaborators can't have read-only access to repositories owned by a personal account." 협업자 API의 `permission` 값도 조직 저장소에서만 의미가 있다. (docs.github.com은 이 클라우드 환경에서 DNS가 막혀 있어 github/docs 원본을 git으로 읽었다.)

**지금 소유자가 모든 PR을 직접 병합해야 하는 실제 원인**: 에이전트가 소유자 계정으로 PR을 만들기 때문에 GitHub 규칙상 작성자는 자기 PR을 승인할 수 없다. 코드 소유자(소유자 본인) 승인이 필수이므로 어떤 PR도 규칙을 만족하지 못하고, 소유자가 "bypass rules"로 병합하는 것만 가능하다. 즉 사람 리뷰 요건이 실제로는 리뷰가 아니라 "소유자 클릭"으로만 작동하고 있다. 자동화는 이 요건을 **검증 기록 + 가드 상태**라는 기계적으로 확인 가능한 요건으로 바꾸는 것이다.

## 3. 설계

### 3-1. 흐름

```text
개발 스레드: 브랜치 Push → PR(vercel) → CI `verify`(시크릿 없음) 성공 이벤트 → [low] merge-watch enable <PR> --apply
   ├─ 검증 스레드(medium): 대상 SHA 검증 → MJU-FIND-VERIFY 댓글 → (CI 성공 뒤) merge-watch enable <PR> --apply
   └─ merge-guard.yml (pull_request_target·workflow_run·issue_comment, vercel의 코드로 실행)
        → 현재 HEAD에 상태 merge-guard = success | pending | failure
GitHub auto-merge: verify + merge-guard 모두 success일 때 병합 커밋으로 병합(소유자 계정)
vercel Push → CI → (CI 성공) Deploy Preview: 앱 변경 있음 + 일일 상한 미만 → 배포
고위험·정책·외부 작성자 PR: merge-guard = pending("소유자 병합 필요") → 총괄이 묶어서 소유자에게 1회 요청
```

### 3-2. 병합 주체 판정 (`scripts/ci/merge-guard.mjs`)

| 조건 | merge-guard | 병합 |
| --- | --- | --- |
| 차단(충돌, CI 실패, 검증 fail/blockers, Draft, 보류 라벨, 대상 브랜치 오류) | failure | 작성 스레드 수정 |
| 고위험(`pr-risk.mjs`) / 정책 파일 / 작업 기록의 승인(`approvals`) 줄 변경 / 작성자가 `oyueo-mm`가 아님(Dependabot 포함) | pending `소유자 병합 필요: …` | 소유자(우회 병합) |
| 대기(CI 실행 중, 검증 기록 없음·낡음·위험도 부족, GitHub 계산 중) | pending `대기: …` | 해소 후 재판정 |
| low: 현재 HEAD `verify` 성공 / medium: + 그 SHA의 소유자 검증 기록(risk ≥ medium, pass, blockers=0) | success | auto-merge |

- 검증 기록은 **OWNER 작성만** 인정한다(이번 변경. 이전에는 COLLABORATOR도 인정). `scope=`는 마지막 필드이며 공백을 허용한다(기존 기록 #2~#4·#8·#9가 공백을 써서 인정되지 않던 문제 수정).
- 댓글은 최대 3,000개까지 읽고, 다 읽지 못하면(공개 저장소라 누구나 댓글 가능) 검증 판정 불가 `verification-unreadable`로 대기한다. 뒤쪽의 `fail` 기록이 잘려 앞의 `pass`로 통과하는 일을 막는다(fail-closed).
- 기록 승계: 뒤 커밋이 **모두 병합 커밋**(`vercel`을 병합)이고 PR 자체 diff가 같을 때만. 일반 커밋으로 같은 줄을 옮긴 경우는 승계하지 않는다.
- 에이전트가 작업 시작 때 지시로 읽는 문서(`docs/operations/handover.md`, `docs/PROJECT_CONTEXT.md`, `docs/CLOUD_DEVELOPMENT.md`)와 작업 기록(`docs/tasks/*.json`)은 low가 아니라 **medium**(독립 검증 필요)이다. 작업 기록의 `approvals` 줄을 바꾸면 소유자 병합이다. 에이전트가 "승인 받음" 기록을 스스로 넣어 CI만으로 병합하지 못하게 하기 위해서다.
- 위험도 보강: `.vercelignore`, `.npmrc`, `certs/`(DB CA), `src/lib/devstats/vercelDeployment.mjs`(배포 도구가 토큰과 함께 import)를 high로 추가. 배포 도구가 import하는 파일이 모두 high인지 `autoMerge.test.ts`가 검사한다. 자동 병합되는 low·medium 코드가 배포 작업의 토큰 경로에 닿지 않게 하기 위해서다.

### 3-3. merge-guard (필수 상태, `.github/workflows/merge-guard.yml`)

- 이벤트: PR 이벤트(새 커밋·라벨·Draft·Ready·대상 변경), CI 완료(`workflow_run`), **소유자의** 검증 댓글 작성·수정·삭제(`issue_comment`, 다른 사람 댓글로는 실행되지 않아 진행 중인 가드를 취소할 수 없다).
- 동시성: 세 이벤트 모두 PR 번호 하나의 그룹이고 새 실행이 이전 실행을 취소한다. 각 실행은 그 시점의 PR을 다시 읽으므로 낡은 판정이 새 상태를 덮어쓰지 않는다.
- **PR 코드를 실행하지 않는다.** 세 이벤트 모두 `vercel`에 있는 워크플로 파일과 `scripts/ci/`를 실행하고, PR의 diff·댓글·검사 결과는 API로 데이터만 읽는다. 시크릿 없음.
- PR 이벤트에 `pull_request_target`을 쓰는 이유: 일반 `pull_request`는 워크플로 파일을 PR에서 가져오므로, PR이 가드를 "success를 쓰는 단계"로 바꿔치기할 수 있다. `pull_request_target`은 `vercel`의 가드가 새 HEAD를 판정하고 auto-merge를 끈다(빌드 포함 CI가 끝나기 몇 분 전에). CI_CD.md의 "pull_request_target 미사용" 원칙은 "PR 코드를 실행하는 곳에는 쓰지 않는다"로 좁혔고, `workflowPolicy.test.ts`가 이 파일만 허용·헤드 체크아웃 금지·시크릿 금지를 검사한다.
- fail-closed: 새 커밋에는 상태가 없다 → 필수 검사 미충족. 포크 PR에는 쓰지 않는다 → 소유자 병합. GitHub가 병합 가능 여부를 늦게 계산하면 최대 3회(4초 간격) 다시 읽는다.
- auto-merge가 켜진 PR이 더 이상 적격이 아니면 auto-merge를 끈다(GraphQL, Actions 안에서만). 소유자 우회 권한이 auto-merge에 적용되는지에 대한 GitHub 동작이 문서로 확인되지 않아(커뮤니티 보고만 있음) 필수 상태와 끄기를 함께 둔다.
- 휴면: 저장소 변수 `MJU_MERGE_GUARD`가 `on`이 아니면 판정만 하고 작업 요약에 적는다.
- **auto-merge 정체 재판정(2026-12-16)**: PR #77은 auto-merge 켜짐 → merge-guard `success`(현재 HEAD 검증) → `verify` 성공 → `mergeable_state=clean`까지 갖췄는데도 8시간 넘게 병합되지 않았다. PR 타임라인에는 `auto_merge_enabled`만 있었고 실패·해제 이벤트는 없었다. Ruleset(strict 아님, 필수 상태 `verify`·`merge-guard`, 필수 리뷰 0)과 커밋 작성자·서명은 같은 시각에 병합된 #70·#76과 같았다. **원인은 확정하지 못했다.** #72·#76·#79·#70도 "auto-merge 켜짐 → 상태 success" 순서였는데 수 초 안에 병합됐으므로 순서만으로는 설명되지 않는다(2026-12-16 타임라인 조회). 그래서 9장의 실행기가 GitHub auto-merge에 기대지 않고 직접 병합하며, 아래 재판정은 실행기가 꺼져 있을 때의 보조 수단으로 남긴다. `schedule`(30분마다) 실행이 `merge-guard.mjs --stalled --apply`로 auto-merge가 켜져 있고 20분 넘게 변화가 없는 열린 `vercel` PR만 골라 같은 판정 코드로 상태를 다시 올린다. 이 실행은 병합하지 않고 auto-merge를 켜지도 않는다. 판정이 달라졌으면 pending/failure를 달고 auto-merge를 끈다. 두 번 넘게 재판정한 뒤에도 남는 PR은 `merge-watch report`의 "N분 넘게 병합 가능한 채 대기" 목록에 남아 소유자 병합으로 넘어간다. 재판정으로 실제 병합이 일어나는지는 이 변경이 `vercel`에 들어간 뒤 첫 정체 사례에서 확인한다(미실측).
- **선행 PR 병합 뒤 후속 PR 재판정(2026-12-16)**: `Depends-on: #N`을 적은 PR은 선행 PR이 열려 있는 동안 merge-guard가 pending(dependency open)이다. 선행 PR이 병합돼도 후속 PR 자신에게는 이벤트가 없어서, auto-merge가 꺼진 후속 PR은 다음 푸시·댓글까지 pending으로 남았다(#105는 #104 병합 뒤 35분 대기, 임시로 검증 댓글을 다시 달아 풀었다). 이제 `vercel` 푸시 CI가 요청되는 순간(= PR 병합 직후) merge-guard가 `--dependents --apply`로 본문에 선행 PR을 적은 열린 `vercel` PR을 모두 다시 판정하고, 30분 스케줄(`--stalled`)도 선행 PR을 적고 20분 넘게 조용한 PR을 함께 다시 본다. 판정 코드는 같고, 병합하지도 auto-merge를 켜지도 않는다. 후속 PR은 그 커밋의 최신 `merge-guard` 상태와 판정(상태·설명)이 같으면 다시 올리지 않는다(커밋·컨텍스트당 상태 1,000개 상한, #116 검증 권고). auto-merge 정체 PR은 GitHub 재확인을 위해 지금처럼 매번 올린다.
- **`pull_request_target` startup_failure(2026-12-16 원인 확인·해결)**: 이 이벤트의 실행 160건이 처음(2026-12-08)부터 모두 `startup_failure`였다(작업 0개). 실행 화면의 주석: "GitHub restricts `pull_request_target` on public repositories by default. To allow the event trigger, configure an Actions policy." GitHub 문서 "Securely using pull_request_target"의 기본 정책(공개 저장소에서 이 이벤트를 막음)이다. 정책을 완화하지 않고, PR 이벤트를 `workflow_run`으로 받도록 바꿨다: CI가 요청될 때(`requested`, 새 HEAD·열기·다시 열기)와 끝날 때, 그리고 권한 없는 중계 워크플로 `pr-events.yml`(라벨·Draft·대상 브랜치·auto-merge 켜기)이 끝날 때. `workflow_run`은 항상 `vercel`의 워크플로 파일로 실행되므로 신뢰 경계는 그대로다. 그동안 잘못 병합된 일은 없다(새 HEAD에는 상태가 없어 필수 검사 미충족).

### 3-4. auto-merge 켜기 (`merge-watch.mjs enable|drain --apply`)

- 에이전트(소유자 계정)만 켠다. Actions의 `GITHUB_TOKEN`이 병합하면 `vercel` push 워크플로(CI, Preview)가 시작되지 않기 때문이다(YachtLab 실측).
- 도구가 두 가지를 직접 확인하고 아니면 거부한다: (a) 소유자가 5장을 적용했는지(`allow_auto_merge=true` + `vercel`의 활성 Ruleset이 `merge-guard`를 필수로 요구), (b) PR이 적격인지(차단 없음, 소유자 병합 대상 아님, **현재 HEAD의 `verify` 성공**, 남은 대기는 GitHub 병합 가능 계산뿐).
- **CI 성공 뒤에만 켠다.** 소유자 우회 권한이 auto-merge에도 적용되는지 확인되지 않았기 때문이다(적용된다면 CI 전에 켜는 순간 병합될 수 있다). 새 커밋이 오면 가드가 auto-merge를 끄고, CI 성공 뒤 다시 켠다. 적용되지 않음이 실제로 확인되면(4-2) CI 전에 켜도록 완화할 수 있다(`merge-guard.mjs`의 `ENABLE_WAITS`, 별도 PR·검증).
- 누가 언제: low = 개발 스레드가 PR 구독으로 CI 성공 이벤트를 받은 뒤. medium = 검증 스레드가 기록을 남긴 뒤(CI 성공이면 바로). 총괄은 `drain --apply` 한 번으로 남은 적격 PR을 모두 켠다. 병합 방식은 `merge`(병합 커밋).
- `--apply` 없이는 무엇을 할지만 출력한다.

### 3-5. 대기열·충돌

- `vercel` Ruleset이 strict가 아니므로 "브랜치 최신화" 단계가 없다. GitHub auto-merge가 PR별로 독립 병합하며 순서는 준비된 순서다.
- 충돌: auto-merge는 충돌 PR을 병합하지 않고, 가드는 `failure: conflict`를 단다. 작성 스레드가 `vercel`을 자기 브랜치에 병합해 해결한다. PR 자체 diff가 그대로면 검증 기록이 승계되어 재검증이 필요 없고, 충돌 해결로 diff가 바뀌면 그 부분만 재검증한다.
- 겹침 예방: `merge-watch plan`이 같은 파일을 바꾸는 PR을 표시한다. 총괄은 작업 기록 `scope.files`로 동시 작업을 조율한다(기존 DELIVERY-POLICY 6장).

### 3-6. Preview 자동 배포 (`deploy-preview.yml` + `scripts/ci/auto-preview.mjs`)

- 트리거: `vercel` push의 CI가 성공(`workflow_run`)하고, 그 커밋이 아직 `vercel` 끝이며, 변수 `MJU_AUTO_PREVIEW=on`.
- 시크릿 없는 `gate`가 기존 신뢰된 커밋 검사를 그대로 하고, 마지막으로 성공한 `preview` 배포 이후 **앱 파일**이 바뀌었는지(문서·테스트·CI 도구·워크플로만 바뀌면 건너뜀)와 24시간 배포 수(`MJU_AUTO_PREVIEW_DAILY_MAX`, 기본 3)를 본다. Function Storage(배포당 약 0.31GB)와 Active CPU 예산 때문이다. `deploy` 작업의 Storage 가드(`MAX_DEPLOYMENTS`)도 그대로다.
- 자동 실행은 고정 별칭을 옮기지 않고 CSP는 report-only다.
- `concurrency: deploy-preview`(취소 없음)로 실행 1개 + 대기 1개만 남는다. 여러 병합이 몰리면 최신 커밋 하나로 묶인다.
- `preview` 환경 승인 제거와 `MJU_AUTO_PREVIEW` 켜기의 조건·절차는 5장 끝. 수동 실행은 저장소 소유자만.

### 3-7. Dependabot

- `.github/dependabot.yml`에 `groups`를 넣어 한 달치 Actions 갱신이 PR 1개로 온다(#2~#4처럼 3개가 따로 오지 않게).
- `dependabot-cleanup.yml`: `vercel`의 워크플로와 로컬 복합 액션(`.github/actions/*/action.yml`, 따옴표 `uses:` 포함)이 이미 목표 버전 이상을 고정하고 있거나 그 Action을 더 쓰지 않으면 해당 Dependabot PR을 설명 댓글과 함께 닫는다. 버전 주석이 없는 고정, 다른 생태계, 해석 못 한 제목(그룹 PR 포함)은 남긴다. 닫기는 되돌릴 수 있다(reopen). 휴면 변수 `MJU_DEPENDABOT_CLEANUP`.
- Dependabot PR 병합은 자동화하지 않는다(CI/CD = high, 작성자 dependabot).

### 3-8. 승인 묶음

소유자에게 가는 요청은 총괄이 모아 **한 메시지**로 보낸다: (1) `merge-watch report`의 "소유자(…)" PR 중 준비된 것(병합 순서 포함), (2) 대기 중인 Preview·Production 환경 승인, (3) 작업 기록 `wait.kind=user_action`. Preview 승인은 3-6의 동시성 규칙으로 최신 1건만 남는다. 이미 받은 승인은 `approvals[]`에 근거와 함께 기록하고 다시 묻지 않는다.

### 3-9. 조회·토큰 최소화

- 판정은 Actions가 이벤트마다 하고 결과를 상태 1개(`merge-guard`, 설명에 사유 코드)로 남긴다. 에이전트는 반복 조회하지 않고 PR 구독 이벤트로 깨어난다.
- 필요할 때만 한 번: `merge-watch.mjs report`(열린 PR 전체 1회), `merge-guard.mjs --pr N`(1건 판정, 쓰기 없음).
- AI 호출이 없는 워크플로만 추가했다. 성공 로그는 결과 줄만 본다.

## 4. 신뢰 경계와 잔여 위험

### 4-1. 협업자 쓰기 권한의 대안 비교 (2장의 공식 문서 결과)

| 대안 | 효과 | 단점 | 판단 |
| --- | --- | --- | --- |
| 읽기로 낮추기 | — | 개인 저장소에서는 **불가**(공식 문서) | 제외 |
| 협업자 제외 | 쓰기 권한 자체가 사라짐(가장 단순) | 사용자 결정 보류 사항, 되돌리려면 재초대 | 보류(별도 승인) |
| 저장소를 조직으로 이전 후 Read 역할 | 세분화된 권한 | 이전은 URL·Actions·Vercel·설정 전반에 영향, 범위 불명확 | 제외 |
| **전체 브랜치·태그 쓰기 제한 Ruleset**(vercel 제외 모든 브랜치, 모든 태그: 생성·Push·삭제는 Admin과 Dependabot만) | 협업자는 브랜치·태그를 만들거나 Push할 수 없어 **자기 워크플로를 실행할 수 없다**(상태 위조 경로 차단). 포크 PR 워크플로는 읽기 전용 토큰. 협업자 PAT로 만든 상태는 소스가 GitHub Actions가 아니라 필수 검사로 인정되지 않음 | 협업자의 PR 병합 버튼·라벨·auto-merge 토글·워크플로 재실행은 남음(모두 `verify`·`merge-guard`·환경 승인에 막힘). 기존 `claude/*` Ruleset과 겹침(무해) | **채택**(5장 스크립트 1·2단계) |

### 4-2. merge-guard 추가 검증 (실행 출처·위조·동시성·SHA 경합·소유자 우회)

| 질문 | 근거 | 결과 |
| --- | --- | --- |
| 가드는 어느 코드로 실행되나 | `pull_request_target`은 **PR의 대상 브랜치**의 워크플로, `workflow_run`·`issue_comment`는 기본 브랜치(`vercel`)의 워크플로를 실행한다. `branches: [vercel]`이라 `vercel` 대상 PR만. 체크아웃은 기본 ref(헤드 아님), 시크릿 없음 | `vercel`에 병합된(소유자 검토) 코드만 실행. `workflowPolicy.test.ts`가 고정 |
| 다른 대상 브랜치를 만든 PR로 가드를 바꿔치기 | 그 브랜치의 워크플로가 실행되지만, 브랜치 생성·Push가 Admin만(4-1) | 차단(5장 적용 후). 적용 전에는 휴면이라 영향 없음 |
| 상태 위조: 협업자 브랜치·태그의 워크플로 | 4-1 Ruleset | 차단 |
| 상태 위조: PAT·다른 앱 | 필수 검사 소스를 GitHub Actions(15368)로 고정 | 차단 |
| 상태 위조: 포크 PR 워크플로 | 포크의 `pull_request`는 읽기 전용 토큰. 가드는 포크 PR에 쓰지 않음 | 차단(소유자 병합) |
| 상태 위조: PR 자체의 워크플로 변경 | `.github/` = high → 가드 pending, 새 커밋마다 `vercel` 가드가 auto-merge를 끔 | 차단 |
| 동시성 취소 악용 | `issue_comment`는 OWNER 댓글만 실행. 라벨·커밋 이벤트는 쓰기 권한자만 발생, 취소돼도 마지막 실행이 그 시점 PR을 다시 읽어 판정 | 지연만 가능, 잘못된 success 불가 |
| 늦은 실행이 새 상태를 덮어씀 | 세 이벤트 모두 PR 번호 하나의 그룹(`cancel-in-progress`). 상태는 **평가한 SHA에만** 쓴다(`guardOne` 시험) | 차단 |
| SHA 경합(평가 중 새 Push) | 상태는 평가한 SHA X에 붙는다. 새 HEAD Y는 상태가 없어 필수 검사 미충족 → Y의 실행이 판정. auto-merge는 병합 시점 HEAD의 필수 검사를 본다 | 차단(fail-closed). 시험: `merge-guard runtime` |
| 소유자 우회가 auto-merge에 적용되나 | 공식 문서: "Auto-merge merges a pull request automatically after all required reviews and status checks pass." 우회 언급 없음. 커뮤니티 보고는 엇갈림 | 확정하지 않음. **auto-merge는 CI 성공·적격일 때만 켜고, 새 Push면 가드가 끈다** → 적용되더라도 검증되지 않은 커밋은 병합되지 않는다 |
| 작업 기록 승인 위조 | `approvals` 배열을 merge-base와 head의 JSON으로 비교(키 순서 무관, 필드 하나·순서·추가·삭제 모두 변경). 새 기록은 pending·not_needed·basis 없음만 허용. 읽기 실패는 소유자 병합 | 차단 |
| 댓글 폭주로 fail 기록 누락 | 댓글 3,000개까지, 다 못 읽으면 대기 | 차단 |

### 4-3. 잔여 위험

| 경로 | 막는 장치 | 결과 |
| --- | --- | --- |
| 에이전트가 소유자 계정으로 우회 병합·위조 | 정책(AGENTS.md)과 로컬 deny. 계정이 하나라 기계적 차단 불가 | **잔여(기존과 동일)**. 완전 차단은 두 번째 계정 |
| 검증자 독립성 | 다른 스레드가 쓰는 관례(같은 계정) | 잔여(YachtLab과 동일) |
| 협업자의 운영성 방해(라벨로 보류, auto-merge 끄기, 워크플로 재실행) | 병합·배포 권한은 없음 | 잔여(가용성만). 협업자 제외 시 해소 |

## 5. 초기 설정 (소유자 1회 실행, `.github/tools/setup/delivery-setup.mjs`)

통합 PR 병합 뒤 `vercel` CI가 성공하면 소유자 터미널(`gh auth login` = `oyueo-mm`, Node 22+, `vercel` 최신 체크아웃)에서:

```bash
node .github/tools/setup/delivery-setup.mjs                          # dry run: 사전 확인 + 계획(읽기만)
node .github/tools/setup/delivery-setup.mjs --apply --first-preview  # 적용 + Preview 시크릿(없으면) + 첫 Preview
```

| 단계 | 변경 | 비고 |
| --- | --- | --- |
| 사전 확인 | 로그인 계정·관리자 권한·기본 브랜치·병합 커밋 허용, `vercel` 끝에 가드 파일 존재, 그 커밋 CI 성공, Ruleset 28936456이 검토된 형태인지, Dependabot 앱 id | 하나라도 실패하면 아무것도 바꾸지 않고 종료 |
| 백업 | 저장소 설정, 모든 Ruleset 전체, 변수 → `~/.mju-find/delivery-setup/<시각>/before.json` | 시크릿 값 없음 |
| 1 | Ruleset "delivery: branches admin-only": `vercel` 외 모든 브랜치 생성·Push·삭제 = Admin·Dependabot만 | 강화 |
| 2 | Ruleset "delivery: tags admin-only": 모든 태그 = Admin만 | 강화 |
| 3 | 변수 `MJU_MERGE_GUARD=on`, `MJU_DEPENDABOT_CLEANUP=on` | 휴면 해제 |
| 4 | `allow_auto_merge=true` | |
| 5 | Ruleset 28936456: 승인 1→0, 코드 소유자·최종 Push 승인 해제, 필수 검사 `verify`+`merge-guard`(GitHub Actions). 삭제·강제 Push 금지, PR 필수, 병합 방식, 우회(Admin, PR만) 유지 | 마지막에 완화 |
| 단계별 확인 | 각 단계 직후 다시 읽어 기대값과 비교. 실패하면 **이미 한 단계를 역순으로 되돌리고** 종료 | `undo.json` 저장 |
| 사후 확인 | `rules/branches/<이름>`으로 main·임의 브랜치·`claude/x`·`dependabot/x`에 생성·Push·삭제 제한이 실제 적용됐는지, `vercel`에 PR·필수 검사가 있는지, 협업자 실제 권한(write로 표시되고 Ruleset으로 막힘), 워크플로 활성 | `after.json` |
| 첫 Preview(`--first-preview`) | `preview` 시크릿이 없으면 등록 도구(dry-run → y/N → **대시보드에서 만든 프로젝트 한정 토큰을 숨김 입력** → 범위 증명 → 저장, `docs/CI_CD.md` 4-1). Deploy Preview 실행(같은 커밋의 진행 중 실행이 있으면 이어서 봄) → 게이트 통과 후 커밋을 보여 주고 y/N → 승인 → 완료 확인 | 환경 승인 규칙은 그대로(소유자가 터미널에서 승인) |
| 재개(`resume-preview`) | GitHub 설정이 모두 적용됐는지 읽기로만 확인(아니면 중단) → 첫 Preview 단계만. `--apply`를 다시 실행해도 모든 단계가 적용돼 있으면 백업·확인 없이 건너뛴다 | 2026-12-08 `vercel login` 토큰 발급 403 대응 |
| 되돌리기 | `node .github/tools/setup/delivery-setup.mjs restore <백업 폴더>` | |

바꾸지 않는 것: 협업자(제외는 별도 승인), `production`·`preview` 환경 승인 규칙, 시크릿(첫 Preview의 Preview 시크릿 등록은 기존 도구와 소유자 y/N), CODEOWNERS, `claude/*` Ruleset, high·정책·승인 PR의 소유자 병합.

**`preview` 환경 승인자 제거 + 자동 Preview (2026-12-10 조건 확인, 소유자 승인 사항).** `VERCEL_TOKEN`이 같은 프로젝트의 Production 배포 권한도 가지므로 아래 조건을 확인했다.

| 조건 | 결과 |
| --- | --- |
| (a) 프로젝트 한정 토큰으로 Preview 배포 | 통과: run 48556456427(`32c4d2c`, `dpl_2gNmdfT61DveCxaYBm8PWbwEYKtH`), 토큰은 `/v2/user`·다른 프로젝트 거부(등록 도구 증명) |
| (b) 토큰과 함께 실행되는 코드가 모두 high(소유자 병합) | 통과: `scripts/deployments/*`와 그 import 폐포(`autoMerge.test.ts`), `prisma7.config.ts`와 그 import(`src/lib/db/*`), `prisma/`, 의존성(`package-lock.json`·`npm-shrinkwrap.json`, 그리고 Node 자기 참조 해석에 쓰이는 모든 `package.json`), 고정 CLI(`.github/`), `.npmrc`·`.vercelignore`·`vercel.json`·`vercel.{ts,mts,js,mjs,cjs,toml}`·`certs/`, 그리고 bare import가 해석되는 모든 `node_modules`(디렉터리·심볼릭 링크)와 dotenv가 읽는 `.env*`(독립 검증 B2~B5로 추가). 자동 병합되는 low·medium 변경은 토큰 작업에서 실행되지 않고 Vercel 원격 빌드에만 쓰인다(빌드에는 이 토큰이 없음) |
| (c) 실행 진입점 | 자동: `vercel` push CI 성공 + 신뢰된 커밋(끝·CI 통과) + 앱 변경 + 24시간 3건 + Storage 가드(20개). 수동 실행·재실행: `gate`와 토큰 작업 `deploy`가 각각 `github.triggering_actor`를 확인한다. 토큰 작업은 소유자가 시작한 실행(재실행 포함)이거나 자동 실행의 첫 시도일 때만 돈다(`deploy`만 재실행하면 `gate`가 건너뛰어지므로 독립 검증 B1로 `deploy`에도 넣음, `workflowPolicy.test.ts`). 승인자가 없으면 쓰기 협업자가 수동 실행·재실행으로 상한 밖 배포를 할 수 있어서 추가했다. 소유자 계정 자격으로 도는 에이전트 세션도 소유자로 판정되므로, 에이전트는 Deploy Preview를 수동 실행·재실행하지 않는다(AGENTS.md 금지 작업과 같음). 새 조건은 정의 이후 실행에만 적용되므로, 옛 정의로 재실행될 수 있는 기존 Deploy Preview 실행(48538935293, 48556456427, 재실행 가능 30일)은 승인자 해제 전에 삭제한다. 건너뛴(skipped) 옛 자동 실행은 재실행되어도 옛 `gate`의 끝 커밋 검사에서 막히므로, ①(병합)이 ④(변수)보다 먼저여야 한다. 환경 배포 브랜치는 `vercel`만, 브랜치 생성·Push는 Admin만(1·2단계 Ruleset) |
| (d) Preview 전용 Vercel 프로젝트 분리 | 하지 않음(환경 변수·도메인·OAuth 재설정이 커서 인프라 개편 금지 지시와 충돌). 남은 위험: 소유자 병합된 high 코드가 토큰으로 Production 배포를 할 수 있다(승인 클릭은 실행할 코드를 보여 주지 않아 이 위험은 원래 막지 못했다. 승인 클릭이 막던 협업자 수동 실행·재실행은 (c)의 실행자 확인이 대신한다). Production 배포는 `production` 환경 승인·별도 시크릿이 유지된다 |

소유자 조작(되돌리기 쉬움, 순서대로): ① 실행자 확인 PR 병합 ② Actions → Deploy Preview → 기존 실행 48538935293·48556456427 삭제(실행 화면 ⋯ → Delete workflow run) ③ Settings → Environments → `preview` → Required reviewers 해제 → Save(배포 브랜치 규칙은 그대로) ④ `gh variable set MJU_AUTO_PREVIEW --body on --repo oyueo-mm/mju-lost-found`. 끄기: 변수 삭제 또는 `off`, 승인자 다시 지정.

## 6. 적용 후 첫 검증 (에이전트, 소유자 조작 없음)

1. 다음 low PR(예: `docs/ROADMAP.md`만): 새 커밋에 `merge-guard` pending → CI 성공 뒤 success → 필수 검사로 인정되는지(소스 고정이 `GITHUB_TOKEN` 상태와 맞는지) → `enable --apply` → 병합 주체가 소유자 계정이고 `vercel` push CI가 시작되는지.
2. medium PR: 기록 전 pending, 기록 후 success. 기록 뒤 새 커밋을 Push하면 auto-merge가 꺼지는지.
3. high PR: pending 유지, 소유자 우회 병합 가능.
4. Dependabot 정리가 dry-run이 아닌 실제로 동작하는지(대상이 있을 때).
결과는 handover에 남긴다. 실패하면 변수 `MJU_MERGE_GUARD`를 지우고(또는 `restore`) 보고한다.

## 7. 통합 PR (#6~#10)

2026-12-08 소유자 지시로 #6~#10을 `vercel` 최신(`160e637`) 기준 한 PR로 합쳤다(이 브랜치, PR #10을 통합 PR로 전환). 원래 PR #6~#9는 열어 두고 "통합 PR로 대체" 표시만 한다(병합하지 않음).

| 포함 | 원래 HEAD | 기존 검증 | 통합에서 바뀐 것 |
| --- | --- | --- | --- |
| #7 Actions 갱신 | 8f37cc0 | 심층 pass | 없음(충돌 없이 병합) |
| #9 Preview 시크릿 도구 | fdb32ab | pass | 없음 |
| #8 관리 설정 Setup script | 6d92b2e | pass | `docs/CLOUD_DEVELOPMENT.md` 절 번호 2-2 → 2-3(충돌 해결, 내용 동일) |
| #6 문서 | e96f4dd | low(CI만) | 충돌 해결로 #8 절과 나란히 배치 |
| #10 자동 병합 | 49a5b46 | 심층 pass(휴면 병합), 활성화 전제 4건 수정 | 이번 추가: approvals JSON 비교, 설정 스크립트, merge-guard 런타임 시험, 문서 |

- 원래 커밋을 병합 커밋으로 보존해 각 PR 고유 변경은 그대로다. 독립 검증은 통합 HEAD 전체에 대해 다시 하되, #7·#8·#9의 내용은 기존 기록을 근거로 재사용하고 통합으로 생긴 차이(충돌 해결, #10 추가분)를 중점 검증한다.
- Dependabot #2~#4는 #7 내용이 `vercel`에 들어가면 `dependabot-cleanup`이 닫는다(변수가 켜진 뒤). 그 전에 닫으려면 총괄이 닫는다.

## 8. 사용자가 할 일 (전부)

1. 통합 PR 병합(독립 검증 통과 뒤).
2. 소유자 터미널에서 `node .github/tools/setup/delivery-setup.mjs --apply --first-preview` 한 번(중간 y/N 확인 2~3번). 2026-12-08 실행에서 GitHub 설정은 적용됐고 Vercel 토큰 발급(CLI 로그인)만 403으로 실패했다. 남은 것: 대시보드에서 프로젝트 한정 토큰 발급 → `node .github/tools/setup/delivery-setup.mjs resume-preview`(Windows는 PowerShell 또는 Windows Terminal에서, 토큰 숨김 입력에 TTY 필요).
3. claude.ai/code → 환경 "MJU Find" → Setup script에 `scripts/cloud/env-setup.sh` 전체 붙여 넣기(프로젝트 파일 `cloud-setup/env-setup.sh`와 같은 파일).

## 9. 자동 병합 범위 확대와 병합 실행기 (2026-12-16 소유자 정책)

소유자 지시(2026-12-16): 검증을 모두 통과했는데 위험도가 높다는 이유만으로 소유자 병합을 요구하지 않는다. 일반 기능·UI/UX·버그·SEO/GEO·성능·테스트·문서는 필수 CI와 검증 통과 시, 개인정보·인증·보안은 강화된 독립 검증과 회귀 테스트 통과 시, 워크플로는 권한 확대·보안 정책 완화·병합 정책 변경이 없을 때 강화된 검증 뒤 자동 병합한다. **소유자 승인은 자동 병합 정책 자체의 변경, 권한 확대, 보안 정책 완화, 비가역적 데이터 변경, 비용 발생, Production 배포에만** 남긴다. 자동화 주체가 자기 검증 결과나 승인 조건을 바꿔 우회하지 못해야 한다.

### 9-1. 누가 병합하나

| 변경 | 자동 병합 조건 | 근거 코드 |
| --- | --- | --- |
| 문서·테스트·스타일(low) | 현재 HEAD `verify` 성공 | `pr-risk.mjs` |
| 일반 기능·UI/UX·버그·SEO/GEO·성능(medium) | + 현재 HEAD의 medium 이상 독립 검증 기록 | `merge-readiness.mjs` |
| 개인정보·인증·보안·관리자·DB 스키마(high 앱 변경) | + **high** 독립 검증(심층, 회귀 범위 포함) + `MJU_PREVIEW_ISOLATION=on`(2026-12-12 적용됨) | `merge-guard.mjs` `ownerMergeReasons` |
| GitHub Actions 워크플로(보호 대상 외: 새 워크플로 등) | + `workflow-audit.mjs` 통과(아래) + high 검증 | `workflow-audit.mjs`, `loadWorkflowAudit` |
| 모든 자동 병합 PR 공통 | 최신 `vercel`과의 merge-test 통과(9-3), 선행 PR 병합(9-4), 작성자 `oyueo-mm`, 같은 저장소 브랜치 | `merge-executor.mjs` |

**2026-12-17 갱신**: 아래 소유자 병합 목록 중 하네스·권한 가드·운영 도구(`scripts/cloud|dev|context/`), 의존성(`package.json`·lockfile), `next.config.ts`, 운영 정책 문서(AI-RESOURCE-POLICY, TOKEN-EFFICIENCY)는 기술 의사결정 위임으로 병합된다(통합 운영 모델 결정 + high 독립 검증 + 보안 검토, [DECISION-AUTHORITY.md](DECISION-AUTHORITY.md) 2·4장). 나머지는 소유자 예약 범위(같은 문서 3장)로 남고, 이견 보류·상향은 모든 PR에 적용된다.

**소유자 병합(2026-12-16 기준, 위 갱신 반영 전):**

- 병합 정책 자체: `OWNER_MERGE_PATHS`(AGENTS.md, CLAUDE.md, CI_CD.md, DELIVERY-POLICY·AUTO-MERGE·PREVIEW-ISOLATION 등), `scripts/ci/`, 보호 워크플로(`ci.yml`, `merge-guard.yml`, `auto-merge.yml`, `pr-events.yml`, `deploy-preview.yml`, `deploy-production.yml`, `rollback-production.yml`, `dependabot-cleanup.yml`).
- 권한 확대: `.claude/`, `scripts/cloud|dev|context/`, 워크플로의 새 쓰기 권한·시크릿·환경·self-hosted 러너·특권 트리거(`pull_request_target`, `workflow_run`, `issue_comment`, `schedule` 등)·`actions/*` 밖 새 액션·고정 SHA 아닌 액션·PR 코드 체크아웃.
- 보안 정책 완화: `ci.yml` 변경 전부(필수 검사 `verify`와 merge-test 자체라서 보호 워크플로로 둔다. 단계·작업 `if:`, `shell:`, 줄 삭제로 게이트를 비우는 변경을 텍스트 감사로 다 막을 수 없음, PR #81 검증), 다른 워크플로가 게이트 이름(`verify`, `merge-test`, `merge-guard`, 정적으로 읽을 수 없는 `${{ }}` 이름)의 작업을 만드는 것, `continue-on-error` 추가, `next.config.ts`·`vercel.json`(보안 헤더·CSP). 앱 코드의 보안 변경(`src/proxy.ts`, `src/lib/security/` 등)은 high 앱 변경이라 high 검증으로 자동 병합 대상이다.
- 비가역 데이터 변경: 이미 있는 마이그레이션의 수정·삭제·이름 변경, `scripts/db|backup/`, 그리고 새 마이그레이션 중 **추가형 문장만으로 이뤄지지 않은 것**(허용 목록, 판정 실패 시 소유자). 자동 병합되는 문장은 `CREATE TABLE … (`, `CREATE [UNIQUE] INDEX`, `CREATE TYPE … AS ENUM`, `ALTER TYPE … ADD VALUE`, `ALTER TABLE …`의 `ADD …`·`ALTER COLUMN … DROP NOT NULL|SET DEFAULT`, `BEGIN`/`COMMIT`뿐이다. 나머지(어떤 형태의 `DROP`, `UPDATE`/`DELETE`/`MERGE`/`INSERT`, `RENAME`, 타입 변경, `SET NOT NULL`, 함수·트리거·`DO`, `GRANT`/`REVOKE`/`ROLE`, RLS, 확장)는 소유자다. 주석(`--`, `/* */`)은 빼고 문자열·따옴표 식별자 안의 낱말은 세지 않으며, 달러 인용·닫히지 않은 문자열·주석은 읽지 못한 것으로 보고 소유자에게 넘긴다(`data:migration-unparsed`). 기존 마이그레이션 84개 중 49개가 추가형으로 판정된다(PR #81 실측).
- 비용·공급망: `package.json`·lockfile(의존성은 소유자 PC의 Production 배포 `npm ci`까지 이어진다), `vercel.json`(크론·함수 설정), Vercel 배포 도구.
- Production 배포: `production` 브랜치 릴리스 PR과 배포·롤백 워크플로(종전대로).
- 작성자가 `oyueo-mm`가 아닌 PR(Dependabot 포함), 작업 기록 `approvals` 변경.

### 9-2. 흐름

```text
PR Push → CI requested(workflow_run) → merge-guard: 새 HEAD pending, auto-merge 끔
CI 완료 / 검증 기록 댓글 / 라벨·Draft·대상 변경(pr-events.yml) → merge-guard 재판정 → 상태 success|pending|failure
merge-guard 완료(성공) · 30분 schedule · merge-test 완료 → auto-merge.yml(병합 실행기, 한 번에 하나)
  1. 쌓인 PR의 대상 브랜치가 vercel에 다 들어갔으면 대상 → vercel
  2. 충돌·검증 지연(60분)·merge-test 실패는 HEAD마다 댓글 1회(작성 스레드가 PR을 구독 중)
  3. 취소·시간 초과된 첫 CI 시도는 한 번 재실행(실패는 재실행하지 않음)
  4. 병합 대기열(merge-queue 순서)의 첫 success PR: 최신이면 병합, 뒤처졌으면 merge-test → 통과 뒤 병합
     병합은 평가한 HEAD SHA로 고정(PUT merge sha=…), 실행당 최대 3건, 병합 뒤 다시 읽고 다음 PR merge-test
병합(App 토큰) → vercel push CI → Deploy Preview(앱 변경·일일 상한 3회) — 기존과 같음
```

### 9-3. 병합 직전 최신 base 확인 (merge-test)

`vercel` Ruleset은 최신 브랜치를 요구하지 않는다(strict 아님). 실행기는 대신 직접 확인한다.

- PR HEAD가 현재 `vercel` 끝을 이미 포함하면(뒤처짐 0) CI가 검사한 트리가 곧 병합 결과이므로 바로 병합한다.
- 뒤처졌으면 `ci.yml`을 `vercel`에서 merge-test 모드로 실행한다(`workflow_dispatch`, `pr`·`head` 입력). 그 실행은 HEAD를 현재 `vercel` 끝에 로컬로 병합해 같은 품질 게이트(`verify.sh`, 빌드 포함)를 돈다. 검사 이름은 `merge-test #<PR> head=<SHA>`이고 `vercel` 커밋에 붙는다. 실행기는 **그 HEAD와 그 vercel 끝** 조합이 통과했을 때만 병합한다. 사이에 `vercel`이 움직이면 새 조합으로 다시 시험한다.
- merge-test 성공은 그 검사의 Actions 실행이 `vercel`의 `.github/workflows/ci.yml`을 `workflow_dispatch`로 이 저장소의 그 `vercel` 끝에서 돌린 것일 때만 인정한다(`trustedMergeTestRun`). 다른 워크플로·`pull_request` 실행이 같은 이름의 검사를 만들어도 병합 근거가 되지 않고 다시 시험한다.
- 병합 API 호출 바로 전에 PR(열림, 같은 HEAD, 대상 `vercel`, Draft 아님)과 `vercel` 끝을 다시 읽는다. 끝이 판정 때와 다르면 병합하지 않고 다음 라운드에서 새 끝으로 다시 판정한다.
- PR 자체 변경이 바뀌면(새 커밋) 기존 규칙대로 검증 기록이 낡고 재검증이 필요하다. `vercel`만 병합한 커밋은 PR diff가 같을 때 기록을 승계한다(`inheritedRecord`).
- merge-test 안전장치: HEAD가 이 저장소 브랜치 끝인지 확인(포크 코드 금지), 캐시 저장 안 함(기본 브랜치 캐시 오염 방지), 별도 동시성 그룹(`vercel` push CI를 취소하지 않음), 시크릿 없음·읽기 토큰. `trusted-commit.sh`는 merge-test 실행을 커밋 자체의 CI로 세지 않는다(`event=push`만).
- 브랜치 갱신(update-branch)은 쓰지 않는다. `claude/*`·기타 브랜치 잠금 Ruleset이 관리자만 Push를 허용하고, App에 우회 권한을 주지 않기 위해서다.

### 9-4. 선행 PR·쌓인 PR·충돌·CI

- 선행 PR: PR 본문에 `Depends-on: #75`(또는 `선행 PR: #75`) 줄을 쓰면 그 PR이 병합될 때까지 `dependency-open` 대기, 병합 없이 닫히면 `dependency-closed` 차단.
- 쌓인 PR(대상이 다른 PR 브랜치): 그 브랜치 끝이 `vercel`에 모두 들어가면 실행기가 대상을 `vercel`로 바꾼다. Draft 해제는 하지 않는다(Draft는 "아직 아님" 신호). 쌓을 때는 Draft 대신 `Depends-on:`을 권장.
- 충돌 해결은 기계가 하지 않는다. 실행기가 HEAD마다 한 번 댓글을 달고, PR을 구독한 작성 스레드가 `vercel`을 병합해 해결한다.
- CI: 취소·시간 초과된 첫 시도만 재실행한다. 테스트 실패는 재실행으로 덮지 않는다.

### 9-5. 자기 우회 방지

- 판정·병합 코드는 항상 `vercel`의 사본으로 실행된다(`workflow_run`·`schedule`·`workflow_dispatch`). PR 코드는 merge-guard·실행기 작업에서 실행되지 않는다(체크아웃은 `vercel`, npm 설치 없음).
- 판정 규칙(`scripts/ci/`)·보호 워크플로·정책 문서를 바꾸는 PR은 소유자 병합이다. 에이전트가 규칙을 완화하는 PR을 만들어도 스스로 병합되지 않는다.
- 검증 기록은 OWNER 작성 댓글만, **수정된 기록은 통과로 치지 않는다**(`result=edited` 차단, 새 기록 필요). fail을 수정해 숨기면 이전 pass도 되살아나지 않는다.
- 실행기는 GitHub에 올라간 `merge-guard` 상태가 success이고 자신이 다시 내린 판정도 success일 때만, 평가한 HEAD SHA로 고정해 병합한다. GitHub Ruleset이 PR + `verify` + `merge-guard`를 계속 강제하고, 실행기는 그 규칙이 꺼져 있으면 병합하지 않는다(`rulesInForce`).
- App은 Ruleset 우회 주체가 아니다. 키는 환경 `automerge`(배포 브랜치 `vercel`만)에만 있어 다른 브랜치의 워크플로는 읽을 수 없다. 토큰 권한은 contents·pull_requests·workflows 쓰기뿐이다.
- 중지 스위치: 저장소 변수 `MJU_AUTOMERGE`를 `on` 외 값으로(`automerge-setup.mjs off`). 에이전트는 저장소 변수를 바꾸지 않는다.
- 한계: 모든 에이전트 세션이 소유자 계정으로 댓글을 쓰므로 "다른 세션이 검증했다"는 것은 기계가 증명하지 못한다(1장 결정과 같음). 기계적으로 우회할 수 없는 것은 CI·merge-test·워크플로 감사·비가역 데이터 판정·정책 경로이고, 독립 검증은 절차(별도 스레드)로 지킨다. 기록 댓글 삭제는 감지하지 못한다(삭제된 fail 뒤의 이전 pass가 되살아날 수 있음).

### 9-6. 기존 설정과의 관계

- Ruleset: 바꾸지 않는다. `vercel`(PR + `verify` + `merge-guard`, 승인 0, Admin은 PR 병합 시 우회), 브랜치·태그 잠금, `production` 모두 그대로. 새 우회 주체 없음.
- Actions 권한: 저장소의 `pull_request_target` 기본 차단 정책을 풀지 않는다. 새 쓰기 권한은 `auto-merge.yml`의 `apply` 작업(`actions: write` = merge-test 실행·재실행, `pull-requests: write` = 댓글)뿐이다.
- Preview 배포 보호: 바뀌지 않는다. App 병합은 일반 Push처럼 `vercel` push CI를 시작하고, Deploy Preview는 종전 조건(push CI 성공, 앱 변경, 일일 상한, `preview` 환경)으로만 배포한다. merge-test는 `workflow_dispatch`라 Preview를 만들지 않는다.
- Vercel 사용량: 병합 수가 늘어도 Preview는 하루 3회 상한(`MJU_AUTO_PREVIEW_DAILY_MAX`)과 앱 변경 조건으로 묶여 있다. merge-test·실행기·중계는 GitHub Actions(공개 저장소, 무료)만 쓴다.

### 9-7. 소유자 1회 설정 (`.github/tools/setup/automerge-setup.mjs`)

1. 이 변경 PR 병합(병합 정책 변경이라 소유자 병합).
2. 소유자 PC에서 `node .github/tools/setup/automerge-setup.mjs --apply`: 브라우저에서 "Create GitHub App" → "Only select repositories: mju-lost-found" → "Install" 두 번 클릭, 나머지(설치 범위·권한 확인, 환경 `automerge`, 비밀 키, client id)는 도구가 하고 마지막에 `MJU_AUTOMERGE=on`을 y/N으로 묻는다.
3. 수동으로 할 경우(도구 대신): GitHub → Settings → Developer settings → GitHub Apps → New(웹훅 끔, 권한 Contents·Pull requests·Workflows Read and write, Metadata Read, "Only on this account") → 비공개 키 생성 → Install(이 저장소만) → 저장소 Settings → Environments → New `automerge`(Deployment branches: Selected, `vercel`) → 비밀 `MJU_AUTOMERGE_APP_KEY`(PEM 전체), 변수 `MJU_AUTOMERGE_CLIENT_ID`(App의 Client ID) → 저장소 Settings → Secrets and variables → Actions → Variables → `MJU_AUTOMERGE=on`.

### 9-8. 미실측·남은 위험

- (실측 2026-12-16) `GITHUB_TOKEN`으로 시작한 merge-test 실행이 끝나도 `workflow_run`으로 Auto merge가 깨어나지 않는다(#77, run 49764424782 성공 뒤 후속 실행 없음). 그래서 merge-test를 시작한 실행기 작업이 그 검사를 30초 간격으로 읽으며 기다린 뒤(한 번 최대 25분, 실행 전체 50분: App 토큰 수명 60분) 이어서 병합한다(`awaitMergeTest`). 큐 순서가 실행마다 바뀌어도(가드가 잠깐 pending) 이미 통과한 조합, 진행 중인 조합을 먼저 처리해 시험을 낭비하지 않는다(실측: 10:30 실행이 merge-test를 통과한 #77 대신 #49의 merge-test를 새로 시작).
- (실측 2026-12-16) 이 저장소에서 GitHub schedule은 믿을 수 없다(09:53 Auto merge·09:41 Merge guard 예약 실행이 시작되지 않음, 주간 Dependabot cleanup은 16시간 늦게 실행). 그래서 병합 뒤 `vercel` push CI 완료(App 토큰 병합이라 `workflow_run`이 깨어남)도 실행기를 깨운다. schedule은 예비 경로로만 남는다.
- (실측 2026-12-16) GitHub가 PR의 병합 커밋(`refs/pull/N/merge`)을 base가 바뀐 뒤 다시 만들지 않으면, 그 PR의 `pull_request` 이벤트(라벨 등)는 옛 base의 워크플로로 판정된다. #81 이전에 만든 병합 커밋에는 `pr-events.yml`이 없어 #77의 라벨 변경이 중계되지 않았다. PR 브랜치에 새 커밋이 들어오면 해소된다.
- `workflow_run` `requested` 이벤트로 새 HEAD를 몇 초 안에 pending 처리하는 동작, 중계 워크플로 경로, App 병합 뒤 Preview 연쇄는 이 PR 병합 뒤 첫 PR에서 확인한다.
- 병합과 merge-test 사이에 소유자가 손으로 다른 PR을 병합하면 실행기는 다음 라운드에서 새 `vercel` 끝으로 다시 시험한다. `vercel` 끝 재확인과 병합 API 호출 사이 1초 안팎의 경합은 남는다(병합 API가 base SHA 고정을 지원하지 않음).
- 워크플로 YAML은 `workflowPolicy.test.ts`가 js-yaml로 파싱해 `${{ }}`가 잘리지 않았는지 검사한다(PR #81 검증에서 ` #`가 주석으로 잘려 `ci.yml`이 무효가 된 사례). js-yaml은 eslint를 통해 설치되는 패키지라 새 의존성을 추가하지 않았다.
