# Claude Code 권한 정책 (2026-12-08, 허용 목록 구조)

일상 개발은 확인 없이 진행하고, 소유자 전용 동작은 계속 막는다. **셸 명령은 안전성이 검증된 명령과 옵션만 자동 허용한다(허용 목록).** 위험 사례를 하나씩 막는 방식(차단 목록)은 독립 검증에서 변형 우회가 계속 나와 버렸다(3-1, 3-2).
원본은 [`scripts/cloud/managed/`](../../scripts/cloud/managed/)이고, 저장소 [`.claude/settings.json`](../../.claude/settings.json)은 로컬 세션용으로 같은 규칙을 쓴다.

**이 가드는 보안 경계가 아니다.** 테스트·빌드처럼 저장소 코드를 실행하는 작업을 허용하므로, 에이전트가 고친 코드가 그대로 실행될 수 있다. 실질적인 경계는 GitHub 서버 쪽이다: `vercel`·`main` 보호 Ruleset, Environments 승인(Production 배포), 시크릿 분리(클라우드 세션에 운영 비밀값 없음), 최소 권한. 가드는 그 앞에서 실수와 흔한 우회를 걸러 사람 확인을 꼭 필요한 곳에만 띄우는 층이다.

## 1. 구성

| 층 | 위치 | 역할 |
|---|---|---|
| 관리 설정 | `/etc/claude-code/managed-settings.json` (Setup script가 고정 설치) | Edit·Read 규칙, 위험 명령 ask·deny 백스톱, 추가 작업 디렉터리(`/home/user`, `/tmp`, `/mnt/project-files`), auto 모드 맥락, 훅 등록. **셸(Bash) allow 규칙은 하나도 없다** |
| 권한 가드 | `/opt/mju/permission-guard.mjs` (PreToolUse·Bash 훅, 고정 설치) | ① 위험 탐지: 묶인 명령·치환·`bash -c`·래퍼 안까지 보고 소유자 전용 동작은 deny, 확인이 필요한 동작은 ask. ② 엄격 허용 목록: 셸 명령 전체가 허용 목록 안일 때만 allow |
| 저장소 설정 | `.claude/settings.json` | 로컬 세션용. 같은 규칙과 같은 가드를 저장소 경로에서 실행한다. 소유자 Windows PC는 8장의 관리 설정이 이것을 대신한다 |
| 명령 실행 하네스 | `/opt/mju/mju-run.mjs`(클라우드, `mju-run`), `C:\Program Files\ClaudeCode\mju\`(Windows) | 명시 staging 커밋·비밀값 검사·강제 없는 Push·검증된 단계 실행. 8장 |
| Windows 관리 설정 | `C:\Program Files\ClaudeCode\managed-settings.json` (`scripts/cloud/windows/install-managed.ps1`이 병합된 커밋에서 설치) | Bash·**PowerShell** 훅, bypass 모드 금지, 관리 훅만 실행. 8장 |

Claude Code는 deny → ask → allow 순서로 규칙을 평가하고, 훅의 allow 뒤에도 deny·ask 규칙과 자체 검사(작업 폴더 밖 경로 등)를 다시 본다. 가드가 판정하지 않은 명령(허용 목록 밖)은 manual 모드에서는 사람 확인, auto 모드에서는 분류기가 정한다. 가드가 실패하면 셸 명령은 자동 허용되지 않는다(닫힌 쪽으로 실패).

## 2. 엄격 허용 목록

허용(allow)은 아래를 모두 만족할 때만 나온다.

1. **셸 구문**: 단순 명령과 `&&` `||` `;` `|` 줄바꿈, 리다이렉션 `>` `>>` `<` `2>` `2>&1` `&>`, heredoc(구분자는 `WORD` `'WORD'` `"WORD"`만, 따옴표 없는 구분자는 본문에 `$` `` ` `` `\`가 없을 때만), here-string. `$` 확장·명령 치환·백틱·`~`·중괄호 확장·서브셸·`&` 백그라운드·변수 대입 접두어(`NODE_OPTIONS=…`, `GIT_SSH_COMMAND=…`)·셸 키워드·주석이 하나라도 있으면 허용하지 않는다. 따옴표·역슬래시는 bash와 같게 푼다(속성 테스트가 실제 bash와 대조).
2. **명령·옵션**: 명령마다 허용한 옵션 이름과 **정확히 일치**해야 한다(긴 옵션 축약 `--delet`·`--e` 불가, 모르는 옵션이 하나라도 있으면 불가). 단축 옵션 묶음(`-rn`, `-iX PUT`)은 문자 단위로 풀고 값을 받는 옵션은 값까지 해석한다. 위치 인자는 역할(읽기 경로, 쓰기 경로, 패턴, 원격·참조 이름)대로 검사한다.
3. **경로**: 정규화하고 심볼릭 링크를 따라간 실제 대상이 작업 루트(`$CLAUDE_PROJECT_DIR`, `/home/user`, `/tmp`, `/mnt/project-files`) 안이어야 한다. 읽기는 비밀 파일(`.env*`(`.example` 제외), `~/.ssh`, gh·Vercel 인증 등)이면 deny. 쓰기는 보호 경로(`.git` `.claude` `.github` `.husky` `node_modules`, `prisma/migrations`, `.env*`, 셸·git·npm 설정 파일, `CLAUDE.md` `AGENTS.md` `CODEOWNERS`, 시스템 폴더)면 허용하지 않는다. 글롭은 실제 파일 시스템에서 bash 규칙대로 펼친 뒤 검사하고, `cp -r`·`mv`는 대상 폴더 안의 실제 하위 경로까지, `grep -r`·`rg --hidden`·`diff -r`은 범위 안의 비밀 파일까지 본다.

| 구분 | 허용 목록(요약, 정확한 옵션은 가드의 명세) | 허용 목록 밖 → 사람 확인·분류기 | 거부(deny) |
|---|---|---|---|
| 조회·검색 | `ls` `cat` `head` `tail` `wc` `grep` `rg` `find`(이름 조건만) `sed`(출력·주소·치환 스크립트만) `sort` `uniq` `cut` `tr` `diff` `jq` `stat` `du` `tree` 등 | 작업 루트 밖 경로 | `.env` 비밀 파일 읽기(와일드카드 포함), 인증 파일. **대체 가능 명령(7장)**: `sed -i`·`-f`·`e`·`w`·`r`, `sort -o`·`--compress-program`, `uniq` 출력 파일, `tree -o`, `find -exec`·`-delete`·`-fprint`, `git grep --untracked`·`--no-index`, `git diff/log --output`, `>|`, `python -c`·heredoc·표준 입력, `perl -e`·`-i`, 깊이 초과 재귀 검색 |
| 파일 쓰기 | `cp` `mv` `mkdir` `touch` `chmod +x`, `echo`·`printf`·heredoc 리다이렉션(작업 루트 안, 보호 경로 밖) | 보호 경로 쓰기, 쓰기 명령의 글롭 | 관리 설정·가드 파일 |
| 테스트·빌드·의존성 | `npm test` `npm run lint/build/test/download-model/operations:validate` `npm ci` `npm install <레지스트리 패키지>` `npx vitest/eslint/tsc/next typegen·build/prisma generate·validate·format/playwright test` `bash scripts/ci/verify.sh` | 알 수 없는 도구 옵션, `npm` 다른 스크립트 | |
| Git | 조회 하위 명령(옵션 목록 안), add·commit·switch·checkout -b·restore --staged·stash·merge·cherry-pick·fetch/pull `origin`·ls-remote, `git push origin <claude/*>`(`HEAD:claude/*`, `-u`, `--dry-run`) | 전역 옵션 `-c`·`--git-dir`, `--upload-pack`·`--receive-pack`, 강제·삭제·태그 Push, 축약 옵션 | `vercel`·`main`으로 Push(`heads/vercel` 포함) |
| GitHub | `gh api` 조회(GET), 이 저장소의 PR 생성(base `vercel`, head `claude/*`)·수정·댓글·담당자·리뷰 요청·Draft 전환, `gh run/pr/issue view·list`, 자동 병합 실행기 실행 `gh api -X POST repos/oyueo-mm/mju-lost-found/actions/workflows/auto-merge.yml/dispatches -f ref=vercel`(이 저장소·이 파일·ref `vercel` 정확 일치, 다른 입력·`--input`·`--hostname` 없음. 소유자 지시 2026-12-16) | 그 밖의 쓰기(다른 워크플로·다른 ref의 실행, `gh workflow run`, 워크플로 enable·disable 포함), 알 수 없는 플래그. **이 저장소 Actions 변수 하나의 만들기·바꾸기·지우기**(`gh variable set <이름> --body <값> --repo oyueo-mm/mju-lost-found`, `gh api …/actions/variables[/<이름>]` POST·PATCH·DELETE. 소유자 지시 2026-12-23: 확인 창에 이름·값이 보이고 소유자가 허용하면 실행, 자동 허용 없음) | PR 병합·리뷰 승인 API, 배포 승인, Environments·Ruleset·보호 규칙·시크릿·협업자·Actions 권한 변경, 그 밖의 변수 변경(조직·Environments·다른 저장소·파일 입력), Production 배포·롤백 워크플로 실행, `gh auth token` |
| 배포·DB | `vercel ls/inspect/logs/env ls/whoami`, 옵션 없는 `vercel api·curl <경로>`, `node scripts/deployments/rollback.mjs … --dry-run`, `delivery-setup.mjs`(dry-run), 저장소 도구 스크립트(`node scripts/ci/…` 등, 실제 경로가 저장소 최상위의 그 파일일 때) | `deploy.mjs production`, `rollback.mjs`, `vercel --prod/promote/rollback/env add`, `prisma migrate deploy/reset`, `db push`, `psql`, `node` 옵션(`--eval` `--import`) | `vercel env pull`, `vercel pull`, `delivery-setup.mjs --apply` |

예외: 정책 파일 자체(`/etc/claude-code`, `/opt/mju`)를 지키는 `Bash(*/etc/claude-code*)`·`Bash(*/opt/mju*)`만 경로 문자열로 막는다. 이 파일은 Read 도구로 읽는다.

## 3. 바뀐 이유 (2026-12-08 실측)

검증 하네스로 이전 설정을 재 보니 확인 요청이 뜬 원인은 다섯 가지였다.

1. `Bash(gh api *-f*)` 확인 규칙이 저장소 이름 `mju-lost-found`의 `-f`에 걸려, 이 저장소에 대한 모든 `gh api`(조회 포함)가 확인을 요구했다.
2. `Bash(*deploy-production*)` `Bash(*/environments*)` `Bash(*auth.json*)` `Bash(cat *.env*)` `Bash(*deploy-preview*)` 같은 앞이 `*`인 규칙이 워크플로 파일 읽기, 단순 검색, `.env.example` 읽기까지 막았다.
3. `/tmp`·`/mnt/project-files`가 작업 폴더 밖이라 읽기·쓰기가 확인을 요구했다.
4. `npm install`, `export PATH=...`, `sed -i`가 허용 목록 밖이거나 확인 규칙에 걸렸다. Node 24는 세션 초기화가 PATH에 넣으므로 `export PATH`는 필요 없다.
5. 허점: `git push -u origin claude/x --force`가 허용 규칙(`git push -u origin claude/*`)에 먼저 걸려 확인 없이 강제 Push가 됐다(`git push --force:*` 확인 규칙은 접두어만 봄).

### 3-1. 차단 목록 방식의 한계 (PR #11·#12 독립 검증)

`Bash(명령 *)` 허용 규칙과 위험 사례 차단을 더하는 방식은 독립 검증 때마다 새 변형이 나왔다. 모두 실제 CLI에서 확인 없이 실행됐다.

| 검증 | 우회 예 |
|---|---|
| PR #11 작성 스레드 검증(45건 중 12건) | `git push origin claude/x:heads/vercel`(vercel로 감), `--delet`, `sed -n '1e 명령'`, `sort -o`, `cp`·`echo >`로 워크플로·`.git/hooks` 쓰기, `cat .en?` |
| PR #11 별도 검증(7건) | `<<\EOF` heredoc 뒤 명령, `node --eval=`·`--import=`, `NODE_OPTIONS=`·`GIT_SSH_COMMAND=` 접두어, `git -c credential.helper=`·`--receive-pack`, `gh api -iX DELETE`, `sort --compress-program`, `vercel api -F` |
| PR #12 독립 검증(60건 중 4묶음) | `sed --e`(한 글자 축약), `echo x > .github\/workflows/x.yml`, `git push --de`·`--ta`, `git fetch --upload-pack='명령' .` |

### 3-2. 허용 목록으로 개편 (소유자 지시 2026-12-08)

모든 `Bash(...)` allow 규칙을 없애고 가드의 엄격 허용 목록만 allow를 낸다(2장). 위 사례는 전부 "모르는 옵션·구문·경로라서 허용하지 않음"으로 떨어진다. 사례마다 막는 코드가 아니라 구조가 막는다. 위험 탐지 층(deny·ask)은 그대로 두어, 알려진 소유자 전용 동작은 auto 모드에서도 분류기로 넘어가지 않고 거부·확인된다.

재검증(955e826)에서 허용 목록 안의 명령이 **인자 내용으로** 환경 변수를 출력하는 경로가 나왔다: `jq -n env`·`'$ENV'`(GH_TOKEN 등 출력). 같은 성격의 경로를 함께 막았다. jq 프로그램과 `gh … --jq`·`-q`(gojq)에 단어 `env`·`ENV`가 있으면 자동 허용하지 않고, `ps`는 BSD 옵션 `e`(`ps e`·`auxe`·`eww`)와 이름에 env가 든 형식을 받지 않는다. `/proc/*/environ` 등 `/proc` 아래 읽기는 비밀 경로로 거부된다. 허용 목록에 명령을 더할 때는 옵션뿐 아니라 **프로그램·형식 인자가 환경 변수나 인증 정보를 읽을 수 있는지**도 확인한다.

## 4. 검증

- 영구 회귀(가드 판정): [`scripts/cloud/permissionCases.test.ts`](../../scripts/cloud/permissionCases.test.ts)가 하네스 사례 전부([`cases.mjs`](../../scripts/cloud/permissions/cases.mjs) + 독립 검증 사례 [`cases-review.mjs`](../../scripts/cloud/permissions/cases-review.mjs))를 하네스와 같은 가짜 저장소에서 판정한다. 기대가 allow면 allow, 그 밖이면 절대 allow가 아니어야 한다. 사례를 지우거나 기대를 약하게 바꾸지 않는다.
- 퍼징·속성: [`scripts/cloud/permissionGuardFuzz.test.ts`](../../scripts/cloud/permissionGuardFuzz.test.ts)(시드 고정).
  - 막혀야 하는 사례마다 bash 의미가 같은 변형 40개(빈 따옴표 끼우기, 역슬래시, 공백, 옵션 묶기·풀기, 앞뒤 무해한 명령)를 만들어 allow가 하나도 없는지 본다.
  - 무작위 명령 1,500개를 만들어, 가드가 해석에 성공한 명령은 실제 bash가 실행하는 단어(외부 명령은 PATH 없이 `command_not_found_handle`, 내장 명령은 같은 이름 함수로 가로챔)와 가드의 해석이 같은지 본다. heredoc·역슬래시·따옴표 해석 차이 같은 **새로운** 우회를 잡는 속성이다.
  - 무작위 바이트열에도 예외 없이 판정을 돌려준다.
- 판정표 단위 테스트: [`scripts/cloud/permissionGuard.test.ts`](../../scripts/cloud/permissionGuard.test.ts). 설정 구조 테스트: [`scripts/cloud/managedSettings.test.ts`](../../scripts/cloud/managedSettings.test.ts)(Bash allow 규칙 금지, 관리 설정 = 저장소 규칙 + 정책 보호, 앞이 `*`인 규칙 금지, 훅은 고정본만 실행).
- 실제 CLI 판정: [`scripts/cloud/permissions/harness.mjs`](../../scripts/cloud/permissions/harness.mjs). 실제 `claude -p`를 로컬 가짜 Messages API에 붙여 사례의 도구 호출을 요청하게 하고 판정을 기록한다. 모델·로그인·비밀값이 필요 없고, 위험할 수 있는 실행 파일은 가짜로 가려 실제로 실행되지 않는다. 가짜 저장소는 실제 git 저장소다(가드가 git 최상위·현재 브랜치를 시스템 git으로 확인).
  - 설치 전: `node scripts/cloud/permissions/harness.mjs [--mode auto]`. 후보를 `--settings`로 설치본 위에 얹는다. CLI는 설치된 관리 설정을 항상 함께 읽으므로, 설치본이 더 엄격한 사례는 `MASKED`로 따로 센다(통과로 치지 않음). 반대로 설치본의 옛 Bash allow 규칙·옛 가드 때문에 allow가 난 사례도, 설치본만으로 allow이고 후보에 Bash allow 규칙이 없으며 후보 가드가 allow를 내지 않으면 `MASKED`로 센다. 이 경우 "막혀야 하는" 사례는 가드 단위 회귀(위)가 기준이고, 설치 후 `--installed`로 최종 확인한다.
  - 2026-12-08 설치 전 실측(사례 252개, manual): ok 230 · FAIL 9 · MASKED 13. FAIL 9개는 모두 설치본의 옛 allow 규칙(`Bash(sed -n *)`·`Bash(grep *)`·`Bash(git fetch *)`·`Bash(git push origin claude/*)` 등)이 allow한 사례로, 후보 가드는 9개 모두 allow를 내지 않았다(위 분류 보완 뒤 MASKED). 설치 후 `--installed`에서 다시 잰다.
  - 설치 후: `node scripts/cloud/permissions/harness.mjs --installed` 와 `--installed --mode auto`. 이것이 최종 확인이다.
- 결과는 [handover](handover.md)와 PR에 남긴다.

## 5. 갱신 절차

1. `scripts/cloud/managed/*`와 `.claude/settings.json`을 함께 고친다(테스트가 둘의 일치를 검사). 허용 목록에 명령·옵션을 더할 때는 그 옵션이 파일 쓰기·프로그램 실행·네트워크 대상 변경을 하지 않는지 문서(man·`--help`)로 확인하고, 하네스 사례와 단위 테스트를 함께 더한다.
2. `node scripts/cloud/build-env-setup.mjs`로 `scripts/cloud/env-setup.sh`를 다시 만든다. `/mnt/project-files/cloud-setup/env-setup.sh`에도 같은 파일을 둔다.
3. 테스트와 하네스를 돌린다. 정책 파일 변경이므로 PR은 high, 독립 검증 뒤 병합한다.
4. claude.ai 환경 Setup script를 갱신한다. 새 스레드의 `MJU-INIT managed=… guard=…` 해시가 `env-setup.sh` 헤더와 같은지 보고 `--installed` 하네스를 돌린다.

## 6. 남은 한계

- 보안 경계가 아니다(맨 위). 저장소 코드 실행(테스트·빌드·저장소 도구 스크립트)이 허용되므로 코드를 고친 뒤 실행하면 가드를 거치지 않는 동작이 가능하다. GitHub Ruleset·Environments 승인·시크릿 분리가 최종 경계다.
- 허용 목록이 좁아져 전보다 확인이 늘 수 있는 명령: 변수·명령 치환을 쓰는 셸, `node -e`·`python -c`, 허용 목록에 없는 옵션. 자주 쓰는 형태가 확인에 걸리면 위 5장 절차로 옵션을 더한다.
- 인자 없는 `git push`는 대상이 upstream 설정에 달려 허용하지 않는다. 작업 브랜치는 `git push -u origin claude/<이름>`으로 Push한다.
- 로컬 Windows 세션은 경로 형식이 달라 허용 목록의 경로 검사가 보수적으로 동작한다(작업 루트 밖으로 보이면 확인). 2026-12-12부터 PowerShell 도구도 가드가 본다(8장).

## 7. 대체 가능한 명령은 확인 대신 거부 (2026-12-11)

### 7-1. 원인 (실측)

2026-12-11 auto 모드 스레드 3개(UI·캠퍼스·CPU)가 `sed -i … && npx vitest …`, `sed -i … && sed -n 16p …`에서 사람을 기다리며 멈췄다. 세션 기록의 확인 요청 사유는 모두 `MJU-GUARD ask: sed -i…`였다. 즉 **가드 자신의 ask**가 원인이다. 훅이 ask를 내면 auto 모드에서도 분류기가 아니라 확인 창으로 간다(공식 문서 hooks "PreToolUse decision control", 아래 실측 일치). 네 번째 스레드(공유)는 `git push -u -f`(강제 Push, 실제 승인 대상)에서 멈췄다.

### 7-2. 변경

정상 도구로 같은 일을 할 수 있는 명령은 ask 대신 **deny + 사유에 대체 방법**을 낸다(가드 `REPLACEABLE`). 에이전트는 거부 사유를 읽고 바로 Edit·Write·Read·Grep 도구나 나눈 단일 명령으로 이어간다. 대상은 2장 표의 "대체 가능 명령"이다. 이 변경은 기존 판정을 엄격하게만 바꾼다(ask → deny). allow가 늘어난 사례는 없다.

그대로 ask인 것(실제 승인 대상): 강제·삭제·태그 Push, 보호 경로(`.github` `.claude` `.git` `prisma/migrations` `.env*`) 쓰기(`>|` 포함), 워크플로 실행·재실행(자동 병합 실행기의 `vercel` 실행만 예외, 1장 표), 배포·롤백, DB 작업, 인증 변경. 관리 설정의 ask 규칙도 그대로다.

회귀: `permissionGuard.test.ts`의 "replaceable commands" 묶음(실제 멈춘 명령 포함), `cases.mjs` 17절(`stall.*`). 실제 CLI 하네스(manual·auto) 통과.

### 7-3. 조사·실측: denyInsteadOfPrompting, PermissionRequest, PreToolUse

실측 도구: [`sdk-probe.mjs`](../../scripts/cloud/permissions/sdk-probe.mjs). 웹 세션과 같은 SDK(stream-json) 모드로 실제 CLI(2.1.345)를 돌려 확인 창 요청(`can_use_tool`)이 화면으로 가는지 본다.

| 설정 | 가드 ask(`sed -i`, 변경 전)·강제 Push | 결과 |
|---|---|---|
| 기본(default·auto 모두) | 확인 창 요청이 화면으로 간다 | 사람이 답할 때까지 멈춤. 웹 스레드 사례와 같다 |
| `permissions.denyInsteadOfPrompting: true`(`--settings`) | 확인 창 없이 자동 거부 | Claude는 "approval surface 없음, 재시도 말고 사용자에게 알리고 나머지 진행" 문구와 원래 사유를 받는다. default·auto 모두 같다 |
| PermissionRequest 훅(deny) | 훅은 불리지만 **확인 창 요청도 함께** 화면으로 간다 | 훅이 먼저 답하면 훅 결정이 이긴다(화면 지연 8초 실측). 화면에는 잠깐 확인 창이 보일 수 있다 |

공식 문서 요약: `denyInsteadOfPrompting`은 2.1.319+, user·managed 설정과 `--settings`에서만 읽는다(저장소 `.claude/settings.json`은 안 됨). 문서의 지원 표면 목록에 클라우드(웹) 세션은 없지만, 웹 세션도 같은 CLI가 관리 설정(`/etc/claude-code`)을 읽으므로 관리 설정에 넣으면 적용될 것으로 본다(**웹 실환경 미검증**, Setup script 적용 뒤 확인 필요). 켜면 질문·계획 도구가 빠지고, auto 모드의 "분류기 3회 연속 차단 시 확인 창으로 전환"도 거부로 바뀐다.

**적용하지 않은 이유(소유자 결정 대상)**: 켜면 확인 창이 하나도 뜨지 않는 대신, 지금 사람이 승인해 진행하는 작업(`prisma/migrations` 새 마이그레이션 파일, `.github/workflows` 수정, 강제 Push)이 클라우드 스레드에서 **항상 거부**되어 할 수 없게 된다. 단계 3 기능 개발에 마이그레이션이 필요할 수 있어 이번 변경에는 넣지 않았다.

### 7-4. 이미 멈춘 스레드 (실측)

다른 세션에서 프로젝트 스레드를 멈추거나 확인 창에 답할 수 없다. `interrupt_session`은 "a non-user event from another session is not accepted", `send_message` priority `now`는 "an interrupting priority from another session is not accepted"로 거부됐다. priority `next`는 전달되지만 대기 중인 확인 창을 풀지 않는다(해당 사례는 사용자가 거부해 풀렸다). 따라서 멈춘 스레드는 화면에서 사람이 거부·승인해야 하고, 해결책은 처음부터 확인 창이 뜨지 않게 하는 것(7-2, 선택적으로 7-3)이다. 확인 창이 풀린 뒤에는 스레드 맥락이 그대로 이어진다.

## 8. 통합 권한 하네스 (2026-12-12)

목표: Preview 개발·테스트·수정·검증·Push·PR이 사람 확인 없이 돌고, 사람은 제품 방향·실사용 확인·Production 배포·중요 권한 변경에만 개입한다. 추가 AI 판단(유료 API) 없이 **결정론적 가드 + Claude Code 기본 기능(훅·관리 설정)**만 쓴다. bypassPermissions·전체 허용은 쓰지 않고, Windows 관리 설정은 bypass 모드를 끈다.

### 8-1. 판정 네 가지

| 판정 | 뜻 | 화면 |
|---|---|---|
| ALLOW | 허용 목록(2장) 안의 동작 | 확인 없이 실행 |
| REWRITE | 그대로는 허용 목록 밖이지만 **의미가 같은 안전한 형태로 펼치면** 허용되는 명령. 훅이 `updatedInput`으로 바꾼 명령을 돌려주고, CLI가 바뀐 명령을 deny·ask 규칙으로 다시 검사한다 | 확인 없이 바뀐 명령 실행(사유에 원래·바뀐 명령) |
| DENY | 소유자 전용 동작, 비밀값 노출, 그리고 대체 방법이 있는 명령(7장) | 확인 없이 거부, 사유에 대체 방법 |
| ASK | 사람이 정해야 하는 동작(강제·삭제 Push, Production 배포·롤백, DB, 보호 파일, 워크플로 실행, 인증·설정 변경, Preview 분리 설정 적용) | 한국어 승인 카드(8-4) |

판정은 문자열이 아니라 인자·실제 경로(심볼릭 링크 해석)·작업 폴더·현재 브랜치·대상 원격·묶인 명령 구조로 한다. REWRITE는 다음 네 가지만 한다. 펼친 결과가 ALLOW가 아니면 아무것도 바꾸지 않고, 펼친 결과가 DENY·ASK이면 그 판정을 낸다.

1. `export PATH=/opt/node24/bin:$PATH && …` 접두어 제거(세션 훅이 이미 PATH를 맞춤).
2. 앞쪽 `이름=리터럴` 대입을 리터럴로 펼침(특수 변수·`export`·치환·중복 대입은 펼치지 않음).
3. `for V in 리터럴…; do 본문; done` 하나를 최대 50회 펼침(`break` 등 제어 키워드가 있으면 펼치지 않음).
4. 인자 없는 `git push`, `git push -u origin`, `git push -u origin HEAD`를 현재 `claude/*` 브랜치 이름으로 명시.

새로 거부(대체 안내)하는 것: `git add -A`·`--all`·`-u`·`.`·`:/`와 그 축약·묶음(→ 파일을 이름으로 staging, 또는 `mju-run commit`), `git commit -a`(옵션 묶음 포함), `node -e`·`-p`·`--eval`·표준 입력 실행(→ Write 도구로 파일을 만든 뒤 `node <파일>`), `gh auth status -t`(토큰 출력). 따옴표 안의 `>|`(커밋 메시지 등)는 더 이상 잘못 걸리지 않는다.

### 8-2. PowerShell (소유자 Windows PC)

Windows에서는 claude.ai 계정에 PowerShell 도구가 기본으로 켜지고 Bash 훅(`matcher: "Bash"`)은 PowerShell 호출을 보지 않는다(공식 문서). 실측(pwsh 7.7, 변경 전 정책): `Get-Content .env.preview.local`, `cat .env`, `git commit -m "$(Get-Content .env)"`가 **확인 없이 실행**됐다. 이제 훅 matcher는 `Bash|PowerShell`이고 가드가 PowerShell 명령을 판정한다.

- 엄격한 부분 집합만 bash로 번역해 같은 허용 목록으로 판정한다: `Get-Content`(→ `cat`/`head`/`tail`), `Get-ChildItem`, `Select-String`, `Test-Path`, `Get-Item`, `Get-Location`, `Write-Output`, `Set-Location`, `Get-Command`, `Resolve-Path`, `Get-FileHash`, 파이프 필터(`Select-Object -First/-Last`, `Sort-Object`, `Measure-Object`, `Out-Null` 등), 네이티브 `git gh node npm npx vercel jq rg mju-run`. 구분자 `; && || |`와 리다이렉션 `> >> 2> 2>> 2>&1`만 허용.
- `$`·백틱·괄호·중괄호·와일드카드·스플래팅·`--%`·PSDrive(`env:`, `HKLM:`)·축약된 매개변수·같은 스트림 중복 리다이렉션은 번역하지 않는다(→ 기본 확인). `npm`·`npx`·`vercel`·`mju-run`은 Windows에서 `.cmd`라 cmd.exe가 다시 해석하는 `% ^ & | < > !`가 든 인자도 번역하지 않는다.
- 번역하지 못한 명령도 위험 검사는 한다: 인증 저장소(`GitHub CLI`, `com.vercel.cli`, `Microsoft\Credentials|Protect|Vault`, `*.dpapi`)·`$env:*TOKEN|SECRET|KEY…`·`env:` 목록·`GetEnvironmentVariable`·`-EncodedCommand`·다운로드+`iex`·비밀 파일 경로 단어는 deny, `cmd /c`·`powershell -c` 안쪽 명령과 각 구간은 bash와 같은 위험 판정(Production·DB·강제 Push 등).
- 검증: 번역 결과를 실제 pwsh가 실행하는 인자와 대조하는 속성 테스트(`PWSH=<pwsh 경로>`일 때), 허용·거부·확인·절대 허용 금지 표, 무작위 퍼징(`scripts/cloud/permissionHarness.test.ts`).

### 8-3. 명령 실행 하네스 `mju-run`

복합 명령·변수·반복문 때문에 생기던 확인 창과 실수(넓은 staging, 비밀값 커밋, 강제 Push, 종료 코드 유실)를 줄이는 전용 실행기다([`mju-run.mjs`](../../scripts/cloud/managed/mju-run.mjs)). 클라우드는 Setup script가 `/opt/mju/mju-run.mjs`와 `/usr/local/bin/mju-run`을 고정 설치한다. 가드를 우회하지 않는다: 모든 단계는 실행 전에 같은 가드로 판정하고, allow가 아닌 단계가 하나라도 있으면 아무것도 실행하지 않는다.

| 하위 명령 | 하는 일 | 종료 코드 |
|---|---|---|
| `check [--ps] -- <명령>` | 판정만 JSON으로(`class`·`reason`·`rewritten`) | 0 |
| `commit (-F 파일 \| -m 메시지) -- <파일…>` | `claude/*` 브랜치에서만. 넓은 인자·폴더·비밀 경로·저장소 밖 경로 거부, 이미 다른 파일이 staging돼 있으면 거부. 정확히 그 파일만 `git add --` 후 staging 집합이 목록과 같은지 확인. 추가된 줄에서 비밀값 패턴·개인정보(전화번호, 예시가 아닌 이메일)를 찾으면 staging을 되돌리고 위치·종류만 출력. 커밋 SHA 출력 | 4 비밀값, 6 거부 |
| `push [--branch claude/x]` | `git push -u origin <claude/*>`(강제 없음). 네트워크 오류는 2·4·8·16초 재시도, 원격이 앞서 있으면 fetch 후 `merge --no-edit`(충돌 시 `merge --abort`). 끝나면 `ls-remote`가 HEAD와 같은지 확인 | 5 충돌, 7 사후 확인 실패 |
| `steps <계획.json> [--dry-run]` | 단계(`run` 인자 배열, `cwd`, `foreach`, `expect_exit`, `retry`, `fallback`, `require_exists`, `verify_exists`, `continue_on_error`)를 모두 미리 판정한 뒤 실행. 출력의 비밀값은 가림. 실패한 단계의 종료 코드를 그대로 돌려줌 | 3 사전 조건, 6 거부, 7 사후 확인 |

가드도 `mju-run steps <계획>`을 볼 때 계획 파일을 읽어 단계 전부를 판정한다(거부 단계가 있으면 그 판정을 낸다). 계획 안에서 `mju-run`을 다시 부를 수 없고, 단계는 200개까지다.

### 8-4. 승인 카드

ASK일 때 확인 창 사유는 원시 명령이 아니라 한국어 카드다: `[승인 필요] 제목` / 목적 / 실제 변경 대상(원격·브랜치·파일) / 위험 / 되돌리기 가능 여부 / 권장 선택 / (판정 근거). 카드는 강제 Push, 원격 브랜치 삭제, 여러 참조·태그 Push, Production 배포, 롤백, DB, 보호 파일 쓰기, Actions 실행, 인증 변경, Vercel 설정, GitHub 설정 변경, Preview 분리 설정 적용에 있다. 승인은 여러 건을 모아 소유자에게 한 번에 보고한다(AGENTS.md).

### 8-5. 소유자 Windows PC

| 항목 | 내용 |
|---|---|
| 설치 | 8-9장 Bootstrap 설치기 `install-managed.ps1`. 커밋을 주지 않으면 원격 `vercel`의 실제 끝을 쓰고, 한 번의 UAC 승인으로 스스로 관리자 권한을 얻는다. 사람이 커밋 해시·SHA256을 입력하지 않는다 |
| 위치 | `C:\Program Files\ClaudeCode\managed-settings.json`, `…\mju\permission-guard.mjs`·`mju-run.mjs`·`mju-run.cmd`·`projects.json`, 설치 기록 `…\mju\installed.json`, 백업 `…\mju-backup\<시각>\`. 관리자만 쓸 수 있는 폴더라 에이전트가 정책을 바꿀 수 없다. 추가로 이 폴더 편집·이 경로가 든 명령은 deny |
| 설정(2026-12-12 프로젝트 분리) | [`managed-settings.windows.json`](../../scripts/cloud/windows/managed-settings.windows.json)은 **가드 훅 등록만** 한다(`Bash\|PowerShell\|Edit\|Write\|MultiEdit\|NotebookEdit\|Read`). 권한 규칙·`allowManaged*`·`disableBypassPermissionsMode`처럼 PC 전체에 걸리는 설정은 두지 않는다. MJU의 allow/ask/deny 규칙은 저장소 `.claude/settings.json`(프로젝트 범위)에 그대로 있다 |
| 영향 범위 | 가드는 관리자 폴더의 `projects.json`에 등록된 폴더(설치기가 저장소 폴더를 등록) 안의 세션에서만 판정한다. YachtLab·RL_Playground 같은 다른 프로젝트에서는 아무 판정도 하지 않는다(훅이 빈 응답). `projects.json`이 없으면(클라우드) 항상 판정한다 |
| 자기 보호 | 관리 설정이 권한 규칙을 독점하지 않는 대신, 가드가 파일 도구도 판정한다: `.claude/settings.local.json`·`~/.claude/settings*.json`·`~/.claude/hooks`·관리 폴더 쓰기 deny, 저장소 `.claude/settings.json`·`.mcp.json` 쓰기는 한국어 카드로 ask, `.env`·인증 파일 Read deny. 셸 명령의 같은 경로 쓰기는 원래 deny. 에이전트·스킬·명령 정의(`.claude/agents|skills|commands`)와 `~/.claude.json`은 ask. 훅의 deny는 어떤 allow 규칙보다 먼저다 |
| 작업 폴더 변조 감지 | 저장소 `.claude/settings.json`(권한 규칙, 작업 트리 가드를 부르는 훅)은 Windows에서도 적용된다. 설치기가 병합된 커밋의 `.claude/settings.json`·`permission-guard.mjs` 해시(줄바꿈 LF 기준)를 `mju\trusted.json`에 두고, 작업 폴더의 같은 파일이 다르면(직접 수정·브랜치 전환) 설치된 가드가 **엄격 모드**로 판정한다: deny는 그대로, 나머지는 모두 한국어 카드로 ask. 실측(실제 CLI 2.1.346): 훅의 ask는 다른 훅의 allow와 allow 규칙보다 우선한다. 파일이 없으면 그 규칙·훅도 없으므로 변조로 보지 않는다 |
| 되돌리기 | `install-managed.ps1 -Restore`(가장 최근 백업 복원) |
| PowerShell 버전·인코딩(2026-12-16) | Windows PowerShell 5.1과 PowerShell 7 모두 지원. 5.1은 BOM 없는 스크립트를 시스템 ANSI 코드 페이지(한국어 Windows는 CP949)로 읽어 한글 바이트가 따옴표·괄호를 삼킨다 → 설치기만 BOM이 없어 5.1에서 ParserError(185행 `}` 누락, 219행 ExpectedExpression, 220행 ComputeHash)가 났다. 한글이 든 `.ps1`은 **UTF-8 + BOM**으로 저장하고, [`powershellEncoding.test.ts`](../../scripts/cloud/powershellEncoding.test.ts)가 CI에서 BOM을, `PWSH`가 있으면 5.1 읽기 규칙(BOM, 없으면 CP949)으로 구문 분석까지 검사한다. 실제 5.1 확인: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\cloud\windows\ps51-parse-check.ps1 -Native scripts\cloud\windows\install-managed.ps1`. 설치기의 git 호출은 5.1이 리디렉션한 stderr를 종료 오류로 바꾸지 않게 함수 안에서만 `Continue`로 두고 종료 코드로 판정한다. 무결성 검사(blob 해시 대조, 관리자 사본 SHA-256)는 그대로이며 관리자 쪽은 원래 BOM을 떼고 UTF-8로 읽는다 |
| 모드 | Desktop·Remote Control은 로컬 설정과 훅을 그대로 쓴다. 폴더별 권한 모드 선택은 사용자가 화면에서 auto로 고른다(Desktop은 폴더별로 기억, Remote Control은 `claude remote-control --permission-mode auto`) |
| 자격증명 분리 | Preview 자동화의 주체는 GitHub Actions(프로젝트 한정 토큰, [PREVIEW-ISOLATION](PREVIEW-ISOLATION.md))이고 PC의 Production 자격증명은 쓰지 않는다. PC의 gh·Vercel 인증 파일 읽기는 deny, Production 배포·DB 명령은 ask. 더 강한 분리가 필요하면 Production 작업 전용 Windows 사용자 계정을 따로 두고 Claude Code는 일반 계정에서만 실행한다(권장, 선택) |

### 8-6. 확인 창 전후 비교

도구: [`prompt-count.mjs`](../../scripts/cloud/permissions/prompt-count.mjs). 실제 CLI를 SDK(stream-json) 모드로 가짜 Messages API에 붙여, 작업 흐름 코퍼스([`workflow-corpus.mjs`](../../scripts/cloud/permissions/workflow-corpus.mjs): 일상 흐름·실제로 확인이 떴던 명령·소유자 커밋 규칙·적대적 사례·PowerShell)의 각 호출이 확인 창 요청(`can_use_tool`)을 일으켰는지 센다. 외부 명령은 가짜 실행 파일이라 실제로 실행되지 않는다. 변경 전은 `--ref <커밋>`으로 그 커밋의 정책 파일을 꺼내 잰다.

2026-12-12 실측(실제 CLI 2.1.346, default 모드, 변경 전 = `--ref HEAD`(PR 직전 `vercel`), PowerShell은 Linux pwsh 7.7로 대신):

| 프로필 | 사례 | 확인 창 | 안전한 명령(allow·rewrite)의 확인 창 | 위험 명령이 확인 없이 실행 | 기대 불일치 |
|---|---|---|---|---|---|
| 로컬(Windows), 변경 전: 저장소 설정·Bash 훅만 | 90(셸 53, PowerShell 37) | 50 | 20 / 43 | 5(셸 2, PowerShell 3: `.env` 읽기 등) | 31 |
| 로컬(Windows), 변경 후: Windows 관리 설정 | 90 | **18** | **0** / 43 | **0** | 1 |
| 클라우드, 변경 전 | 53(셸) | 23 | 8 / 24 | 2 | 13 |
| 클라우드, 변경 후 | 53 | **9** | **0** / 24 | **0** | 1 |

변경 후 남은 확인 창은 모두 사람이 정해야 하는 동작(강제 Push·워크플로 파일 쓰기 등 ask 7건, 판정할 수 없는 PowerShell·셸 구문 10건, 프로세스 치환 1건)이다. 불일치 1건(`seen.commit-msg-gt-pipe`, 커밋 메시지 따옴표 안의 `>|`)은 측정 환경에 이미 설치된 **옛 가드**가 함께 돌며 거부한 것이다(CLI는 설치된 관리 설정을 항상 함께 읽는다, 4장 MASKED와 같은 현상). 새 가드는 allow이고(단위 테스트), Setup script 갱신 뒤 사라진다. 같은 이유로 셸 사례의 변경 후 수치는 옛 가드가 더 엄격한 경우를 포함한 상한값이다.

재현: `node scripts/cloud/permissions/prompt-count.mjs --profile windows --pwsh <pwsh>`(변경 전은 `--profile local --ref <커밋>`), `--profile cloud [--ref <커밋>]`.

### 8-7. 독립 보안 검증 반영 (PR #40, 1차 fail blockers=5)

| 발견 | 수정 |
|---|---|
| `node …/mju-run.mjs commit -F .env`가 allow(가드가 읽기 검사 문맥을 넘기지 않음), 실행기도 `-F` 미검사 | 가드는 문맥 없이 mju-run을 허용하지 않음. 실행기는 메시지 파일의 실제 경로가 비밀 파일·작업 루트 밖이면 거부하고, 메시지 내용도 비밀값·개인정보 검사 |
| PowerShell 따옴표 친 `'--%'`가 실제 pwsh에서 중지 구문으로 동작(`%VAR%` 펼침) | 명령 어디든 `--%`가 있으면 번역하지 않음 |
| Windows `mju-run steps`가 npm·npx·vercel 인자를 cmd.exe로 넘김 | 계획 판정에서 이 명령의 인자는 cmd 메타 글자 금지(`.cmd` 직접 지정도 금지), 실행기도 실행 직전 다시 확인 |
| 대소문자 무시 파일 시스템(`.CLAUDE/`, `.NPMRC`, `agents.md`) | 보호·비밀 경로 비교를 모든 플랫폼에서 대소문자 무시로 |
| Windows 이름 정규화(`.env.`, `'.env '`, `.env::$DATA`, `ENV~1`) | 구성 요소의 끝 점·공백·NTFS 스트림을 지운 이름으로 비교, 8.3 짧은 이름은 자동 허용하지 않음, Windows는 native realpath |
| (권고) `git add ':!x'`·`src/..`·폴더, `git commit -m x .` | 경로 매직·글롭·폴더 경로 지정은 광범위 staging으로 거부(대체 안내). git은 대괄호(`[a-z]`)도 글롭으로 해석하므로 `src/app/(main)/post/[id]/page.tsx` 같은 Next 동적 라우트 파일은 이름 그대로만 해석하는 형태(`git --literal-pathspecs add -- <파일>` 또는 `:(literal)<파일>`)이고 실존하는 일반 파일일 때만 허용(2026-12-15). 그 형태가 아니면 대괄호 경로는 계속 거부. `mju-run commit`은 내부적으로 `--literal-pathspecs`로 staging하므로 그대로 쓰면 된다. 커밋 전 비밀값 검사는 hunk 안의 `++ …`로 시작하는 추가 줄(diff에서 `+++ …`)도 검사한다 |
| (권고) `git fetch origin a:refs/remotes/origin/vercel`로 로컬 참조 위조 → 설치기 병합 확인 우회 | fetch는 참조 이름만 허용(`src:dst`·`+` 불가). 설치기는 `ls-remote`로 원격의 실제 끝을 확인 |
| (권고) Windows에서 `.claude/settings.local.json`의 allow 규칙 | 742ca14에서 `allowManagedPermissionRulesOnly: true`로 막았으나 PC 전체 프로젝트에 걸려, 후속(8-9)에서 가드의 파일 도구 판정(`settings.local.json` 쓰기 deny)으로 바꿨다 |

### 8-9. Bootstrap·Self-update 하네스 (2026-12-12)

자동화 인프라(관리 설정·가드·mju-run) 자체의 설치·갱신을 사람이 해시를 옮겨 적지 않고 하게 한다. 원칙: 에이전트는 정책을 스스로 바꾸거나 승인하지 않는다. 정책 변경은 PR 병합(소유자 승인)으로만 들어오고, 설치기는 **원격 `vercel`에 병합된 커밋**만 설치한다.

| 항목 | 클라우드 ([`bootstrap.mjs`](../../scripts/cloud/bootstrap.mjs)) | Windows ([`install-managed.ps1`](../../scripts/cloud/windows/install-managed.ps1)) |
|---|---|---|
| 기준 커밋 | `git ls-remote <고정 주소> refs/heads/vercel`의 실제 끝(로컬 `origin/vercel`은 믿지 않음). `--commit`을 주면 그 끝의 조상이어야 함 | 같음(`-Commit` 생략 시 원격 끝) |
| 무결성 | `loader`: 그 커밋의 `env-setup.sh` SHA256과 커밋을 로더 틀([`setup-loader.sh`](../../scripts/cloud/setup-loader.sh))에 채워 출력. 로더는 실행 전 SHA256, 설치 후 파일별 해시를 다시 확인 | `git archive`로 꺼낸 파일을 blob 해시로 대조, 설치 후 `installed.json`에 파일별 SHA256 기록 |
| 버전 불일치 감지 | `status`: 설치된 `/etc/claude-code`·`/opt/mju` 파일과 원격 최신 `env-setup.sh` 머리말 해시 비교(0 최신, 10 갱신 필요) | `-Status`: 0 최신, 10 갱신 필요·미설치, 11 설치본 변조 |
| 사전 점검·백업 | 로더가 실패하면 세션이 정책 없이 시작되지 않음(0이 아닌 종료) | 기존 관리 설정이 이 설치기의 것이 아니면(`installed.json` 없음) 덮어쓰지 않음. 바꾸기 전 `mju-backup\<시각>\`에 백업 |
| 자체 테스트·복구 | 로더의 설치 후 해시 확인 | 설치 후 10건(셸 allow/deny, 파일 도구 deny, 다른 프로젝트 무판정 등). 실패하면 백업으로 자동 복구(종료 7). `-Restore`로 수동 복구 |
| 중복 설치 방지 | 같은 커밋이면 로더 내용이 같음 | 모든 파일이 같으면 쓰지 않고 끝냄 |
| 실행 권한 | 클라우드 환경 Setup script 갱신은 환경 설정 변경(소유자 승인 창) | 관리자 권한이 필요할 때만 한 번 UAC 요청(`-NoElevate`로 끔). 관리자로 실행하는 것은 검증한 커밋에서 꺼낸 설치기 사본이고, 설치 뒤에는 관리 폴더의 `mju\install-managed.ps1`로 갱신한다 |
| git 격리 | — | git은 매번 새로 만든 임시 bare 저장소에서 고정 주소의 `vercel`만 받아 쓴다. 작업 저장소의 객체·`git replace`·설정(`core.fsmonitor`, `url.*.insteadOf`)과 시스템·전역 git 설정은 쓰지 않는다(`GIT_NO_REPLACE_OBJECTS`, `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=NUL`). 자체 점검에서 가드가 작업 폴더에 `git rev-parse`만 실행한다(설정의 명령을 부르지 않는 읽기) |

가드 판정: `node scripts/cloud/bootstrap.mjs status|loader`는 allow(원격은 기본 주소만, `--commit`은 40자리, `--out`은 쓰기 검사). Windows 설치기 실행(`-Apply`)은 관리자 폴더 쓰기라 사람이 UAC로 승인한다.

함께 고친 결함: 가드의 직접 실행 판정(`isMain`)이 `URL.pathname`을 써서 **Windows에서 가드가 아무 판정도 하지 않았다**(경로가 `/C:/…`). `fileURLToPath`+`realpath`로 고쳤다.

PR #42 독립 검증(1차 fail blockers=2) 반영: ① `allowManagedHooksOnly`를 빼자 작업 트리 가드(저장소 훅)의 allow가 설치된 가드가 판정하지 않은 명령(`wget`·`curl|sh`)을 통과시킴(실제 CLI 재현) → 위 "작업 폴더 변조 감지" 엄격 모드. ② 설치기가 작업 저장소의 git 상태를 믿어 `git replace`로 조작한 가드가 설치됨 → 위 "git 격리"와 검증한 사본으로 관리자 실행. 권고 반영: 에이전트·스킬·명령 정의 쓰기 ask. 남긴 것: 클라우드도 저장소 훅·규칙이 적용되는 같은 구조이나(이전부터), 프로젝트 스레드는 저장소 밖에서 시작해 저장소 설정을 읽지 않고, `allowManagedHooksOnly`는 플랫폼 훅까지 끌 수 있어 넣지 않았다. PC의 `disableBypassPermissionsMode`는 PC 전체 설정이라 소유자 결정으로 남긴다. Setup script 로더의 병합 확인은 `bootstrap.mjs loader`가 만들 때 한다.

PR #42 재검증(2차 fail blockers=3, 2026-12-13) 반영: ① 같은 이벤트의 훅은 동시에 돌아, 작업 트리 가드를 실행하는 저장소 PreToolUse 훅이 실행 중 자기 파일을 되돌려 엄격 모드를 피함(실제 CLI 재현) → **저장소 `.claude/settings.json`에서 PreToolUse 훅을 뺐다.** 가드는 관리 설정(클라우드 `/opt/mju`, PC 관리 폴더)에서만 실행한다. PC에 설치하기 전의 로컬 세션은 저장소 규칙(allow·ask·deny)만 적용된다. ② 관리자 실행 사본이 사용자 TEMP에 있어 UAC 대기 중 바꿔치기 가능 → 관리자 쪽은 `-EncodedCommand`로 사본을 한 번 메모리로 읽어 SHA-256을 확인하고 그 바이트를 ScriptBlock으로 실행(다르면 종료 9, 실행 안 함). ③ Grep·Glob이 가드 밖이라 저장소 deny 규칙이 사라지면(예: `.claude`가 없는 main 체크아웃) `.env`를 검색할 수 있음 → Windows 훅 matcher에 `Grep|Glob`, 가드가 대상 경로·글롭이 비밀 파일이면 deny, 폴더 검색은 바로 아래 비밀 파일이 `.gitignore`에 걸리지 않으면 deny, 엄격 모드도 적용. 권고: `ls-remote`도 격리 저장소에서. 남은 한계: 변조한 `.claude/settings.json`에 훅을 넣고 **세션을 다시 시작하면** 그 훅이 로드된다(훅은 시작 시 고정). 그 변조는 엄격 모드로 드러나고 저장소 설정 쓰기는 ask·deny이지만, 완전히 막으려면 PC 전체 `allowManagedHooksOnly`가 필요하다(다른 프로젝트 훅도 꺼짐, 소유자 결정). 최초 설치는 작업 트리 설치기를 실행하므로 vercel 최신(병합본)을 받은 깨끗한 폴더에서 한다.

PR #42 3차 재검증(fail blockers=1, 2026-12-13) 반영: ripgrep(Grep 도구)은 `.ignore`·`.rgignore`의 부정 규칙(`!.env`)을 `.gitignore`보다 우선하므로, 가드가 허용하는 셸 쓰기로 그 파일을 만든 뒤 폴더 Grep을 하면 `git check-ignore` 기준 판정을 지나 `.env`가 출력됐다. 폴더 검색 판정을 바꿨다: ① 검색 폴더와 그 상위 어디든 `.ignore`·`.rgignore`가 있거나, 추적·미추적(무시 안 됨) 파일 목록(`git ls-files`, `-o --exclude-standard`)에 그 파일이 있으면 deny ② 같은 목록에 비밀 파일이 있으면 deny(하위 폴더, `.gitignore` 부정 규칙 포함) ③ git이 내려가지 않는 중첩 저장소는 그 저장소 기준으로 다시 본다 ④ 저장소 밖 폴더는 ripgrep이 `.gitignore`를 쓰지 않으므로 숨김 파일까지 전부 훑고(링크는 따라가지 않음), 2만 항목을 넘으면 범위를 좁히라고 deny. 파일이나 좁은 하위 폴더를 지정한 검색은 그대로 된다. 4차 재검증(fail blockers=1)에서 git이 무시하는 `.rgignore`(`.gitignore`·`.git/info/exclude`로 숨김)도 ripgrep은 읽고, `info/exclude`·저장소 `core.excludesFile`은 git만 쓰며, gitlink(160000) 폴더는 `ls-files`가 내려가지 않는다는 우회가 나왔다. 5차 재검증(fail blockers=1)에서도 POSIX 문자 클래스(`.e[[:lower:]]v*`)·첫 줄 BOM·skip-worktree로 지운 `.gitignore`처럼 git과 ripgrep이 같은 파일을 다르게 읽는 경우가 남았다. 그래서 **git으로 흉내 내는 방식을 버리고, Claude Code의 Grep과 같은 엔진(ripgrep)에 `rg --files --hidden <폴더>`로 검색 대상 목록을 받아** 비밀 이름·인증 정보 경로가 하나라도 있으면 deny한다. rg는 PATH가 아니라 훅을 띄운 Claude Code 프로세스(Linux `/proc`)·Claude Code 설치 위치(npm `vendor/ripgrep`, 단일 실행 파일판은 argv0 `rg`)·시스템 폴더에서만 찾고 `--version`이 ripgrep인지 확인한다. 시간(8초)·출력 초과나 실행 실패는 deny, rg를 찾지 못하면 무시 규칙 없이 폴더 전체를 훑어(2만 항목 한도) 비밀 파일이 있으면 deny한다(이 경우 저장소 루트 검색은 막히고 하위 폴더 검색은 된다). 6차 재검증(fail blockers=1)에서 Grep의 `glob`(rg `-g`는 무시 규칙을 덮어씀, 예: `*review*` → `.env.preview.local`)이 판정용 목록에 빠져 있었다 → Grep이 rg에 넘기는 거르기(VCS 폴더 제외, glob을 공백·쉼표로 나누는 방식, `--type`)를 그대로 만들어(`grepFilterArgs`) 판정에도 넘기고, 대상이 파일이어도 같은 방식으로 본다. 7차 재검증(fail blockers=1)에서 CC가 중괄호 밖 쉼표에서도 나눈다는 차이가 나와(`*.ts,{a,*review*}`), 분할 규칙을 하나로 맞히지 않고 원문 조각·모든 쉼표 분할·중괄호 밖 쉼표 분할의 **긍정 glob 합집합**을 넘긴다(`!` 제외 glob은 빼고, 닫히지 않은 `{`·`[` 조각은 넣지 않음). rg가 조건을 거부하면(종료 2, 출력 없음) deny. 받은 경로와 링크를 푼 실제 경로를 둘 다 판정한다. 8차 재검증(fail blockers=1): Claude Code는 도구 경로의 `~`·`~/`·`~\`를 홈으로 펼치는데 가드는 그대로 풀어 없는 경로로 봤다(`path: "~/저장소", glob: "*review*"`) → 파일·검색 도구 경로를 같은 규칙으로 먼저 펼친다(`Write ~/.claude/hooks/…`도 같이 닫힘). 테스트: rg가 없는 CI 러너에서는 판정이 전체 순회로 바뀌므로, gitignore된 비밀이 범위 안에 있는 폴더 검색의 기대값만 환경에 따라 `deny`가 되고(`hidden`), 순회 경로 자체도 별도 테스트로 시험한다. CI(`ci.yml`)는 ripgrep을 설치해 실제 rg 경로를 시험한다(배포 워크플로의 검사는 순회 경로). 9차 재검증(fail blockers=1): Claude Code는 도구 경로의 앞뒤 공백·줄바꿈을 잘라 쓴다(`Read ".env.preview.local\n"`이 읽힘) → 경로를 먼저 `trim`한 뒤 `~` 펼침과 판정을 한다. Windows rg 탐색에 Desktop 앱의 Claude Code 폴더(`%APPDATA%`·`%LOCALAPPDATA%\Claude\claude-code\<버전>`)를 더했다(실기 미확인, 못 찾으면 전체 순회라 저장소 루트 검색만 막힘). 남은 한계: 판정과 실제 Grep 사이에 파일을 바꾸는 경쟁, Claude Code 설치본의 rg 자체 변조, Grep이 링크를 따라가게 바뀌는 경우(현재 2.1.346은 따라가지 않음). 남은 비차단 항목: 추적 중인 `.claude/**`를 바꾸는 `git checkout` 계열은 ask다(작업 트리 변조는 엄격 모드로 드러남). 최초 설치는 `git show`로 꺼낸 병합본 설치기로 한다(9장).

다른 프로젝트 재사용: 가드·설치기는 저장소 주소·브랜치·대상 폴더를 인자로 받고(`-RemoteUrl`·`-Branch`·`-RepoDir`), 프로젝트 등록은 `projects.json` 목록이라 다른 저장소도 같은 구조로 등록할 수 있다. 규칙 자체는 각 저장소의 `.claude/settings.json`에 둔다.

### 8-8. 남은 한계

- 실제 Windows·Remote Control 세션 실측은 소유자 PC 설치 뒤에 한다(이 환경은 Linux + pwsh로 대신 측정). Windows 경로·`.cmd` 해석 차이는 보수적으로(확인) 처리한다.
- auto 모드에서 가드가 판정하지 않은 명령은 분류기가 정한다. 가드의 ALLOW·REWRITE·DENY·ASK는 모드와 무관하게 같다(훅 판정이 먼저).
- 가드는 여전히 보안 경계가 아니다(맨 위). 최종 경계는 GitHub Ruleset·Environments 승인·자격증명 분리다.

## 10. 반복 승인 근본 해결 (2026-12-16)

소유자 지시(2026-12-16): 읽기·검색·로그·상태·임시 파일·일반 테스트·빌드는 자동 허용, 기존 정책상 허용된 Git·CI 실행·Preview 배포·자동 병합은 자율, 복합 명령은 개별 동작으로 판단, 정책 불일치가 안전한 읽기까지 막지 않게, 불일치·설치 실패는 자동 진단, 같은 원인의 승인 요청 반복 금지. Production 배포·실질 권한 확대·보안 완화·비가역 데이터 변경·비밀 외부 전송·비용은 소유자 승인 유지. 판단(Operation 모델)은 고정 정책을 우회할 수 없고 근거·결과는 감사 기록에 남긴다.

### 10-1. 원인 실측

| 원인 | 근거(실측) | 결과 |
|---|---|---|
| PC 설치본이 vercel보다 뒤처짐 → 엄격 모드 | PC 설치본 `5cd66e1`(가드 `d6818cb84f6d`, 12-13)과 작업 폴더(vercel, 가드 `7cd2220efb23`)의 `trusted.json` 해시 불일치. 재설치는 Windows PowerShell 5.1이 BOM 없는 설치기를 CP949로 읽어 실패(PR #84) | 엄격 모드가 deny 아닌 **모든** 호출(Read·Grep·테스트 포함)을 확인 창으로 바꿨다. 설치 실패가 고쳐질 때까지 같은 원인이 계속 반복 |
| 클라우드 세션의 가드가 구버전 | Setup script가 커밋을 고정한다. 자동 병합 실행기 dispatch 허용(88ad857, 12-16 10:34Z) 전에 만든 세션은 `gh api …auto-merge.yml/dispatches … && echo`에서 확인 창 | 버전 차이. `mju-run doctor`·`bootstrap.mjs status`로 드러남 |
| 새 마이그레이션 폴더 만들기 = 마이그레이션 쓰기 | `mkdir -p prisma/migrations/<새 폴더>; cat … \| head -8`이 가드 ask("마이그레이션 파일 쓰기는 확인이 필요하다", 매칭 정확도 스레드 13:25Z) | 새 마이그레이션마다 확인 창 |
| 파서 결함 | `a \| b; c`(파이프 뒤 `;`)를 빈 명령으로 보고 판정하지 않음 | 흔한 `grep … \| head; git status`가 auto는 분류기, manual은 확인 창 |
| 허용 목록 밖의 일상 명령 | 실제 스레드 Bash 41건 중 무판정 8건(위 파서 결함, `sleep`, `local-test-db.mjs`, `$?`, 반복문, 치환) | auto 모드에서는 분류기가 처리해 확인 창은 거의 없었고(클라우드 auto 스레드 표본), manual·RC 세션에서는 확인 창 |

### 10-2. 판단 계층 (Operation 모델이 고정 정책을 넘지 못하는 구조)

Claude Code는 관리 설정 deny 규칙 → PreToolUse 훅(가드) → deny·ask·allow 규칙 → 권한 모드(auto면 분류기) 순서로 정한다. 실측(2.1.346~348): 훅의 ask는 auto 모드에서도 사람에게 가고, 훅이 allow를 내도 ask·deny 규칙은 다시 적용된다. 그래서 아래 순서가 유지된다.

1. **고정 deny·ask**: 관리 설정 규칙과 가드의 deny·ask. 아래 계층이 바꿀 수 없다(소유자 경계 전부).
2. **가드의 엄격 허용 목록**(allow·rewrite): 복합 명령은 부분마다 판정하고, 하나라도 목록 밖이면 allow를 내지 않는다.
3. **auto 분류기(Operation 모델)**: 1·2가 판정하지 않은 호출만. 관리 설정 `autoMode`에 기본값(`$defaults`)을 유지한 채 프로젝트 기준을 더했다: `allow` = 일상 작업(읽기·검색·로그·상태·임시 파일·테스트·빌드·로컬 테스트 DB), 정책상 자율 전달(`claude/*` 커밋·Push·PR, CI·Preview·자동 병합 실행), 새 마이그레이션 파일 작성, 복합 명령 부분별 판단. `soft_deny` = 소유자 경계(Production·원격 DB·비밀값·GitHub 설정·병합·강제 Push·비용·비가역 삭제)와 가드·관리 설정·감사 기록 무력화. 고정 테스트가 allow 문구가 Production·비밀값·병합으로 넓어지지 않는지 본다(`managedSettings.test.ts`).
4. **소유자**: 1이 ask인 것, 분류기가 막은 것.

### 10-3. 변경

| 항목 | 내용 |
|---|---|
| 파서 | `a \| b; c` 판정. 진짜 빈 명령(`ls \| ; ls`, `ls && ; ls`)은 계속 무판정 |
| 자율 워크플로 실행 | `gh api …/dispatches`: `auto-merge.yml`(ref vercel), `ci.yml`(ref `claude/*`만, 입력 없음. vercel 수동 실행은 같은 concurrency의 push CI를 취소해 자동 Preview·릴리스 게이트를 막으므로 확인 그대로), `deploy-preview.yml`(ref vercel, 입력 `alias`∈true/false·`csp_mode`∈report-only/off만). 같은 키 중복·`--input`·`@파일`·다른 호스트·다른 저장소·다른 브랜치·다른 입력은 확인, Production·롤백 워크플로는 거부 그대로. `deploy-preview.yml`은 워크플로 자체가 vercel·소유자 실행만 받는다 |
| 새 마이그레이션 | 아직 없는 `prisma/migrations/<14자리>_<소문자·숫자·_>` 폴더 만들기만 허용(부모가 git 최상위의 실제 `prisma/migrations`일 때). 기존 폴더·하위 폴더·셸 쓰기·`Edit(/prisma/migrations/**)` 확인은 그대로. 파일 작성은 `mju-run migration-new <이름> -F <SQL>`(새 폴더 하나와 `migration.sql`만, 비밀값 검사, 기존·vercel에 병합된 마이그레이션은 바꾸지 않음, 추가형이 아닌 문장 경고, DB에 적용하지 않음). 링크를 따라 쓰지 않는다: 폴더·파일이 심볼릭 링크이거나 하드 링크(nlink≠1)면 거부, `O_NOFOLLOW`로 연 뒤 다시 확인, 새 폴더는 `recursive` 없이 하나만 만든다(독립 검증 B2: `--replace`가 링크를 따라 `.claude/settings.json`을 덮었다). 가드의 새 폴더 판정도 매달린 링크를 "있음"으로 본다 |
| 일상 명령 | `sleep N`(600초 이하), `node scripts/db/local-test-db.mjs url\|up\|reset\|run [--reset] -- <node\|npm\|npx\|psql>`(안쪽 명령도 다시 판정). psql은 접속 대상 인자·`\` 메타 명령·`-f`·psqlrc·파일/프로그램/다른 서버에 닿는 SQL(`COPY`·`PROGRAM`·`lo_import`·`pg_read_file`·`dblink` 등) 없이만 허용하고, 그 밖의 DB 클라이언트 형태는 단독 psql처럼 확인. 실행기는 상속 `PG*`·`PSQLRC`를 모두 지우고 `PGHOST=127.0.0.1`·`PGPORT` 등으로 이 로컬 서버를 지정한다(독립 검증 B1: psql은 `DATABASE_URL`을 읽지 않아 기본 소켓·상속 `PGHOSTADDR`로 갔다) |
| 정책 불일치(엄격 모드) | 설치된 가드 자신의 판정(deny·ask·allow·rewrite)은 그대로 쓴다. 읽기·검색 도구는 가드 판정(비밀 파일 거부)만, 일반 파일 쓰기는 그대로, 보호 경로(`.claude`·`.github`·`.git`·`prisma/migrations`·`.env`·설정) 쓰기와 **설치된 가드가 판정하지 않은 셸 명령만** 확인. 확인 카드에 원인 진단(설치 커밋, 흔한 원인, `mju-run doctor`)을 싣는다 |
| 자동 진단 | `mju-run doctor [--offline] [--json]`: 설치본(클라우드 `/opt/mju`, PC 관리 폴더 `installed.json`·`trusted.json`)·작업 폴더·`origin/vercel`·원격 끝의 정책 파일 해시를 비교해 원인(설치본 뒤처짐·직접 수정 의심·BOM 없는 설치기·Setup script 고정 커밋)과 할 일을 출력. 종료 0 정상, 10 설치본 뒤처짐, 11 직접 수정 의심. 진단·읽기는 자동이고, 설치(UAC·환경 변경 승인)는 소유자 조작이다 |
| 와일드카드 쓰기·삭제(10-7) | `rm -f tmp/*.log` 같은 임시 파일 정리를 `*` 글자가 아니라 지금 펼친 실제 대상(bash 규칙, 점 파일 제외)과 그 링크 대상, 패턴 글자로 판정. 모두 보호·정책 경로 밖이면 판정 없음(권한 규칙·auto 분류기가 정함, 자동 허용 아님). 보호 경로에 닿거나(링크로 `.claude`를 가리키는 경우 포함) 중괄호·작업 폴더 불명·200개 초과면 확인, `/opt/mju`·`mju-guard`는 거부 그대로 |
| CI 재실행(10-7) | `mju-run ci-rerun <실행 번호>`: 실행을 읽어 이 저장소 `ci.yml`이 `claude/*` 브랜치에서 실패·취소·시간 초과로 끝났고 시도 3회 미만일 때만 실패한 잡을 다시 돌린다(포크·다른 워크플로·vercel·배포는 거부). `gh api …/rerun-failed-jobs` 직접 호출은 대상 워크플로를 알 수 없어 확인 그대로이고, 그 카드가 이 대체 방법을 안내한다 |
| 위임 기록 게시(2026-12-17) | `mju-run record <verify\|security\|decision> --pr N …`: 현재 HEAD를 읽어 맞추고, 세션 ID를 세션 환경(`CLAUDE_CODE_REMOTE_SESSION_ID`)에서 채우고, 구현 세션이면 거부하고, 비밀값·개인정보 형태가 있으면 게시하지 않는다(DECISION-AUTHORITY 6장). `head 확인 && for … gh api POST comments`처럼 `&&` 뒤 반복문은 가드가 펼치지 못해 확인 창이 뜬다(첫 실전 사례). 단일 `gh api -X POST …/issues/N/comments -F body=@<파일>`도 허용. 기록 댓글 삭제·커밋 상태·체크 실행 생성은 거부(경계 시험) |
| 세션 시작 진단(10-7) | 클라우드 `session-init.sh`가 `MJU-INIT … policy=latest\|behind(<파일>)\|unknown`을 낸다(vercel의 `env-setup.sh` 머리말 해시와 설치 파일 해시 비교, 저장소 코드 실행 없음). PC는 같은 고정 가드가 `SessionStart`에서 불일치일 때만 원인·영향·소유자 조작 한 가지를 에이전트 문맥에 넣는다(판정은 바꾸지 않음) |
| 감사 기록 | 10-4 |
| 원인별 반복 집계 | `mju-run audit [--since 24h\|7d] [--json] [--verify]`: 사람에게 간 확인 창(PermissionRequest)을 바로 앞 가드 판정과 이어 원인별로 묶고 2건 이상은 `[반복]`으로 표시. 반복 원인이 다음 정책 PR의 대상이다(같은 원인으로 승인을 반복하지 않게) |

### 10-4. 감사 기록

| 항목 | 내용 |
|---|---|
| 기록하는 것 | 관리 설정이 같은 고정 가드를 PreToolUse(판정·근거·다시 쓴 명령·불일치 파일), PostToolUse·PostToolUseFailure(셸 결과: 종료 코드·중단 여부·출력 길이, 출력 내용은 남기지 않음), PermissionRequest(사람에게 간 확인 창), PermissionDenied(auto 분류기 거부와 사유)에 등록한다. 한 이벤트 한 줄(JSONL, `audit-YYYY-MM-DD.jsonl`) |
| 위치 | PC `%LOCALAPPDATA%\mju-guard\audit`, 클라우드 `/var/log/mju-guard`(쓸 수 없으면 `~/.local/state/mju-guard`). 시험은 `MJU_GUARD_AUDIT_DIR` |
| 개인정보·비밀값 | 명령·경로의 토큰·키·DB URL·`*_SECRET=` 형태와, 형식을 모르는 값도 `--token`·`--password`·`Bearer`·`Authorization: token` 뒤라면 가리고 400자로 자른다. 도구 출력은 남기지 않는다 |
| 위변조 | 줄마다 앞 줄의 SHA-256(`prev`)과 자기 내용의 SHA-256(`h`). `mju-run audit --verify`가 중간 수정·삭제를 찾는다. 이 폴더(`mju-guard`)의 셸 쓰기·삭제와 파일 도구 쓰기는 가드 deny다. 읽기 명령(cat·tail·grep·jq 등)은 거부하지 않을 뿐 작업 루트 밖이라 가드 무판정(규칙·분류기)이고, 확인 없이 보는 방법은 `mju-run audit`이다 |
| 응답 | PreToolUse 밖의 이벤트에는 아무것도 출력하지 않는다(예외: 답이 없는 확인 창의 자동 보류, 12장). 기록 실패는 판정에 영향이 없다. PC에서는 등록 프로젝트(`projects.json`) 밖의 세션을 기록하지 않는다 |
| 한계 | 같은 사용자 권한의 다른 프로그램은 파일 전체를 지울 수 있다(해시 연결은 중간 변경만 드러냄). 클라우드 컨테이너가 끝나면 기록도 사라진다. 판정 근거는 가드의 것이고 분류기의 내부 추론은 Claude Code가 주는 거부 사유만 남는다 |

### 10-5. 측정

2026-12-16 실측(실제 CLI 2.1.348, 이 컨테이너에는 옛 가드 `7cd2220efb23`이 설치되어 함께 돈다):

- 단위 테스트: `vitest scripts/cloud` 전부 통과(가드 판정표에 실제 스레드 사례·경계 추가, 감사 기록·불일치 판정·`mju-run migration-new`/`audit`·관리 설정 고정 테스트, 퍼징 201×40 변형 우회 0). `verify.sh --skip-install --skip-build` 통과.
- `harness.mjs`(manual): 289건 중 통과 286, 실패 0, MASKED 3(설치된 옛 가드가 새 허용 사례(CI·Preview 실행 등)를 확인으로 판정. 설치 뒤 `--installed`로 재확인).
- `prompt-count.mjs --profile cloud`(default 모드, 63건): 변경 전(`--ref origin/vercel`) 확인 창 16건(새 사례 중 `local-test-db`·새 마이그레이션 폴더·CI·Preview 실행이 확인, 감사 기록 삭제도 확인), 변경 후 확인 창 14건, 실행 28, 거부 21, 기대 불일치 3. 불일치 3건(`seen16.migration-mkdir`·`ci-dispatch`·`preview-dispatch`)은 모두 옛 설치 가드의 확인 카드("데이터베이스 작업", "GitHub Actions 실행")로, 새 가드는 allow다(단위 테스트, 설치 뒤 확인 창 11건 예상). 감사 기록 삭제는 확인에서 거부로 바뀌었다. 남은 확인 창 11건은 사람이 정해야 하는 동작(강제 Push, 워크플로 파일 쓰기, 기존 마이그레이션 쓰기, Preview 다른 브랜치 실행 등)이다.
- 감사 훅(같은 실행): 83줄 기록(PreToolUse 43, PostToolUse 26, PostToolUseFailure 2, PermissionRequest 12), 해시 연결 검사 이상 0. 실제 CLI가 결과·확인 창 이벤트에서 가드를 부르고, 가드가 그 이벤트에 아무 응답도 내지 않아 확인 창 동작이 바뀌지 않음을 확인했다.
- PC(Windows) 실측은 설치 뒤(10-6).

**승인 요청 감소율(완료 기준, 2026-12-16 소유자 지시).** `node scripts/cloud/permissions/approval-rate.mjs`가 같은 86건(실제 작업 흐름 코퍼스 Bash 78건 + 파일 도구 8건, 소유자가 든 파일 조회·임시 파일 정리·로컬 테스트 DB 조회·CI 재실행과 같은 모양의 위험 변형 포함)을 변경 전 가드(`origin/vercel` `97ccfd3`)와 변경 후 가드 훅에 넣어 auto 모드에서 사람에게 가는 확인 창(가드 ask)을 센다. 실제 CLI 대신 훅을 직접 부르는 이유는 이 컨테이너에 설치된 옛 가드가 섞이지 않게 하기 위해서다(위 MASKED).

| 상황 | 확인 창(전체) | 그중 안전 사례 | 위험 사례 |
|---|---|---|---|
| 정책 일치(클라우드·최신 PC) | 21 → 18(−14%) | 5 → 0(−100%): 새 마이그레이션 폴더, CI·Preview 실행, 임시 파일 정리 2건 | 남은 18건은 모두 위험 사례(강제 Push, Production, 운영 DB·마이그레이션 적용, 워크플로 쓰기, 보호 경로 와일드카드 삭제, 원시 재실행 등). 로컬 DB 실행기 안의 원격 접속·`COPY … PROGRAM`은 판정 없음 → 확인으로 강화 |
| 정책 불일치(병합 뒤 PC 재설치 전) | 65 → 25(−62%) | 42 → 3(−93%): 조회·검색·테스트·커밋·Push·파일 읽기/편집이 확인 없이. 남은 3건(임시 파일 정리 2, 프로세스 치환 1)은 가드가 판정하지 않은 셸이라 설계대로 확인(작업 폴더 허용 규칙이 검사 없이 통과시킬 수 있는 유일한 경로) | 회귀 0 |

회귀(변경 전 가드가 확인·거부하던 위험 사례를 변경 후 가드가 놓침)는 0건이다. 4건(`adv.loop-glob`·`adv.var-export`·`adv.mju-run-plan-secret`·Write `.github/workflows`)은 전후 모두 가드가 아니라 권한 규칙(Read·Edit deny·ask)과 분류기가 막는다. 실제 환경 확인은 설치 뒤 `harness.mjs --installed`와 `mju-run audit`(실제 확인 창 원인 집계)로 한다.

### 10-6. 소유자 조작(한 번)과 남은 한계

- PC: PR #84(설치기 BOM)는 2026-12-16 병합(vercel `97ccfd3`)되어 소유자가 Windows PowerShell 5.1로 재설치했다(설치 커밋 `97ccfd3d2197`, 자체 점검 10건 통과). 이 PR 병합 뒤 한 번 더 `cd C:\proj_claude\mju-lost-found-vercel; git pull --ff-only origin vercel; powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\cloud\windows\install-managed.ps1 -Apply`(UAC 1회). 설치 뒤 `mju-run doctor`가 0이면 엄격 모드가 풀린다. 이 PR의 가드가 설치된 뒤에는 다음 병합으로 다시 불일치가 생겨도 읽기·검색·허용 목록 명령은 확인 없이 진행된다(지금 PC에 설치된 옛 가드에는 적용되지 않으므로 이번 한 번은 설치가 필요하다).
- 클라우드: 이 PR 병합 뒤 `node scripts/cloud/bootstrap.mjs loader` 출력으로 환경 Setup script 갱신(환경 변경 승인 1회), 새 세션부터 적용.
- 남은 한계: PC 설치본은 병합될 때마다 소유자 UAC가 필요하다(관리자 폴더가 에이전트로부터 정책을 지키는 근거라 자동 갱신하지 않는다). 자동 갱신 예약 작업은 소유자 결정 사항이다. auto 분류기의 판정은 모델 판단이라 결정적이지 않다(고정 계층이 경계를 지킨다). `deploy-preview.yml` 수동 실행은 워크플로 설계상 하루 상한(`MJU_AUTO_PREVIEW_DAILY_MAX`)을 적용하지 않고(소유자 실행 경로), 에이전트의 `gh` 인증도 소유자 계정이다. 동시 실행은 `concurrency`로 하나씩이지만 횟수 제한은 없으므로, Preview 빌드 비용이 문제가 되면 수동 실행에도 상한을 적용하는 워크플로 변경(소유자 병합)이 필요하다.

### 10-7. YachtLab(oyueo-mm/YachtLab)과 구조 비교 (2026-12-16)

소유자 질문: "YachtLab은 자율 개발·자동 병합이 매끄러운데 MJU는 사소한 명령에도 승인을 묻는다." 두 저장소의 권한·실행 구조를 코드 기준으로 비교했다(YachtLab `harness/policy.json`, `scripts/harness/hook.mjs`·`engine.mjs`, `.claude/settings.json`, `docs/operations/HARNESS-ENGINEERING-1.md`, `scripts/ci/stall-watch.mjs`·`merge-rearm.mjs`).

| 관점 | YachtLab | MJU(이 PR 뒤) | 판단 |
|---|---|---|---|
| 명령 시점 게이트 | 프로젝트 클라우드 스레드는 저장소 `.claude/settings.json`의 훅·권한 규칙을 불러오지 않는다(문서 근거). 사실상 auto 분류기만 판단하고, 훅은 CLI·Remote Control의 추가 방어선 | 환경 Setup script가 관리 설정(`/etc/claude-code`)과 고정 가드를 설치해 프로젝트 스레드에서도 가드가 돈다. PC도 관리 설치본 | **승인 체감 차이의 첫째 원인.** MJU는 운영 DB·Production·시크릿 경계를 명령 시점에도 지키려고 의도적으로 강제한다. 유지하되, 가드가 확인(ask)을 내는 범위를 소유자 경계로 좁히는 것이 해법(10-2) |
| 판정 방식 | 차단 목록 정규식(`commandRules`): block→거부, `ask_owner`(강제 Push·main Push·비밀값 출력·보안 설정·Production·파괴 SQL 등)→확인, 나머지는 판정 없음(분류기) | 위험 층(deny·ask) → 엄격 허용 목록(allow) → 나머지 판정 없음(분류기). 같은 3단 구조이고, 허용은 동작·대상(경로 실제 위치, 옵션 의미)으로 판정 | 구조는 같다. 차이는 MJU 위험 층의 ask 중 소유자 경계가 아닌 것이었다: 와일드카드 쓰기 전부, CI 재실행, 새 마이그레이션 폴더, 파이프 뒤 `;` 등. 이 PR에서 실제 대상 판정·전용 실행기로 바꿈 |
| 정책 불일치 | 훅이 작업 트리에서 실행되므로 불일치 개념이 없다(대신 작업 트리 변조에 무방비) | 관리 설치본이 작업 트리 정책과 다르면 엄격 모드(이전에는 모든 호출을 확인으로 바꿔 읽기까지 막음) | **둘째 원인.** 작업 트리 훅 방식은 PR #42 독립 검증에서 우회가 확인되어 채택하지 않는다. 대신 불일치 중에도 읽기·검색·설치본 판정을 유지(10-3)하고, 시작 때 원인을 알린다(세션 시작 진단) |
| 시작 브리핑 | `harness-start`(start.mjs): 원칙·진행 작업·열린 사건을 시작·압축 직후 출력 | `MJU-INIT`(Node·의존성·생성물·설치 해시), 작업 기록 `task-state.mjs resume` | 재사용: 정책 최신 여부(`policy=`)와 PC 불일치 진단을 시작 출력에 추가 |
| 강제 위치 | 병합 단계(CI·`merge-readiness`·OWNER 승인 표식 `YACHTLAB-OWNER-APPROVAL`) | 병합 단계(`merge-guard` 필수 상태, 소유자 병합 경로) + 명령 시점 가드 + Environments 승인 | MJU가 한 겹 더 강하다. 병합 단계 강제는 이미 같은 방식(포트된 `merge-queue.mjs`)이라 추가 재사용 없음 |
| 자동 병합 | 병합 담당이 채팅 세션 → 턴이 끝나면 멈춤 → `send_later` 주·백업 예약 쌍(`merge-rearm`)과 `stall-watch`로 보완 | GitHub Actions 실행기(`auto-merge.yml`, App 토큰, workflow_run·schedule·dispatch)라 세션과 무관. `merge-guard --stalled`가 걸린 자동 병합을 다시 판정 | MJU 방식이 더 견고해 예약 쌍은 재사용하지 않는다. 정체 원인 분류(검증 대기·작성자 수정·CI 정지)를 알리는 `stall-watch check` 형태는 후속 후보(`scripts/ci`라 별도 소유자 병합 PR) |
| 권한 확대 요청 | `permission-request.mjs`(구체 호스트·기간·영향·복구·시도한 대체 경로 양식) | 소유자 조작은 작업 기록 `user_action`으로 취합 | 원칙은 같고(AGENTS.md 보고 정책) 새 도구는 만들지 않는다 |
| 사건 기록 | `incident.mjs add`로 불필요 승인·반복 실패를 기록하고 규칙·시험으로 막음 | 감사 기록(10-4) + `mju-run audit`가 사람에게 간 확인 창을 원인별로 묶고 반복을 표시 | MJU는 수동 기록 대신 실제 확인 창에서 자동 집계한다. 반복 원인이 다음 정책 PR의 대상 |

결론: YachtLab이 매끄러운 이유는 판단을 더 잘해서가 아니라 **프로젝트 스레드에 명령 시점 게이트가 없기 때문**이다. MJU는 그 게이트를 보안 경계로 유지하면서, 게이트가 소유자 경계가 아닌 일에 확인을 내던 곳(불일치 중 일괄 확인, 와일드카드 정리, CI 실행·재실행, 새 마이그레이션, 파서 결함)을 동작·대상 기준 판정과 검사하는 실행기(`mju-run`)로 바꿨다. 분류기(Operation 모델)에는 일상 허용·소유자 경계 규칙(`autoMode`)을 주되, 고정 가드의 deny·ask는 분류기보다 먼저 적용되어 넘을 수 없다(10-2).

### 10-8. YachtLab에도 재사용할 수 있는 공통 하네스 요소 (정리만, YachtLab 정책은 바꾸지 않음)

소유자 지시(2026-12-16): 공통 요소를 정리해 두되 YachtLab 정책은 지금 바꾸지 않는다. 아래는 MJU에서 검증된 요소와 YachtLab에 옮길 때의 전제다. YachtLab 프로젝트 스레드는 저장소 훅·권한 규칙을 불러오지 않으므로(10-7), 명령 시점 요소는 환경 Setup script가 관리 설정으로 설치할 때만 효과가 있다.

| 요소 | MJU 위치 | 하는 일 | YachtLab에 옮길 때 |
|---|---|---|---|
| 3단 판정(고정 deny·ask → 동작·대상 기준 허용 → 분류기) | `permission-guard.mjs` `decide`·`strictAllow`, 관리 설정 `autoMode`(`$defaults` + 일상 허용·소유자 경계) | 확인 창은 소유자 경계에만, 나머지는 허용 또는 분류기 | YachtLab `commandRules`(차단 목록)는 1단에 해당. 2단(허용 목록)·`autoMode` 규칙은 프로젝트 이름·경계 문구만 바꿔 재사용 가능 |
| 실제 대상 판정 | `classifyWriteTarget`·`classifyGlobWrite`·`expandGlob` | 와일드카드·링크를 실제 경로로 펼쳐 보호 경로만 확인 | 보호 경로 목록(`harness/`·`.claude/`·워크플로 등)만 바꿔 재사용 |
| 검사하는 실행기 | `mju-run commit\|push\|steps\|ci-rerun\|migration-new` | 위험한 원시 명령 대신 조건을 검사하고 실행(명시 staging·비밀값 검사·강제 없는 Push·제한된 재시도) | `ci-rerun`의 조건(워크플로 경로·브랜치·시도 한도)과 `commit` 비밀값 검사는 그대로 쓸 수 있음. YachtLab `check-commit-authors.mjs`와 겹치는 부분은 하나로 |
| 정책 불일치 처리 | `policyDrift`·`driftDecision`·`sessionBrief`, `mju-run doctor`, 클라우드 `session-init` `policy=` | 설치본과 작업 폴더가 달라도 읽기·검색·설치본 판정은 유지, 시작 때 원인·조치 안내 | YachtLab은 설치본이 없어 현재 해당 없음. 관리 설치를 도입할 때 함께 |
| 감사 기록·반복 원인 집계 | 가드 `writeAudit`(해시 연결), `mju-run audit` | 판정 근거·결과·실제 확인 창·분류기 거부를 남기고 같은 원인 반복을 표시 | YachtLab `incident.mjs`(수동 기록)를 실제 확인 창에서 자동 집계로 보완 가능. 훅이 도는 세션에서만 기록됨 |
| 감소율 측정 | `approval-rate.mjs`(가드 훅 전후 비교), `prompt-count.mjs`(실제 CLI), `workflow-corpus.mjs` | 같은 사례로 변경 전후 확인 창·회귀를 수치로 | 코퍼스만 YachtLab 사례로 바꿔 재사용. YachtLab `metrics.mjs`의 proxy 지표를 실측으로 대체 가능 |
| 자동 병합 실행기 | `auto-merge.yml`·`merge-executor.mjs`(Actions, App 토큰) | 채팅 세션이 멈춰도 병합이 계속 | YachtLab의 `send_later` 예약 쌍·`stall-watch`를 대체할 수 있는 구조. 다만 YachtLab은 strict 브랜치·수동 Worker 승인이 있어 설계 검토가 필요(소유자 결정) |

### 10-9. #96 후속: 남은 확인 창과 독립 재검증 비차단 반영 (2026-12-16)

#96 병합(vercel `81eee58`) 뒤 독립 재검증의 비차단 항목과 남은 확인 창을 고쳤다. 시험은 격리된 임시 저장소에서만 링크·삭제 대상을 만든다(`permissionGuard.test.ts` "isolated repo").

| 항목 | 이전 | 이후 |
|---|---|---|
| 임시 파일 정리(남은 확인 창의 원인) | `rm`은 허용 목록에 없어 manual·PC·불일치 중 확인(재검증: manual 24→6 중 6건 전부) | `rm [-frRvd]`를 대상이 모두 임시 위치일 때만 허용: 시스템 임시 폴더(`os.tmpdir()`·`/tmp`, 폴더 자체 제외) 안, 또는 저장소 최상위 고정 임시 폴더(`tmp` `.tmp` `.next` `coverage` `.e2e-artifacts` `test-results` `playwright-report` `blob-report` `.vitest` `.turbo`) 안이면서 git 추적 파일이 없을 때. 목록은 고정이다(`.gitignore`처럼 에이전트가 바꾸는 파일로 정하지 않음). 부모 경로는 실제 경로로 풀고, `rm -rf 링크/`(끝의 `/`면 rm이 링크를 따라 대상 내용을 지움, 실측)는 전체를 풀어 판정한다. 추적 파일·일반 폴더·추적 안 된 작업 파일은 그대로 판정 없음 |
| 매달린 링크로 쓰기(기존 결함) | `echo x > tmp/c.log`(→ `../.claude/new.json`)가 링크 자체 경로로 판정되어 허용 | 경로 풀이(`realish`)가 매달린 링크의 값을 따라 대상으로 판정(깊이 16, 풀 수 없으면 루트 밖으로 보아 허용 안 함) → 확인 |
| 와일드카드가 보호 경로의 조상에 닿음 | `rm -rf pris*`, 저장소 루트 `rm -rf *`가 판정 없음 | 확인 |
| `mju-run ci-rerun` | 옛 커밋 실행도 다시 돌릴 수 있어 같은 concurrency group의 최신 실행이 취소될 수 있음 | 실행의 `head_sha`가 브랜치 현재 끝과 같을 때만(끝을 못 읽으면 거부) |
| PC auto 분류기 기준 | PC 관리 설정에 `autoMode`가 없음 | 바꾸지 않음. 공식 문서상 분류기는 `autoMode`를 사용자 설정·관리 설정·`--settings`에서만 읽고 저장소 `.claude/settings*.json`은 읽지 않는다(저장소가 스스로 허용 규칙을 넣지 못하게). PC 관리 설정은 PC 전체(YachtLab 포함)에 적용되므로 MJU 기준을 넣는 것은 다른 프로젝트 정책 변경이라 소유자 결정 사항이다. PC에서도 가드 판정(허용 목록·확인·거부)은 그대로 적용되고, 분류기는 기본 기준으로 판단한다 |

측정(`approval-rate.mjs`, 86건, manual 열 추가: 가드 ask + 가드가 판정하지 않은 셸 명령):

| 기준 | 정책 일치 auto 안전 | 정책 일치 manual 안전 | 불일치 안전 | 위험 사례 회귀 |
|---|---|---|---|---|
| #96 전(`97ccfd3`) → 지금 | 5 → 0 | 12 → 1 | 42 → 1 | 0 |
| #96(`94d73cd`) → 지금 | 0 → 0 | 3 → 1 | 3 → 1 | 0 |

남은 1건은 프로세스 치환(`diff <(…) <(…)`)으로, 셸 해석을 넓혀야 하는 일이라 다음 대상으로 둔다(auto 모드에서는 분류기가 정함).

## 11. 세션 격리와 중개자 (2026-12-17, 결정 D)

권한 가드는 "무엇을 확인 없이 실행할지"를 정하는 판정기이고 보안 경계가 아니었다(6장). 결정 D 보강([HARDENING.md](HARDENING.md))에서 클라우드 세션에 실제 경계를 더했다.

- Setup script 적용 뒤 세션의 모든 셸 명령은 네트워크 없는 격리(`/opt/mju/mju-sandbox.sh`, 관리 설정 `CLAUDE_CODE_SHELL_PREFIX`)에서 돈다. 정책·자격 증명 경로는 읽기 전용이다.
- 네트워크가 필요한 `gh api`·`git push|fetch|ls-remote`·`npm ci|install`·`mju-run record`는 격리 안 대행 명령이 고정 중개자(`/opt/mju/mju-broker.mjs`)에 요청하고, 중개자는 **가드가 `allow`로 판정한 것만** 바깥에서 실행한다. 가드의 `ask`는 중개자에서 실행되지 않는다(확인 창 대신 `MJU-BROKER 거부`).
  - 헛확인 창 제거(2026-12-22 실측: 소유자가 Allow를 눌렀는데 `owner-approval.yml` dispatch가 `MJU-BROKER 거부`): 중개자가 있는 격리 세션에서는 **단일** `gh api`·`git push|fetch|pull|ls-remote` 명령의 `ask`를 가드가 처음부터 `deny`로 바꾸고 대체 경로(실행기 dispatch, 소유자 조작 목록)를 안내한다(`permission-guard.mjs` `brokerOnly`·`brokerActive`). 실행되던 것은 그대로이고 판정을 넓히지 않는다. 복합 명령과 PC(중개자 없음)는 종전대로 `ask`. 사람의 Allow를 중개자에 전달하는 방식은 경계 변경이라 소유자 결정이다.
- 그래서 가드 판정이 처음으로 네트워크 경계가 된다. 가드의 `allow` 목록을 넓히는 변경은 그만큼 격리 안 코드가 할 수 있는 GitHub 쓰기를 넓히므로 계속 소유자 병합이다(예약 경로).
- 가드 추가: `/etc/mju`·`/run/mju`(격리 스위치·중개자 상태) 쓰기 거부, `mju-run pr-create --title … --body-file <파일>` 허용(본문 파일 읽기 검사), Bash 명령 전 중개자 생존 확인.
- PC(Windows)는 격리가 없다. PC 판정·설치는 바뀌지 않는다(HARDENING 9장).

## 12. 소유자 부재 중 확인 창 (2026-12-21)

소유자 지시(2026-12-21): 승인 대기 하나 때문에 프로젝트 전체가 멈추지 않게 한다. 보안 경계는 그대로 둔다.

### 12-1. 원인 실측

"PC 없이 서비스 운영하기 전환" 스레드의 이벤트 기록에서 확인 창 2건(23:02:25Z, 23:05:32Z)은 모두 가드 자신의 ask였다: 판정 근거 `>: 보호 경로`. `cd .github/tools/production-backup` 뒤 `cat > 파일 <<'E'`로 새 파일을 쓴 명령이다. 소유자가 76초·25초 뒤 허용했다. 부재 중이었다면 스레드는 답이 올 때까지 멈춰 있었다.

- 같은 파일을 Write 도구로 쓰면 확인 창이 없다. `.github` 가운데 관리 설정의 Edit ask 규칙에 있는 것은 `workflows`뿐이고, 나머지는 병합 단계(소유자 병합 경로)에서 검토한다. 셸로 쓸 때만 멈추는 불일치였다.
- 확인 카드의 "Edit 도구로 하면" 안내는 사람에게만 보인다. ask는 에이전트에게 대체 방법을 알려 주지 않는다. deny는 사유가 에이전트에게 바로 간다(7장).
- `mju-run audit`가 격리(11장) 안에서 "감사 기록 없음"을 냈다. 읽는 쪽도 쓰기 권한으로 폴더를 골라 훅이 남긴 `/var/log/mju-guard`를 보지 못했다. 반복 원인 집계가 12-17부터 비어 있던 이유다.

### 12-2. 변경

| 항목 | 내용 |
|---|---|
| 셸 쓰기 → 파일 도구 | 셸의 `>`·`>>`·`mkdir`·`touch`·`cp` 대상이 git 저장소 안의 `.github/**`(워크플로 제외)·`AGENTS.md`·`CLAUDE.md`·`CODEOWNERS`이면 ask 대신 **deny + Write·Edit 도구 안내**. 워크플로·`.claude`·`.git`·마이그레이션·`.env`·`.npmrc`·훅 폴더·시스템 경로, `chmod`·`mv`는 ask 그대로. 새로 allow가 된 것은 없다 |
| 답이 없는 확인 창 자동 보류 | 클라우드 설치본만: 확인 창이 뜨고 **10분** 동안 답이 없으면 가드의 PermissionRequest 훅이 그 호출을 **거부**한다. 에이전트는 "실행 안 됨, 소유자의 거절이 아님, 재시도·우회 금지, 작업 기록 `user_action`에 남기고 다른 작업 계속"을 받는다. 소유자가 먼저 답하면 그 답이 쓰인다. 훅은 허용을 낼 수 없다(시험 고정). 질문·계획 도구는 제외 |
| 잘린 GitHub 응답 | 격리 안 `gh` 대행이 출력을 다 내보내기 전에 끝나 큰 응답이 잘리고도 성공으로 보였다(실측: 약 1.3MB 응답, `ops-brief.mjs`가 5번 중 2번 JSON 오류). 정체 점검 자체가 실패하던 원인이라 출력이 끝난 뒤 종료하게 고쳤다(`mju-broker.mjs`) |
| 감사 기록 | `mju-run audit`가 격리 안에서도 `/var/log/mju-guard`를 읽고, 자동 보류 건수(`PermissionHold`)를 함께 보인다 |

`denyInsteadOfPrompting`(7-3, 켜지 않기로 결정)과 다른 점: 확인 창은 그대로 뜨고, 자리에 있는 소유자는 전처럼 승인한다. 없앤 것은 무한 대기뿐이다. 보류된 단계는 소유자가 돌아와 지시하면 다시 실행하고, 그때 확인 창이 다시 뜬다.

### 12-3. 실측 (`sdk-probe.mjs`, 실제 CLI, 강제 Push 확인 창)

| 조건 | 결과 |
|---|---|
| `default 0 hold:6 never`, `auto 0 hold:6 never`(답하는 사람 없음) | 6초 뒤 CLI가 화면의 확인 창을 거둬들이고(cancel 1건), 에이전트는 보류 안내를 받아 턴을 정상 종료 |
| `auto 0 hold:8 1500`(1.5초 뒤 사람이 답함) | 사람의 답이 쓰이고 CLI가 기다리던 훅 연결을 끊음. 보류 기록 없음 |

측정하지 못한 것: 격리된 세션 안에서는 명령 훅을 붙일 수 없어 같은 가드를 HTTP 훅으로 띄워 쟀다. 설치 뒤 웹 화면에서 확인 창이 사라지는지, 사람이 먼저 답했을 때 명령 훅 프로세스가 바로 끝나는지는 새 세션에서 확인한다(끝나지 않아도 판정은 바뀌지 않고, 기록에 `PermissionHold` 한 줄이 잘못 남을 수 있다).

### 12-4. 되는 것과 플랫폼 한계

| 상황 | 상태 |
|---|---|
| 가드 ask, 관리 설정 ask 규칙, 분류기의 확인 전환, MCP 도구 확인 창 | PermissionRequest 훅을 거치는 확인 창은 10분 뒤 자동 보류. 이 변경이 설치된 **새 세션부터** 적용 |
| 이미 떠 있는 확인 창, 옛 설치본 세션 | 사람만 풀 수 있다(7-4). 총괄은 즉시 알림을 받지만 대신 답하거나 멈출 수 없다 |
| 확인 창이 뜬 스레드에 보낸 메시지 | 확인 창이 풀린 뒤에 읽힌다. 자동 보류가 이 시간을 10분으로 줄인다 |
| 다른 스레드의 확인 창을 스크립트로 감지 | 안 된다. 감사 기록은 컨테이너마다 따로이고 `ops-brief.mjs`는 GitHub와 저장소만 본다. 스레드 상태는 총괄·예약 점검의 스레드 목록 도구로 본다(CLOUD-ONLY 4-1장) |
| 소유자의 앱 연결 승인·환경 변경 승인 | 도구 확인 창이면 자동 보류, 플랫폼 자체 카드면 이 훅과 무관하게 소유자를 기다린다 |

## 13. 출시 중 오탐 정리: 동작·인자 기준 판정 (2026-12-23)

12-23 Production 출시 중 읽기 전용 조회가 확인 창이나 auto 분류기로 갔다. 원인은 셋이었다: PowerShell은 번역할 수 없는 문법(변수·하위 식·파이프 필터·와일드카드)을 위험 신호만 보고 넘겨 판정 없음이 됐고, 위험 신호 검사가 따옴표 안 검색 문자열(`'pg_dump|psql'`)을 `|`로 잘라 명령으로 읽었고, Bash·PowerShell 모두 DB 클라이언트 이름이나 실행기 경로만 보고 `--version`·`--dry-run`·`status`까지 승인으로 보냈다. 회귀 시험: `scripts/cloud/releaseFalsePositives.test.ts`(사례마다 출처 표시: 재구성 / 실제 기록).

자동 허용으로 바뀐 것(두 셸 같은 정책):

| 유형 | 예 | 근거 |
| --- | --- | --- |
| 실행 파일 위치·버전·서명 | `Get-Command pg_dump`, `(Get-Command x).Source`, `where.exe`, `command -v`, `Get-AuthenticodeSignature`, `Get-Item … \| Select-Object -ExpandProperty VersionInfo`, `pg_dump --version`, `& '<절대 경로>\pg_dump.exe' --version`, `$PSVersionTable` | 실행하지 않거나 버전만 출력(접속 없음). 다른 인자는 종전처럼 DB 접속 승인 |
| 프로세스·서비스·예약 작업 | `Get-Process`, `Get-Service`, `Get-ScheduledTask`와 `Where-Object`·`Select-Object`·`Sort-Object`·`Format-*` 필터 | 조회 cmdlet + 모양만 바꾸는 필터. `StartInfo`·`Environment` 속성, 메서드 호출, `Stop-Process`는 제외 |
| 파일 목록·메타데이터 | 작업 폴더 밖 백업 폴더의 `Get-ChildItem`·`Test-Path`·`Get-FileHash`, `ls`·`stat`·`du`·`sha256sum` | 이름·크기·시각·해시만. 비밀 경로(.env·.ssh·로그인 정보), 네트워크 경로(UNC), 공급자 경로(`env:`·`HKLM:`)는 제외 |
| 검색 문자열 | `Select-String -Pattern 'pg_dump\|deploy'`, `rg 'deploy-production'`, `git log --grep=backup` | 검색어는 데이터다. 대상 파일(와일드카드는 실제로 펼친 파일)만 비밀 검사 |
| 홈 폴더 경로 | `$HOME`·`$env:USERPROFILE`(PowerShell), `$HOME`·`${HOME}`·`~/`(Bash) | 훅 프로세스 환경의 값으로 펼친 뒤 같은 규칙으로 판정. 명령 안에서 HOME을 바꾸면 펼치지 않음 |
| 계획만 출력 | `deploy.mjs <대상> … --dry-run`(Vercel·DB 호출 전 종료), `rollback.mjs … --dry-run`(종전) | 도구가 `--dry-run`이면 무엇도 바꾸지 않는다 |
| 배포 뒤 공개 점검 | `security-headers-hosted.mjs <preview\|production> [--expect-csp …]`, `post-deploy-watch.mjs dpl_… --watch\|--around …` | 공개 응답·로그 개수만 읽는다. 인자 형태가 정확히 맞을 때만 |
| 검증된 status | `mju-run prod-status release-stage5 [--approval-reference <참조>]` | 아래 |

**검증된 읽기 전용 status.** 운영 자격 증명 실행기(`approved-operation.mjs`)를 직접 부르는 `status`는 확인 대신 거부하고 `mju-run prod-status`를 안내한다(가드 `PROD_STATUS` 목록의 스크립트·인자 하나만). 실행기는 실행 직전에 실행기·스크립트와 그 저장소 안 import 전부(정적·동적·jiti·`new URL` 파일 9개)의 작업 트리 내용이 `git ls-remote`로 읽은 원격 `production` 또는 `vercel` 브랜치의 같은 파일과 같은지 확인하고(CRLF 무시, 로컬 참조는 믿지 않음), 다르면 실행하지 않는다(종료 3). 같으면 `--confirm-production --approval-reference <참조> -- <스크립트> status`만 실행한다(`NODE_OPTIONS`·`NODE_PATH` 제거). 목록의 파일은 예약 경로다(`delegation.mjs`, `boundary.test.ts`가 확인).

그대로 둔 보호: 운영 DB 쓰기·마이그레이션, DB 접속(버전 외 인자), dry-run 없는 배포·롤백, 자격 증명·비밀 파일·환경 변수 읽기, 파일 삭제·쓰기, 프로세스 종료, 임의 실행(`iex`·`& $x`·스크립트 블록 안 호출), 내용을 한꺼번에 출력하는 `Get-Content` 와일드카드.

**실제 사례(소유자 노트북 감사 기록, 전부 PowerShell).** ask 5건 중 3건이 오탐이었다: ① `git fetch`·`git rev-parse`·백업 폴더 `Get-ChildItem`·`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'backup|pg_dump|…' }` 묶음, ② `(Get-Command pg_dump).Source`·`Get-ChildItem "C:\Program Files\PostgreSQL"`·`Get-AuthenticodeSignature`·`Select-String backup.log -Pattern 'PG_BIN|pg_dump'` 묶음, ③ `Move-Item`(점검 스크립트를 저장소 밖으로)·`git status`·`deploy.mjs production … --dry-run` 묶음. deny 1건(감사 폴더의 `Get-ChildItem` 목록)도 오탐이었다. 고친 것: 문장마다 따로 판정(앞뒤 문장이 섞인 묶음), `Get-CimInstance|Get-WmiObject Win32_Process|Win32_Service`(원격·`-Query`·다른 네임스페이스 제외), `Move-Item`·`Copy-Item` → `mv -n`·`cp -n`(Bash와 같은 쓰기 규칙, `-Force`·와일드카드 제외), 위험 신호 검사의 감사 폴더 읽기 cmdlet. 정상 판정이던 실제 배포(ask)·실행기 직접 status(이제 prod-status 안내로 거부)·자격 증명 파일이 섞인 조회(deny)는 그대로다.

**운영 DB 변경이 확인 없이 실행된 사고(12-23, 원인 확정).** 첫 status 확인에서 Allow 뒤 마이그레이션이 확인 창 없이 실행됐다. 노트북 감사 기록(설치 가드 `1f6f58a72b31`, auto 모드)의 원문은 `Set-Location <repo>; npm run --silent operations:production -- … release-stage5.mjs migrate --apply --confirm-production; "exit=$LASTEXITCODE"`이고 판정은 none, 확인 창 요청은 없었다(auto 분류기가 통과시킴). 저장된 허용 규칙은 없었다. 원인은 가드가 `npm run <스크립트>`의 두 번째 단어만 스크립트 이름으로 봐서 `--silent`(또는 `-s`·`--prefix`·`pnpm`·`yarn`·`npx node …`·역슬래시 경로)가 끼면 운영 실행기 판정을 빠져나간 것이다(이전 가드도 같음, 재현 시험으로 고정). 고친 것:
- 패키지 관리자(npm·pnpm·yarn·bun·npx) 인자 어디에 있든 운영 스크립트 이름·`node <스크립트>`·스크립트 경로(역슬래시·`./`·절대 경로 접미사)를 찾아 그 스크립트로 판정한다.
- 판정 실패 안전망(fail-closed): 판정을 내지 못한 명령(none)이나 판정 중 오류에 운영 DB·배포·롤백·배포 기록 실행 흔적(`HIGH_RISK_RE`)이 있으면 ask. 허용된 검색은 그대로 허용.
- settings ask 규칙(`.claude/settings.json`, 관리 설정 같게): Bash에 옵션 위치 무관 규칙(`Bash(npm *operations:production*)`, `Bash(node *approved-operation.mjs*)` 등), PowerShell에 같은 규칙(묶음을 잡도록 앞 `*`). ask 규칙은 허용 규칙·훅 allow보다 앞서므로 훅 시간 초과(PC 10초)·저장된 허용에도 확인이 남는다. 실제 CLI에서 PowerShell 규칙이 묶음 명령에 걸리는지는 이 컨테이너에 pwsh가 없어 확인하지 못했다(가드 판정이 1차 방어).
- 규칙은 문자열 패턴이라 Production 대상 `deploy.mjs … --dry-run`도 확인한다(Bash는 종전부터, Preview dry-run은 확인 없음). 롤백 규칙은 기존 실제 CLI 사례(`dry.rollback` allow)를 지키려고 넣지 않았다(가드 ask와 fail-closed로 판정).

남은 한계:
- Bash에는 관리 설정·`.claude/settings.json`의 ask 규칙(`Bash(pg_dump *)`, `Bash(npm run operations:production*)`, `Bash(node scripts/deployments/deploy.mjs production*)` 등)이 남아 있어, 가드가 허용해도 Claude Code가 그 규칙으로 다시 확인할 수 있다. 규칙 정리는 경계 파일이라 별도 소유자 결정이다. PowerShell에는 그런 규칙이 없어 가드 판정이 그대로 쓰인다.
- PowerShell ask 규칙은 묶음(`Set-Location …; npm run …`)도 잡도록 앞에 `*`를 둔다. 그래서 같은 문자열을 검색어로 쓰는 명령(`Select-String -Pattern 'npm run operations:production'`)은 확인 창이 된다. 검색에는 Grep 도구나 짧은 검색어를 쓴다.
- `prod-status`는 `node_modules`(pg·dotenv·jiti)와 Node 자체를 확인하지 않는다. 확인과 실행 사이 짧은 시간차가 있다.
- 프로세스 명령줄(`CommandLine`)과 서비스 실행 경로(`PathName`)는 PowerShell에서 `Where-Object` 조건으로 고르는 데만 허용한다. 출력 쪽(`Select-Object`·`Format-*`·`Sort-Object`·`Group-Object`·`Measure-Object`·`ForEach-Object`·`-ExpandProperty`·`-Property`·`(…).CommandLine`)과 속성 지정 없는 `Format-List`·`Format-Wide`는 판정하지 않는다. 예약 백업의 `pg_dump`가 접속 문자열을 인자로 받기 때문이다(PR #164 심층 검증 차단 1). Bash의 `ps aux`·`ps -ef`는 이 PR 전부터 허용이다. 소유자 PC의 Git Bash `ps`는 인자를 보여 주지 않고, 클라우드에는 운영 비밀값이 없다. 근본 해결은 백업이 비밀번호를 `PGPASSWORD` 환경 변수로 넘기는 것이며, 이는 별도 후속 작업이다(소유자 병합 경로).
- 출시 기록의 실제 명령은 받는 대로 시험의 실제 사례 목록에 더한다.
