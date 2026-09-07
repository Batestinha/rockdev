import {
  RockdevOfflineSyncBatchV1Schema,
  RockdevOfflineSyncBatchV2Schema,
  RockdevOfflineSyncBatchV3Schema,
  RockdevOfflineWorkspaceManifestV1Schema,
  RockdevOfflineWorkspaceManifestV2Schema,
  RockdevOfflineWorkspaceManifestV3Schema,
  RockdevOfflineWorkspaceManifestV4Schema,
  RockdevOfflineWorkspaceManifestV5Schema,
  RockdevPlaceMediaResponseSchema,
  RockdevSiteListResponseSchema,
  RockdevSiteMediaResponseSchema,
  type RockdevOfflineSyncBatchV1,
  type RockdevOfflineSyncBatchV2,
  type RockdevOfflineSyncBatchV3,
  type RockdevOfflineWorkspaceManifestV1,
  type RockdevOfflineWorkspaceManifestV2,
  type RockdevOfflineWorkspaceManifestV3,
  type RockdevOfflineWorkspaceManifestV4,
  type RockdevOfflineWorkspaceManifestV5,
  type RockdevPlaceMediaResponse,
  type RockdevSiteListResponse,
  type RockdevSiteMediaResponse,
} from "@topomare/rockdev-contracts";

const DATABASE_NAME = "topomare-rockdev-offline-v1";
const DATABASE_VERSION = 1;
const KEY_ID = "primary";
const PBKDF2_ITERATIONS = 600_000;

interface WrappedWorkspaceKey {
  id: typeof KEY_ID;
  salt: ArrayBuffer;
  iv: ArrayBuffer;
  wrappedKey: ArrayBuffer;
  iterations: typeof PBKDF2_ITERATIONS;
  createdAt: string;
}

interface EncryptedRecord {
  id: string;
  iv: ArrayBuffer;
  ciphertext: ArrayBuffer;
  updatedAt: string;
}

interface QueueIndex {
  id: string;
  createdAt: string;
  submissionState?: "NEVER_ATTEMPTED" | "SUBMISSION_ATTEMPTED";
}

export interface RockdevOfflineSnapshot {
  identity: { id: string; displayName: string };
  workspace: RockdevOfflineWorkspace;
  sites: RockdevSiteListResponse;
  mediaBySite: Record<string, RockdevSiteMediaResponse>;
  mediaByPlace: Record<string, RockdevPlaceMediaResponse>;
  cachedAt: string;
}

export type RockdevOfflineWorkspace =
  | RockdevOfflineWorkspaceManifestV1
  | RockdevOfflineWorkspaceManifestV2
  | RockdevOfflineWorkspaceManifestV3
  | RockdevOfflineWorkspaceManifestV4
  | RockdevOfflineWorkspaceManifestV5;

export type RockdevQueuedOfflineBatch =
  | RockdevOfflineSyncBatchV1
  | RockdevOfflineSyncBatchV2
  | RockdevOfflineSyncBatchV3;

function parseOfflineWorkspace(value: unknown): RockdevOfflineWorkspace {
  const v5 = RockdevOfflineWorkspaceManifestV5Schema.safeParse(value);
  if (v5.success) return v5.data;
  const v4 = RockdevOfflineWorkspaceManifestV4Schema.safeParse(value);
  if (v4.success) return v4.data;
  const latest = RockdevOfflineWorkspaceManifestV3Schema.safeParse(value);
  if (latest.success) return latest.data;
  const current = RockdevOfflineWorkspaceManifestV2Schema.safeParse(value);
  return current.success ? current.data : RockdevOfflineWorkspaceManifestV1Schema.parse(value);
}

export interface RockdevOfflineStorageCapabilities {
  secureContext: boolean;
  serviceWorker: boolean;
  cacheStorage: boolean;
  indexedDb: boolean;
  webCrypto: boolean;
  opfs: boolean;
  quota: boolean;
}

export type RockdevOfflinePersistence = "PERSISTENT" | "BEST_EFFORT";

export function supportsRockdevOfflineCapabilities(
  capabilities: RockdevOfflineStorageCapabilities,
): boolean {
  return Object.values(capabilities).every(Boolean);
}

export function rockdevOfflineStorageCapabilities(): RockdevOfflineStorageCapabilities {
  return {
    secureContext: window.isSecureContext,
    serviceWorker: typeof navigator.serviceWorker !== "undefined",
    cacheStorage: typeof window.caches !== "undefined",
    indexedDb: typeof indexedDB !== "undefined",
    webCrypto: crypto?.subtle !== undefined,
    opfs: typeof navigator.storage?.getDirectory === "function",
    quota: typeof navigator.storage?.estimate === "function",
  };
}

function requestPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionPromise(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
}

async function openDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
  request.onupgradeneeded = () => {
    const database = request.result;
    if (!database.objectStoreNames.contains("keys")) database.createObjectStore("keys", { keyPath: "id" });
    if (!database.objectStoreNames.contains("records")) database.createObjectStore("records", { keyPath: "id" });
    if (!database.objectStoreNames.contains("queue")) database.createObjectStore("queue", { keyPath: "id" });
    if (!database.objectStoreNames.contains("settings")) database.createObjectStore("settings", { keyPath: "id" });
  };
  return requestPromise(request);
}

async function derivePinKey(pin: string, salt: ArrayBuffer, iterations: number): Promise<CryptoKey> {
  if (!/^[0-9]{6,12}$/u.test(pin)) {
    throw new Error("RockDev offline PIN must contain 6 to 12 digits");
  }
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

async function readWrappedKey(database: IDBDatabase): Promise<WrappedWorkspaceKey | undefined> {
  const transaction = database.transaction("keys", "readonly");
  const done = transactionPromise(transaction);
  const value = await requestPromise(transaction.objectStore("keys").get(KEY_ID));
  await done;
  return value as WrappedWorkspaceKey | undefined;
}

export function supportsRockdevOfflineStorage(): boolean {
  return supportsRockdevOfflineCapabilities(rockdevOfflineStorageCapabilities());
}

export async function probeRockdevOfflineStorage(): Promise<boolean> {
  if (!supportsRockdevOfflineStorage()) return false;
  const probeName = `.rockdev-capability-${crypto.randomUUID()}`;
  let root: FileSystemDirectoryHandle | undefined;
  try {
    root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(probeName, { create: true });
    const writable = await handle.createWritable();
    await writable.write(new Uint8Array([0x52, 0x44, 0x4f, 0x31]));
    await writable.close();
    const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
    if (bytes.length !== 4 || bytes.some((value, index) => value !== [0x52, 0x44, 0x4f, 0x31][index])) {
      return false;
    }
    const database = await openDatabase();
    database.close();
    await navigator.storage.estimate();
    return true;
  } catch {
    return false;
  } finally {
    await root?.removeEntry(probeName).catch(() => undefined);
  }
}

export async function requestRockdevOfflinePersistence(): Promise<RockdevOfflinePersistence> {
  if (!await probeRockdevOfflineStorage()) {
    throw new Error("Protected offline storage is unavailable in this browser context");
  }
  if (typeof navigator.storage.persisted === "function" && await navigator.storage.persisted()) {
    return "PERSISTENT";
  }
  if (typeof navigator.storage.persist === "function" && await navigator.storage.persist()) {
    return "PERSISTENT";
  }
  return "BEST_EFFORT";
}

export async function hasRockdevOfflineWorkspace(): Promise<boolean> {
  if (!supportsRockdevOfflineStorage()) return false;
  const database = await openDatabase();
  try { return (await readWrappedKey(database)) !== undefined; }
  finally { database.close(); }
}

export class RockdevEncryptedOfflineStore {
  private constructor(
    private readonly database: IDBDatabase,
    private readonly encryptionKey: CryptoKey,
  ) {}

  static async create(pin: string): Promise<RockdevEncryptedOfflineStore> {
    const database = await openDatabase();
    if (await readWrappedKey(database)) {
      database.close();
      throw new Error("RockDev offline workspace is already configured");
    }
    const workspaceKey = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"],
    );
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const pinKey = await derivePinKey(pin, salt.buffer, PBKDF2_ITERATIONS);
    const wrappedKey = await crypto.subtle.wrapKey("raw", workspaceKey, pinKey, {
      name: "AES-GCM",
      iv,
    });
    const transaction = database.transaction("keys", "readwrite");
    transaction.objectStore("keys").add({
      id: KEY_ID,
      salt: salt.buffer,
      iv: iv.buffer,
      wrappedKey,
      iterations: PBKDF2_ITERATIONS,
      createdAt: new Date().toISOString(),
    } satisfies WrappedWorkspaceKey);
    await transactionPromise(transaction);
    return new RockdevEncryptedOfflineStore(database, workspaceKey);
  }

  static async unlock(pin: string): Promise<RockdevEncryptedOfflineStore> {
    const database = await openDatabase();
    try {
      const wrapped = await readWrappedKey(database);
      if (!wrapped) throw new Error("RockDev offline workspace is not configured");
      const pinKey = await derivePinKey(pin, wrapped.salt, wrapped.iterations);
      const workspaceKey = await crypto.subtle.unwrapKey(
        "raw",
        wrapped.wrappedKey,
        pinKey,
        { name: "AES-GCM", iv: wrapped.iv },
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
      return new RockdevEncryptedOfflineStore(database, workspaceKey);
    } catch {
      database.close();
      throw new Error("RockDev offline PIN is incorrect or the workspace is damaged");
    }
  }

  close(): void {
    this.database.close();
  }

  async saveSnapshot(snapshot: RockdevOfflineSnapshot): Promise<void> {
    const validated: RockdevOfflineSnapshot = {
      identity: {
        id: snapshot.identity.id,
        displayName: snapshot.identity.displayName,
      },
      workspace: parseOfflineWorkspace(snapshot.workspace),
      sites: RockdevSiteListResponseSchema.parse(snapshot.sites),
      mediaBySite: Object.fromEntries(Object.entries(snapshot.mediaBySite).map(
        ([siteId, media]) => [siteId, RockdevSiteMediaResponseSchema.parse(media)],
      )),
      mediaByPlace: Object.fromEntries(Object.entries(snapshot.mediaByPlace).map(
        ([placeId, media]) => [placeId, RockdevPlaceMediaResponseSchema.parse(media)],
      )),
      cachedAt: snapshot.cachedAt,
    };
    await this.putEncrypted("snapshot", validated);
  }

  async loadSnapshot(): Promise<RockdevOfflineSnapshot | undefined> {
    const value = await this.getEncrypted("snapshot");
    if (value === undefined) return undefined;
    const candidate = value as RockdevOfflineSnapshot;
    return {
      identity: {
        id: String(candidate.identity.id),
        displayName: String(candidate.identity.displayName),
      },
      workspace: parseOfflineWorkspace(candidate.workspace),
      sites: RockdevSiteListResponseSchema.parse(candidate.sites),
      mediaBySite: Object.fromEntries(Object.entries(candidate.mediaBySite ?? {}).map(
        ([siteId, media]) => [siteId, RockdevSiteMediaResponseSchema.parse(media)],
      )),
      mediaByPlace: Object.fromEntries(Object.entries(candidate.mediaByPlace ?? {}).map(
        ([placeId, media]) => [placeId, RockdevPlaceMediaResponseSchema.parse(media)],
      )),
      cachedAt: String(candidate.cachedAt),
    };
  }

  async enqueue(batchInput: RockdevQueuedOfflineBatch): Promise<void> {
    const batch = batchInput.schemaVersion === 3
      ? RockdevOfflineSyncBatchV3Schema.parse(batchInput)
      : batchInput.schemaVersion === 2
        ? RockdevOfflineSyncBatchV2Schema.parse(batchInput)
        : RockdevOfflineSyncBatchV1Schema.parse(batchInput);
    await this.putEncrypted(`queue:${batch.batchId}`, batch);
    const transaction = this.database.transaction("queue", "readwrite");
    transaction.objectStore("queue").put({
      id: batch.batchId,
      createdAt: batch.createdAt,
      submissionState: batch.schemaVersion === 1 ? "NEVER_ATTEMPTED" : batch.submissionState,
    } satisfies QueueIndex);
    await transactionPromise(transaction);
  }

  async pendingBatches(): Promise<RockdevQueuedOfflineBatch[]> {
    const transaction = this.database.transaction("queue", "readonly");
    const done = transactionPromise(transaction);
    const indexes = await requestPromise(transaction.objectStore("queue").getAll()) as QueueIndex[];
    await done;
    const batches = await Promise.all(indexes
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map(async (index) => {
        const value = await this.getEncrypted(`queue:${index.id}`);
        const v3 = RockdevOfflineSyncBatchV3Schema.safeParse(value);
        if (v3.success) return v3.data;
        const v2 = RockdevOfflineSyncBatchV2Schema.safeParse(value);
        return v2.success ? v2.data : RockdevOfflineSyncBatchV1Schema.parse(value);
      }));
    return batches;
  }

  async markBatchSubmissionAttempted(batchId: string): Promise<void> {
    const transaction = this.database.transaction("queue", "readwrite");
    const done = transactionPromise(transaction);
    const store = transaction.objectStore("queue");
    const current = await requestPromise(store.get(batchId)) as QueueIndex | undefined;
    if (!current) {
      transaction.abort();
      throw new Error("Offline batch disappeared before submission");
    }
    store.put({ ...current, submissionState: "SUBMISSION_ATTEMPTED" } satisfies QueueIndex);
    await done;
  }

  async acknowledgeBatch(batchId: string): Promise<void> {
    const transaction = this.database.transaction(["queue", "records"], "readwrite");
    transaction.objectStore("queue").delete(batchId);
    transaction.objectStore("records").delete(`queue:${batchId}`);
    await transactionPromise(transaction);
  }

  async setMobileDataAllowed(allowed: boolean): Promise<void> {
    const transaction = this.database.transaction("settings", "readwrite");
    transaction.objectStore("settings").put({ id: "mobile-data", allowed });
    await transactionPromise(transaction);
  }

  async mobileDataAllowed(): Promise<boolean> {
    const transaction = this.database.transaction("settings", "readonly");
    const done = transactionPromise(transaction);
    const setting = await requestPromise(transaction.objectStore("settings").get("mobile-data")) as
      { allowed?: unknown } | undefined;
    await done;
    return setting?.allowed === true;
  }

  async nextBatchIdentity(): Promise<{ deviceId: string; sequence: number }> {
    const transaction = this.database.transaction("settings", "readwrite");
    const done = transactionPromise(transaction);
    const store = transaction.objectStore("settings");
    const current = await requestPromise(store.get("device-sequence")) as
      { id: "device-sequence"; deviceId: string; sequence: number } | undefined;
    const deviceId = current?.deviceId ?? crypto.randomUUID();
    const sequence = (current?.sequence ?? 0) + 1;
    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      transaction.abort();
      throw new Error("RockDev offline device sequence is exhausted");
    }
    store.put({ id: "device-sequence", deviceId, sequence });
    await done;
    return { deviceId, sequence };
  }

  async putProtectedObject(objectId: string, bytes: Uint8Array): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      this.encryptionKey,
      Uint8Array.from(bytes),
    );
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle("rockdev-protected-v1", { create: true });
    const handle = await directory.getFileHandle(`${objectId}.enc`, { create: true });
    const writable = await handle.createWritable();
    const header = new Uint8Array(16);
    header.set([0x52, 0x44, 0x4f, 0x31], 0);
    header.set(iv, 4);
    await writable.write(header);
    await writable.write(new Uint8Array(ciphertext));
    await writable.close();
  }

  async getProtectedObject(objectId: string): Promise<Uint8Array | undefined> {
    try {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle("rockdev-protected-v1");
      const handle = await directory.getFileHandle(`${objectId}.enc`);
      const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
      if (bytes.length < 17 || bytes[0] !== 0x52 || bytes[1] !== 0x44 || bytes[2] !== 0x4f || bytes[3] !== 0x31) {
        throw new Error("invalid protected-object header");
      }
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes.slice(4, 16) },
        this.encryptionKey,
        bytes.slice(16),
      );
      return new Uint8Array(plaintext);
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return undefined;
      throw error;
    }
  }

  private async putEncrypted(id: string, value: unknown): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(JSON.stringify(value));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      this.encryptionKey,
      plaintext,
    );
    const transaction = this.database.transaction("records", "readwrite");
    transaction.objectStore("records").put({
      id,
      iv: iv.buffer,
      ciphertext,
      updatedAt: new Date().toISOString(),
    } satisfies EncryptedRecord);
    await transactionPromise(transaction);
  }

  private async getEncrypted(id: string): Promise<unknown | undefined> {
    const transaction = this.database.transaction("records", "readonly");
    const done = transactionPromise(transaction);
    const record = await requestPromise(transaction.objectStore("records").get(id)) as
      EncryptedRecord | undefined;
    await done;
    if (!record) return undefined;
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: record.iv },
      this.encryptionKey,
      record.ciphertext,
    );
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  }
}
