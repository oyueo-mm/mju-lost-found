# Claude Code 권한 정책 (2026-12-08, 허용 목록 구조)

일상 개발은 확인 없이 진행하고, 소유자 전용 동작은 계속 막는다. **셸 명령은 안전성이 검증된 명령과 옵션만 자동 허용한다(허용 목록).** 위험 사례를 하나씩 막는 방식(차단 목록)은 독립 검증에서 변형 우회가 계속 나와 버렸다(3-1, 3-2).
원본은 [`scripts/cloud/managed/`](../../scripts/cloud/managed/)이고, 저장소 [`.claude/settings.json`](../../.claude/settings.json)은 로컬 세션용으로 같은 규칙을 쓴다.

**이 가드는 보안 경계가 아니다.** 테스트·빌드처럼 저장소 코드를 실행하는 작업을 허용하므로, 에이전트가 고친 코드가 그대로 실행될 수 있다. 실질적인 경계는 GitHub 서버 쪽이다: `vercel`·`main` 보호 Ruleset, Environments 승인(Production 배포), 시크릿 분리(클라우드 세션에 운영 비밀값 없음), 최소 권한. 가드는 그 앞에서 실수와 흔한 우회를 걸러 사람 확인을 꼭 필요한 곳에만 띄우는 층이다.

## 1. 구성

| 층 | 위치 | 역할 |
|---|---|---|
| 관리 설정 | `/etc/claude-code/managed-settings.json` (Setup script가 고정 설치) | Edit·Read 규칙, 위험 명령 ask·deny 백스톱, 추가 작업 디렉터리(`/home/user`, `/tmp`, `/mnt/project-files`), auto 모드 맥락, 훅 등록. **셸(Bash) allow 규칙은 하나도 없다** |
| 권한 가드 | `/opt/mju/permission-guard.mjs` (PreToolUse·Bash 훅, 고정 설치) | ① 위험 탐지: 묶인 명령·치환·`bash -c`·래퍼 안까지 보고 소유자 전용 동작은 deny, 확인이 필요한 동작은 ask. ② 엄격 허용 목록: 셸 명령 전체가 허용 목록 안일 때만 allow |
| 저장소 설정 | `.claude/settings.json` | 로컬(Windows) 세션용. 같은 규칙과 같은 가드를 저장소 경로에서 실행한다 |

Claude Code는 deny → ask → allow 순서로 규칙을 평가하고, 훅의 allow 뒤에도 deny·ask 규칙과 자체 검사(작업 폴더 밖 경로 등)를 다시 본다. 가드가 판정하지 않은 명령(허용 목록 밖)은 manual 모드에서는 사람 확인, auto 모드에서는 분류기가 정한다. 가드가 실패하면 셸 명령은 자동 허용되지 않는다(닫힌 쪽으로 실패).

## 2. 엄격 허용 목록

허용(allow)은 아래를 모두 만족할 때만 나온다.

1. **셸 구문**: 단순 명령과 `&&` `||` `;` `|` 줄바꿈, 리다이렉션 `>` `>>` `<` `2>` `2>&1` `&>`, heredoc(구분자는 `WORD` `'WORD'` `"WORD"`만, 따옴표 없는 구분자는 본문에 `$` `` ` `` `\`가 없을 때만), here-string. `$` 확장·명령 치환·백틱·`~`·중괄호 확장·서브셸·`&` 백그라운드·변수 대입 접두어(`NODE_OPTIONS=…`, `GIT_SSH_COMMAND=…`)·셸 키워드·주석이 하나라도 있으면 허용하지 않는다. 따옴표·역슬래시는 bash와 같게 푼다(속성 테스트가 실제 bash와 대조).
2. **명령·옵션**: 명령마다 허용한 옵션 이름과 **정확히 일치**해야 한다(긴 옵션 축약 `--delet`·`--e` 불가, 모르는 옵션이 하나라도 있으면 불가). 단축 옵션 묶음(`-rn`, `-iX PUT`)은 문자 단위로 풀고 값을 받는 옵션은 값까지 해석한다. 위치 인자는 역할(읽기 경로, 쓰기 경로, 패턴, 원격·참조 이름)대로 검사한다.
3. **경로**: 정규화하고 심볼릭 링크를 따라간 실제 대상이 작업 루트(`$CLAUDE_PROJECT_DIR`, `/home/user`, `/tmp`, `/mnt/project-files`) 안이어야 한다. 읽기는 비밀 파일(`.env*`(`.example` 제외), `~/.ssh`, gh·Vercel 인증 등)이면 deny. 쓰기는 보호 경로(`.git` `.claude` `.github` `.husky` `node_modules`, `prisma/migrations`, `.env*`, 셸·git·npm 설정 파일, `CLAUDE.md` `AGENTS.md` `CODEOWNERS`, 시스템 폴더)면 허용하지 않는다. 글롭은 실제 파일 시스템에서 bash 규칙대로 펼친 뒤 검사하고, `cp -r`·`mv`는 대상 폴더 안의 실제 하위 경로까지, `grep -r`·`rg --hidden`·`diff -r`은 범위 안의 비밀 파일까지 본다.

| 구분 | 허용 목록(요약, 정확한 옵션은 가드의 명세) | 허용 목록 밖 → 사람 확인·분류기 | 거부(deny) |
|---|---|---|---|
| 조회·검색 | `ls` `cat` `head` `tail` `wc` `grep` `rg` `find`(이름 조건만) `sed`(출력·주소·치환 스크립트만) `sort` `uniq` `cut` `tr` `diff` `jq` `stat` `du` `tree` 등 | `sed` `e`·`w`·`r`·`-i`, `sort -o`·`--compress-program`, `find -exec`·`-delete`, 작업 루트 밖 경로 | `.env` 비밀 파일 읽기(와일드카드 포함), 인증 파일 |
| 파일 쓰기 | `cp` `mv` `mkdir` `touch` `chmod +x`, `echo`·`printf`·heredoc 리다이렉션(작업 루트 안, 보호 경로 밖) | 보호 경로 쓰기, 쓰기 명령의 글롭 | 관리 설정·가드 파일 |
| 테스트·빌드·의존성 | `npm test` `npm run lint/build/test/download-model/operations:validate` `npm ci` `npm install <레지스트리 패키지>` `npx vitest/eslint/tsc/next typegen·build/prisma generate·validate·format/playwright test` `bash scripts/ci/verify.sh` | 알 수 없는 도구 옵션, `npm` 다른 스크립트 | |
| Git | 조회 하위 명령(옵션 목록 안), add·commit·switch·checkout -b·restore --staged·stash·merge·cherry-pick·fetch/pull `origin`·ls-remote, `git push origin <claude/*>`(`HEAD:claude/*`, `-u`, `--dry-run`) | 전역 옵션 `-c`·`--git-dir`, `--upload-pack`·`--receive-pack`, 강제·삭제·태그 Push, 축약 옵션 | `vercel`·`main`으로 Push(`heads/vercel` 포함) |
| GitHub | `gh api` 조회(GET), 이 저장소의 PR 생성(base `vercel`, head `claude/*`)·수정·댓글·담당자·리뷰 요청·Draft 전환, `gh run/pr/issue view·list` | 그 밖의 쓰기, 알 수 없는 플래그 | PR 병합·리뷰 승인 API, 배포 승인, Environments·Ruleset·보호 규칙·시크릿·변수·협업자·Actions 권한 변경, Production 배포·롤백 워크플로 실행, `gh auth token` |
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
- 로컬 Windows 세션은 경로 형식이 달라 허용 목록의 경로 검사가 보수적으로 동작한다(작업 루트 밖으로 보이면 확인).
