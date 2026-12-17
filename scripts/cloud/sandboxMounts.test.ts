// 격리 실행기·자체 시험의 마운트 잠금 회귀 시험(2026-12-17 새 환경 첫 확인에서 발견한 결함).
// 실제 이름공간 시험은 scripts/cloud/sandbox-selftest.sh(root 필요)가 하고, 여기서는 구조 불변식만 고정한다.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(SRC, p), "utf8");

describe("mju-sandbox.sh 마운트 잠금", () => {
  const sh = read("scripts/cloud/managed/mju-sandbox.sh");
  it("읽기 전용 경로를 재귀(--rbind)로 붙인다: 하위 마운트(/opt/claude-code)를 가리지 않고 /usr 재격리가 EINVAL이 되지 않는다", () => {
    expect(sh).toMatch(/mount --rbind "\$r" "\$r"/);
  });
  it("/run/mju만 비재귀로 붙여 오프라인 네트워크 이름공간 파일 마운트를 가린다", () => {
    expect(sh).toMatch(/\/run\/mju\) mount --bind "\$r" "\$r"/);
  });
  it("방금 붙인 마운트(fd의 mnt_id, id 크기 순서에 기대지 않음)의 자손을 모두 읽기 전용으로 바꾸고, 못 바꾸면 실행하지 않는다(실패 닫힘, 125)", () => {
    expect(sh).toContain("/proc/self/fdinfo/7 7<\"$1\"");
    expect(sh).toMatch(/top=\$\(mid "\$r"\)/);
    expect(sh).toMatch(/mount -o remount,bind,ro "\$mp"[^\n]*exit 125/);
    expect(sh).not.toMatch(/-gt "\$top"/);
  });
  it("이미 격리 안이면(격리 표시·바깥 root 아닌 사용자 이름공간·루프백만) 겹쳐 만들지 않는다", () => {
    expect(sh).toMatch(/MJU_SANDBOXED:-\}" = 1 \] && ! grep -qE '\^ \*0 \+0 \+4294967295 \*\$' \/proc\/self\/uid_map/);
    expect(sh).toContain("grep -vx lo | wc -l)\" = 0 ]; then\n  exec /bin/bash -c \"$PRE$cmd\"");
  });
  it("대행 명령 덧씌우기는 읽기 전용 잠금 뒤에 한다(덧씌운 마운트가 잠긴 원본의 읽기 전용을 물려받는다)", () => {
    expect(sh.indexOf("mount --bind /opt/mju/netbin/git")).toBeGreaterThan(sh.indexOf("for p in $MJU_SANDBOX_RO"));
  });
  it("대행 명령(gh·git)을 진짜 실행 파일 위에 덧씌워 PATH가 바뀌어도(셸 스냅숏) 중개자를 거친다", () => {
    expect(sh).toMatch(/mount --bind \/opt\/mju\/netbin\/git "\$g"/);
    expect(sh).toMatch(/mount --bind \/opt\/mju\/netbin\/gh /);
    expect(sh).toContain("/run/mju-real/git");
    expect(read("scripts/cloud/managed/netbin/git")).toContain("/run/mju-real/git");
  });
  it("잠금 실패는 항상 125로 끝난다", () => {
    expect((sh.match(/exit 125/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

describe("sandbox-selftest.sh 거짓 PASS 방지", () => {
  const t = read("scripts/cloud/sandbox-selftest.sh");
  it("모든 시험 명령은 실행 마커로 감싸 격리 안 실행을 증명한다", () => {
    expect(t).toContain("MJU-RAN-RC=");
  });
  it("실행기 실패(rc=125, MJU-SANDBOX: 메시지)는 기대값과 무관하게 FAIL이다", () => {
    expect(t).toMatch(/\[ "\$rc" -eq 125 \]/);
    expect(t).toContain("^MJU-SANDBOX:");
  });
  it("시험기 대조군(실행기가 125로 실패해도 통과로 세지 않음)이 있다", () => {
    expect(t).toContain("control: a runner that did not run the command inside the sandbox is a FAIL");
    expect(t).toContain('return 125');
    expect(t).toContain("env -u MJU_SANDBOXED");
    expect(t).toMatch(/\[ "\$rc" -eq 99 \]/);
  });
  it("바깥 네트워크가 필요한 시험은 SKIP이며 SKIP이 있으면 ok가 아니라 종료 코드 3이다", () => {
    expect(t).toContain("SANDBOX-SELFTEST incomplete");
    expect(t).toMatch(/exit 3/);
  });
});

describe("session-init.sh Prisma", () => {
  it("prisma generate는 오프라인 격리에서 엔진 내려받기를 건너뛰도록 자리표시 엔진 경로를 이 명령에만 지정한다", () => {
    const init = read("scripts/cloud/managed/session-init.sh");
    expect(init).toContain('PRISMA_SCHEMA_ENGINE_BINARY=\\"\\${PRISMA_SCHEMA_ENGINE_BINARY:-/bin/true}\\" npx --no-install prisma generate');
    expect(init).not.toMatch(/prisma (migrate|db) /);
  });
});
