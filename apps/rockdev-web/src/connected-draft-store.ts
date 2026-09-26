/** A separate, device-bound journal for edits made while signed in. */
const DATABASE = "topomare-rockdev-connected-drafts-v1";
const MAX_DRAFT_BYTES = 128 * 1024;

export interface ConnectedFieldDraft {
  value: unknown;
  baseRevision?: number | undefined;
  mutationId: string;
  leaseId?: string | undefined;
}

export interface ConnectedFieldTarget {
  actorId: string;
  recordKind: "PLACE" | "PROBLEM";
  recordId: string;
  fieldKey: string;
}

interface EncryptedDraft {
  id: string;
  iv: ArrayBuffer;
  ciphertext: ArrayBuffer;
  mutationId: string;
}

function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () => reject(value.error ?? new Error("Browser storage request failed"));
  });
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Browser storage transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("Browser storage transaction failed"));
  });
}

function draftId(target: ConnectedFieldTarget): string {
  return [target.actorId, target.recordKind, target.recordId, target.fieldKey].join(":");
}

let databasePromise: Promise<IDBDatabase> | undefined;
async function database(): Promise<IDBDatabase> {
  databasePromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open(DATABASE, 1);
    opening.onupgradeneeded = () => {
      const db = opening.result;
      db.createObjectStore("keys");
      db.createObjectStore("drafts", { keyPath: "id" });
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error ?? new Error("Could not open browser storage"));
    opening.onblocked = () => reject(new Error("Another Rockdev tab is blocking draft storage"));
  }).catch(error => { databasePromise = undefined; throw error; });
  return databasePromise;
}

let keyPromise: Promise<CryptoKey> | undefined;
async function deviceKey(db: IDBDatabase): Promise<CryptoKey> {
  keyPromise ??= (async () => {
    const existing = await request(db.transaction("keys").objectStore("keys").get("device")) as CryptoKey | undefined;
    if (existing) return existing;
    const generated = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false,
      ["encrypt", "decrypt"]) as CryptoKey;
    const transaction = db.transaction("keys", "readwrite", { durability: "strict" });
    const store = transaction.objectStore("keys");
    // The transaction's read and write are serialized with other tabs creating the key.
    const winner = await request(store.get("device")) as CryptoKey | undefined;
    if (!winner) store.put(generated, "device");
    await finished(transaction);
    return winner ?? generated;
  })().catch(error => { keyPromise = undefined; throw error; });
  return keyPromise;
}

const writes = new Map<string, Promise<unknown>>();
function ordered<T>(id: string, action: () => Promise<T>): Promise<T> {
  const previous = writes.get(id) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(action);
  writes.set(id, result);
  void result.finally(() => { if (writes.get(id) === result) writes.delete(id); }).catch(() => undefined);
  return result;
}

/** Resolves only after the browser commits the encrypted record. */
export async function saveConnectedDraft(target: ConnectedFieldTarget, draft: ConnectedFieldDraft): Promise<void> {
  return ordered(draftId(target), () => writeDraft(target, draft));
}

async function writeDraft(target: ConnectedFieldTarget, draft: ConnectedFieldDraft): Promise<void> {
  const db = await database();
  const key = await deviceKey(db);
  const id = draftId(target);
  const plaintext = new TextEncoder().encode(JSON.stringify(draft));
  if (plaintext.byteLength > MAX_DRAFT_BYTES) throw new Error("This draft is too large for protected browser storage");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv,
    additionalData: new TextEncoder().encode(id) }, key, plaintext);
  const transaction = db.transaction("drafts", "readwrite", { durability: "strict" });
  transaction.objectStore("drafts").put({ id, iv: iv.buffer, ciphertext, mutationId: draft.mutationId } satisfies EncryptedDraft);
  await finished(transaction);
}

export async function readConnectedDraft(target: ConnectedFieldTarget): Promise<ConnectedFieldDraft | undefined> {
  const id = draftId(target);
  await writes.get(id)?.catch(() => undefined);
  const db = await database();
  const record = await request(db.transaction("drafts").objectStore("drafts").get(id)) as EncryptedDraft | undefined;
  if (!record) return undefined;
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(record.iv),
    additionalData: new TextEncoder().encode(id) }, await deviceKey(db), record.ciphertext);
  const draft = JSON.parse(new TextDecoder().decode(plaintext)) as ConnectedFieldDraft;
  if (!draft || typeof draft.mutationId !== "string" || draft.mutationId !== record.mutationId || !("value" in draft)
    || (draft.leaseId !== undefined && (typeof draft.leaseId !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(draft.leaseId)))) {
    throw new Error("The saved Rockdev draft is damaged; it has been retained for recovery");
  }
  return draft;
}

/** Never deletes a newer edit after an older server acknowledgement. */
export async function clearConnectedDraft(target: ConnectedFieldTarget, mutationId: string): Promise<boolean> {
  return ordered(draftId(target), () => deleteDraft(target, mutationId));
}

async function deleteDraft(target: ConnectedFieldTarget, mutationId: string): Promise<boolean> {
  const db = await database();
  const transaction = db.transaction("drafts", "readwrite", { durability: "strict" });
  const store = transaction.objectStore("drafts");
  const previous = await request(store.get(draftId(target))) as EncryptedDraft | undefined;
  const matched = previous?.mutationId === mutationId;
  if (matched) store.delete(draftId(target));
  await finished(transaction);
  return matched;
}
