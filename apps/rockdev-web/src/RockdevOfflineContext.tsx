import {
  ROCKDEV_OFFLINE_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V2_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V3_CONTRACT,
  RockdevOfflineOperationV1Schema,
  RockdevOfflineOperationV2Schema,
  RockdevOfflineOperationV3Schema,
  type RockdevOfflineObjectManifestV1,
  type RockdevOfflineOperationV2,
  type RockdevOfflineOperationV3,
  type RockdevOfflineSyncBatchV1,
  type RockdevOfflineSyncBatchV2,
  type RockdevOfflineSyncBatchV3,
  type RockdevPlaceMediaResponse,
  type RockdevSiteListResponse,
  type RockdevSiteMediaResponse,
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
  syncing: boolean;
  status?: string;
  setup(pin: string): Promise<void>;
  unlock(pin: string): Promise<void>;
  lock(): void;
  cacheSites(sites: RockdevSiteListResponse): Promise<void>;
  cacheMedia(siteId: string, media: RockdevSiteMediaResponse): Promise<void>;
  cachePlaceMedia(placeId: string, media: RockdevPlaceMediaResponse): Promise<void>;
  cacheProtectedObject(objectId: string, bytes: Uint8Array): Promise<void>;
  protectedObject(objectId: string): Promise<Uint8Array | undefined>;
  queueOperations(
    operations: Array<RockdevOfflineOperationV2 | RockdevOfflineOperationV3>,
    objects?: QueuedObject[],
  ): Promise<RockdevQueuedOfflineBatch>;
  sync(): Promise<void>;
  setMobileDataAllowed(allowed: boolean): Promise<void>;
}

const OfflineContext = createContext<RockdevOfflineController | undefined>(undefined);

function blankSites(): RockdevSiteListResponse {
  return {
    sites: [],
    total: 0,
    limit: 100,
    offset: 0,
    capabilities: { canCreate: false, canTransition: false, canCurate: false },
  };
}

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
  const latestSites = useRef<RockdevSiteListResponse>(initialSnapshot?.sites ?? blankSites());
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [configured, setConfigured] = useState(initialStore !== undefined);
  const [unlocked, setUnlocked] = useState(initialStore !== undefined);
  const [online, setOnline] = useState(navigator.onLine);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [status, setStatus] = useState<string>();

  const refreshPending = useCallback(async () => {
    const store = storeRef.current;
    setPendingCount(store ? (await store.pendingBatches()).length : 0);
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

  useEffect(() => { void refreshPending(); }, [refreshPending, unlocked]);

  const saveSnapshot = useCallback(async (
    workspace: RockdevOfflineWorkspace,
    sites: RockdevSiteListResponse,
    mediaBySite: Record<string, RockdevSiteMediaResponse>,
    mediaByPlace: Record<string, RockdevPlaceMediaResponse>,
  ) => {
    const next: RockdevOfflineSnapshot = {
      identity: session.user,
      workspace,
      sites,
      mediaBySite,
      mediaByPlace,
      cachedAt: new Date().toISOString(),
    };
    await storeRef.current?.saveSnapshot(next);
    setSnapshot(next);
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
    await saveSnapshot(workspace, latestSites.current, {}, {});
    setStatus(storagePersistence === "PERSISTENT"
      ? "Offline workspace saved in persistent browser storage"
      : "Offline workspace saved; this browser may evict it under storage pressure");
  }, [saveSnapshot, supported]);

  const unlock = useCallback(async (pin: string) => {
    const store = await RockdevEncryptedOfflineStore.unlock(pin);
    const cached = await store.loadSnapshot();
    if (!cached || cached.identity.id !== session.user.id) {
      store.close();
      throw new Error("This offline workspace belongs to another Topomare account");
    }
    storeRef.current = store;
    latestSites.current = cached.sites;
    setSnapshot(cached);
    setConfigured(true);
    setUnlocked(true);
  }, [session.user.id]);

  const lock = useCallback(() => {
    storeRef.current?.close();
    storeRef.current = undefined;
    setUnlocked(false);
    setSnapshot(undefined);
    setPendingCount(0);
  }, []);

  const cacheSites = useCallback(async (sites: RockdevSiteListResponse) => {
    latestSites.current = sites;
    const store = storeRef.current;
    if (!store || !navigator.onLine) return;
    const workspace = await loadOfflineWorkspace();
    await saveSnapshot(
      workspace,
      sites,
      snapshot?.mediaBySite ?? {},
      snapshot?.mediaByPlace ?? {},
    );
  }, [saveSnapshot, snapshot?.mediaByPlace, snapshot?.mediaBySite]);

  const cacheMedia = useCallback(async (siteId: string, media: RockdevSiteMediaResponse) => {
    if (!snapshot || !storeRef.current) return;
    await saveSnapshot(snapshot.workspace, latestSites.current, {
      ...snapshot.mediaBySite,
      [siteId]: media,
    }, snapshot.mediaByPlace);
  }, [saveSnapshot, snapshot]);

  const cachePlaceMedia = useCallback(async (
    placeId: string,
    media: RockdevPlaceMediaResponse,
  ) => {
    if (!snapshot || !storeRef.current) return;
    await saveSnapshot(snapshot.workspace, latestSites.current, snapshot.mediaBySite, {
      ...snapshot.mediaByPlace,
      [placeId]: media,
    });
  }, [saveSnapshot, snapshot]);

  const queueOperations = useCallback(async (
    operations: Array<RockdevOfflineOperationV2 | RockdevOfflineOperationV3>,
    objects: QueuedObject[] = [],
  ) => {
    const store = storeRef.current;
    const current = snapshot;
    if (!store || !current) throw new Error("Unlock RockDev offline access before editing without a connection");
    const identity = await store.nextBatchIdentity();
    const shared = {
      batchId: crypto.randomUUID(), ...identity, projectId: current.workspace.projectId,
      baseProjectVersion: current.workspace.projectVersion, createdAt: new Date().toISOString(),
      objects: objects.map((object) => object.manifest),
    };
    const batch: RockdevOfflineSyncBatchV1 | RockdevOfflineSyncBatchV2 | RockdevOfflineSyncBatchV3 =
      current.workspace.schemaVersion === 5 ? {
        schemaVersion: 3,
        contract: ROCKDEV_OFFLINE_SYNC_V3_CONTRACT,
        ...shared,
        submissionState: "NEVER_ATTEMPTED",
        operations: operations.map((operation) => RockdevOfflineOperationV3Schema.parse(operation)),
      } : current.workspace.schemaVersion === 4 ? {
        schemaVersion: 2,
        contract: ROCKDEV_OFFLINE_SYNC_V2_CONTRACT,
        ...shared,
        submissionState: "NEVER_ATTEMPTED",
        operations: operations.map((operation) => RockdevOfflineOperationV2Schema.parse(operation)),
      } : {
        schemaVersion: 1,
        contract: ROCKDEV_OFFLINE_CONTRACT,
        ...shared,
        operations: operations.map((operation) => RockdevOfflineOperationV1Schema.parse(operation)),
      };
    for (const object of objects) await store.putProtectedObject(object.manifest.objectId, object.bytes);
    await store.enqueue(batch);
    await refreshPending();
    setStatus(`${operations.length} offline change${operations.length === 1 ? "" : "s"} queued`);
    return batch;
  }, [refreshPending, snapshot]);

  const cacheProtectedObject = useCallback(async (objectId: string, bytes: Uint8Array) => {
    await storeRef.current?.putProtectedObject(objectId, bytes);
  }, []);

  const protectedObject = useCallback(async (objectId: string) =>
    storeRef.current?.getProtectedObject(objectId), []);

  const sync = useCallback(async () => {
    const store = storeRef.current;
    if (!store || !navigator.onLine || syncing) return;
    setSyncing(true);
    setStatus("Synchronizing through Mergin…");
    try {
      const mobileAllowed = await store.mobileDataAllowed();
      const connection = (navigator as Navigator & { connection?: { type?: string } }).connection;
      for (const batch of await store.pendingBatches()) {
        if (!mobileAllowed && connection?.type === "cellular" &&
            batch.objects.some((object) => object.byteSize >= 5 * 1024 * 1024)) {
          setStatus("Large media is waiting for Wi-Fi");
          continue;
        }
        const version = `v${batch.schemaVersion}` as "v1" | "v2" | "v3";
        if (batch.schemaVersion >= 2) await store.markBatchSubmissionAttempted(batch.batchId);
        await submitOfflineBatch(batch);
        for (const object of batch.objects) {
          const bytes = await store.getProtectedObject(object.objectId);
          if (!bytes) throw new Error(`Protected offline object ${object.objectId} is missing`);
          await uploadOfflineObject(batch.batchId, object.objectId, bytes, version);
        }
        const receipt = await loadOfflineBatchStatus(batch.batchId, version);
        if (["APPLIED", "QUARANTINED", "FAILED"].includes(receipt.stage)) {
          await store.acknowledgeBatch(batch.batchId);
        }
      }
      await refreshPending();
      setStatus("Mergin synchronization is up to date");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Offline synchronization failed");
    } finally {
      setSyncing(false);
    }
  }, [refreshPending, syncing]);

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
    syncing,
    ...(status ? { status } : {}),
    setup,
    unlock,
    lock,
    cacheSites,
    cacheMedia,
    cachePlaceMedia,
    cacheProtectedObject,
    protectedObject,
    queueOperations,
    sync,
    setMobileDataAllowed,
  }), [cacheMedia, cachePlaceMedia, cacheProtectedObject, cacheSites, checkingSupport, configured, lock, online,
    pendingCount, persistence, protectedObject, queueOperations,
    setup, snapshot, status, supported, sync, syncing, unlock, unlocked, setMobileDataAllowed]);

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useRockdevOffline(): RockdevOfflineController {
  const context = useContext(OfflineContext);
  if (!context) throw new Error("RockDev offline context is unavailable");
  return context;
}
