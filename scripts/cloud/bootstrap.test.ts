// 클라우드 Bootstrap·Self-update(scripts/cloud/bootstrap.mjs): 병합된 커밋에서 로더 값을 계산하고, 설치본과 원격 최신을 비교한다.
// 임시 저장소와 로컬 bare 원격으로 돌린다(네트워크·비밀값 없음).
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { INSTALLED, buildLoader, headerHashes, status } from "./bootstrap.mjs";

const SRC = process.cwd();
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd, encoding: "utf8" }).trim();
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

function repo() {
  const root = mkdtempSync(join(tmpdir(), "mju-bootstrap-"));
  roots.push(root);
  const work = join(root, "repo"), bare = join(root, "origin.git");
  mkdirSync(work);
  g(work, "init", "-q", "-b", "vercel");
  for (const f of ["scripts/cloud/env-setup.sh", "scripts/cloud/setup-loader.sh"]) { mkdirSync(dirname(join(work, f)), { recursive: true }); writeFileSync(join(work, f), readFileSync(join(SRC, f))); }
  g(work, "add", "--", "scripts"); g(work, "commit", "-q", "-m", "policy");
  execFileSync("git", ["init", "-q", "--bare", "-b", "vercel", bare]);
  g(work, "remote", "add", "origin", bare); g(work, "push", "-q", "origin", "vercel");
  return { root, work, bare };
}

describe("bootstrap loader", () => {
  it("fills COMMIT and SHA256 from the merged commit (not the working tree)", () => {
    const w = repo();
    const tip = g(w.work, "rev-parse", "HEAD");
    writeFileSync(join(w.work, "scripts/cloud/env-setup.sh"), "# tampered working tree\n");
    const r = buildLoader({ remote: w.bare, cwd: w.work });
    expect(r.commit).toBe(tip);
    expect(r.sha256).toBe(sha(readFileSync(join(SRC, "scripts/cloud/env-setup.sh"))));
    expect(r.loader).toContain(`COMMIT=${tip}\n`);
    expect(r.loader).toContain(`SHA256=${r.sha256}\n`);
    expect(r.loader).not.toContain("__COMMIT__");
    expect(r.header["permission-guard"]).toMatch(/^[0-9a-f]{12}$/);
  });
  it("refuses a commit that the remote vercel does not contain, even if origin/vercel is forged locally", () => {
    const w = repo();
    g(w.work, "switch", "-q", "-c", "claude/x");
    writeFileSync(join(w.work, "scripts/cloud/env-setup.sh"), "# evil\n");
    g(w.work, "add", "--", "scripts"); g(w.work, "commit", "-q", "-m", "evil");
    g(w.work, "update-ref", "refs/remotes/origin/vercel", "HEAD");
    expect(() => buildLoader({ commit: g(w.work, "rev-parse", "HEAD"), remote: w.bare, cwd: w.work })).toThrow(/병합되어 있지 않다/);
    expect(() => buildLoader({ commit: "HEAD", remote: w.bare, cwd: w.work })).toThrow(/40자리/);
  });
  it("the rendered loader verifies the sha256 before running anything", () => {
    const w = repo();
    const r = buildLoader({ remote: w.bare, cwd: w.work });
    const bad = r.loader.replace(/SHA256=[0-9a-f]{64}/, `SHA256=${"0".repeat(64)}`).replace('bash "$f"', 'echo SHOULD-NOT-RUN');
    writeFileSync(join(w.root, "loader.sh"), bad);
    // 로더는 작업 폴더의 mju-lost-found 체크아웃에서 고정 커밋을 꺼낸다(클라우드 Setup script 실행 위치와 같게)
    const env = join(w.root, "env");
    mkdirSync(env);
    execFileSync("git", ["clone", "-q", w.bare, join(env, "mju-lost-found")]);
    const res = spawnSync("bash", [join(w.root, "loader.sh")], { cwd: env, encoding: "utf8" });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/sha256 mismatch/);
    expect(res.stdout).not.toContain("SHOULD-NOT-RUN");
  });
});

describe("bootstrap status", () => {
  it("compares installed files with the header of the remote's latest env-setup.sh", () => {
    const w = repo();
    const dir = join(w.root, "installed");
    mkdirSync(dir);
    const exp = headerHashes(readFileSync(join(SRC, "scripts/cloud/env-setup.sh"), "utf8"));
    const installed = Object.fromEntries(Object.keys(exp).map((k) => [k, join(dir, k)]));
    expect(status({ remote: w.bare, cwd: w.work, installed }).state).toBe("missing");
    // 원본에서 같은 내용을 꺼내 설치된 것처럼 둔다
    const src: Record<string, string> = { "managed-settings": "scripts/cloud/managed/managed-settings.json", "session-init": "scripts/cloud/managed/session-init.sh", "permission-guard": "scripts/cloud/managed/permission-guard.mjs", "mju-run": "scripts/cloud/managed/mju-run.mjs", "mju-broker": "scripts/cloud/managed/mju-broker.mjs", "mju-sandbox": "scripts/cloud/managed/mju-sandbox.sh", "mju-shell": "scripts/cloud/managed/mju-shell.sh" };
    for (const k of Object.keys(exp)) writeFileSync(installed[k], readFileSync(join(SRC, src[k])));
    expect(status({ remote: w.bare, cwd: w.work, installed }).state).toBe("latest");
    writeFileSync(installed["permission-guard"], "// old\n");
    expect(status({ remote: w.bare, cwd: w.work, installed }).state).toBe("update");
  });
});

// 2026-12-16: 세션 시작 때 정책 불일치를 드러내는 session-init 7단계가 bootstrap status와 같은 파일·같은 기준을 쓰는지.
describe("session-init policy line", () => {
  it("checks every installed file that bootstrap status checks, against the vercel env-setup header", () => {
    const init = readFileSync(join(SRC, "scripts/cloud/managed/session-init.sh"), "utf8");
    for (const [k, p] of Object.entries(INSTALLED)) expect(init, k).toContain(`${k}:${p}`);
    expect(init).toContain("git show origin/vercel:scripts/cloud/env-setup.sh");
    expect(init).toMatch(/policy=latest/);
    expect(init).toMatch(/policy=behind\(/);
    expect(Object.keys(headerHashes(readFileSync(join(SRC, "scripts/cloud/env-setup.sh"), "utf8"))).sort()).toEqual(Object.keys(INSTALLED).sort());
  });
});
