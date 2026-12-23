// 격리 실행기·자체 시험의 마운트 잠금 회귀 시험(2026-12-17 새 환경 첫 확인에서 발견한 결함).
// 실제 이름공간 시험은 scripts/cloud/sandbox-selftest.sh(root 필요)가 하고, 여기서는 구조 불변식만 고정한다.
import { afterAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSignArgs, signer } from "./managed/mju-broker.mjs";

const SRC = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(SRC, p), "utf8");
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

describe("mju-sandbox.sh 파일 시스템 전체 잠금(2026-12-17 재검증 B1: 부모 폴더 이름 바꾸기)", () => {
  const sh = read("scripts/cloud/managed/mju-sandbox.sh");
  it("잠금 목록 맨 앞이 / 이고, / 는 다시 붙이지 않고 이 이름공간의 사본을 읽기 전용으로 바꾼다", () => {
    expect(sh).toMatch(/^RO="\/ \/etc /m);
    expect(sh).toMatch(/\/\) true ;;/);
  });
  it("쓰기는 정해진 경로만 다시 연다(임시·공유 폴더·저장소·npm 캐시·셸 스냅숏), 홈 전체는 열지 않는다", () => {
    const rw = /^RW="([^"]*)"/m.exec(sh)?.[1] ?? "";
    expect(rw.split(" ")).toEqual(["/tmp", "/var/tmp", "/mnt/project-files", "/root/.npm", "/root/.claude/shell-snapshots"]);
    expect(sh).toContain('for d in /home/user/*; do');
    expect(sh).toMatch(/mount --rbind "\$r" "\$r" 2>\/dev\/null && mount -o remount,bind,rw "\$r"/);
  });
  it("/proc·/dev는 잠그지 않고 /sys는 가능한 만큼만 잠근다", () => {
    expect(sh).toContain("/proc|/proc/*|/dev|/dev/*) continue ;;");
  });
  it("작업 폴더를 새 마운트 위에서 다시 찾는다(이전 작업 폴더는 읽기 전용 마운트를 가리킨다)", () => {
    expect(sh).toContain('cd -- "$PWD" 2>/dev/null || cd /');
  });
  it("격리 안 명령은 시스템 호출 필터(vsock·io_uring 차단) 아래에서만 실행하고, 필터가 없으면 실행하지 않는다", () => {
    expect(sh).toMatch(/--mount-proc -- "\$py" -I -S "\$sc" \/bin\/bash -c "\$c"$/m);
    expect(sh).toContain('[ -f "$SECCOMP" ] && [ -x "$PY" ] || fail');
    const f = read("scripts/cloud/managed/mju-seccomp.py");
    expect(f).toContain("AF_VSOCK = 40");
    expect(f).toMatch(/prctl\(38, 1/);
    expect(f).toMatch(/sys\.exit\(125\)/);
    expect(read("scripts/cloud/sandbox-kit.mjs")).toContain('"mju-seccomp.py"');
  });
  it("바깥 유닉스 소켓을 가린다: 소켓 폴더는 빈 tmpfs, 그 밖의 소켓 파일은 /dev/null, 중개자 소켓만 남기고 실패하면 125", () => {
    expect(sh).toContain("for d in /tmp/cc-socks /run/sandbox-telemetry; do");
    expect(sh).toMatch(/mount --bind \/dev\/null "\$s" 2>\/dev\/null \|\| \{ echo "MJU-SANDBOX: 소켓 \$s 가리기 실패" >&2; exit 125; \}/);
    expect(sh).toContain('keep=$(readlink -f /run/mju/broker.sock 2>/dev/null)');
    expect(sh).toMatch(/find \/tmp \/var\/tmp \/run -maxdepth 4 -type s -print0/);
    const t = read("scripts/cloud/sandbox-selftest.sh");
    expect(t).toContain("no unix socket from outside is connectable (except the broker)");
    expect(t).toContain("outside listeners (path in /tmp, subfolder, abstract) are not connectable");
  });
  it("/dev/shm은 격리마다 새 tmpfs다", () => {
    expect(sh).toContain("mount -t tmpfs -o nosuid,nodev,mode=1777 tmpfs /dev/shm");
  });
  it("서명 대행 명령을 고정된 서명 도구 위에 잠금 뒤에 덧씌운다", () => {
    expect(sh.indexOf("mount --bind /opt/mju/netbin/code-sign")).toBeGreaterThan(sh.indexOf("for p in $MJU_SANDBOX_RO"));
    expect(sh).toContain("head -n 1 /run/mju/signer");
  });
});

describe("중개자 서명(sign)", () => {
  it("git의 서명 인자 형식과 설정된 키만 받는다", () => {
    const k = "/home/claude/.ssh/commit_signing_key.pub";
    expect(checkSignArgs(["-Y", "sign", "-n", "git", "-f", k, "/tmp/b"], k).ok).toBe(true);
    expect(checkSignArgs(["-Y", "sign", "-n", "git", "-f", "/tmp/other.pub", "/tmp/b"], k).ok).toBe(false);
    expect(checkSignArgs(["-Y", "sign", "-n", "file", "-f", k, "/tmp/b"], k).ok).toBe(false);
    expect(checkSignArgs(["-Y", "verify", "-n", "git", "-f", k, "/tmp/b"], k).ok).toBe(false);
    expect(checkSignArgs(["-Y", "sign", "-n", "git", "-f", k, "-U", "/tmp/b"], k).ok).toBe(false);
    expect(checkSignArgs(["-Y", "sign", "-n", "git", "-f", k, "/tmp/b"], null).ok).toBe(false);
  });
  it("서명 도구는 /opt 아래(/opt/mju 제외) 실행 파일만, 처음 한 번 고정하고 이후 설정이 바뀌어도 그대로다", () => {
    const d = mkdtempSync(join(tmpdir(), "mju-signer-")); roots.push(d);
    const tmpProg = join(d, "code-sign"); writeFileSync(tmpProg, "#!/bin/sh\n", { mode: 0o755 });
    expect(signer({ pin: join(d, "p1"), program: () => tmpProg })).toBeNull();
    expect(signer({ pin: join(d, "p2"), program: () => null })).toBeNull();
    const node = ["/opt/node24/bin/node", "/opt/node22/bin/node"].find((p) => spawnSync("test", ["-x", p]).status === 0);
    if (node) {
      const pin = join(d, "p3");
      expect(signer({ pin, program: () => node })).toEqual({ path: node, argv0: "node" });
      expect(signer({ pin, program: () => tmpProg })).toEqual({ path: node, argv0: "node" });
    }
    writeFileSync(join(d, "p4"), "/opt/mju/mju-run.mjs\ncode-sign\n");
    expect(signer({ pin: join(d, "p4"), program: () => node ?? null })).toBeNull();
  });
});

describe("netbin/git: 로컬 원격은 진짜 git으로", () => {
  it("로컬 저장소로의 push는 중개자를 거치지 않고 실행된다", () => {
    const d = mkdtempSync(join(tmpdir(), "mju-gitstub-")); roots.push(d);
    const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd, encoding: "utf8" });
    g(d, "init", "-q", "--bare", "b.git"); g(d, "init", "-q", "w");
    g(join(d, "w"), "commit", "-q", "--allow-empty", "-m", "x");
    const stub = join(SRC, "scripts/cloud/managed/netbin/git");
    expect(spawnSync("sh", [stub, "push", "-q", join(d, "b.git"), "HEAD:refs/heads/x"], { cwd: join(d, "w") }).status).toBe(0);
    g(join(d, "w"), "remote", "add", "loc", join(d, "b.git"));
    expect(spawnSync("sh", [stub, "ls-remote", "loc"], { cwd: join(d, "w"), encoding: "utf8" }).stdout).toContain("refs/heads/x");
  });
});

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
