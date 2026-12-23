// Windows PowerShell 5.1 은 BOM 없는 스크립트를 시스템 ANSI 코드 페이지(한국어 Windows 는 CP949)로 읽는다.
// 한글이 든 UTF-8 스크립트에 BOM 이 없으면 5.1 에서만 ParserError 가 난다(2026-12-16 install-managed.ps1 185·219·220행).
// 1) 항상: 추적 중인 .ps1 중 ASCII 밖 바이트가 있는 파일은 UTF-8 BOM 으로 시작해야 한다(CI 에서 pwsh 없이 검사).
// 2) PWSH(pwsh 경로)가 있으면: 5.1 읽기 규칙(BOM, 없으면 CP949)으로 디코드해 구문 분석 오류가 0건인지 확인한다.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const PWSH = process.env.PWSH;
const CHECK = join(ROOT, "scripts/cloud/windows/ps51-parse-check.ps1");
const ps1Files = execFileSync("git", ["ls-files", "-z", "--", "*.ps1"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
const hasBom = (b: Buffer) => b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;
const nonAscii = (b: Buffer) => b.some((x) => x > 0x7f);
const tmp: string[] = [];
afterAll(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

describe("PowerShell script encoding (Windows PowerShell 5.1)", () => {
  it("tracks the installer and the parse checker", () => {
    expect(ps1Files).toContain("scripts/cloud/windows/install-managed.ps1");
    expect(ps1Files).toContain("scripts/cloud/windows/ps51-parse-check.ps1");
  });
  it("every .ps1 with non-ASCII text starts with a UTF-8 BOM", () => {
    const missing = ps1Files.filter((f) => { const b = readFileSync(join(ROOT, f)); return nonAscii(b) && !hasBom(b); });
    expect(missing).toEqual([]);
  });
  it("the parse checker itself is ASCII only (it must parse under any code page)", () => {
    expect(nonAscii(readFileSync(CHECK))).toBe(false);
  });
});

describe.skipIf(!PWSH)("PowerShell 5.1 parse emulation (pwsh)", () => {
  const run = (...files: string[]) => spawnSync(PWSH!, ["-NoProfile", "-NonInteractive", "-File", CHECK, ...files], { cwd: ROOT, encoding: "utf8", env: { ...process.env, POWERSHELL_TELEMETRY_OPTOUT: "1", POWERSHELL_UPDATECHECK: "Off", NO_COLOR: "1" } });
  it("every tracked .ps1 parses with 5.1 file reading", () => {
    const r = run(...ps1Files);
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(r.stdout).toContain("PS51-PARSE scripts/cloud/windows/install-managed.ps1 read=utf8-bom errors=0");
  });
  it("detects the original failure: the installer without its BOM breaks under CP949", () => {
    const d = mkdtempSync(join(tmpdir(), "mju-ps51-"));
    tmp.push(d);
    const f = join(d, "no-bom.ps1");
    writeFileSync(f, readFileSync(join(ROOT, "scripts/cloud/windows/install-managed.ps1")).subarray(3));
    const r = run(f);
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(1);
    expect(r.stdout).toMatch(/read=cp949 errors=[1-9]/);
  });
});
