#!/usr/bin/env node
// Runs the steps of the cloud backup inside a Vercel Sandbox in Seoul (docs/operations/PRODUCTION-OPS.md 3장). The GitHub
// runner starts commands and reads fixed words back; it never receives Production data. Each command gets only its own
// credential, and the sandbox is deleted when the run ends.
//
//   create                        a new non-persistent sandbox with this commit and the tools (no Production credential)
//   run dump|check|seal|publish   one step of cli.mjs / restore-check.sh in that sandbox
//   remove                        delete the sandbox (safe to call when there is none)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REGION = "icn1"; // the privacy policy names this region
const REPOSITORY = "https://github.com/oyueo-mm/mju-lost-found.git";
const REPO = "/tmp/mju-repo";
const WORK = "/tmp/mju-backup";
const OUTPUT = `${WORK}/output`;
const SUMMARY = `${WORK}/summary`;
const PG_BIN = "/usr/lib/postgresql/18/bin";
const CLI = "node .github/tools/production-backup/cli.mjs";
const RUN_IDENTITY = ["GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"];

/** What runs in the sandbox for each step, and the only variables that step's command receives. */
export const STEPS = {
  dump: {
    needs: ["BACKUP_DATABASE_URL", "SUPABASE_S3_ACCESS_KEY_ID", "SUPABASE_S3_SECRET_ACCESS_KEY"],
    optional: [],
    script: `${CLI} dump ${WORK}/plain`,
  },
  check: {
    needs: [],
    optional: ["MIGRATIONS"],
    script: `dirs=()
for m in \${MIGRATIONS:-}; do
  [[ "$m" =~ ^[0-9]{14}_[a-z0-9_]+$ ]] || { echo "::error::migration name"; exit 1; }
  dirs+=("$PWD/prisma/migrations/$m")
done
bash scripts/backup/restore-check.sh ${WORK}/plain \${dirs[@]+"\${dirs[@]}"}`,
  },
  seal: { needs: ["AGE_RECIPIENTS", "KIND"], optional: [], script: `${CLI} seal ${WORK}/plain ${WORK}/sealed "$KIND"` },
  publish: { needs: ["BACKUP_STORE", "BACKUP_STORE_TOKEN"], optional: [], script: `${CLI} publish ${WORK}/sealed` },
};

/**
 * Pure. The command for a step: its script and exactly the variables it may see.
 * @param {string} name
 * @param {Record<string, string | undefined>} env
 */
export function stepCommand(name, env) {
  if (!Object.hasOwn(STEPS, name)) throw new Error("run: dump, check, seal or publish");
  const step = STEPS[/** @type {keyof typeof STEPS} */ (name)];
  const missing = step.needs.filter((k) => !env[k]);
  if (missing.length) throw new Error(`run ${name}: missing ${missing.join(", ")}`);
  const passed = [...step.needs, ...step.optional, ...RUN_IDENTITY].filter((k) => env[k]).map((k) => [k, String(env[k])]);
  return {
    cmd: "bash",
    args: ["-c", `set -euo pipefail\numask 077\n${step.script}`],
    cwd: REPO,
    env: { ...Object.fromEntries(passed), PG_BIN, GITHUB_OUTPUT: OUTPUT, GITHUB_STEP_SUMMARY: SUMMARY },
  };
}

/** Pure. Only the outputs cli.mjs is known to write cross back to the runner. */
export const safeOutputs = (/** @type {string} */ text) => text.split("\n").filter((l) => /^(tag|sha256|overdue)=[A-Za-z0-9._-]+$/.test(l));

/** Pure. The script that fills a new sandbox: this exact commit of the public repository, then the tools. */
export function setupScript(/** @type {string | undefined} */ sha) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("GITHUB_SHA is not a commit");
  return `set -euo pipefail
git init -q ${REPO}
cd ${REPO}
git fetch -q --depth 1 ${REPOSITORY} ${sha}
git checkout -q FETCH_HEAD
[ "$(git rev-parse HEAD)" = "${sha}" ]
bash .github/actions/production-backup/install.sh
mkdir -p -m 700 ${WORK}`;
}

function credentials(env) {
  const { VERCEL_SANDBOX_TOKEN: token, VERCEL_SANDBOX_TEAM_ID: teamId, VERCEL_SANDBOX_PROJECT_ID: projectId } = env;
  if (!token || !teamId || !projectId) throw new Error("the Vercel Sandbox token, team id and project id are needed");
  return { token, teamId, projectId };
}

function sandboxName(env) {
  if (!/^\d+$/.test(env.GITHUB_RUN_ID ?? "") || !/^\d+$/.test(env.GITHUB_RUN_ATTEMPT ?? "")) throw new Error("run id and attempt are needed");
  return `mju-backup-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`;
}

async function execute(sandbox, command) {
  const result = await sandbox.runCommand({ ...command, stdout: process.stdout, stderr: process.stderr });
  if (result.exitCode !== 0) throw new Error(`the sandbox command failed (exit ${result.exitCode})`);
}

/** Copies the step's outputs and summary lines to the runner's files, then empties them. */
async function relay(sandbox, env) {
  const read = async (file) => (await sandbox.runCommand({ cmd: "bash", args: ["-c", `cat ${file} 2>/dev/null; : > ${file}`] })).stdout();
  const outputs = safeOutputs(await read(OUTPUT));
  if (outputs.length && env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${outputs.join("\n")}\n`);
  const summary = (await read(SUMMARY)).split("\n").filter((l) => l.startsWith("- "));
  if (summary.length && env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary.join("\n")}\n`);
}

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @param {any} Sandbox the SDK class (a stand-in in tests)
 */
export async function main([cmd, step], env, Sandbox) {
  switch (cmd) {
    case "create": {
      const script = setupScript(env.GITHUB_SHA);
      const sandbox = await Sandbox.create({ ...credentials(env), name: sandboxName(env), region: REGION, resources: { vcpus: 2 }, timeout: 30 * 60_000, persistent: false });
      // where the machine actually runs, not only what was asked for: no credential goes anywhere else
      if (sandbox.currentSession().region !== REGION) throw new Error("the sandbox is not in the Seoul region");
      console.log(`sandbox ready in ${REGION}, installing tools`);
      await execute(sandbox, { cmd: "bash", args: ["-c", script] });
      return;
    }
    case "run": {
      const command = stepCommand(step, env);
      const sandbox = await Sandbox.get({ ...credentials(env), name: sandboxName(env) });
      let failed;
      await execute(sandbox, command).catch((error) => (failed = error));
      // a failed step keeps its own error even when reading its lines back fails too
      await relay(sandbox, env).catch((error) => { if (!failed) throw error; });
      if (failed) throw failed;
      return;
    }
    case "remove": {
      let sandbox;
      try {
        sandbox = await Sandbox.get({ ...credentials(env), name: sandboxName(env), resume: false });
      } catch (error) {
        if (error?.response?.status === 404) return console.log("no sandbox to remove");
        throw error;
      }
      await sandbox.stop().catch(() => {}); // already stopped is fine; delete is what matters
      await sandbox.delete();
      console.log("sandbox deleted");
      return;
    }
    default: throw new Error("usage: sandbox.mjs create|run <step>|remove");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  import("@vercel/sandbox").then(({ Sandbox }) => main(process.argv.slice(2), process.env, Sandbox)).catch((error) => {
    // our own messages are safe to show; an API error may quote the request (with its variables), so only its status is printed
    const own = error?.constructor === Error && !("code" in error) && !("response" in error);
    console.error(`::error::백업 서버 단계 실패: ${own ? error.message : `외부 오류(${String(error?.response?.status ?? error?.code ?? error?.name ?? "unknown").slice(0, 40)})`}`);
    process.exit(1);
  });
}
