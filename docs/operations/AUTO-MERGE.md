# 자동 병합·지속적 Preview 배포 설계 (AUTO-MERGE-CD)

2026-12-08 작성. 소유자 지시: PR마다 소유자가 직접 병합하는 방식을 YachtLab의 자동 병합·지속적 배포 방식으로 바꾸되, Production·운영 DB·시크릿·고위험 보안 정책의 승인 절차는 유지한다. 참고: YachtLab `merge-guard.yml`, `merge-watch.mjs`, `merge-readiness.mjs`, `DEVELOPMENT-DELIVERY-POLICY.md`(DEVOPS-5).

이 문서의 코드는 **권한 변경 없이** 들어간다. 쓰기 동작은 모두 저장소 변수로 꺼져 있고(휴면), 소유자가 5장의 변경안을 한 번 승인·적용하면 켜진다.

## 1. 요약

| 목표 | 방법 | 상태 |
| --- | --- | --- |
| 위험도별 검증 후 일반 PR 자동 병합 | GitHub 기본 auto-merge + 필수 상태 `merge-guard` | 구현(휴면), 5장 적용 필요 |
| 최신 SHA·CI 기반 적격 판정 | `merge-guard.mjs`가 **현재 HEAD**의 `verify`와 그 SHA의 `MJU-FIND-VERIFY` 기록으로 판정 | 구현 |
| 검증 안 된 커밋 자동 병합 차단 | 새 커밋엔 상태가 없음(필수 검사 미충족) + 가드가 auto-merge를 끔 | 구현(휴면) |
| 병합 대기열·충돌 관리 | `merge-watch plan`(순서·겹침), 충돌은 작성 스레드가 `vercel` 병합 → 검증 승계 | 기존 도구 + 보강 |
| Preview 배포 자동화 | `vercel` push CI 성공 → 앱 변경이 있을 때만 Deploy Preview(일일 상한) | 구현(휴면) |
| 승인 요청 묶음 | 고위험 PR 병합·Preview 승인·사용자 조작을 총괄이 한 번에 | 정책 |
| 완료된 Dependabot PR 정리 | 그룹 PR 1개로 통합 + `vercel`에 이미 반영된 PR 자동 닫기 | 구현(휴면) |
| 반복 조회·토큰 최소화 | 판정은 Actions가 이벤트로, 에이전트는 상태 1개·PR 구독만 | 구현 |

**고위험 PR은 계속 소유자가 병합한다(결정).** 이유: 구현·검증 스레드가 모두 소유자 계정으로 동작해 "다른 사람의 검증"을 기계가 강제하지 못하고(YachtLab도 관례로 둔다), 고위험 범위가 CI/CD·인증·의존성·DB·배포 도구처럼 한 번의 실수가 시크릿이나 운영 데이터로 이어지는 곳이기 때문이다. 정책 문서(AGENTS.md, CLAUDE.md, CI_CD.md, DELIVERY-POLICY 등)를 바꾸는 PR과 소유자 외 작성자 PR도 소유자 병합이다.

## 2. 현재 상태 (2026-12-08 API 조회)

- 저장소: 공개, 기본 브랜치 `vercel`, `allow_auto_merge=false`, merge·squash·rebase 허용, `delete_branch_on_merge=false`.
- Ruleset `vercel: PR + CI 필수`(28936456): 삭제·강제 Push 금지, PR 필수(승인 1명, 코드 소유자 승인, 최종 Push 후 재승인, 새 Push 시 기존 승인 무효), 필수 검사 `verify`(GitHub Actions 앱 15368, strict 아님), 병합 방식 merge·squash, 우회: Admin 역할(PR 병합에서만).
- Ruleset `claude/*`(28936459): `claude/**` 생성·갱신·삭제는 Admin만.
- CODEOWNERS: `* @oyueo-mm`.
- 쓰기 권한 협업자 3명(2026 팀 프로젝트 시기, CI_CD.md 5장). 클라우드 세션에서는 협업자·Actions 설정 API가 막혀 있어 재확인하지 못했다.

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

### 3-4. auto-merge 켜기 (`merge-watch.mjs enable|drain --apply`)

- 에이전트(소유자 계정)만 켠다. Actions의 `GITHUB_TOKEN`이 병합하면 `vercel` push 워크플로(CI, Preview)가 시작되지 않기 때문이다(YachtLab 실측).
- 도구가 두 가지를 직접 확인하고 아니면 거부한다: (a) 소유자가 5장을 적용했는지(`allow_auto_merge=true` + `vercel`의 활성 Ruleset이 `merge-guard`를 필수로 요구), (b) PR이 적격인지(차단 없음, 소유자 병합 대상 아님, **현재 HEAD의 `verify` 성공**, 남은 대기는 GitHub 병합 가능 계산뿐).
- **CI 성공 뒤에만 켠다.** 소유자 우회 권한이 auto-merge에도 적용되는지 확인되지 않았기 때문이다(적용된다면 CI 전에 켜는 순간 병합될 수 있다). 새 커밋이 오면 가드가 auto-merge를 끄고, CI 성공 뒤 다시 켠다. 6장 2번에서 적용되지 않음이 확인되면 CI 전에 켜도록 완화할 수 있다(`merge-guard.mjs`의 `ENABLE_WAITS`, 별도 PR·검증).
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
- `preview` 환경 승인은 그대로 걸린다. 승인 없이 완전 자동으로 하려면 5장 항목 6(선택).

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

| 경로 | 막는 장치 | 결과 |
| --- | --- | --- |
| 검증 안 된 새 커밋이 auto-merge로 들어감 | 새 SHA엔 `merge-guard` 없음(필수) + `vercel`의 가드가 auto-merge 끔 | 차단 |
| PR이 가드 워크플로를 고쳐 success 위조 | PR 이벤트는 `pull_request_target`(vercel 코드). `.github/` 변경은 high → pending | 차단 |
| 다른 브랜치의 워크플로가 상태 위조(Actions 앱 이름으로) | 쓰기 협업자가 없으면 브랜치 Push 주체는 소유자뿐 | **5장 항목 1이 전제**. 적용 전에는 자동 병합을 켜지 않는다 |
| 협업자 검증 기록·협업자 PR | 검증 기록 OWNER만, 작성자 `oyueo-mm`만 자동 | 차단 |
| 정책 문서 수정으로 자기 권한 확대 | 정책 파일은 소유자 병합 | 차단 |
| 자동 병합 코드가 배포 토큰 경로에 닿음 | 배포 도구·그 import·`.vercelignore`·`.npmrc`·`prisma/`·`package*.json` = high | 차단 |
| 에이전트가 소유자 계정으로 우회 병합·위조 | 정책(AGENTS.md)과 로컬 deny. 계정이 하나라 기계적 차단 불가 | **잔여(기존과 동일)**. 완전 차단은 두 번째 계정 |
| 소유자 우회가 auto-merge에도 적용되는지 | 문서 미확인 → 에이전트는 CI 성공·적격일 때만 켜고, 새 커밋이면 가드가 끔 | 6장 첫 검증에서 확인 |
| 공개 저장소 댓글 폭주로 검증 기록 누락·가드 취소 | 댓글 전부 못 읽으면 대기, 가드는 소유자 댓글에만 실행 | 차단 |
| 에이전트가 작업 기록에 "승인" 기록을 넣고 자동 병합 | `approvals` 줄 변경 = 소유자 병합, 작업 기록·지시 문서 = medium | 차단 |
| 검증자 독립성 | 다른 스레드가 쓰는 관례(같은 계정) | 잔여(YachtLab과 동일) |

## 5. 권한 변경안 (한 번에 승인)

에이전트는 아래를 직접 하지 않는다(설정·Ruleset·변수 변경은 소유자). 순서대로 적용하면 된다. 이 PR이 병합된 뒤에 적용한다.

| # | 대상 | 변경 | 이유 | 되돌리기 |
| --- | --- | --- | --- | --- |
| 1 | 협업자 `unttle`, `jihwan26`, `junbro07` | 쓰기 → **읽기**(제거 아님) | 쓰기 권한자는 아무 브랜치에 워크플로를 올려 Actions 이름으로 상태를 위조할 수 있다. 리뷰 필수를 없애려면 먼저 막아야 한다 | 권한 다시 Write |
| 2 | 저장소 변수(Settings → Secrets and variables → Actions → Variables) | `MJU_MERGE_GUARD=on`, `MJU_DEPENDABOT_CLEANUP=on` | 휴면 워크플로 켜기 | 변수 삭제 |
| 3 | 저장소 설정 General → Pull Requests | **Allow auto-merge** 켜기 | GitHub 기본 auto-merge 사용 | 끄기 |
| 3b | (선택) 같은 화면 | Automatically delete head branches | 병합된 작업 브랜치 정리 | 끄기 |
| 4 | Ruleset 28936456 `vercel: PR + CI 필수` | Required approvals **1 → 0**, Require review from Code Owners **끄기**, Require approval of the most recent push **끄기**. Required status checks에 **`merge-guard`(소스: GitHub Actions)** 추가, `verify` 유지, strict 꺼짐 유지. 삭제·강제 Push 금지, PR 필수, 병합 방식(merge·squash), Admin 우회(PR 병합만) **그대로** | 사람 리뷰 요건을 기계 판정(`verify` + `merge-guard`)으로 대체. 고위험은 가드가 pending이라 소유자 우회 병합만 가능 | 이전 값으로 복원 |
| 5 | CODEOWNERS | 변경 없음 | 리뷰 필수 해제 후에는 리뷰 요청 알림 용도 | — |
| 6 | (선택, 권장은 1~4 안정화 + 첫 Preview 성공 뒤) Environment `preview` | Required reviewers 제거. 배포 브랜치 `vercel`만·관리자 우회 금지는 유지. 변수 `MJU_AUTO_PREVIEW=on` | Preview 완전 자동. 토큰은 `vercel` 끝 커밋의 고위험(소유자 병합) 배포 코드만 실행한다 | 승인자 다시 추가 |
| — | 유지 | `production` 환경 승인, Production 배포·롤백 워크플로, 시크릿, 운영 DB, `claude/*` Ruleset, 고위험 PR 소유자 병합 | 사용자 승인 절차 유지 | — |

API로 적용하려면(소유자 터미널, `gh` 로그인):

```bash
R=oyueo-mm/mju-lost-found
for u in unttle jihwan26 junbro07; do gh api -X PUT repos/$R/collaborators/$u -f permission=pull; done
gh api -X POST repos/$R/actions/variables -f name=MJU_MERGE_GUARD -f value=on
gh api -X POST repos/$R/actions/variables -f name=MJU_DEPENDABOT_CLEANUP -f value=on
gh api -X PATCH repos/$R -F allow_auto_merge=true
# (선택 3b) gh api -X PATCH repos/$R -F delete_branch_on_merge=true
gh api repos/$R/rulesets/28936456 > /tmp/ruleset.json   # 변경 전 백업(되돌리기용)
node -e '
const r = require("/tmp/ruleset.json");
const pr = r.rules.find((x) => x.type === "pull_request").parameters;
Object.assign(pr, { required_approving_review_count: 0, require_code_owner_review: false, require_last_push_approval: false });
const sc = r.rules.find((x) => x.type === "required_status_checks").parameters;
if (!sc.required_status_checks.some((c) => c.context === "merge-guard")) sc.required_status_checks.push({ context: "merge-guard", integration_id: 15368 });
require("fs").writeFileSync("/tmp/ruleset-new.json", JSON.stringify({ name: r.name, target: r.target, enforcement: r.enforcement, conditions: r.conditions, rules: r.rules, bypass_actors: r.bypass_actors }));'
gh api -X PUT repos/$R/rulesets/28936456 --input /tmp/ruleset-new.json
# (선택 6) Preview 완전 자동: Settings → Environments → preview → Required reviewers 해제, 그리고
# gh api -X POST repos/$R/actions/variables -f name=MJU_AUTO_PREVIEW -f value=on
```

적용 확인(에이전트, 읽기 전용): `node scripts/ci/merge-watch.mjs enable <PR>`가 "자동 병합 비활성" 대신 적격 여부만 출력하면 2~4가 반영된 것이다.

## 6. 적용 후 첫 검증 (에이전트가 하고 handover에 기록)

1. low PR 1개(예: `docs/ROADMAP.md`만)로: 새 커밋에 `merge-guard`가 pending으로 붙는지 → CI 성공 뒤 success로 바뀌는지 → Ruleset이 이 상태를 필수 검사로 인정하는지(소스 GitHub Actions 고정이 `GITHUB_TOKEN` 상태에 맞는지. 아니면 소스를 '모든 소스'로 바꾸지 말고 보고) → `enable --apply` 뒤 병합되는지, 병합 주체가 소유자 계정이고 `vercel` push CI가 시작되는지.
2. 소유자 우회가 auto-merge에 적용되는지 확인: **소유자가 직접**(도구는 CI 전에 켜지 않는다) 문서 PR의 CI 실행 중에 Enable auto-merge를 눌러 CI 완료 전에 병합되는지 본다. 병합되지 않으면 CI 전 켜기 완화를 별도 PR로 제안하고, 병합되면 지금 규칙(CI 성공 뒤에만)을 유지한다.
3. medium PR: 기록 전 pending, 기록 후 success. 기록 뒤 새 커밋을 Push하면 auto-merge가 꺼지는지.
4. high PR: pending 유지, 소유자 우회 병합 가능.
5. Preview(항목 6 적용 시): 문서 병합은 건너뛰고 앱 변경 병합은 배포되는지, `/api/version` 커밋 대조.

문제가 생기면 변수 `MJU_MERGE_GUARD`를 지우고 Ruleset을 백업 JSON으로 되돌린다(5장 되돌리기). 이미 병합된 커밋은 revert PR로 되돌린다.

## 7. 대기 PR #6~#9 일괄 병합 계획

2026-12-08 08시(KST) 기준. 네 PR 모두 `vercel` = `160e637`에서 갈라졌고 충돌 검사는 `git merge-tree`로 했다.

| 순서 | PR | 위험도 | 상태 | 비고 |
| --- | --- | --- | --- | --- |
| 1 | #7 Actions 갱신 통합 | high | ready(8f37cc0, 심층 검증 pass) | 워크플로 4개. 병합 뒤 #2~#4는 대체됨 |
| 2 | #9 Preview 시크릿 도구 | high | ready(fdb32ab, pass) | #7과 `docs/CI_CD.md`를 함께 바꾸지만 자동 병합됨(충돌 없음 확인) |
| 3 | #8 관리 설정 Setup script | high | ready(6d92b2e, pass) | — |
| 4 | #6 문서 | low(현재 규칙) | ready(e96f4dd) | **#8과 `docs/CLOUD_DEVELOPMENT.md` 2-2절 충돌**. #6을 마지막에 두어 low PR 쪽에서 해결: 절 번호를 2-3으로 바꿔 `vercel` 병합 → CI만 다시(재검증 불필요). 이 PR(#10) 병합 뒤라면 handover·작업 기록 때문에 medium이 되어 검증이 필요하므로 #10보다 먼저 병합한다 |
| 5 | #2~#4 Dependabot | high | 대체됨 | #7 병합 뒤 닫기(`dependabot-cleanup.mjs`가 "close"로 판정 확인, 이 PR 병합 전이면 총괄이 수동으로 닫음) |
| 6 | 이 PR | high | 검증 대기 | #7·#9와 `docs/CI_CD.md`, #7과 `deploy-preview.yml`을 함께 바꾼다. 맨 마지막에 `vercel`을 병합하고, diff가 바뀌면 그 부분만 재검증 |

- #7·#9·#8은 순서대로 바로 병합해도 서로 충돌하지 않는다. 각 병합 뒤 다음 PR은 `behind`가 되지만 Ruleset이 strict가 아니라 그대로 병합할 수 있다. CI는 `vercel` push에서 병합 결과를 다시 검증한다.
- 재검증은 SHA가 바뀐 PR만: #6(low, CI만). 나머지는 현재 HEAD 그대로라 기존 기록이 유효하다.
- #8·#9의 기록은 `scope`에 공백이 있어 기존 파서가 인정하지 않았다(`verification-missing`). 이 PR의 파서 수정으로 인정된다. 고위험이라 어차피 소유자 병합이므로 병합을 막지 않는다.
- 병합 뒤 `vercel` push CI가 성공하면 handover·작업 기록을 갱신한다.
