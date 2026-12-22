#!/usr/bin/env node
// Steps of the cloud backup (.github/actions/production-backup, docs/operations/PRODUCTION-OPS.md 3장). Each step gets
// only the credential it needs; the plaintext folder exists on the runner between `dump` and `seal` only.
//
//   dump <dir>                          read Production (backup_reader + Storage S3 key) into <dir>, summary next to it
//   seal <dir> <out> daily|release      encrypt for AGE_RECIPIENTS (no other credential), then delete <dir>
//   publish <out>                       store (BACKUP_STORE), read back, prune (BACKUP_STORE_TOKEN only)
//   list                                names of the stored backups
//   fetch <name> <dir>                  download one stored backup (still encrypted)
//   open <file.tar.age> <dir>           decrypt with the identity file in AGE_IDENTITY_FILE (owner's drill, self-test)
//   keygen <file>                       new key pair: the private key goes to <file>, the public key is printed
import { randomInt } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { dumpBackup } from "./source.mjs";
import { openBackup, recipientsFrom, sealBackup, sha256 } from "./seal.mjs";
import { FILES, kstDay, openStore, publishBackup, tagFor } from "./store.mjs";

const env = process.env;
const output = (/** @type {Record<string, string>} */ o) => { if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, Object.entries(o).map(([k, v]) => `${k}=${v}\n`).join("")); };
const note = (/** @type {string} */ line) => { console.log(line); if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `- ${line}\n`); };

async function main([cmd, ...a]) {
  switch (cmd) {
    case "dump": {
      const summary = await dumpBackup(path.resolve(a[0]));
      fs.writeFileSync(`${path.resolve(a[0])}.summary.json`, JSON.stringify(summary), { mode: 0o600 });
      note(`읽기 전용 스냅샷: 표 ${summary.tables}개, 마지막 마이그레이션 ${summary.lastMigration}`);
      return;
    }
    case "seal": {
      const [dir, out, kind] = a;
      if (!["daily", "release"].includes(kind)) throw new Error("seal: daily or release");
      const recipients = recipientsFrom(env.AGE_RECIPIENTS);
      const summaryFile = `${path.resolve(dir)}.summary.json`;
      const manifest = await sealBackup(path.resolve(dir), path.resolve(out), { recipients, kind, summary: JSON.parse(fs.readFileSync(summaryFile, "utf8")), source: { commit: env.GITHUB_SHA ?? null, run: env.GITHUB_RUN_ID ?? null } });
      fs.rmSync(path.resolve(dir), { recursive: true, force: true });
      fs.rmSync(summaryFile, { force: true });
      note(`암호화(age, 수신자 ${recipients.length}명) 후 복호화 대조 통과, 평문 삭제, 암호문 sha256 ${manifest.ciphertext.sha256.slice(0, 16)}`);
      return;
    }
    case "publish": {
      const out = path.resolve(a[0]);
      const files = Object.fromEntries(FILES.map((n) => [n, fs.readFileSync(path.join(out, n))]));
      const manifest = JSON.parse(files["manifest.json"].toString("utf8"));
      if (manifest.ciphertext.sha256 !== sha256(files["backup.tar.age"])) throw new Error("the sealed file changed since it was encrypted");
      // run id + attempt keep names unique; outside Actions a random number
      const id = env.GITHUB_RUN_ID ? `${env.GITHUB_RUN_ID}${env.GITHUB_RUN_ATTEMPT ?? "1"}` : String(randomInt(1, 2 ** 40));
      const at = new Date();
      const tag = tagFor(at, manifest.kind, id);
      const r = await publishBackup(openStore(env), tag, files, kstDay(at));
      output({ tag, sha256: manifest.ciphertext.sha256 });
      note(`저장·재조회 대조 통과: ${tag} (보관 ${r.kept}개, 정리 ${r.pruned}개${r.refused ? `, 정리 보류 ${r.refused}개: 다음 실행에서 다시 시도` : ""})`);
      // the daily run reports it (a failed run raises the alert); a release is not held up by an old backup
      if (r.overdue && manifest.kind === "daily") throw new Error(`새 백업은 저장됐지만 보관 기한이 지난 백업 ${r.overdue}개를 지우지 못함: 보관소의 삭제 권한과 잠금 규칙 확인`);
      return;
    }
    case "list": console.log((await openStore(env).list()).sort().join("\n")); return;
    case "open": await openBackup(path.resolve(a[0]), path.resolve(a[1]), fs.readFileSync(env.AGE_IDENTITY_FILE ?? "", "utf8").split("\n").find((l) => l.startsWith("AGE-SECRET-KEY-")) ?? ""); console.log("decrypted"); return;
    case "fetch": {
      const store = openStore(env);
      fs.mkdirSync(path.resolve(a[1]), { recursive: true });
      for (const n of FILES) fs.writeFileSync(path.join(path.resolve(a[1]), n), await store.get(a[0], n), { mode: 0o600 });
      console.log(`fetched ${a[0]}`);
      return;
    }
    case "keygen": {
      if (env.GITHUB_ACTIONS && env.MJU_BACKUP_SELFTEST !== "1") throw new Error("make the owner's key on the owner's own device, never in Actions");
      const { generateX25519Identity, identityToRecipient } = await import("age-encryption");
      const identity = await generateX25519Identity();
      fs.writeFileSync(path.resolve(a[0]), `${identity}\n`, { mode: 0o600, flag: "wx" });
      console.log(await identityToRecipient(identity));
      return;
    }
    default: throw new Error("usage: cli.mjs dump|seal|publish|list|fetch|open|keygen");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    // our own messages are safe to show; a driver's message may quote data, so only its code is printed
    const own = error?.constructor === Error && !("code" in error) && !("severity" in error);
    console.error(`::error::백업 단계 실패: ${own ? error.message : `외부 오류(${String(error?.code ?? error?.name ?? "unknown").slice(0, 40)})`}`);
    process.exit(1);
  });
}
