# 위임 체계 근본 보강 (소유자 결정 D, 2026-12-17)

소유자 지시(2026-12-17 19:27 KST): 관리자 우회 권한, 클라우드 세션 자격 증명 분리, 시험·빌드 환경 격리, 검사 없는 병합 탐지·예방을 근본적으로 해결한 뒤 위임 체계([DECISION-AUTHORITY](DECISION-AUTHORITY.md))를 한 번에 완성한다. 이 문서는 그 설계, 소유자 1회 조작, 되돌리기, 남은 위험을 적는다. 위임 체계 PR #121에 통합했다.

## 1. 문제와 대책 한눈에

| 결정 D 항목 | 전 | 후 |
| --- | --- | --- |
| 관리자 우회 | `vercel`·`production` Ruleset이 관리자 역할에 PR 우회 허용. 세션 자격 증명이 소유자(관리자)라 세션에서 돈 코드가 병합 API로 검사를 건너뛸 수 있었다 | 두 Ruleset 우회 0. 소유자 병합 대상은 환경 `owner-approval`의 **Approve**(GitHub 웹·모바일)로만 병합된다 |
| 필수 상태 위조 | `merge-guard`·`verify`가 "GitHub Actions" 출처면 충족 → 아무 워크플로의 GITHUB_TOKEN이 위조 가능 | `merge-guard`는 자동 병합 App 출처만 인정(Ruleset이 App ID를 고정). App 키는 환경 `automerge`(vercel 브랜치만)에만 있다 |
| 세션 자격 증명 | 클라우드 프록시가 GitHub 요청에 소유자 자격 증명을 넣는다. 세션이 실행한 시험·빌드·설치 스크립트도 그대로 GitHub에 닿는다 | 세션의 모든 셸 명령이 **네트워크 없는 격리**에서 돈다. GitHub·npm은 고정 중개자가 권한 가드 `allow` 판정만 바깥에서 실행한다 |
| 검사 없는 병합 | 사후 확인 수단 없음 | 무결성 감시가 `vercel`·`production`의 모든 커밋을 검사(App이 병합한 PR의 병합 커밋인지, 규칙이 그대로인지). 이상이면 경보 이슈 + 실행기 동결, 소유자 Approve로만 해제 |

## 2. 세션 격리 (클라우드)

구성(Setup script가 `/opt/mju`에 고정 설치, 저장소 사본은 `scripts/cloud/managed/`):

- `managed-settings.json` `env.CLAUDE_CODE_SHELL_PREFIX=/opt/mju/mju-shell.sh`. Claude Code는 모든 셸 명령(Bash 도구, 훅)을 이 접두 실행기에 한 인자(셸 문자열)로 넘긴다(2.1.351 실측).
- `mju-shell.sh`: 관리 설정의 훅 두 개(`bash /opt/mju/session-init.sh`, `node /opt/mju/permission-guard.mjs`)와 정확히 같은 문자열만 격리 밖에서 실행하고, 나머지는 `mju-sandbox.sh`로 보낸다. `/etc/mju/sandbox-off`(루트 소유, 세션은 가드가 거부)가 있으면 격리를 끈다(장애 복구용).
- `mju-sandbox.sh`: 새 마운트 이름공간에서 시스템·정책·자격 증명 경로(`/etc /usr /opt /run/mju /root/.claude /root/.config/gh /root/.gitconfig /root/.npmrc /root/.ccr …`)를 읽기 전용으로 다시 붙인 뒤, 미리 만든 **빈 네트워크 이름공간**(`/run/mju/net`, 루프백만)으로 들어가 사용자·PID 이름공간을 하나 더 만든다(`unshare -r -p -f --mount-proc`). 사용자 이름공간 뒤라 읽기 전용 마운트를 풀 수 없고(실측: remount·umount 실패), 바깥 프로세스·네트워크 이름공간에도 들어갈 수 없다(실측: `nsenter /proc/1/ns/net` 거부, curl 실패). 실패하면 명령을 실행하지 않고 125로 끝난다(fail closed).
- `mju-broker.mjs`(중개자): 바깥에서 도는 소켓 서버(`/run/mju/broker.sock`). 격리 안의 `gh`·`git`·`npm`은 `/opt/mju/netbin`의 대행 명령이 중개자에게 요청한다. 중개자가 실행하는 것:
  - `gh api …`: 권한 가드가 `allow`로 판정한 것만. 위임 기록 표식·비밀값 형태가 든 본문, 표준 입력 본문, 허용 루트 밖·링크·자격 증명 폴더의 파일 본문은 거부.
  - `git push|fetch|ls-remote`: 원격 `origin`(이 저장소 URL)만, 허용 옵션·참조 형식만, push는 가드 `allow`(claude/*, 강제 아님)만. 로컬 git 설정이 허용 목록 밖이면(훅·자격 증명 도우미·insteadOf·include·fsmonitor·pushurl 등) 거부. 훅·fsmonitor·하위 모듈·자격 증명 도우미를 끈 `-c`로 실행. 원격 없는 fetch는 origin으로 고정.
  - `npm ci|install|…`: 공개 레지스트리 이름만, 항상 `--ignore-scripts`. 저장소에 `.npmrc`가 있으면 거부.
  - `record`: 고정본 `mju-run record`를 중개자 환경(진짜 세션 ID)으로. `--session`이 다르면 거부.
  - 그 밖은 거부. 기록은 `/run/mju/broker.log`.
- `session-init.sh`: 중개자를 띄우고(`broker=ok`), 격리를 시험하고(`sandbox=on`), `npm ci`는 중개자로, `prisma generate`·`next typegen`과 저장소를 읽는 git(저장소 찾기·얕은 이력 확인·정책 머리말)·설치 표시 쓰기는 격리 안에서 실행한다. 상세 로그는 격리 안에서 읽기 전용인 `/run/mju/init/`. 권한 가드도 Bash 명령 전마다 중개자가 살아 있는지 확인한다.
- **격리 밖 단계는 환경을 믿지 않는다**(2026-12-17 최종 검증 B1: PATH 앞 `~/.local/bin`·`~/.cargo/bin`·`~/.bun/bin`·`/nix` 프로필 폴더가 격리 안에서 쓰기 가능했고, 바깥 단계(`unshare`·`nsenter`·`python3`·`mount`, 세션 초기화의 git·npm, 중개자의 gh·git)가 PATH로 실행 파일을 찾아 같은 이름 파일을 심으면 자격 증명을 가진 바깥 root로 실행됐다). 대책:
  - `mju-shell.sh`·`mju-sandbox.sh`·`session-init.sh`는 `#!/bin/bash -p`(BASH_ENV·ENV·환경 함수 무시)로 시작하고, PATH를 잠긴 고정 폴더(`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, node는 `/opt/node24/bin`)로 바꾸고, 실행 파일·라이브러리를 고르는 변수(`LD_*`·`NODE_OPTIONS`·`NODE_PATH`·`PYTHON*`·`PERL5*`·`RUBY*`)를 비운다. 격리 안 명령에만 원래 PATH(앞에 대행 명령)와 그 변수들을 돌려준다.
  - 훅 두 개는 문자열을 셸로 다시 해석하지 않고 고정 실행 파일로 실행한다(`/bin/bash -p /opt/mju/session-init.sh`, `/opt/node24/bin/node /opt/mju/permission-guard.mjs`).
  - 루프백 도우미는 `/usr/bin/python3 -I -S`(사용자 site·`.pth`·PYTHON* 무시).
  - 중개자는 PATH를 보지 않고 고정 경로 목록(`BINARIES`: gh `/usr/local/bin`·`/usr/bin`, git `/usr/bin`, node `/opt/node24/bin`, npm은 고정 node로 `npm-cli.js`)만 실행하며, 자식에게는 고정 PATH와 위험 변수를 뺀 환경(`safeEnv`: 위 변수와 `GIT_*`·`npm_config_*`)만 준다. 대기는 `sleep` 대신 `Atomics.wait`.
  - 같은 이름 파일을 심을 수 있던 폴더(`~/.local/bin`·`~/.cargo/bin`·`~/.bun/bin`·`/nix`)와 프로젝트 Claude 설정 폴더(`/home/user/.claude`, 없으면 빈 폴더를 만들어)·`/home/user/.mcp.json`도 격리 안에서 읽기 전용으로 잠근다(설정의 env·훅·도우미를 격리 안 쓰기로 바꾸지 못하게).
  - 자체 시험에 회귀 항목: 오염된 PATH(같은 이름의 `unshare`·`nsenter`·`mount`·`python3`·`git`·`gh`·`node`·`npm` 등)와 `BASH_ENV`로 첫 명령(네트워크 이름공간 생성 + 중개자 `gh api`)을 실행해, 심은 프로그램이 바깥(호스트 사용자 이름공간)에서 한 번도 돌지 않는지 확인한다. 같은 시험을 a9f3e97 설치본에 돌리면 72회 바깥 실행으로 실패한다(대조 실측).

세션에서 달라지는 것: `gh pr`(GraphQL)은 원래 막혀 있었고, `gh api`·`git push`·`npm install`은 그대로 쓴다(중개자 경유, 출력 같음). `curl` 등 직접 네트워크는 실패한다. `bash scripts/ci/verify.sh`는 격리 안에서 build를 "skipped"로 표시하고 나머지(타입·린트·시험)를 실행한다. `next build`는 Google 글꼴·모델 다운로드에 네트워크가 필요하고, Turbopack의 `next/font`는 오프라인 대체(`NEXT_FONT_GOOGLE_MOCKED_RESPONSES`)로도 글꼴 파일을 받으려 해 실패했다(2026-12-17 실측). 빌드는 필수 `verify` CI가 한다. 웹 검색·문서 도구 같은 Claude 도구는 셸이 아니라 영향 없다.

격리 덕분에 위임이 넓어지는 것(`delegation.mjs SANDBOX_LIFTED`, 저장소 변수 `MJU_SESSION_SANDBOX=on`일 때만): 세션 운영 도구 중 **가드가 확인 없이 실행하지 않는 것**(`scripts/context|dev/`의 나머지, 예: `ops-brief.mjs`, 새 도구)만 다시 위임 대상이 된다. 소유자 PC는 격리가 없고 같은 가드가 PC에서도 확인 없이 실행하므로(2026-12-17 최종 검증 B2), 가드의 `AUTO_RUN_SCRIPTS`와 그 import(`gh-get`·`task-state`·`token-usage`·`bootstrap`·`build-env-setup`·`harness`·`prompt-count` 등)와 `next.config.ts`(세션 시작 훅의 typegen·`verify.sh` 빌드가 실행)는 스위치와 무관하게 예약이다. 경계 시험(`boundary.test.ts`)이 스위치를 켠 상태로도 이를 확인한다. 정책·가드·게이트·격리 자체(`scripts/cloud/managed/`, `scripts/ci/`, `.claude/`, Setup script, 보호 워크플로)도 계속 예약이다.

## 3. App 출처 `merge-guard`

- 저장소 변수 `MJU_GUARD_SOURCE=app`이면 자동 병합 실행기(`merge-executor.mjs`, `vercel` 사본)가 각 PR HEAD에 자기 판정을 App 토큰으로 `merge-guard` 상태로 게시한다(바뀔 때만). `merge-guard.yml`은 같은 판정을 정보용 `merge-guard/decision`으로 게시한다.
- Ruleset은 `merge-guard`를 App의 integration id로 고정한다. 세션(소유자 자격 증명·Claude App)도, 어떤 워크플로의 GITHUB_TOKEN도 이 상태를 만들 수 없다. `verify`는 종전처럼 GitHub Actions 출처다.
- 실행기는 규칙이 그대로인지(`rulesInForce`: PR·verify·App merge-guard·강제 Push 금지·삭제 금지) 매 실행 확인하고, 아니면 병합하지 않는다. `MJU_AUTOMERGE=on`이 전제다(꺼지면 아무것도 병합되지 않는다: 안전한 방향).

## 4. 소유자 승인 (`owner-approval.yml`)

- 소유자 병합 대상(예약 경로·정책·소유자 등급)이고 그 밖에 막힌 것이 없는 PR이면, 실행기가 HEAD마다 한 번 "Owner approval" 실행을 요청한다. 실행은 환경 `owner-approval`(검토자 = 소유자, 관리자 우회 불가, vercel 브랜치만)에서 멈추고 GitHub가 소유자에게 알린다.
- **소유자 조작**: GitHub 앱(모바일) 또는 웹 → 알림 또는 Actions → "소유자 승인 merge #N@…" → Review deployments → `owner-approval` 체크 → Approve. 거절하면 그 HEAD는 다시 묻지 않는다(PR이 바뀌면 다시 요청).
- 승인 뒤 App이 `MJU-FIND-OWNER-APPROVED pr= sha= run=`를 남기고 실행기를 깨운다. 실행기는 그 HEAD에 대해서만 소유자 사유를 충족으로 보고, 종전처럼 최신 `vercel`과 merge-test 뒤 SHA 고정 병합한다. 기록은 App 계정 것만 인정한다(소유자 계정 댓글 = 세션도 쓸 수 있으므로 무효).
- 릴리스(`production` 대상 PR): 실행기가 App 상태를 "소유자 승인 필요"로 두고 `kind=release` 승인을 요청한다. 승인하면 App이 그 HEAD에 성공 상태와 승인 기록(`MJU-FIND-RELEASE-APPROVED pr= sha= run=`)을 게시하고, **소유자가 PR 페이지에서 직접 병합한다**(Create a merge commit). 배포는 종전대로 소유자 PC 절차다(Production 보류 정책 유지). 승인한 뒤 apply가 실패하면 실행기가 다음 실행에서 PR에 run 링크를 한 번 댓글로 남긴다(2026-12-23 #179).
  - 2026-12-23 #162 실측: App의 병합은 HTTP 405였다. 규칙 "delivery: branches admin-only"가 vercel 외 브랜치 수정을 관리자만 할 수 있게 하고, App은 그 예외에 없다. 규칙과 App 권한은 바꾸지 않고, App이 병합하지 않도록 고쳤다.
  - 무결성 감시는 소유자의 production 병합을 다음이 **모두** 맞을 때만 정상으로 본다(`hardening.approvedRelease`): 그 PR에 App이 쓴 최신 승인 기록이 있고, 기록의 sha가 병합 때 PR HEAD와 같고, 병합 커밋의 부모가 두 개이고 둘째 부모가 그 sha이고, 병합 커밋의 트리가 그 sha의 트리와 같을 것. 하나라도 다르거나 기록·트리를 읽지 못하면 종전처럼 `merged-by-…` 발견이고 동결이다. 실측: #162의 68f9c61은 부모 109545e·f0719fc, 트리가 f0719fc와 같았다.
- 세션은 승인할 수 없다: 프록시가 Actions 승인 경로를 막고, 가드·중개자가 `pending_deployments`를 거부하며, 환경 검토자는 소유자뿐이다.

## 5. 무결성 감시 (`integrity-watch.yml`)

- `vercel` 푸시 CI 시작 때와 30분마다: 전환 시점의 고정 앵커(`integrity-watch.mjs` `ANCHORS`, vercel `ec32418`·production `109545e`) 위의 `vercel`·`production` 모든 first-parent 커밋이(2026-12-21 전에는 `MJU_GUARD_SOURCE_SINCE`와 커밋 시각으로 끊어서, 커밋 시각을 과거로 꾸민 직접 Push가 검사 밖으로 빠졌다. 이제 날짜는 걷기를 끝내지 못하고, 앵커에 닿지 못하면 `anchor-not-reached` 발견이다. 걷기 상한 500개. 앵커 이동은 scripts/ci 소유자 병합: 커밋 1개에 API 2~3회라 위 커밋이 약 300개가 되기 전, 감시가 발견 0건으로 확인한 최신 `vercel` 병합 커밋으로 옮긴다) App이 병합한 PR의 병합 커밋인지, 두 브랜치 규칙이 그대로인지 확인한다.
- 이상(`no-pr`, `merged-by-<계정>`, `not-merge-commit`, 규칙 문제)이면 경보 이슈(라벨 `mju-integrity`, 소유자 지정)에 `MJU-INTEGRITY freeze` 기록을 남기고 즉시 "소유자 승인 clear"를 요청한다. 동결 중 실행기는 아무것도 병합·게시하지 않는다.
- 동결 기록은 누가 써도 유효(안전한 방향), 해제는 소유자 Approve 뒤 App의 `MJU-INTEGRITY clear`만. "이미 경보한 발견"은 감시 자신의 기록만 센다.
- 조회 오탐 구분(2026-12-21, 이슈 #147: 정상 App 병합 c13fef1이 일시 조회 실패로 `no-pr` 판정되어 전체 병합 정지). 감시는 `commits/{sha}/pulls`를 3회까지 재조회하고, 그래도 없으면 병합 메시지의 PR 번호로 그 PR의 `merge_commit_sha`가 이 커밋인지 교차 확인한다. 대체 조회 실패(없는 번호·이슈 번호의 404 포함)는 "그 PR 아님"이다. `commits/{sha}/pulls`가 매번 오류일 때만 그 커밋을 판정 보류(실행 실패 표시)하고, 커밋 시각부터 6시간이 지나면 `no-pr`로 판정한다. 규칙 검사는 보류와 무관하게 항상 한다.
- 오탐 자동 복구(기록 없이, 실행기만): 마지막 해제 뒤의 동결 기록이 **모두 감시 자신의 것**이고 발견이 **모두 조회형**(`<브랜치>:<sha>:no-pr`, `<브랜치>:rules-unreadable`)이면, 실행기가 매 실행 다시 조회한다. 각 커밋이 App이 병합한 PR의 병합 커밋이고 규칙에 문제가 없으면 그 동결을 오탐으로 보고 병합을 계속한다. 해제 기록은 쓰지 않으므로 App 권한은 그대로이고, 동결 기록은 남는다. 병합 직전마다 동결을 다시 읽어, 확인한 그 동결 기록(시각·키) 말고 새 경보가 있으면 즉시 멈춘다. 재조회로 확인되지 않으면 실행기가 그 동결에 한 번 소유자 해제 승인을 요청한다. 조회형 발견만 있는 경보는 감시가 바로 승인을 요청하지 않는다.
- 종전대로 소유자 Approve로만 해제: `merged-by-<계정>`·`not-merge-commit`·규칙 문제·사람이 남긴 동결.
- 소유자 clear 승인 뒤 `owner-approval.yml`이 실행기를 바로 다시 시작한다(전에는 다음 CI 이벤트까지 대기).

## 6. 소유자 병합 대상이 줄어드는 것

| 대상 | 전 | 후 |
| --- | --- | --- |
| 세션 실행 운영 도구 중 가드 무확인 실행이 아닌 것(`scripts/context|dev/`의 나머지, 예: `ops-brief.mjs`) | 소유자 병합 | 세 기록 위임(`MJU_SESSION_SANDBOX=on` 뒤). 가드 자동 실행 스크립트·그 import·`next.config.ts`는 계속 소유자 병합 |
| 시험 코드만 바뀐 PR | low(휴리스틱) | medium(독립 검증 뒤 자동). 주석만이면 low |
| 소유자 병합 대상 전부 | GitHub에서 관리자 병합(우회) | 휴대폰 Approve 한 번(실행기가 merge-test·병합) |
| 릴리스 PR | 코드 소유자 리뷰 + 관리자 병합 | Approve 한 번 뒤 PR 페이지에서 소유자 병합(merge commit). 배포 절차 불변 |

## 7. 소유자 1회 조작 (최종, 순서대로)

1. **PR #121 병합**(GitHub 웹, 마지막 관리자 우회 병합). 다른 대기 PR은 병합하지 않는다: 설정 뒤 실행기가 위임 병합하거나 Approve 요청을 보낸다.
2. **클라우드 Setup script 갱신 승인 1회**: 병합 커밋으로 `node scripts/cloud/bootstrap.mjs loader`가 만든 로더를 운영 모델이 환경 갱신으로 제안한다. 승인 뒤 새 세션의 `MJU-INIT` 줄에 `sandbox=on broker=ok`가 보이면 격리가 켜진 것이다.
3. **PC에서**(PowerShell, `gh auth login` 상태):
   ```
   git pull
   node .github/tools/setup/hardening-setup.mjs          # 확인만(바꾸지 않음)
   node .github/tools/setup/hardening-setup.mjs apply    # 적용
   ```
   자동 병합 App은 비공개라 `GET apps/<slug>`가 gh 로그인에 404를 준다. gh는 App 설치 목록도 읽지 못한다. 그래서 App 설정 페이지의 App ID를 `--app-id <ID>`로 넘긴다(예: `apply --app-id 6246596`). 도구는 읽히는 다른 출처를 모두 대조하고, 하나라도 다르면 멈춘다. 다른 출처는 공개 조회, 설치 목록, 이 저장소에 App이 단 댓글, 저장소 변수다. 설치 목록이 읽히면 이 계정·이 저장소만·권한도 확인한다. GitHub 소유 App(Actions 15368·Dependabot 29110)의 ID는 거부한다. 지정값만 있을 때 잘못된 ID는 규칙 적용 뒤 병합을 막는 쪽으로만 실패한다. 그 App이 상태를 게시하지 않으니 열리지 않는다. 첫 소유자 승인 뒤에는 App 댓글이 생겨 재실행 때 자동 대조된다.
   `apply` 중 할 일: 브라우저 두 화면(App 권한 페이지에서 Commit statuses·Issues를 Read and write로 Save, 설치 화면에서 Accept), y/N 두 번(2번을 마쳤으면 세션 격리 y, Preview 스모크 y 권장).
   - 순서(2026-12-18 수정): 권한 → 환경 → **App 상태 게시 사전 시험** → 변수 → Ruleset → 실행기 확인 → y/N → 무결성 감시.
   - 사전 시험은 `auto-merge.yml`을 `probe=true`로 실행한다. `probe` 작업만 돈다. App 토큰은 상태 쓰기 권한만 가져서 병합·대상 변경·댓글을 할 수 없다. 그 작업이 vercel 커밋에 `merge-guard-probe`(어느 Ruleset도 요구하지 않는 상태)를 게시하면 통과다(`scripts/ci/app-probe.mjs`).
   - 이전에는 실행기 자체를 사전 시험으로 썼다. 그런데 실행기는 App 출처 모드에서 강화된 Ruleset이 적용돼 있어야 움직인다(`rulesInForce`). 도구는 그 실행기의 게시를 Ruleset 변경 전에 기다려서 순환 의존이 생겼다(실행 50309249075). 실행기의 이 검사는 완화하지 않았다.
   - 사전 시험이 실패하면 변수·Ruleset은 바뀌지 않는다. 변수와 Ruleset 사이에서 멈추면 그동안 아무것도 병합되지 않는다(실행기 정지, merge-guard.yml은 `merge-guard/decision`만 게시). 어디서 멈추든 `apply`를 다시 실행하면 이어서 끝난다. 모든 단계가 멱등이다. `MJU_GUARD_SOURCE_SINCE`는 이미 App 출처면 유지한다. 되돌리기 파일은 첫 적용 전 상태만 담는다. 이미 일부 적용된 상태에서는 새로 쓰지 않는다.
4. **PC 정책 재설치 1회**(`install-managed.ps1 -Apply`, 관리자 PowerShell·UAC): 통합된 #111 가드 개선(임시 파일 정리 허용, 매달린 링크·조상 와일드카드 확인, `ci-rerun` 최신 커밋만)과 `pr-create` 허용을 PC 가드에 반영한다. Windows 관리 설정 자체는 바뀌지 않는다.
5. 그 뒤 소유자 병합 대상 PR은 휴대폰 알림의 Approve(4장)로만 처리한다.

## 8. 되돌리기·중지

- 전부 되돌리기: `node .github/tools/setup/hardening-setup.mjs restore`(적용한 폴더에서, `hardening-undo.json` 사용). Ruleset과 변수가 이전으로 돌아가 관리자 우회가 복구된다.
- 자동 병합만 멈춤: `automerge-setup.mjs off`(`MJU_AUTOMERGE=off`). 강화 뒤에는 이때 아무것도 병합되지 않는다.
- 세션 격리만 끔(장애 시): Setup script를 이전 커밋으로 되돌리거나, 환경 Setup script에 `touch /etc/mju/sandbox-off`. 그 경우 `MJU_SESSION_SANDBOX`도 지워야(`hardening-setup.mjs restore` 또는 저장소 변수 삭제) 위임 범위가 원래대로 돌아간다. 지우지 않은 동안 넓어져 있는 것은 위 2장의 좁은 범위(가드가 확인 없이 실행하지 않는 운영 도구)뿐이다.

## 9. 남은 위험 (정직하게)

- **소유자 PC 세션은 격리되지 않는다**(Windows에 같은 이름공간이 없다). PC에서 Claude Code가 실행한 코드는 소유자 `gh` 자격 증명에 닿는다. 강화 뒤에도 소유자 자격 증명은 Ruleset을 바꿀 수 있다(관리자). 예방은 못 하고 무결성 감시가 규칙 변경·검사 없는 병합을 감지해 동결한다. 권장: 개발은 클라우드 스레드에서.
- 클라우드 프록시가 세션에 소유자 자격 증명을 주는 구조 자체는 바꿀 수 없다(제품 설정). 격리는 "세션 안의 코드가 그 자격 증명에 닿지 못하게" 하는 대책이다. 격리 밖에서 도는 것은 고정 설치본(`/opt/mju`)과 Claude Code 자체뿐이다.
- 중개자는 가드 `allow`를 그대로 믿는다. 가드가 허용하는 GitHub 쓰기(이 저장소 PR·댓글·claude/* Push 등)는 격리 안 코드도 할 수 있다. 병합·승인·규칙·변수·시크릿·상태 게시는 가드가 거부한다.
- `npm ci`는 lockfile의 `resolved` 주소를 따른다(프록시 허용 호스트만). 의존성 PR은 종전처럼 `lockfileIssues`가 레지스트리 출처만 허용한다.
- 시험 실행 검증 상태: 설치형과 같은 파일을 임시 경로로 펼친 자체 시험 `bash scripts/cloud/sandbox-selftest.sh`(root 필요)를 소유자 허용 뒤 이 컨테이너에서 실행해 19개 항목 통과(2026-12-17): 격리 표시, 직접 네트워크 차단(curl), 별도 PID 이름공간, 바깥 네트워크 이름공간 진입 불가, 정책·`/etc`·`~/.claude` 쓰기 불가, 다시 쓰기 가능 마운트 불가, 저장소 쓰기 가능, 중개자 경유 `gh api` 읽기·`git ls-remote`·`git fetch`·`npm view`, `gh auth token` 거부, 격리 안 오프라인 `vitest`·`tsc`. 첫 실행에서 결함 1건을 찾아 고쳤다: 네트워크 이름공간 파일이 `/run/mju` 읽기 전용 다시 붙이기에 가려져 `nsenter`가 실패(EINVAL) → 잠그기 전에 연 fd로 진입. 최종 검증 B1 수정 뒤 재실행 24개 항목 통과(추가: 오염된 PATH·`BASH_ENV`에서도 명령 동작·바깥 실행 0회, 격리 안 원래 PATH 복원, 프로젝트 Claude 설정·PATH 홈 폴더 쓰기 불가). 회귀 항목의 대조 실측: a9f3e97 설치본은 심은 프로그램이 바깥에서 72회 실행돼 실패. 시험 뒤 kit의 네트워크 이름공간 마운트도 해제한다. 쓰기 요청(병합·규칙·Push) 거부는 실제 GitHub에 보내지 않고 단위 시험으로 확인한다. 설치 뒤에는 첫 세션의 `MJU-INIT … sandbox=on broker=ok`로 다시 확인하고, 실패하면 `sandbox=FAIL`이 보이며 명령은 125로 멈춘다(fail closed) → 8장 중지 절차.
- 설치 뒤 첫 확인(2026-12-17, 새 컨테이너)에서 찾은 것과 고친 것: ① 자체 시험이 이미 격리 안인 Bash에서 kit를 만들어 격리를 겹쳐 만들려다 잠긴 마운트를 다시 붙이지 못해(`/usr 잠금 실패`, 125) 모든 항목이 실행되지 않았고, "실패가 기대되는" 12개 항목이 거짓 PASS로 보였다(같은 겹친 호출을 병합본 kit로 재현). 일반 Bash 명령은 격리 안에서 정상 실행 중이었다(`uid_map 0 0 1`). → 격리 실행기는 이미 격리 안이면(격리 표식·바깥 root 아닌 사용자 이름공간·루프백만 있는 네트워크, 셋 다) 겹쳐 만들지 않고 그대로 실행한다. 바깥에서 표식을 꾸며도 셋째 조건 때문에 격리를 건너뛰지 않는다(실측). 잠금은 재귀 bind와 하위 마운트 읽기 전용(10장). 자체 시험은 설치형(`mode=installed`: 이 시험이 격리 안에서 도는지부터 확인, 설치본 `/opt/mju`·설치된 중개자 사용)과 kit 방식을 스스로 고르고, 각 항목은 격리 안 실행 표식이 있어야만 PASS다. 설치됐는데 일반 Bash가 격리 밖이면 바로 FAIL. ② `prisma=FAIL`: 의존성을 `--ignore-scripts`로 설치해 Prisma 스키마 엔진이 없고 격리는 오프라인이라 `prisma generate`가 엔진을 받지 못했다. → `session-init.sh`가 바깥에서 고정 호스트(`binaries.prisma.sh`)의 고정 경로만 받아 같은 호스트의 sha256과 맞을 때 `/run/mju/prisma/schema-engine`(격리 안 읽기 전용)에 두고, 격리 안 명령에 `PRISMA_SCHEMA_ENGINE_BINARY`로 알린다(엔진 버전은 격리 안에서 읽은 40자리 16진수만 사용). 허용 호스트 추가는 필요 없다. ③ 설치본 하네스(`--installed`)가 `claude` CLI를 PATH에서 못 찾음 → 알려진 설치 위치도 찾는다. 후보 모드는 접두어가 설치되지 않은 곳에서 후보의 접두어를 빼고 잰다(설치 전 FAIL 80 = 전부 이 원인).
- 저장소 안 `.git/config`·`.git/hooks`는 격리 안에서 쓸 수 있다(일상 git 작업). 바깥에서 저장소 git을 실행하는 것은 중개자뿐이고, 중개자는 로컬 설정 허용 목록 검사·훅 끔·fsmonitor 끔으로 실행한다. 세션 초기화의 저장소 읽기 git은 격리 안으로 옮겼다. 저장소의 `.claude/`·`.mcp.json`은 격리 안에서 쓸 수 있다. 이 보장은 프로젝트 스레드 구성(시작 폴더 `/home/user`, 그 `.claude/`·`.mcp.json`은 격리 안 읽기 전용)에서만 성립한다: Claude Code는 시작 폴더의 설정만 읽으므로 저장소 안 사본을 바꿔도 이 세션의 설정이 되지 않는다. 저장소 폴더에서 시작한 세션이라면 격리 안 코드의 런타임 쓰기(커밋되지 않은 변경)가 그 세션 설정이 될 수 있으므로 지원하지 않는다(커밋된 변경만 PR diff·예약 경로로 걸러진다).
- `model=` 자기 신고 한계는 그대로다(DECISION-AUTHORITY 7장). 다만 `record`가 중개자를 거치므로 격리 안 코드가 다른 세션을 사칭할 수 없다.

## 10. 새 클라우드 환경 첫 확인과 수정 (2026-12-17)

새 컨테이너(커널 6.18, `MJU-INIT sandbox=on broker=ok policy=latest`)에서 `sandbox-selftest.sh`가 24항목 중 12 FAIL(`/usr 잠금 실패`, rc=125)이었다. 원인과 조치:

- **비재귀 bind가 하위 마운트를 가렸다.** `/opt`를 `--bind`로 붙이면 `/opt/claude-code`·`/opt/env-runner`·`/opt/rclone`이 격리 안에서 사라진다. 그 결과 (1) `claude` CLI를 찾지 못해 권한 하네스가 `spawn claude ENOENT`, (2) 커밋 서명 도구(`/tmp/code-sign` → `/opt/env-runner/environment-manager`)가 없어 격리 안 `git commit`이 실패했다. 조치: 읽기 전용 경로를 `--rbind`로 붙이고, 그 아래의 하위 마운트를 경로로 모두 읽기 전용으로 바꾼다(경로로 다시 붙이면 그 경로에서 보이는 맨 위 마운트가 바뀐다. 재사용될 수 있는 마운트 id 순서에는 기대지 않는다. 못 바꾸면 125로 실행하지 않음). `/run/mju`만 비재귀로 붙여 오프라인 네트워크 이름공간 파일 마운트를 가린다.
- **이미 격리된 세션에서 다시 격리하면** `/usr`에 하위 마운트(`/usr/local/bin`)가 있어 비재귀 bind가 EINVAL(`wrong fs type`)이었다. 두 겹으로 막는다: 격리 실행기는 이미 격리 안이면 겹쳐 만들지 않고(9장), 만들더라도 `--rbind`라 실패하지 않는다.
- **거짓 PASS.** "실패해야 하는" 시험이 실행기 실패(rc=125)로 통과로 계산됐다(12건 중 PASS 12건 다수). 이제 모든 시험 명령을 격리 표식 확인(아니면 99)과 실행 마커(`MJU-RAN-RC=`)로 감싸 격리 안에서 실제로 실행됐고 그 종료 코드를 냈음을 요구하고, rc=125·99나 `MJU-SANDBOX:` 메시지는 기대값과 무관하게 FAIL이다. 대조군 두 개(실행기가 125로 실패, 격리 표식 없이 실행)가 FAIL로 판정되는지 매번 확인하고, "쓰기 가능한 하위 마운트 없음"·"대행 명령·진짜 git 읽기 전용" 시험을 추가했다.
- **바깥 네트워크가 필요한 4건**(gh·git ls-remote·npm view·git fetch 중개자)은 설치형 방식(`mode=installed`)에서는 바깥에서 도는 설치된 중개자로 실제로 시험한다. kit 방식에서 프록시에 닿지 않으면 통과로 세지 않고 `SKIP`으로 표시하며, SKIP이 있으면 `ok`가 아니라 `incomplete`(종료 코드 3)다.
- **Prisma.** `prisma generate`가 오프라인 격리에서 `binaries.prisma.sh`로 엔진·체크섬을 받으려다 ECONNREFUSED였다(의존성은 `--ignore-scripts` 설치라 엔진이 없다). 두 겹: 세션 초기화가 바깥에서 고정 호스트의 엔진을 sha256 확인 뒤 `/run/mju/prisma`에 두면 격리가 `PRISMA_SCHEMA_ENGINE_BINARY`로 알리고(9장 ②), 받지 못했으면 generate 명령에만 자리표시 `/bin/true`를 쓴다(generate는 schema-engine을 쓰지 않는다. 실측: 오프라인에서 generate 성공). 세션 초기화는 migrate·db를 쓰지 않는다.
- **격리 적용 범위(실측 결함).** 세션의 실제 Bash 도구에서는 `gh api`가 `proxyconnect … 127.0.0.1 connection refused`로 실패했다. Claude Code의 셸 스냅숏이 명령 앞에서 PATH를 되돌려 PATH 앞의 `/opt/mju/netbin`(중개자 대행 명령)이 사라지기 때문이다. 자체 시험은 PATH를 그대로 둔 채 돌려 놓쳤다. 조치: 격리 실행기가 PATH와 무관하게 진짜 `gh`·`git` 파일 위에 대행 명령을 덧씌운다(진짜 git은 읽기 전용 tmpfs `/run/mju-real/git`). 자체 시험은 스냅숏을 흉내 낸 PATH로 돌리고, 대행 명령 확인·로컬 git 동작 시험을 추가했다. `npm`은 진짜 파일이 심볼릭 링크라 덧씌울 수 없어 이번에는 제외했다(`npm ci`는 세션 초기화가 중개자로 실행한다. 세션 중 레지스트리 명령은 `node /opt/mju/mju-broker.mjs client npm …`).
- **부모 폴더 이름 바꾸기(재검증 B1, #121부터 존재).** 경로 단위로만 잠그면 격리 안 코드가 잠긴 경로의 부모 폴더(`/root`·`/root/.local`·`/home/user`·`/var/log`·`/run`)의 이름을 바꾸고 같은 이름으로 새 폴더를 만들어, 바깥 프로세스(Claude Code·중개자·가드)가 쓰는 `~/.claude`·`~/.gitconfig`·`~/.local/bin`·감사 기록 경로의 내용을 바꿀 수 있었다(격리 탈출). 조치: 파일 시스템 전체(`/`)를 이 마운트 이름공간에서 읽기 전용으로 바꾸고(하위 마운트 포함, `/proc`·`/dev` 제외, `/sys`는 가능한 만큼), 쓰기는 `/tmp`·`/var/tmp`·`/mnt/project-files`·`/home/user` 아래 저장소 폴더(점으로 시작하지 않는 폴더)·`~/.npm`·셸 스냅숏만 다시 연다. 다시 연 경로는 마운트 지점이라 이름을 바꿀 수 없고 부모는 읽기 전용이다. 이전 작업 폴더는 붙이기 전 마운트를 가리키므로 새 마운트 위에서 다시 찾는다. 대조: 83aed1e 격리에서는 `/root` 아래 탐침 폴더 이름 바꾸기가 성공, 수정본은 차단. 자체 시험에 "허용 경로만 쓰기 가능", "부모 폴더 이름 바꾸기 불가(탐침 없으면 FAIL)", "잠긴 경로 옆 파일 생성 불가", "허용 경로 쓰기 가능" 항목을 추가했다. 영향: 격리 안에서 `~/.cache`·`~/.config` 등 홈 쓰기는 실패한다(품질 게이트는 격리 안에서 통과: 홈에 임시 폴더를 만들던 시험 하나를 홈이 읽기 전용이면 임시 HOME을 쓰게 고침).
- **격리 안 커밋 서명(실측 결함).** 클라우드 서명 도구(`gpg.ssh.program=/tmp/code-sign` → `/opt/env-runner/environment-manager`)는 바깥 네트워크 이름공간의 로컬 서버(127.0.0.1)에 서명을 요청해 오프라인 격리 안의 `git commit`이 실패했다(격리 첫 확인 스레드가 서명 없는 커밋을 만든 원인). 조치: 중개자 `sign` 요청. 격리 안 `netbin/code-sign`을 고정된 서명 도구 위에 덧씌우고, 서명할 내용만(최대 128KB) 중개자에 보낸다. 중개자는 git 인자 형식(`-Y sign -n git -f <전역 설정의 서명 키>`)만 받고, 처음 한 번 고정한 서명 도구(실제 경로가 `/opt` 아래(`/opt/mju` 제외) 실행 파일, 호출 이름 포함, `/run/mju/signer`)를 자기 전용 폴더에서 실행해 서명만 돌려준다. 격리 안의 경로를 바깥에서 읽거나 쓰지 않는다. 서명 능력은 격리 전 세션과 같다. `/tmp/code-sign` 링크 자체는 격리 안에서 바꿀 수 있으나 바깥에서 이를 실행하는 것은 고정 전의 중개자뿐이다(세션 초기화가 격리 안 코드보다 먼저 고정).
- **로컬 원격 git.** 덧씌운 `git`이 시험의 임시 저장소로의 `push`·`fetch`까지 중개자로 보내 거부됐다. 원격이 경로·`file://`·있는 폴더면 진짜 git으로 실행한다(오프라인이라 판단이 틀려도 네트워크에는 닿지 않음). `mju-run record`는 격리 안에서도 인자 형식을 먼저 검사한다(격리 안팎 같은 종료 코드).
- **격리 안 품질 게이트 실측.** kit 격리 안에서 `bash scripts/ci/verify.sh --skip-install` 전체 통과(빌드는 격리 안에서 건너뜀: CI가 한다). 이 실측으로 위 두 결함(서명·로컬 원격)을 찾았다.
- **vsock(재검증 비차단 권고, 실측 위험).** 네트워크 이름공간은 `AF_VSOCK`을 나누지 않는다. 격리 안에서도 호스트(CID 2)로의 연결 시도가 바깥과 똑같이 닿았다(둘 다 ECONNRESET: 호스트가 응답). 호스트 쪽 서비스에 닿을 수 있으므로 격리 안 명령을 시스템 호출 필터(`mju-seccomp.py`, no_new_privs+seccomp) 아래에서 실행한다: `socket(AF_VSOCK)` → EAFNOSUPPORT, `io_uring_*`(소켓 생성 우회 경로) → ENOSYS, 다른 아키텍처 호출 규약 → 종료, x32 → ENOSYS. 필터는 자식에게 물려지고 풀 수 없다. 필터나 python3가 없으면 실행하지 않는다(125). 대조: 수정본 격리 안에서 vsock 소켓 생성이 EAFNOSUPPORT. 자체 시험에 vsock·io_uring 거부와 일반 소켓(unix·루프백) 동작 항목을 넣었다.
- **유닉스 소켓(재검증 B1, dd97df6).** 격리 안 `/tmp`가 바깥과 공유돼 바깥 Claude Code 제어 소켓(`/tmp/cc-socks/<pid>.sock`)이 보이고 연결됐다(중개자 밖 통로). 경로 소켓은 읽기 전용 마운트 위에서도 연결된다. 조치: 바깥 서비스가 소켓을 두는 폴더(`/tmp/cc-socks`, `/run/sandbox-telemetry`)를 빈 읽기 전용 tmpfs로 덮어 나중에 생기는 소켓도 가리고, 그 밖에 보이는 소켓 파일(`/tmp`·`/var/tmp`·`/run` 깊이 4, `/root`·`/mnt`·`/dev`·`/home` 깊이 3, node_modules 제외)은 `/dev/null`을 덮는다. 중개자 소켓만 남긴다. 못 가리면 125. 명령마다 새 격리라 매번 다시 찾는다(한 명령이 도는 동안 바깥이 새 폴더에 만든 소켓은 다음 명령부터 가려진다). 추상 이름공간 소켓은 네트워크 이름공간별이라 닿지 않는다(실측). `/tmp` 전체를 격리 전용으로 바꾸지 않은 이유: Claude Code가 격리 안 명령의 작업 폴더·백그라운드 출력·작업 폴더 파일을 `/tmp`로 주고받는다. 대조: dd97df6 격리에서 바깥 `/tmp` 소켓 연결 성공 → 수정본 거부. 자체 시험에 "중개자 말고 연결되는 소켓 없음(보이는 소켓 전수 연결 시도)", "/tmp/cc-socks 비어 보임", "바깥 대조 리스너(/tmp 바로 아래·하위 폴더·추상) 연결 불가", "격리 안에서 만든 소켓은 같은 명령 안에서 동작" 항목을 넣었다. 한계: 앞 명령에서 격리 안에 띄운 서버의 유닉스 소켓도 다음 명령에서는 가려진다(TCP 루프백은 그대로).
- **/dev/shm.** 바깥과 공유하던 `/dev/shm`을 격리마다 새 tmpfs로 붙인다(못 붙이면 125).
- **남은 위험: `/tmp/code-sign` 링크.** `/tmp`는 격리 안에서 쓸 수 있어 전역 git 설정이 가리키는 서명 링크를 바꿀 수 있다. 세션의 git 명령은 모두 격리 안에서 돌고(서명은 중개자가 고정한 실제 경로로), 바깥에서 서명 커밋을 하는 프로세스는 확인되지 않았다. 바깥 git이 서명하게 되면 다시 본다.
- **Claude CLI.** 컨테이너에 `/opt/claude-code/bin/claude`가 있으나 비재귀 bind 때문에 격리 안에서 보이지 않았다. 같은 수정으로 보이게 된다(`CLAUDE_BIN` 불필요). 격리 적용 뒤 하네스 실측은 새 세션에서 다시 한다.

## 11. PR #130 병합본 설치 뒤 실측 (2026-12-18)

#130 병합(f77d3a7)으로 고정한 Setup script가 적용된 새 컨테이너에서, 격리 안 Bash 도구로 그대로 실행했다(경계 완화·우회 없음).

- 시작 줄: `MJU-INIT node=v24.22.3 broker=ok sandbox=on npm_ci=ok prisma_engine=ok prisma=ok typegen=ok managed=03dfb3073ace guard=1f6f58a72b31 policy=latest`.
- `bash scripts/cloud/sandbox-selftest.sh`: 39항목 모두 PASS, `SANDBOX-SELFTEST ok mode=installed`(10장의 하위 마운트·서명·중개자·seccomp·소켓 가리기·`/dev/shm` 항목 포함).
- `node scripts/cloud/permissions/harness.mjs --installed`: ok 289 / FAIL 0 / MASKED 0. 10장에서 `spawn claude ENOENT`였던 원인이 해소됐다.
- `bash scripts/ci/verify.sh --skip-install --skip-build`: 전체 통과(시험 파일 381 통과·1 건너뜀, 시험 4991 통과·14 건너뜀).
- 격리 안 `mju-run commit`(서명)·`mju-run push`·`mju-run pr-create`: 이 절을 담은 커밋과 PR로 실측했다. 결과는 PR 본문에 적는다.
