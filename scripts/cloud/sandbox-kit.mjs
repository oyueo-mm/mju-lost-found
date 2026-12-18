#!/usr/bin/env node
// 시험용: 세션 격리(mju-sandbox.sh)·네트워크 중개자(mju-broker.mjs)·대행 명령(netbin)을 임시 폴더에 설치본처럼 펼친다.
// 고정 경로(/opt/mju, /run/mju)만 임시 경로로 바꾸고 나머지 내용은 그대로다. 실제 설치본(/opt/mju)을 건드리지 않는다.
//   node scripts/cloud/sandbox-kit.mjs make <폴더>   → 펼친 뒤 경로를 출력(시험은 sandbox.test.ts가 이 함수를 쓴다)
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MANAGED = join(dirname(fileURLToPath(import.meta.url)), "managed");

/** root: 임시 폴더. 반환 { opt, run, sandbox, shell, broker } */
export function makeKit(root) {
  const opt = join(root, "opt"), run = join(root, "run");
  mkdirSync(join(opt, "netbin"), { recursive: true });
  mkdirSync(run, { recursive: true, mode: 0o700 });
  const sub = (t) => t.replaceAll("/opt/mju/", `${opt}/`).replaceAll("/run/mju", run).replace(`${run} /var/log/mju-guard`, `${run} ${opt} /var/log/mju-guard`);
  for (const f of ["permission-guard.mjs", "mju-run.mjs", "mju-broker.mjs", "lo-up.py", "mju-seccomp.py"]) copyFileSync(join(MANAGED, f), join(opt, f));
  for (const f of ["mju-sandbox.sh", "mju-shell.sh"]) { writeFileSync(join(opt, f), sub(readFileSync(join(MANAGED, f), "utf8"))); chmodSync(join(opt, f), 0o755); }
  for (const f of ["gh", "git", "npm", "code-sign"]) { writeFileSync(join(opt, "netbin", f), sub(readFileSync(join(MANAGED, "netbin", f), "utf8"))); chmodSync(join(opt, "netbin", f), 0o755); }
  return { opt, run, sandbox: join(opt, "mju-sandbox.sh"), shell: join(opt, "mju-shell.sh"), broker: join(opt, "mju-broker.mjs") };
}

if (process.argv[2] === "make" && process.argv[3]) console.log(JSON.stringify(makeKit(process.argv[3])));
