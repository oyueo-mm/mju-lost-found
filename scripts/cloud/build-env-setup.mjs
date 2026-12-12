#!/usr/bin/env node
// 클라우드 환경 Setup script(scripts/cloud/env-setup.sh)를 만든다.
//   node scripts/cloud/build-env-setup.mjs          # 생성
//   node scripts/cloud/build-env-setup.mjs --check  # 커밋된 파일과 일치하는지 검사(CI·테스트용)
// 원본: setup.sh(Node 24 설치), managed/session-init.sh, managed/managed-settings.json, managed/permission-guard.mjs.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(dir, p), "utf8");
const settings = read("managed/managed-settings.json");
const init = read("managed/session-init.sh");
const guard = read("managed/permission-guard.mjs");
const runner = read("managed/mju-run.mjs");
const setup = read("setup.sh").replace(/^#!.*\n/, "").replace(/^exit 0\n?$/m, "");
for (const [n, t] of [["settings", settings], ["init", init], ["guard", guard], ["runner", runner]]) {
  if (t.includes("MJU_EOF")) throw new Error(`${n} contains heredoc terminator`);
}
JSON.parse(settings);
const sha = (t) => createHash("sha256").update(t).digest("hex").slice(0, 12);

const out = `#!/usr/bin/env bash
# MJU Find 클라우드 환경 Setup script (자동 생성: node scripts/cloud/build-env-setup.mjs, 수정 금지).
# claude.ai/code > 환경 > Setup script 에 이 파일 전체를 붙여 넣는다. root로 세션 전에 실행된다.
# 하는 일: (1) Node 24 확인·설치 (2) 고정된 관리 설정 /etc/claude-code/managed-settings.json 설치
#          (3) 고정 초기화 스크립트 /opt/mju/session-init.sh (4) 고정 권한 가드 /opt/mju/permission-guard.mjs 설치
#          (5) 가드로 검사하며 실행하는 하네스 /opt/mju/mju-run.mjs 와 실행 파일 /usr/local/bin/mju-run.
# 하지 않는 일: 작업 공간 신뢰 우회, 저장소의 .claude/settings.json 복사·실행, 비밀값 접근.
# managed-settings sha256(12)=${sha(settings)} session-init sha256(12)=${sha(init)} permission-guard sha256(12)=${sha(guard)} mju-run sha256(12)=${sha(runner)}
set -uo pipefail

${setup}
install -d -m 755 /etc/claude-code /opt/mju
cat > /etc/claude-code/managed-settings.json <<'MJU_EOF'
${settings.trimEnd()}
MJU_EOF
cat > /opt/mju/session-init.sh <<'MJU_EOF'
${init.trimEnd()}
MJU_EOF
cat > /opt/mju/permission-guard.mjs <<'MJU_EOF'
${guard.trimEnd()}
MJU_EOF
cat > /opt/mju/mju-run.mjs <<'MJU_EOF'
${runner.trimEnd()}
MJU_EOF
cat > /usr/local/bin/mju-run <<'MJU_EOF'
#!/usr/bin/env bash
if [ -x /opt/node24/bin/node ]; then exec /opt/node24/bin/node /opt/mju/mju-run.mjs "$@"; fi
exec node /opt/mju/mju-run.mjs "$@"
MJU_EOF
chmod 644 /etc/claude-code/managed-settings.json /opt/mju/permission-guard.mjs /opt/mju/mju-run.mjs
chmod 755 /opt/mju/session-init.sh /usr/local/bin/mju-run
echo "installed managed-settings $(sha256sum /etc/claude-code/managed-settings.json | cut -c1-12), session-init, permission-guard $(sha256sum /opt/mju/permission-guard.mjs | cut -c1-12), mju-run $(sha256sum /opt/mju/mju-run.mjs | cut -c1-12)"
exit 0
`;
const target = join(dir, "env-setup.sh");
if (process.argv.includes("--check")) {
  let cur = "";
  try { cur = readFileSync(target, "utf8"); } catch {}
  if (cur !== out) { console.error("env-setup.sh is stale: run node scripts/cloud/build-env-setup.mjs"); process.exit(1); }
  console.log("env-setup.sh up to date");
} else {
  writeFileSync(target, out);
  console.log(`wrote ${target} (${out.length} bytes)`);
}
