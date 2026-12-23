// Session network broker (docs/operations/HARDENING.md 2장): pure checks and request plans. No socket, no network.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { BINARIES, bin, checkGitArgs, checkNpmArgs, ghBodyIssues, gitConfigIssues, plan as planRaw, SAFE_PATH, safeEnv, safeFile } from "./managed/mju-broker.mjs";

type Plan = { ok: boolean; reason?: string; file: string; args: string[]; env: Record<string, string | undefined> };
const plan = (op: string, argv: string[], cwd: string) => planRaw(op, argv, cwd) as Plan;

const REPO_URL = "https://github.com/oyueo-mm/mju-lost-found";
const tmp = () => mkdtempSync(join("/tmp", "mju-broker-test-"));
// a working folder inside the broker's allowed roots (CI checks out under /home/runner, which is outside them)
const W = tmp();

describe("git through the broker", () => {
  it("only push / fetch / ls-remote to origin, plain refs, a named push target", () => {
    expect(checkGitArgs(["push", "-u", "origin", "claude/x"])).toMatchObject({ ok: true });
    expect(checkGitArgs(["fetch", "--depth=50", "origin", "vercel"])).toMatchObject({ ok: true });
    expect(checkGitArgs(["ls-remote", "--heads", "origin"])).toMatchObject({ ok: true });
    expect(checkGitArgs(["push"]).ok).toBe(false); // target required
    expect(checkGitArgs(["push", "https://github.com/someone/else", "claude/x"]).ok).toBe(false);
    expect(checkGitArgs(["push", "--force", "origin", "claude/x"]).ok).toBe(false);
    expect(checkGitArgs(["push", "--mirror", "origin"]).ok).toBe(false);
    expect(checkGitArgs(["push", "-o", "x", "origin", "claude/x"]).ok).toBe(false);
    expect(checkGitArgs(["push", "origin", ":claude/x"]).ok).toBe(false); // delete refspec
    expect(checkGitArgs(["push", "origin", "claude/x;id"]).ok).toBe(false);
    expect(checkGitArgs(["fetch", "--upload-pack=touch /tmp/x", "origin"]).ok).toBe(false);
    expect(checkGitArgs(["clone", REPO_URL]).ok).toBe(false);
    expect(checkGitArgs(["config", "x"]).ok).toBe(false);
  });

  it("a fetch / ls-remote without a remote is pinned to origin", () => {
    expect(checkGitArgs(["fetch", "--prune"])).toEqual({ ok: true, argv: ["fetch", "--prune", "origin"] });
    expect(checkGitArgs(["ls-remote"])).toEqual({ ok: true, argv: ["ls-remote", "origin"] });
  });

  it("refuses local git settings that run commands or redirect the remote", () => {
    const base = ["core.bare", "remote.origin.url", "remote.origin.fetch", "branch.claude/x.remote", "branch.claude/x.merge", "user.name", "gc.auto"];
    expect(gitConfigIssues(base, REPO_URL)).toEqual([]);
    expect(gitConfigIssues(base, `${REPO_URL}.git`)).toEqual([]);
    for (const k of ["core.hookspath", "core.fsmonitor", "core.sshcommand", "credential.helper", "url.https://evil/.insteadof", "include.path", "includeif.gitdir:/x.path", "remote.origin.pushurl", "remote.origin.uploadpack", "filter.lfs.process", "lfs.customtransfer.x.path", "lfs.standalonetransferagent", "maintenance.auto", "core.askpass", "http.extraheader", "remote.evil.url"])
      expect(gitConfigIssues([...base, k], REPO_URL).length, k).toBe(1);
    expect(gitConfigIssues(base, "https://github.com/someone/fork")).toHaveLength(1);
    expect(gitConfigIssues(base, "")).toHaveLength(1);
  });

  // a clean clone-like repository (CI's checkout has its own local settings, e.g. an auth header, that the broker refuses)
  const repo = () => {
    const d = tmp();
    execFileSync("git", ["init", "-q", "-b", "claude/project-x", d]);
    execFileSync("git", ["-C", d, "remote", "add", "origin", REPO_URL]);
    return d;
  };

  it("refuses a checkout whose local settings carry an auth header or another origin", () => {
    const d = repo();
    execFileSync("git", ["-C", d, "config", "http.https://github.com/.extraheader", "AUTHORIZATION: basic x"]);
    expect(plan("git", ["fetch", "origin"], d)).toMatchObject({ ok: false });
    const e = repo();
    execFileSync("git", ["-C", e, "remote", "set-url", "origin", "https://github.com/someone/fork"]);
    expect(plan("git", ["fetch", "origin"], e)).toMatchObject({ ok: false });
  });

  it("plans a fetch from this repository with hooks, fsmonitor, submodules and credential helpers off", () => {
    const p = plan("git", ["fetch", "origin", "vercel"], repo());
    if (!p.ok) throw new Error(p.reason);
    for (const c of ["core.hooksPath=/dev/null", "core.fsmonitor=false", "protocol.allow=never", "protocol.https.allow=always", "credential.helper=", "submodule.recurse=false"]) expect(p.args).toContain(c);
    expect(Object.keys(p.env).filter((k) => /^GIT_/.test(k) && !["GIT_CONFIG_GLOBAL", "GIT_TERMINAL_PROMPT"].includes(k))).toEqual([]);
    expect(p.env.MJU_SANDBOXED).toBeUndefined();
  });

  // 2026-12-17 final verification B1: PATH-front folders (~/.local/bin, ~/.cargo/bin, ~/.bun/bin, /nix profile) were writable
  // inside the sandbox and the broker picked the first gh/git in PATH, so a planted program ran outside as root.
  it("runs pinned binaries only, whatever PATH says, and hands children a pinned PATH without loader variables", () => {
    const evil = tmp();
    for (const b of ["gh", "git", "node", "npm"]) { writeFileSync(join(evil, b), "#!/bin/sh\nexit 0\n"); chmodSync(join(evil, b), 0o755); }
    const saved = { PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS, LD_PRELOAD: process.env.LD_PRELOAD, GIT_CONFIG_VALUE_0: process.env.GIT_CONFIG_VALUE_0 };
    try {
      Object.assign(process.env, { PATH: `${evil}:${saved.PATH}`, NODE_OPTIONS: `--require ${evil}/x.js`, LD_PRELOAD: `${evil}/x.so`, GIT_CONFIG_VALUE_0: "x" });
      const r = repo();
      const plans = [plan("git", ["fetch", "origin", "vercel"], r), plan("gh", ["api", "repos/oyueo-mm/mju-lost-found"], W), plan("npm", ["view", "left-pad", "version"], W)];
      for (const p of plans.filter((x) => x.ok)) {
        expect(p.file.startsWith(evil), p.file).toBe(false);
        expect(Object.values(BINARIES).flat()).toContain(p.file);
        expect(p.env.PATH).toBe(SAFE_PATH);
        for (const k of ["NODE_OPTIONS", "LD_PRELOAD", "GIT_CONFIG_VALUE_0"]) expect(p.env[k], k).toBeUndefined();
      }
      const dirty = { PATH: evil, BASH_ENV: "x", PYTHONPATH: "x", npm_config_script_shell: "x", NPM_CONFIG_GIT: "x", HOME: "/root" } as unknown as NodeJS.ProcessEnv;
      expect(safeEnv(dirty)).toEqual({ PATH: SAFE_PATH, HOME: "/root" });
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it("asks the permission guard for a push: claude/* yes, vercel / force no", () => {
    const d = repo();
    const ok = plan("git", ["push", "-u", "origin", "claude/project-x"], d);
    expect(ok.ok, ok.reason).toBe(true);
    expect(plan("git", ["push", "origin", "vercel"], d).ok).toBe(false);
    expect(plan("git", ["push", "origin", "HEAD:vercel"], d).ok).toBe(false);
    expect(plan("git", ["push", "origin", "+claude/project-x"], d).ok).toBe(false);
  });
});

describe("gh through the broker", () => {
  it("runs only what the permission guard allows", () => {
    expect(plan("gh", ["api", "repos/oyueo-mm/mju-lost-found/pulls/1"], W).ok).toBe(true);
    expect(plan("gh", ["api", "-X", "PUT", "repos/oyueo-mm/mju-lost-found/pulls/1/merge"], W).ok).toBe(false);
    expect(plan("gh", ["api", "-X", "POST", "repos/oyueo-mm/mju-lost-found/pulls/1/reviews", "-f", "event=APPROVE"], W).ok).toBe(false);
    expect(plan("gh", ["api", "-X", "PUT", "repos/oyueo-mm/mju-lost-found/rulesets/1", "--input", "x.json"], W).ok).toBe(false);
    expect(plan("gh", ["api", "-X", "POST", "repos/oyueo-mm/mju-lost-found/actions/runs/1/pending_deployments", "-f", "state=approved"], W).ok).toBe(false);
    expect(plan("gh", ["auth", "token"], W).ok).toBe(false);
    expect(plan("gh", ["pr", "merge", "1"], W).ok).toBe(false);
  });

  it("delegation records go through record only; secrets and odd body sources are refused", () => {
    const d = tmp();
    writeFileSync(join(d, "rec.md"), "MJU-FIND-VERIFY sha=" + "a".repeat(40) + " risk=high result=pass");
    writeFileSync(join(d, "ok.md"), "검증 메모");
    expect(ghBodyIssues(["-f", "body=MJU-FIND-DECISION decision=merge"], d).length).toBe(1);
    expect(ghBodyIssues(["-F", `body=@${join(d, "rec.md")}`], d).length).toBe(1);
    expect(ghBodyIssues(["--input", join(d, "rec.md")], d).length).toBe(1);
    expect(ghBodyIssues(["-F", `body=@${join(d, "ok.md")}`], d)).toEqual([]);
    expect(ghBodyIssues(["--input", "-"], d).length).toBe(1);
    expect(ghBodyIssues(["-F", "body=@-"], d).length).toBe(1);
    expect(ghBodyIssues(["-F", "body=@/proc/self/environ"], d).length).toBe(1);
    expect(ghBodyIssues(["-f", "body=ghp_" + "A".repeat(36)], d).length).toBeGreaterThan(0);
    expect(plan("gh", ["api", "-X", "POST", "repos/oyueo-mm/mju-lost-found/issues/1/comments", "-f", "body=MJU-FIND-SECURITY owner=none"], d).ok).toBe(false);
  });

  it("reads body files only inside the allowed roots, never through a link or from credential folders", () => {
    const d = tmp();
    writeFileSync(join(d, "a.md"), "x");
    symlinkSync("/etc/hostname", join(d, "link.md"));
    mkdirSync(join(d, ".config"));
    writeFileSync(join(d, ".config", "hosts.yml"), "x");
    writeFileSync(join(d, ".env.local"), "x");
    expect(safeFile("a.md", d)).toBe(join(d, "a.md"));
    expect(safeFile("link.md", d)).toBeNull();
    expect(safeFile(".config/hosts.yml", d)).toBeNull();
    expect(safeFile(".env.local", d)).toBeNull();
    expect(safeFile("/etc/passwd", d)).toBeNull();
    expect(safeFile("missing.md", d)).toBeNull();
  });
});

describe("npm through the broker", () => {
  it("registry packages only, install scripts never run", () => {
    expect(checkNpmArgs(["ci"])).toMatchObject({ ok: true });
    expect(checkNpmArgs(["install", "-D", "vitest@4.1.0"])).toMatchObject({ ok: true });
    expect(checkNpmArgs(["view", "next", "version"])).toMatchObject({ ok: true });
    expect(checkNpmArgs(["install", "github:someone/x"]).ok).toBe(false);
    expect(checkNpmArgs(["install", "https://evil.example/x.tgz"]).ok).toBe(false);
    expect(checkNpmArgs(["install", "file:../x"]).ok).toBe(false);
    expect(checkNpmArgs(["install", "--registry=https://evil.example"]).ok).toBe(false);
    expect(checkNpmArgs(["exec", "x"]).ok).toBe(false);
    expect(checkNpmArgs(["run", "build"]).ok).toBe(false);
    expect(checkNpmArgs(["audit", "fix"]).ok).toBe(false);
    const p = plan("npm", ["ci"], W);
    if (!bin("npmCli") || !bin("node")) { expect(p.ok).toBe(false); return; } // no npm at a pinned path: refused, never looked up in PATH
    if (!p.ok) throw new Error(p.reason);
    // npm-cli.js run by the pinned node (npm's own #!/usr/bin/env node would look node up in PATH)
    expect(BINARIES.node).toContain(p.file);
    expect(BINARIES.npmCli).toContain(p.args[0]);
    expect(p.args.slice(1)).toEqual(["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
    expect(p.env.npm_config_ignore_scripts).toBe("true");
  });

  it("refuses a project .npmrc (registry / git redirection)", () => {
    const d = tmp();
    writeFileSync(join(d, ".npmrc"), "registry=https://evil.example/\n");
    expect(plan("npm", ["ci"], d)).toMatchObject({ ok: false });
  });
});

describe("record through the broker", () => {
  it("known flags only, details file inside the allowed roots", () => {
    const d = tmp();
    writeFileSync(join(d, "details.md"), "근거");
    expect(plan("record", ["verify", "--pr", "121", "--details-file", join(d, "details.md")], d).ok).toBe(true);
    const saved = process.env.CLAUDE_CODE_REMOTE_SESSION_ID;
    process.env.CLAUDE_CODE_REMOTE_SESSION_ID = "session_01AAAAAAAAAAAAAAAAAAAAAAAA";
    try {
      expect(plan("record", ["verify", "--pr", "121", "--session", "session_01BBBBBBBBBBBBBBBBBBBBBBBB"], d).ok).toBe(false);
      expect(plan("record", ["verify", "--pr", "121", "--session", "session_01AAAAAAAAAAAAAAAAAAAAAAAA"], d).ok).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CODE_REMOTE_SESSION_ID; else process.env.CLAUDE_CODE_REMOTE_SESSION_ID = saved;
    }
    expect(plan("record", ["verify", "--pr"], d).ok).toBe(false);
    expect(plan("record", ["approve", "--pr", "121"], d).ok).toBe(false);
    expect(plan("record", ["verify", "--details-file", "/etc/passwd"], d).ok).toBe(false);
  });

  it("refuses odd requests and working folders outside the roots", () => {
    expect(plan("sh", ["-c", "id"], W).ok).toBe(false);
    expect(planRaw("gh", "api x" as unknown as string[], W).ok).toBe(false);
    expect(plan("gh", ["api", "x\0y"], W).ok).toBe(false);
    expect(plan("gh", ["api", "repos/oyueo-mm/mju-lost-found"], "/etc").ok).toBe(false);
  });
});

// 2026-12-21: 격리 안 gh 대행이 큰 응답의 끝을 자르고 종료 코드 0을 냈다(부모가 늦게 읽는 파이프).
describe("client output is complete before the process ends", () => {
  const SIZE = 4 << 20;
  const run = (last: string) => new Promise<{ code: number | null; bytes: number }>((done) => {
    const file = join(tmp(), "child.mjs");
    writeFileSync(file, `import { exitAfterFlush } from ${JSON.stringify(pathToFileURL(resolve("scripts/cloud/managed/mju-broker.mjs")).href)};\nprocess.stdout.write(Buffer.alloc(${SIZE}, 97));\n${last}\n`);
    const c = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "inherit"] });
    let bytes = 0;
    setTimeout(() => c.stdout.on("data", (d: Buffer) => (bytes += d.length)), 700);
    c.on("close", (code) => done({ code, bytes }));
  });
  it("flushes, and keeps the exit code", async () => {
    expect(await run("await exitAfterFlush(3);")).toEqual({ code: 3, bytes: SIZE });
  });
  it.skipIf(process.platform === "win32")("a bare process.exit loses the tail (the defect)", async () => {
    expect((await run("process.exit(3);")).bytes).toBeLessThan(SIZE);
  });
});
