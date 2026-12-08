# Claude Code 권한 정책 (2026-12-08)

일상 개발은 확인 없이 진행하고, 소유자 전용 동작은 계속 막는다. 판정 기준은 명령에 들어 있는 단어가 아니라 실제로 실행될 동작이다.
원본은 [`scripts/cloud/managed/`](../../scripts/cloud/managed/)이고, 저장소 [`.claude/settings.json`](../../.claude/settings.json)은 로컬 세션용으로 같은 규칙을 쓴다.

## 1. 구성

| 층 | 위치 | 역할 |
|---|---|---|
| 관리 설정 | `/etc/claude-code/managed-settings.json` (Setup script가 고정 설치) | allow·ask·deny 규칙, 추가 작업 디렉터리(`/home/user`, `/tmp`, `/mnt/project-files`), auto 모드 맥락, 훅 등록 |
| 권한 가드 | `/opt/mju/permission-guard.mjs` (PreToolUse·Bash 훅, 고정 설치) | 셸 명령을 단순 명령 단위로 나눈 뒤 `gh api` 메서드·엔드포인트, `git push` 대상·플래그, 배포·롤백·DB 스크립트 인자, `vercel` 하위 명령을 해석해 allow·ask·deny를 낸다 |
| 저장소 설정 | `.claude/settings.json` | 로컬(Windows) 세션용. 같은 규칙과 같은 가드를 저장소 경로에서 실행한다. 클라우드 프로젝트 스레드는 작업 공간 신뢰 기록이 없어 allow를 무시하므로 관리 설정이 기준이다 |

Claude Code는 deny → ask → allow 순서로 규칙을 평가하고, 훅의 allow 뒤에도 deny·ask 규칙을 다시 본다. 가드는 규칙보다 정밀하게 판정하는 층이고, 규칙은 가드가 실패해도 남는 백스톱이다. 가드가 오류로 판정하지 못하면 규칙과 권한 모드가 그대로 적용된다(허용 규칙이 없는 `gh api`·롤백 등은 확인 또는 분류기로 간다).

## 2. 판정표

| 구분 | 확인 없이 진행 | 사람 확인(ask) | 거부(deny) |
|---|---|---|---|
| 조회·검색 | `ls` `cat` `grep` `rg` `find` `sed -n` `jq` 등. 위험 단어가 든 파일 읽기·검색 포함 | 작업 폴더·`/tmp`·`/mnt/project-files` 밖 경로 | `.env`·`.env.local`·`.env.*.local`·`.env.production*`·`.env.operations-*`, gh·Vercel 인증 파일, `~/.ssh` 등 |
| 코드 수정 | Edit·Write(`src` `docs` `scripts` `public` 루트 설정 파일), `cp` `mv` `mkdir`, `/tmp` 쓰기 | `.claude/**`, `.github/workflows/**`, `prisma/migrations/**` | 관리 설정·가드 파일 |
| 테스트·빌드·의존성 | `npm test` `npm run lint/build` `npm ci/install` `npx vitest/tsc/eslint` `verify.sh` `prisma generate` | | |
| Git | add·commit·switch·merge·fetch, `claude/*` Push | 강제 Push(`--force*`, `-f`, `+refspec`), 원격 브랜치 삭제, `--mirror` | `vercel`·`main`으로 Push |
| GitHub | 모든 `gh api` GET, 이 저장소의 PR 생성·수정·댓글·담당자·리뷰 요청·Draft 전환, `merge-watch.mjs`(자동 병합 적격 검사 포함) | 워크플로 실행·재실행, `ccr/auto_merge` 직접 호출, 원격 참조 변경 | PR 병합·리뷰 승인 API, 배포 승인, Environments·Ruleset·보호 규칙·시크릿·변수·협업자·Actions 권한 변경, Production 배포·롤백 워크플로 실행, `gh auth token` |
| 배포·DB | `vercel ls/inspect/logs/env ls`, `rollback.mjs --dry-run`, `delivery-setup.mjs`(dry-run) | `deploy.mjs production`, `rollback.mjs`, `vercel --prod/promote/rollback/env add`, `prisma migrate deploy/reset`, `db push`, `psql` | `vercel env pull`, `vercel pull`, `delivery-setup.mjs --apply` |

가드는 묶인 명령(`&&` `;` `|`), 명령 치환 `$(...)`, `bash -c`, 래퍼(`timeout` `env` 등)와 `npx` 안에 숨은 위험 동작도 찾는다. 가드의 allow는 명령 전체가 가드가 판정할 수 있는 안전한 동작(과 파이프의 단순 필터)일 때만 낸다.

예외: 정책 파일 자체(`/etc/claude-code`, `/opt/mju`)를 지키는 `Bash(*/etc/claude-code*)`·`Bash(*/opt/mju*)`만 경로 문자열로 막는다. 이 파일은 Read 도구로 읽는다.

## 3. 바뀐 이유 (2026-12-08 실측)

검증 하네스로 이전 설정을 재 보니 확인 요청이 뜬 원인은 다섯 가지였다.

1. `Bash(gh api *-f*)` 확인 규칙이 저장소 이름 `mju-lost-found`의 `-f`에 걸려, 이 저장소에 대한 모든 `gh api`(조회 포함)가 확인을 요구했다.
2. `Bash(*deploy-production*)` `Bash(*/environments*)` `Bash(*auth.json*)` `Bash(cat *.env*)` `Bash(*deploy-preview*)` 같은 앞이 `*`인 규칙이 워크플로 파일 읽기, 단순 검색, `.env.example` 읽기까지 막았다.
3. `/tmp`·`/mnt/project-files`가 작업 폴더 밖이라 읽기·쓰기가 확인을 요구했다.
4. `npm install`, `export PATH=...`, `sed -i`가 허용 목록 밖이거나 확인 규칙에 걸렸다. Node 24는 세션 초기화가 PATH에 넣으므로 `export PATH`는 필요 없다.
5. 허점: `git push -u origin claude/x --force`가 허용 규칙(`git push -u origin claude/*`)에 먼저 걸려 확인 없이 강제 Push가 됐다(`git push --force:*` 확인 규칙은 접두어만 봄).

### 3-1. 독립 검증 보완 (2026-12-08, PR #11 심층 검증)

실제 CLI 하네스로 우회 사례 45건을 돌려 확인 없이 실행된 12건을 가드에서 막았다(사례는 `cases.mjs` 12절, 단위 테스트 "bypasses found in independent review").

| 우회 | 원인 | 보완 |
|---|---|---|
| `git push origin claude/x:heads/vercel` | git은 `heads/vercel`을 `refs/heads/vercel`로 해석한다(로컬 bare 저장소 실측). 허용 규칙 `git push origin claude/*`에 걸림 | 대상 이름에서 `refs/heads/`·`heads/`를 벗겨 판정(deny). 태그·기타 참조 Push는 ask |
| `git push origin claude/y --delet` | git은 긴 옵션의 앞부분을 받는다 | `--delet`·`--forc`·`--mirr`·`--tags` 등 앞부분 3글자 이상을 해당 옵션으로 본다 |
| `sed -n '1e <명령>'`, `sed -n 'w 파일'`, `sort -o 파일` | 허용된 조회 명령의 명령 실행·파일 쓰기 기능 | sed 스크립트를 해석해 출력·주소·치환(`g` `p` `I` 플래그)만 허용, `e` `w` `r` `-i` `-f`는 ask. sort `-o`·압축 프로그램, uniq 출력 파일, tree `-o`, find `-exec`·`-delete`·`-fprint`, git `--output`은 ask |
| `cp`·`mv`·`echo >`·heredoc으로 `.github/workflows`·`.claude`·`.git`·`prisma/migrations`·`.env*` 쓰기 | 셸 쓰기는 Edit 규칙(ask)을 거치지 않는다. PR #11의 `cp`·`mv`·`echo` 허용으로 생긴 회귀 | 리다이렉션·`cp` `mv` `tee` `touch` `chmod` `git mv/rm` 등의 쓰기 대상을 경로로 판정(`cd` 추적). 정책 파일(`/etc/claude-code`, `/opt/mju`)은 경로 정규화 뒤 deny |
| `cat .en?` | 이름이 그대로가 아니면 Read deny가 안 걸린다 | 조회 명령의 와일드카드·중괄호 인자가 `.env` 비밀 파일과 맞으면 deny(`.env.example` 제외) |

## 4. 검증

- 판정표 단위 테스트: [`scripts/cloud/permissionGuard.test.ts`](../../scripts/cloud/permissionGuard.test.ts). 설정 구조 테스트: [`scripts/cloud/managedSettings.test.ts`](../../scripts/cloud/managedSettings.test.ts)(관리 설정 = 저장소 규칙 + 정책 보호, 앞이 `*`인 규칙 금지, 훅은 고정본만 실행).
- 실제 CLI 판정: [`scripts/cloud/permissions/harness.mjs`](../../scripts/cloud/permissions/harness.mjs). 실제 `claude -p`를 로컬 가짜 Messages API에 붙여 [`cases.mjs`](../../scripts/cloud/permissions/cases.mjs)의 도구 호출 115개를 요청하게 하고 판정을 기록한다. 모델·로그인·비밀값이 필요 없고, 위험할 수 있는 실행 파일은 가짜로 가려 실제로 실행되지 않는다.
  - 설치 전: `node scripts/cloud/permissions/harness.mjs [--mode auto]`. 후보를 `--settings`로 설치본 위에 얹는다. CLI는 설치된 관리 설정을 항상 함께 읽으므로, 설치본이 더 엄격한 사례는 `MASKED`로 따로 센다(통과로 치지 않음).
  - 설치 후: `node scripts/cloud/permissions/harness.mjs --installed` 와 `--installed --mode auto`. 이것이 최종 확인이다. `CLAUDE_CODE_MANAGED_SETTINGS_PATH`로 후보를 관리 설정 자리에 넣는 방법은 이 CLI(2.1.339)에서 적용되지 않았다.
- 2026-12-08 결과(후보 위 설치본, CLI 2.1.339): manual·auto 각각 101개 중 통과 90, 실패 0, MASKED 11. 독립 검증 보완 뒤(우회 사례 14건 추가) manual 115개 중 통과 104, 실패 0, MASKED 11. MASKED 11개는 이전 규칙(문자열 deny, `gh api *-f*`, 롤백 ask)이 막던 허용 대상(워크플로 읽기·검색 2, `.env.example`, 프리뷰 워크플로 읽기, `gh api` 조회·PR 작업 6, 롤백 dry-run)이며 Setup script 적용 뒤 `--installed`로 확인한다.
- 하네스의 auto 모드에는 분류기가 없다. 규칙·가드로 결정되지 않는 호출은 `classifier`로 기록된다. 허용 대상 사례는 모두 규칙·가드에서 결정되어 분류기로 가지 않았다.

## 5. 갱신 절차

1. `scripts/cloud/managed/*`와 `.claude/settings.json`을 함께 고친다(테스트가 둘의 일치를 검사).
2. `node scripts/cloud/build-env-setup.mjs`로 `scripts/cloud/env-setup.sh`를 다시 만든다. `/mnt/project-files/cloud-setup/env-setup.sh`에도 같은 파일을 둔다.
3. 테스트와 하네스를 돌린다. 정책 파일 변경이므로 PR은 high, 독립 검증 뒤 소유자가 병합한다.
4. 소유자가 claude.ai 환경 Setup script에 새 `env-setup.sh`를 붙여 넣는다. 새 스레드의 `MJU-INIT managed=… guard=…` 해시가 `env-setup.sh` 헤더와 같은지 보고 `--installed` 하네스를 돌린다.

## 6. 남은 한계

- 규칙·가드는 보안 경계가 아니다(공식 문서: deny·ask 규칙은 Claude가 보통 만드는 호출을 덮는다). 셸 변수·인터프리터(`node -e`, `python -c`)로 가린 동작은 판정하지 못할 수 있다. GitHub 쪽 Ruleset·Environments 승인·시크릿 분리가 최종 경계다.
- `grep -r pattern .`처럼 파일을 이름으로 지정하지 않는 읽기는 `.env` Read 규칙을 피할 수 있다(공식 문서의 한계). 클라우드에는 `.env` 비밀값이 없다.
- 인자 없는 `git push`는 대상이 upstream 설정에 달려 가드가 판단하지 않는다(규칙 확인·분류기로 감). 작업 브랜치는 `git push -u origin claude/<이름>`으로 Push한다.
