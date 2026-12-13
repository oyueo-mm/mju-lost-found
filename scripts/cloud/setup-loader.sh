#!/usr/bin/env bash
# MJU Find Setup script 로더(claude.ai 환경 > Setup script 에 들어가는 내용). 저장소의 scripts/cloud/env-setup.sh 를
# 고정 커밋에서 꺼내 sha256 이 맞을 때만 실행하고, 설치된 파일의 해시를 다시 확인한다(저장소 변경이 곧바로 환경 설정이 되지 않게).
# 다운로드·무결성 검증·설치 중 하나라도 실패하면 0이 아닌 코드로 끝난다(세션이 정책 없이 시작되지 않게).
# 이 파일은 틀이다. 실제 값은 `node scripts/cloud/bootstrap.mjs loader`가 병합된 커밋에서 계산해 채운다(사람이 해시를 옮겨 적지 않음).
set -uo pipefail
COMMIT=__COMMIT__
SHA256=__SHA256__
repo=mju-lost-found
fail() { echo "MJU-SETUP FAIL: $*" >&2; rm -rf "${tmp:-}"; exit 1; }
tmp=$(mktemp -d) || fail "mktemp"
f="$tmp/env-setup.sh"

# 1) 다운로드: 체크아웃에 없으면 고정 커밋만 가져온다
[ -d "$repo/.git" ] || fail "repository $repo not found in $(pwd)"
if ! git -C "$repo" cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
  git -C "$repo" fetch -q --depth=1 origin "$COMMIT" || fail "fetch $COMMIT"
fi
git -C "$repo" show "$COMMIT:scripts/cloud/env-setup.sh" > "$f" || fail "read env-setup.sh at $COMMIT"

# 2) 무결성 검증
echo "$SHA256  $f" | sha256sum -c --quiet - || fail "sha256 mismatch for env-setup.sh"

# 3) 설치
bash "$f" || fail "env-setup.sh exited $?"

# 4) 설치 결과 확인: env-setup.sh 머리말의 해시와 설치된 파일이 같아야 한다
hdr=$(grep -m1 '^# managed-settings sha256(12)=' "$f") || fail "hash header missing"
check() {
  local want got
  want=$(printf '%s\n' "$hdr" | sed -n "s/.*$1 sha256(12)=\([0-9a-f]\{12\}\).*/\1/p")
  [ -n "$want" ] || fail "no hash for $1 in header"
  [ -f "$2" ] || fail "$2 not installed"
  got=$(sha256sum "$2" | cut -c1-12)
  [ "$got" = "$want" ] || fail "$2 sha256(12)=$got, expected $want"
}
check managed-settings /etc/claude-code/managed-settings.json
check session-init /opt/mju/session-init.sh
check permission-guard /opt/mju/permission-guard.mjs
if printf '%s\n' "$hdr" | grep -q 'mju-run sha256(12)='; then check mju-run /opt/mju/mju-run.mjs; fi
/opt/node24/bin/node -v 2>/dev/null | grep -q '^v24\.' || fail "Node 24 not installed at /opt/node24"

echo "MJU-SETUP ok commit=${COMMIT:0:12} $hdr"
rm -rf "$tmp"
exit 0
