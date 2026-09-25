import {
  type RockdevPlaceMediaResponse,
  type RockdevOfflineFieldOperationV8,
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
  loadOfflineWorkspace,
  submitOfflineFieldBatch,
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

interface RockdevOfflineController {
  actorId: string;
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
  queueFieldOperation(operation:RockdevOfflineFieldOperationV8):Promise<RockdevQueuedOfflineBatch>;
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
    // Fetch the current Platform-granted workspace before persisting a device key. A failed
    // Platform/API request must never leave behind a configured-but-empty vault.
    const workspace = await loadOfflineWorkspace();
    const store = await RockdevEncryptedOfflineStore.create(pin);
    storeRef.current = store;
    setConfigured(true);
    setUnlocked(true);
    const retired=await store.retireLocalAssignmentDrafts();
    await saveSnapshot(workspace, {});
    setStatus(retired>0?`${retired} old assignment-based local draft${retired===1?" was":"s were"} cleared for workspace v11.`:
      storagePersistence === "PERSISTENT"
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
      const retired=await store.retireLocalAssignmentDrafts();
      setSnapshot(cached);
      setConfigured(true);
      setUnlocked(true);
      if(retired>0)setStatus(`${retired} old assignment-based local draft${retired===1?" was":"s were"} cleared for workspace v11.`);
      else if (cached.workspace.mapCatalog === null) setStatus("Saved places and queued work are available. Connect to refresh the map.");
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

  const queueFieldOperation=useCallback(async(_operation:RockdevOfflineFieldOperationV8):Promise<RockdevQueuedOfflineBatch>=>{
    throw new Error("Offline editing is unavailable in this release. Reconnect to save this draft.");
  },[]);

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
    setStatus("Checking saved drafts against current Rockdev grants and field revisions…");
    let failed = false;
    try {
      for (const batch of await store.pendingBatches()) {
        if (storeRef.current !== store) break;
        if(batch.schemaVersion===8){
          try{await store.markBatchSubmissionAttempted(batch.batchId);
            const response=await submitOfflineFieldBatch(batch);
            await store.recordBatchReceipt(batch.batchId,response);
          }catch(error){failed=true;const message=error instanceof Error?error.message:"Field sync failed";
            await store.recordBatchError(batch.batchId,message);setStatus(message);}
          continue;
        }
        failed=true;
        setStatus('An attempted batch from a retired field project needs administrator reconciliation. Its evidence remains saved.');
      }
      if (storeRef.current === store) {
        await refreshPending();
        if (!failed) {
          const remaining = (await store.pendingBatches()).length;
          setStatus(remaining > 0 ? `${remaining} drafts are waiting for a field lease or connection`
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
    actorId:session.user.id,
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
    queueFieldOperation,
    sync,
    setMobileDataAllowed,
  }), [cachePlaceMedia, cacheProtectedObject, cacheWorkspace, checkingSupport, configured, discardBatch, lock, online, queue,
    pendingCount, persistence, protectedObject,queueFieldOperation,
    setup, snapshot, status, supported, sync, syncing, unlock, unlocked, setMobileDataAllowed,session.user.id]);

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useRockdevOffline(): RockdevOfflineController {
  const context = useContext(OfflineContext);
  if (!context) throw new Error("RockDev offline context is unavailable");
  return context;
}
