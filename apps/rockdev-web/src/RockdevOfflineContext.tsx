import {
  ROCKDEV_OFFLINE_SYNC_V6_CONTRACT,
  RockdevOfflineOperationV6Schema,
  type RockdevOfflineObjectManifestV1,
  type RockdevOfflineOperationV6,
  type RockdevOfflineSyncBatchV6,
  type RockdevPlaceMediaResponse,
} from "@topomare/rockdev-contracts";
import type { BrowserSession } from "@topomare/rockdev-web-ui";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  loadOfflineBatchStatus,
  loadOfflineWorkspace,
  submitOfflineBatch,
  uploadOfflineObject,
} from "./offline-api.js";
import {
  RockdevEncryptedOfflineStore,
  isTerminalOfflineReceipt,
  type RockdevOfflineQueueEntry,
  hasRockdevOfflineWorkspace,
  probeRockdevOfflineStorage,
  requestRockdevOfflinePersistence,
  type RockdevOfflinePersistence,
  type RockdevQueuedOfflineBatch,
  type RockdevOfflineSnapshot,
  type RockdevOfflineWorkspace,
} from "./offline-storage.js";

interface QueuedObject {
  manifest: RockdevOfflineObjectManifestV1;
  bytes: Uint8Array;
}

interface RockdevOfflineController {
  supported: boolean;
  checkingSupport: boolean;
  persistence?: RockdevOfflinePersistence;
  online: boolean;
  configured: boolean;
  unlocked: boolean;
  snapshot?: RockdevOfflineSnapshot;
  pendingCount: number;
  queue: RockdevOfflineQueueEntry[];
  discardBatch(batchId: string): Promise<void>;
  syncing: boolean;
  status?: string;
  setup(pin: string): Promise<void>;
  unlock(pin: string): Promise<void>;
  lock(): void;
  cacheWorkspace(): Promise<void>;
  cachePlaceMedia(placeId: string, media: RockdevPlaceMediaResponse): Promise<void>;
  cacheProtectedObject(objectId: string, bytes: Uint8Array): Promise<void>;
  protectedObject(objectId: string): Promise<Uint8Array | undefined>;
  queueOperations(
    operations: RockdevOfflineOperationV6[],
    objects?: QueuedObject[],
  ): Promise<RockdevQueuedOfflineBatch>;
  sync(): Promise<void>;
  setMobileDataAllowed(allowed: boolean): Promise<void>;
}

const OfflineContext = createContext<RockdevOfflineController | undefined>(undefined);

export function RockdevOfflineProvider({
  session,
  initialStore,
  initialSnapshot,
  children,
}: {
  session: BrowserSession;
  initialStore?: RockdevEncryptedOfflineStore;
  initialSnapshot?: RockdevOfflineSnapshot;
  children: ReactNode;
}) {
  const [supported, setSupported] = useState(initialStore !== undefined);
  const [checkingSupport, setCheckingSupport] = useState(initialStore === undefined);
  const [persistence, setPersistence] = useState<RockdevOfflinePersistence>();
  const storeRef = useRef<RockdevEncryptedOfflineStore | undefined>(initialStore);
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [configured, setConfigured] = useState(initialStore !== undefined);
  const [unlocked, setUnlocked] = useState(initialStore !== undefined);
  const [online, setOnline] = useState(navigator.onLine);
  const [queue, setQueue] = useState<RockdevOfflineQueueEntry[]>([]);
  const pendingCount = queue.filter((entry) => !isTerminalOfflineReceipt(entry.receipt)).length;
  const syncInProgress = useRef(false);
  const [syncing, setSyncing] = useState(false);
  const [status, setStatus] = useState<string>();

  const refreshPending = useCallback(async () => {
    const store = storeRef.current;
    const entries = store ? await store.queueEntries() : [];
    if (storeRef.current === store) setQueue(entries);
  }, []);

  useEffect(() => {
    const becameOnline = () => setOnline(true);
    const becameOffline = () => setOnline(false);
    window.addEventListener("online", becameOnline);
    window.addEventListener("offline", becameOffline);
    return () => {
      window.removeEventListener("online", becameOnline);
      window.removeEventListener("offline", becameOffline);
    };
  }, []);

  useEffect(() => {
    if (initialStore) return;
    let active = true;
    void probeRockdevOfflineStorage().then((available) => {
      if (!active) return;
      setSupported(available);
      setCheckingSupport(false);
    });
    return () => { active = false; };
  }, [initialStore]);

  useEffect(() => {
    if (!supported || initialStore) return;
    void hasRockdevOfflineWorkspace().then(setConfigured);
  }, [initialStore, supported]);

  useEffect(() => { void refreshPending().catch((error: unknown) => setStatus(
    error instanceof Error ? error.message : "Could not read the offline queue",
  )); }, [refreshPending, unlocked]);

  const saveSnapshot = useCallback(async (
    workspace: RockdevOfflineWorkspace,
    mediaByPlace: Record<string, RockdevPlaceMediaResponse>,
  ) => {
    const next: RockdevOfflineSnapshot = {
      identity: session.user,
      workspace,
      mediaByPlace,
      cachedAt: new Date().toISOString(),
    };
    const store = storeRef.current;
    if (!store) return;
    await store.saveSnapshot(next);
    if (storeRef.current === store) setSnapshot(next);
  }, [session.user]);

  const setup = useCallback(async (pin: string) => {
    if (!supported) throw new Error("Encrypted offline storage is unavailable in this browser");
    const storagePersistence = await requestRockdevOfflinePersistence();
    setPersistence(storagePersistence);
    // Fetch the request-bound assignment before persisting a device key. A failed
    // Platform/API request must never leave behind a configured-but-empty vault.
    const workspace = await loadOfflineWorkspace();
    const store = await RockdevEncryptedOfflineStore.create(pin);
    storeRef.current = store;
    setConfigured(true);
    setUnlocked(true);
    await saveSnapshot(workspace, {});
    setStatus(storagePersistence === "PERSISTENT"
      ? "Offline workspace saved in persistent browser storage"
      : "Offline workspace saved; this browser may evict it under storage pressure");
  }, [saveSnapshot, supported]);

  const unlock = useCallback(async (pin: string) => {
    const store = await RockdevEncryptedOfflineStore.unlock(pin);
    try {
      const cached = await store.loadSnapshot();
      if (!cached || cached.identity.id !== session.user.id) {
        throw new Error("This offline workspace belongs to another Topomare account");
      }
      storeRef.current = store;
      setSnapshot(cached);
      setConfigured(true);
      setUnlocked(true);
      if (cached.workspace.mapCatalog === null) setStatus("Saved places and queued work are available. Connect to refresh the map.");
    } catch (error) {
      store.close();
      throw error;
    }
  }, [session.user.id]);

  const lock = useCallback(() => {
    storeRef.current?.close();
    storeRef.current = undefined;
    setUnlocked(false);
    setSnapshot(undefined);
    setQueue([]);
  }, []);

  const cacheWorkspace = useCallback(async () => {
    if (!storeRef.current || !navigator.onLine) return;
    await saveSnapshot(await loadOfflineWorkspace(), snapshot?.mediaByPlace ?? {});
  }, [saveSnapshot, snapshot?.mediaByPlace]);

  const cachePlaceMedia = useCallback(async (
    placeId: string,
    media: RockdevPlaceMediaResponse,
  ) => {
    if (!snapshot || !storeRef.current) return;
    await saveSnapshot(snapshot.workspace, {
      ...snapshot.mediaByPlace,
      [placeId]: media,
    });
  }, [saveSnapshot, snapshot]);

  const queueOperations = useCallback(async (
    operations: RockdevOfflineOperationV6[],
    objects: QueuedObject[] = [],
  ) => {
    const store = storeRef.current;
    const current = snapshot;
    if (!store || !current) throw new Error("Unlock RockDev offline access before editing without a connection");
    if (current.workspace.schemaVersion !== 9) {
      throw new Error("Connect and refresh this saved workspace before creating new field work. Existing queued changes remain available.");
    }
    if (current.workspace.projectId === null || current.workspace.projectVersion === null) {
      throw new Error("Connect a field project to queue place changes. Saved maps remain available offline.");
    }
    const identity = await store.nextBatchIdentity();
    const shared = {
      batchId: crypto.randomUUID(), ...identity, projectId: current.workspace.projectId,
      baseProjectVersion: current.workspace.projectVersion, createdAt: new Date().toISOString(),
      objects: objects.map((object) => object.manifest),
    };
    const batch: RockdevOfflineSyncBatchV6 = {
      schemaVersion: 6,
      contract: ROCKDEV_OFFLINE_SYNC_V6_CONTRACT,
      fieldSchemaVersion: "rockdev-field-v5",
      ...shared,
      submissionState: "NEVER_ATTEMPTED",
      operations: operations.map((operation) => RockdevOfflineOperationV6Schema.parse(operation)),
    };
    for (const object of objects) await store.putProtectedObject(object.manifest.objectId, object.bytes);
    await store.enqueue(batch);
    setStatus(`${operations.length} offline change${operations.length === 1 ? "" : "s"} queued`);
    // The encrypted batch has committed. A failed display refresh must not invite a duplicate enqueue.
    await refreshPending().catch(() => setStatus("Your change was saved in the encrypted queue. Its displayed status could not be refreshed."));
    return batch;
  }, [refreshPending, snapshot]);

  const cacheProtectedObject = useCallback(async (objectId: string, bytes: Uint8Array) => {
    await storeRef.current?.putProtectedObject(objectId, bytes);
  }, []);

  const protectedObject = useCallback(async (objectId: string) =>
    storeRef.current?.getProtectedObject(objectId), []);

  const sync = useCallback(async () => {
    const store = storeRef.current;
    if (!store || !navigator.onLine || syncInProgress.current) return;
    syncInProgress.current = true;
    setSyncing(true);
    setStatus("Synchronizing through Mergin…");
    let failed = false;
    let waitingForWifi = false;
    try {
      const mobileAllowed = await store.mobileDataAllowed();
      const connection = (navigator as Navigator & { connection?: { type?: string } }).connection;
      for (const batch of await store.pendingBatches()) {
        if (storeRef.current !== store) break;
        if(batch.schemaVersion!==5&&batch.schemaVersion!==6){failed=true;setStatus('Retained work from a retired field project needs administrator reconciliation. The original batch and media remain saved.');continue;}
        if (!mobileAllowed && connection?.type === "cellular" &&
            batch.objects.some((object) => object.byteSize >= 5 * 1024 * 1024)) {
          waitingForWifi = true;
          continue;
        }
        let attempted = false;
        try {
          await store.markBatchSubmissionAttempted(batch.batchId);
          attempted = true;
          const submitted = await submitOfflineBatch(batch);
          await store.recordBatchReceipt(batch.batchId, submitted);
          if (isTerminalOfflineReceipt(submitted)) continue;
          if (submitted.stage === "QUEUED") {
            for (const object of batch.objects) {
              const bytes = await store.getProtectedObject(object.objectId);
              if (!bytes) throw new Error(`Protected offline object ${object.objectId} is missing`);
              await uploadOfflineObject(batch.batchId, object.objectId, bytes,batch.schemaVersion);
            }
          }
          await store.recordBatchReceipt(batch.batchId, await loadOfflineBatchStatus(batch.batchId,batch.schemaVersion));
        } catch (error) {
          failed = true;
          const message = error instanceof Error ? error.message : "Offline synchronization failed";
          if (attempted) await store.recordBatchError(batch.batchId, message);
          setStatus(message);
        }
      }
      if (storeRef.current === store) {
        await refreshPending();
        if (!failed) {
          const remaining = (await store.pendingBatches()).length;
          setStatus(waitingForWifi ? "Large media is waiting for Wi-Fi"
            : remaining > 0 ? `${remaining} batches are awaiting Mergin reconciliation`
            : "Synchronization finished. Receipts are retained in the queue.");
        }
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Offline synchronization failed");
    } finally {
      syncInProgress.current = false;
      setSyncing(false);
    }
  }, [refreshPending]);

  const discardBatch = useCallback(async (batchId: string) => {
    if (!storeRef.current) throw new Error("Offline workspace is locked");
    await storeRef.current.discardBatch(batchId);
    await refreshPending();
  }, [refreshPending]);

  useEffect(() => {
    if (!online || !unlocked) return;
    void sync();
    const timer = window.setInterval(() => void sync(), 15_000);
    return () => window.clearInterval(timer);
  }, [online, sync, unlocked]);

  const setMobileDataAllowed = useCallback(async (allowed: boolean) => {
    if (!storeRef.current) throw new Error("Offline workspace is locked");
    await storeRef.current.setMobileDataAllowed(allowed);
  }, []);

  const value = useMemo<RockdevOfflineController>(() => ({
    supported,
    checkingSupport,
    ...(persistence ? { persistence } : {}),
    online,
    configured,
    unlocked,
    ...(snapshot ? { snapshot } : {}),
    pendingCount,
    queue,
    discardBatch,
    syncing,
    ...(status ? { status } : {}),
    setup,
    unlock,
    lock,
    cacheWorkspace,
    cachePlaceMedia,
    cacheProtectedObject,
    protectedObject,
    queueOperations,
    sync,
    setMobileDataAllowed,
  }), [cachePlaceMedia, cacheProtectedObject, cacheWorkspace, checkingSupport, configured, discardBatch, lock, online, queue,
    pendingCount, persistence, protectedObject, queueOperations,
    setup, snapshot, status, supported, sync, syncing, unlock, unlocked, setMobileDataAllowed]);

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useRockdevOffline(): RockdevOfflineController {
  const context = useContext(OfflineContext);
  if (!context) throw new Error("RockDev offline context is unavailable");
  return context;
}
