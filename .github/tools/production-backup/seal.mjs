// Encrypts a restore-verified backup folder for the owner's age public keys. The private keys are kept offline by the
// owner and never reach GitHub, so nobody who gets the stored file (or this workflow's secrets) can read it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const sha256 = (/** @type {Uint8Array} */ buf) => createHash("sha256").update(buf).digest("hex");

/** Pure. X25519 age recipients from AGE_RECIPIENTS (comma or space separated). A private key is refused. */
export function recipientsFrom(text) {
  const list = String(text ?? "").split(/[\s,]+/).filter(Boolean);
  if (list.some((r) => /^AGE-SECRET-KEY/i.test(r))) throw new Error("AGE_RECIPIENTS holds a PRIVATE key: remove it and make a new key pair");
  if (!list.length) throw new Error("AGE_RECIPIENTS is empty");
  if (list.some((r) => !/^age1[0-9a-z]{58}$/.test(r))) throw new Error("AGE_RECIPIENTS must hold X25519 age public keys (age1...)");
  return [...new Set(list)];
}

/**
 * tar + age into `<outDir>/backup.tar.age` with `manifest.json` (counts and hashes only). The file is proven readable
 * here with a throwaway key that is added as one more recipient and forgotten with this process: the owner's own key is
 * proven once at activation and in the yearly drill (PRODUCTION-OPS.md 6장).
 */
export async function sealBackup(dir, outDir, { recipients, summary, source, kind }) {
  const { Encrypter, Decrypter, generateX25519Identity, identityToRecipient } = await import("age-encryption");
  if (!fs.existsSync(path.join(dir, "SHA256SUMS"))) throw new Error("not a backup folder (no SHA256SUMS)");
  fs.mkdirSync(outDir, { recursive: true });
  const tar = path.join(outDir, "backup.tar");
  let plain;
  try {
    execFileSync("tar", ["--sort=name", "--owner=0", "--group=0", "--numeric-owner", "-cf", tar, "-C", dir, "."]);
    plain = fs.readFileSync(tar);
  } finally { fs.rmSync(tar, { force: true }); }
  const once = await generateX25519Identity();
  const e = new Encrypter();
  for (const r of [...recipients, await identityToRecipient(once)]) e.addRecipient(r);
  const cipher = Buffer.from(await e.encrypt(plain));
  const d = new Decrypter();
  d.addIdentity(once);
  if (sha256(await d.decrypt(cipher)) !== sha256(plain)) throw new Error("the encrypted file does not decrypt to the same bytes");
  const manifest = { format: 1, kind, createdAt: new Date().toISOString(), source, summary, plaintext: { sha256: sha256(plain), bytes: plain.length }, ciphertext: { sha256: sha256(cipher), bytes: cipher.length }, recipients };
  fs.writeFileSync(path.join(outDir, "backup.tar.age"), cipher);
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 1));
  return manifest;
}

/** Decrypts a stored file with an age identity (owner's drill, self-test) and unpacks it into an empty folder. */
export async function openBackup(cipherFile, outDir, identity) {
  const { Decrypter } = await import("age-encryption");
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw new Error("the output folder is not empty");
  const d = new Decrypter();
  d.addIdentity(String(identity).trim());
  const plain = Buffer.from(await d.decrypt(fs.readFileSync(cipherFile)));
  fs.mkdirSync(outDir, { recursive: true });
  const tar = `${path.resolve(outDir)}.tar`;
  try { fs.writeFileSync(tar, plain, { mode: 0o600 }); execFileSync("tar", ["-xf", tar, "-C", outDir]); }
  finally { fs.rmSync(tar, { force: true }); }
}
