import { describe, expect, it } from "vitest";
import { decryptDraftBytes, encryptDraftBytes } from "./deferredDraft";

describe("encrypted browser draft", () => {
  it("round trips text and binary photo bytes, with a fresh IV on each save", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const bytes = new TextEncoder().encode("개인 작성 내용\u0000사진");
    const first = await encryptDraftBytes(key, bytes.buffer);
    const second = await encryptDraftBytes(key, bytes.buffer);
    expect(first.iv).not.toEqual(second.iv);
    expect(new Uint8Array(await decryptDraftBytes(key, first))).toEqual(bytes);
    expect(new TextDecoder().decode(first.data)).not.toContain("개인 작성 내용");
  });
  it("rejects a different tab's key and modified ciphertext", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const other = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const cipher = await encryptDraftBytes(key, new Uint8Array([0, 255, 12]).buffer);
    await expect(decryptDraftBytes(other, cipher)).rejects.toThrow();
    new Uint8Array(cipher.data)[0] ^= 1;
    await expect(decryptDraftBytes(key, cipher)).rejects.toThrow();
  });
});
