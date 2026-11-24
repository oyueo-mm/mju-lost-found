// Photos never leave the browser before authenticated submission. IndexedDB
// holds ciphertext; the decryption key exists only in this tab's sessionStorage.
import type { PostDraft, DraftBoard } from "./postDraft";
import { DRAFT_TTL_MS } from "./postDraft";

const PREFIX = "mju-find:deferred:v1:";
type Handle = { id: string; key: string; owner: number | null; authenticating: boolean; expires: number };
type Cipher = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
type RecordValue = { expires: number; fields: Cipher; photos: Cipher[] };
const queues = new Map<string, Promise<unknown>>();
const encryptedFiles = new WeakMap<File, Map<string, Promise<Cipher>>>();

function handle(board: DraftBoard): Handle | null {
  const raw = sessionStorage.getItem(PREFIX + board);
  if (!raw) return null;
  const h = JSON.parse(raw) as Handle;
  if (h.expires < Date.now()) { sessionStorage.removeItem(PREFIX + board); return null; }
  return h;
}
function remember(board: DraftBoard, h: Handle) { sessionStorage.setItem(PREFIX + board, JSON.stringify(h)); }
async function keyOf(h: Handle) {
  return crypto.subtle.importKey("raw", Uint8Array.from(atob(h.key), c => c.charCodeAt(0)), "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function encryptDraftBytes(key: CryptoKey, bytes: ArrayBuffer): Promise<Cipher> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, data: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes) };
}
export async function decryptDraftBytes(key: CryptoKey, cipher: Cipher) {
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: cipher.iv }, key, cipher.data);
}
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("mju-find-deferred-v1", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts");
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("draft storage blocked"));
    request.onsuccess = () => resolve(request.result);
  });
}
async function access<T>(task: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("drafts", "readwrite");
      // Sweep ciphertext abandoned when a tab closed. No key can recover it.
      const cursor = tx.objectStore("drafts").openCursor();
      cursor.onsuccess = () => { const c = cursor.result; if (c) { if (c.value.expires < Date.now()) c.delete(); c.continue(); } };
      const request = task(tx.objectStore("drafts"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}
function serial<T>(board: DraftBoard, task: () => Promise<T>): Promise<T> {
  const next = (queues.get(board) ?? Promise.resolve()).catch(() => {}).then(task);
  queues.set(board, next);
  return next;
}
export function saveDeferredDraft(board: DraftBoard, owner: number | null, draft: PostDraft, photos: File[], authenticating = false): Promise<void> {
  return serial(board, async () => {
    let h = handle(board);
    if (h && h.owner !== owner) throw new Error("draft owner changed");
    if (!h) {
      h = { id: crypto.randomUUID(), key: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))), owner, authenticating, expires: Date.now() + DRAFT_TTL_MS };
      remember(board, h);
    }
    h.authenticating = authenticating || h.authenticating;
    remember(board, h);
    const key = await keyOf(h);
    const fields = await encryptDraftBytes(key, new TextEncoder().encode(JSON.stringify({ draft, photos: photos.map(file => ({ name: file.name, type: file.type, modified: file.lastModified })) })).buffer);
    const photoRecords = await Promise.all(photos.map(async file => {
      let cache = encryptedFiles.get(file);
      if (!cache) { cache = new Map(); encryptedFiles.set(file, cache); }
      let cipher = cache.get(h!.id);
      if (!cipher) { cipher = file.arrayBuffer().then(bytes => encryptDraftBytes(key, bytes)); cache.set(h!.id, cipher); }
      return await cipher;
    }));
    await access(store => store.put({ expires: h!.expires, fields, photos: photoRecords } satisfies RecordValue, h!.id));
  });
}
export function readDeferredDraft(board: DraftBoard, owner: number | null) {
  return serial(board, async () => {
    const h = handle(board);
    if (!h) return null;
    // An anonymous draft may cross the account boundary only after its own
    // explicit login request. A bound draft never crosses to another account.
    if (h.owner !== owner && !(h.owner === null && owner !== null && h.authenticating)) {
      sessionStorage.removeItem(PREFIX + board);
      await access(store => store.delete(h.id));
      return null;
    }
    const record = await access(store => store.get(h.id)) as RecordValue | undefined;
    if (!record) return null;
    const key = await keyOf(h);
    const payload = JSON.parse(new TextDecoder().decode(await decryptDraftBytes(key, record.fields))) as { draft: PostDraft; photos: { name: string; type: string; modified: number }[] };
    const photos = await Promise.all(record.photos.map(async (p, index) => new File([await decryptDraftBytes(key, p)], payload.photos[index].name, { type: payload.photos[index].type, lastModified: payload.photos[index].modified })));
    const authenticated = h.owner === null && owner !== null && h.authenticating;
    h.owner = owner;
    h.authenticating = false;
    remember(board, h);
    return { draft: payload.draft, photos, authenticated };
  });
}
export function clearDeferredDraft(board: DraftBoard): Promise<void> {
  return serial(board, async () => {
    const h = handle(board);
    sessionStorage.removeItem(PREFIX + board); // destroy the key even if IDB fails
    if (h) await access(store => store.delete(h.id));
  });
}
export function sweepDeferredDrafts(owner: number | null) {
  for (const board of ["lost", "found"] as const) {
    try {
      const h = handle(board);
      if (h && h.owner !== owner && !(h.owner === null && h.authenticating)) void clearDeferredDraft(board).catch(() => {});
    } catch { /* unavailable storage */ }
  }
}
