import {OfflineWorkspaceUpdateError} from './offline-workspace-verify.js';
import {afterFirstMapIdle,whenBrowserIdle} from './first-map-idle.js';
import {saveRecordMedia} from './record-view-media-cache.js';
import {loadClimbingAttribution} from './climbing-record-api.js';
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import {readRetiredDevelopmentStages} from '@topomare/rockexplorer/climbing/retired-stage';
import {prepareOfflineApplication} from './application-update.js';
import type {ApproachEditorDraft} from './approach-editor-draft.js';
import type {PathTrack} from '@topomare/rockdev-contracts';
import {RockdevOfflineSyncBatchV12Schema,RockdevOfflineTrailOperationSchema,OfflineTrailSelectionSchema,type RockdevOfflineTrailOperation} from '@topomare/rockdev-contracts';
import {submitOfflineSyncBatchV12} from './offline-api.js';
import {RockdevOfflineSyncBatchV13Schema,ROCKDEV_OFFLINE_SYNC_V13_CONTRACT,ropedCapture,ropedCapturePermissions} from '@topomare/rockdev-contracts';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {ClimbingCommandBatch} from '@topomare/rockexplorer/climbing/record-state';
import {loadOfflineRopedClimbs,ropedOfflineView,submitOfflineRopedBatch,ropedDependencies,ropedCommandIds,type RopedOfflineView} from './offline-roped.js';
import {projectTrailOperation,trailJournalRecords} from './offline-trails.js';
import type {TrailDraft} from './trail-drawing.js';
import {
  type RockdevPlaceMediaResponse,type RockdevOfflineObjectManifestV1,
  type RockdevOfflineFieldOperationV8,
  RockdevOfflineFieldOperationV8Schema,
  RockdevOfflineSyncBatchV8Schema,
  ROCKDEV_OFFLINE_SYNC_V8_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V9_CONTRACT,ROCKDEV_OFFLINE_SYNC_V10_CONTRACT,ROCKDEV_OFFLINE_SYNC_V11_CONTRACT,
  RockdevOfflineSyncBatchV10Schema,isRockdevOfflineApproachOperation,type RockdevOfflineOperationV10,
  RockdevOfflineSyncBatchV11Schema,RockdevOfflineApproachOperationV11Schema,isRockdevOfflineApproachOperationV11,
  type RockdevOfflineApproachOperationV11,
  RockdevOfflineSyncBatchV9Schema,
  RockdevOfflineOperationV9Schema,
  type RockdevOfflineOperationV9,type RockdevOfflinePermitClaimsV1,
} from "@topomare/rockdev-contracts";
import { platformRequest, type BrowserSession } from "@topomare/rockdev-web-ui";
import { discardResponseBody } from "./http-response.js";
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
  submitOfflineSyncBatchV9,submitOfflineSyncBatchV10,submitOfflineSyncBatchV11,
} from "./offline-api.js";
import {sharedApproachesEnabled} from './combined-features.js';
import {clearPortableApproachNetworks} from './approach-network-offline.js';
import {approachJournalDrafts} from './offline-approach-drafts.js';
import {approachJournalDraftsV3,projectApproachOperationV3} from './offline-approach-drafts-v3.js';
import {prepareOfflineApproachRecoveryV3,type LegacyApproachOwnerSelection} from './offline-approach-recovery-v3.js';
import {DrawpileWorkflowProvider} from './DrawpileWorkflowContext.js';
import {offlineOperationPermission,validateOfflineCapture,recoverOfflineStructuralDraft} from "./offline-field-journal.js";
import {uploadProtectedPhotoParts} from "./protected-upload.js";
import {IncrementalSha256} from "./sha256-incremental.js";
import {loadPlaceMedia} from "./media-api.js";
import {loadMapNodeViewport} from "./place-api.js";
import {insideSavedArea,saveVerifiedProtectedPhoto,type SavedAreaBounds} from "./saved-area-media.js";
import {checkRockdevOfflineDevice,enrollRockdevOfflineDevice,offlinePermitRenewalDue,
  verifyRockdevOfflinePermit,readVerifiedRockdevOfflinePermit} from "./offline-permit.js";
import {
  RockdevEncryptedOfflineStore,
  isTerminalOfflineReceipt,
  type RockdevOfflineQueueEntry,
  rockdevOfflineKeyMode,
  type RockdevOfflineKeyMode,
  hasRockdevOfflineWorkspace,
  probeRockdevOfflineStorage,
  requestRockdevOfflinePersistence,
  type RockdevOfflinePersistence,
  type RockdevQueuedOfflineBatch,
  type RockdevOfflineSnapshot,
  type RockdevOfflineWorkspace,
} from "./offline-storage.js";

interface RockdevOfflineController {
  readRecordView(id:string):Promise<RecordViewV2|undefined>;
  cacheRecordView(view:RecordViewV2):Promise<void>;
  actorId: string;
  supported: boolean;
  checkingSupport: boolean;
  persistence?: RockdevOfflinePersistence;
  online: boolean;
  canCapture(permission:string):boolean;
  configured: boolean;
  unlocked: boolean;
  snapshot?: RockdevOfflineSnapshot;
  pendingCount: number;
  queue: RockdevOfflineQueueEntry[];
  discardBatch(batchId: string): Promise<void>;
  syncing: boolean;
  status?: string;
  keyMode: RockdevOfflineKeyMode;
  setup(pin?: string): Promise<void>;
  requirePin(pin: string): Promise<void>;
  removePin(pin: string): Promise<void>;
  unlock(pin: string): Promise<void>;
  lock(): void;
  cacheWorkspace(): Promise<void>;
  readSavedWorkspace():Promise<RockdevOfflineWorkspace|undefined>;
  cachePlaceMedia(placeId: string, media: RockdevPlaceMediaResponse): Promise<void>;
  cacheAreaPhotos(bounds:SavedAreaBounds,onProgress?:(saved:number,total:number)=>void):Promise<{photos:number;bytes:number}>;
  cacheProtectedObject(objectId: string, bytes: Uint8Array): Promise<void>;
  protectedObject(objectId: string): Promise<Uint8Array | undefined>;
  queueOperations(operations:RockdevOfflineOperationV10[],objects?:Array<{manifest:RockdevOfflineObjectManifestV1;bytes:Uint8Array}>):Promise<RockdevQueuedOfflineBatch>;
  canCaptureTrail():boolean;
  queueTrailOperations(operations:RockdevOfflineTrailOperation[],recovery?:{batchId:string;operationId:string;revisionKey:string}):Promise<RockdevQueuedOfflineBatch>;
  saveTrailsOffline(ids:readonly string[]):Promise<void>;
  readPathTracks():Promise<PathTrack[]>;
  savePathTrack(track:PathTrack):Promise<void>;
  readApproachDraft(placeId:string):Promise<ApproachEditorDraft|undefined>;
  saveApproachDraft(placeId:string,draft:ApproachEditorDraft|undefined):Promise<void>;
  readTrailDraft():Promise<TrailDraft|undefined>;
  saveTrailDraft(draft:TrailDraft|undefined):Promise<void>;
  queueAccessOperations(operations:RockdevOfflineApproachOperationV11[]):Promise<RockdevQueuedOfflineBatch>;
  queueFieldOperation(operation:RockdevOfflineFieldOperationV8):Promise<RockdevQueuedOfflineBatch>;
  queueBoulderDraft(operation:Extract<RockdevOfflineOperationV9,{kind:"BOULDER_CREATE"}>):Promise<RockdevQueuedOfflineBatch>;
  /** Saves the account's cliffs, routes and pitches beside the workspace. */
  saveRopedOffline():Promise<void>;
  /** Saved roped climbing with this device's queued changes laid over it. */
  readRopedOffline():Promise<RopedOfflineView|undefined>;
  /** Queues one owner command batch; it is replayed unchanged when connected. */
  queueRopedBatch(batch:ClimbingCommandBatch,bases:readonly ClimbingRecord[]):Promise<RockdevQueuedOfflineBatch>;
  retryStaleField(batchId:string,mutationId:string):Promise<void>;
  retryStaleOperation(batchId:string,operationId:string):Promise<void>;
  recoverApproachDraft(batchId:string,operationId:string,revisionKey:string,selectedOwners?:LegacyApproachOwnerSelection[]):Promise<void>;
  sync(): Promise<void>;
  setMobileDataAllowed(allowed: boolean): Promise<void>;
  /** Undefined while locked or not yet read. */
  mobileDataAllowed?: boolean|undefined;
  rememberApproachSnapRadius(radiusMetres:number):Promise<void>;
}

const OfflineContext = createContext<RockdevOfflineController | undefined>(undefined);
const offlineFieldEnabled=import.meta.env.VITE_ROCKDEV_OFFLINE_FIELD_ENABLED==='true';

async function recoveryId(kind:"batch"|"mutation",batchId:string,mutationId:string,revision:number|string):Promise<string>{
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-1",new TextEncoder().encode(
    `topomare-rockdev-field-recovery-v1:${kind}:${batchId}:${mutationId}:${revision}`)));
  const bytes=digest.slice(0,16);
  bytes[6]=(bytes[6]!&0x0f)|0x50;bytes[8]=(bytes[8]!&0x3f)|0x80;
  const hex=[...bytes].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

export function RockdevOfflineProvider({
  session,
  initialStore,
  initialSnapshot,
  onLocked,
  children,
}: {
  session: BrowserSession;
  initialStore?: RockdevEncryptedOfflineStore;
  initialSnapshot?: RockdevOfflineSnapshot;
  onLocked?: () => void;
  children: ReactNode;
}) {
  const [supported, setSupported] = useState(initialStore !== undefined);
  const [checkingSupport, setCheckingSupport] = useState(initialStore === undefined);
  const [persistence, setPersistence] = useState<RockdevOfflinePersistence>();
  const storeRef = useRef<RockdevEncryptedOfflineStore | undefined>(initialStore);
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [configured, setConfigured] = useState(initialStore !== undefined);
  const [keyMode, setKeyMode] = useState<RockdevOfflineKeyMode>("NONE");
  const [unlocked, setUnlocked] = useState(initialStore !== undefined);
  const [online, setOnline] = useState(navigator.onLine);
  const [queue, setQueue] = useState<RockdevOfflineQueueEntry[]>([]);
  const pendingCount = queue.filter((entry) => !isTerminalOfflineReceipt(entry.receipt)).length;
  const syncInProgress = useRef(false);
  const syncAbort=useRef<AbortController|undefined>(undefined);
  useEffect(()=>()=>{syncAbort.current?.abort();storeRef.current?.close();storeRef.current=undefined;clearPortableApproachNetworks();},[session.user.id]);
  const permitRenewalInProgress=useRef(false);
  const [syncing, setSyncing] = useState(false);
  const [status, setStatus] = useState<string>();
  const [permitClaims,setPermitClaims]=useState<RockdevOfflinePermitClaimsV1>();
  useEffect(()=>{
    let active=true;
    const refresh=async()=>{
      const store=storeRef.current;
      if(!unlocked||!store||!snapshot?.permit||snapshot.deviceRevokedAt){setPermitClaims(undefined);return;}
      try{
        const claims=await readVerifiedRockdevOfflinePermit(snapshot.permit,session.user.id,await store.currentDeviceId());
        if(active&&storeRef.current===store)setPermitClaims(claims);
      }catch{if(active)setPermitClaims(undefined);}
    };
    void refresh();const timer=window.setInterval(()=>void refresh(),30_000);
    return()=>{active=false;clearInterval(timer);};
  },[session.user.id,snapshot?.permit,snapshot?.deviceRevokedAt,unlocked]);
  const canCaptureTrail=useCallback(()=>unlocked&&!snapshot?.deviceRevokedAt&&Boolean(permitClaims&&
    permitClaims.sub===session.user.id&&permitClaims.exp>Math.floor(Date.now()/1000)&&permitClaims.permissions.includes('rockdev.curate')),
    [permitClaims,session.user.id,snapshot?.deviceRevokedAt,unlocked]);
  const canCapture=useCallback((permission:string)=>offlineFieldEnabled&&unlocked&&!snapshot?.deviceRevokedAt&&
    Boolean(permitClaims&&permitClaims.sub===session.user.id&&permitClaims.exp>Math.floor(Date.now()/1000)&&
      permitClaims.permissions.includes(permission as typeof permitClaims.permissions[number])),
  [permitClaims,session.user.id,snapshot?.deviceRevokedAt,unlocked]);

  const refreshPending = useCallback(async () => {
    const store = storeRef.current;
    const entries = store ? await store.queueEntries() : [];
    if (storeRef.current === store) setQueue(entries.filter(entry=>
      (entry.batch.schemaVersion!==9&&entry.batch.schemaVersion!==10&&entry.batch.schemaVersion!==11&&entry.batch.schemaVersion!==12&&entry.batch.schemaVersion!==13)||
        entry.batch.accountId===session.user.id));
  }, [session.user.id]);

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
    permit?:RockdevOfflineSnapshot["permit"],
  ) => {
    const store = storeRef.current;
    if (!store) return;
    const next=await store.updateSnapshot(current=>{
      if(current.identity.id!==session.user.id)throw new Error("This offline workspace belongs to another Topomare account");
      if((workspace.schemaVersion===12||workspace.schemaVersion===13||workspace.schemaVersion===14||(workspace.schemaVersion===15||workspace.schemaVersion===16))&&
        workspace.snapshot.accountId!==session.user.id)
        throw new Error("This snapshot belongs to another Topomare account");
      if(Date.parse(current.workspace.generatedAt)>Date.parse(workspace.generatedAt))return current;
      return {...current,identity:session.user,workspace,cachedAt:new Date().toISOString(),
        ...(permit?{permit}:{})};
    });
    if (storeRef.current === store) setSnapshot(next);
  }, [session.user]);

  const setup = useCallback(async (pin?: string) => {
    if (!supported) throw new Error("Encrypted offline storage is unavailable in this browser");
    const storagePersistence = await requestRockdevOfflinePersistence();
    setPersistence(storagePersistence);
    // Fetch the current Platform-granted workspace before persisting a device key. A failed
    // Platform/API request must never leave behind a configured-but-empty vault.
    const workspace = await loadOfflineWorkspace(undefined,16);
    const deviceId=crypto.randomUUID();
    const permit=await enrollRockdevOfflineDevice(deviceId);
    if(permit)await verifyRockdevOfflinePermit(permit,session.user.id,deviceId);
    const initial:RockdevOfflineSnapshot={identity:session.user,workspace,mediaByPlace:{},
      cachedAt:new Date().toISOString(),...(permit?{permit}:{})};
    const store = await RockdevEncryptedOfflineStore.create(pin,deviceId,initial);
    storeRef.current = store;
    setSnapshot(initial);
    setConfigured(true);
    setKeyMode(pin===undefined?"DEVICE":"PIN");
    setUnlocked(true);
    setStatus(storagePersistence === "PERSISTENT"
      ? "Offline workspace saved in persistent browser storage"
      : "Offline workspace saved; this browser may evict it under storage pressure");
  }, [supported,session.user]);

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
      setKeyMode(await rockdevOfflineKeyMode());
      setUnlocked(true);
      if (cached.workspace.mapCatalog === null) setStatus("Saved places and queued work are available. Connect to refresh the map.");
    } catch (error) {
      store.close();
      throw error;
    }
  }, [session.user.id]);

  const requirePin = useCallback(async (pin: string) => { await storeRef.current?.requirePin(pin); setKeyMode(await rockdevOfflineKeyMode()); }, []);
  const removePin = useCallback(async (pin: string) => { await storeRef.current?.removePin(pin); setKeyMode(await rockdevOfflineKeyMode()); }, []);
  // Nothing to unlock: a device-protected workspace opens by itself, and a signed-in device gets one.
  useEffect(() => {
    if (checkingSupport || !supported || storeRef.current) { if (initialStore) void rockdevOfflineKeyMode().then(setKeyMode).catch(() => undefined); return; }
    let active = true;
    void (async () => {
      const mode = await rockdevOfflineKeyMode(); if (!active) return;
      setKeyMode(mode);
      if (mode === "DEVICE") {
        const store = await RockdevEncryptedOfflineStore.openOnDevice(); if (!store) return;
        const cached = await store.loadSnapshot();
        if (!active || !cached || cached.identity.id !== session.user.id) { store.close(); if (active) setStatus("This offline workspace belongs to another Topomare account"); return; }
        storeRef.current = store; setSnapshot(cached); setConfigured(true); setUnlocked(true);
      } else if (mode === "NONE" && navigator.onLine) {
        // This downloads the national workspace (~18 MB): start only once the first map load has drawn (at most 60 s),
        // and then when the browser is idle, so it never competes with what the person opened Rockdev for (11-20).
        await afterFirstMapIdle(60_000); if (!active) return;
        await whenBrowserIdle(10_000); if (!active) return;
        // A workspace this page cannot read (a newer contract, e.g. unverified readings) says to update RockDev.
        void setup().catch((error:unknown) => setStatus(error instanceof OfflineWorkspaceUpdateError ? error.message : "Offline storage could not be prepared. Retry in Offline & Sync."));
      }
    })().catch(error => { if (active) setStatus(error instanceof Error ? error.message : "Offline storage is unavailable"); });
    return () => { active = false; };
  }, [checkingSupport, supported, session.user.id, setup, initialStore]);

  const lock = useCallback(() => {
    syncAbort.current?.abort();
    storeRef.current?.close();
    storeRef.current = undefined;
    setUnlocked(false);
    setSnapshot(undefined);
    setQueue([]);
    onLocked?.();
  }, [onLocked]);

  useEffect(()=>{
    if(snapshot&&snapshot.identity.id!==session.user.id)lock();
  },[lock,session.user.id,snapshot]);

  useEffect(() => {
    let active=true;
    const check=async()=>{
      if(!navigator.onLine){if(active)setOnline(false);return;}
      try{
        const [sessionResponse,apiResponse]=await Promise.all([
          platformRequest("/v1/auth/session",{cache:"no-store",signal:AbortSignal.timeout(6_000)}),
          fetch("/api/health/live",{cache:"no-store",credentials:"same-origin",signal:AbortSignal.timeout(6_000)}),
        ]);
        try{
          if(!active)return;
          if(sessionResponse.status===401||sessionResponse.status===403){lock();window.location.reload();return;}
          if(!sessionResponse.ok||!apiResponse.ok){setOnline(false);return;}
          const identity=await sessionResponse.json() as {user?:{id?:string}};
          if(identity.user?.id!==session.user.id){lock();window.location.reload();return;}
          setOnline(true);
        }finally{
          await Promise.all([discardResponseBody(sessionResponse),discardResponseBody(apiResponse)]);
        }
      }catch{if(active)setOnline(false);}
    };
    void check();
    const timer=window.setInterval(()=>void check(),15_000);
    return()=>{active=false;window.clearInterval(timer);};
  },[lock,session.user.id]);

  const cacheWorkspace = useCallback(async () => {
    if (!storeRef.current || !navigator.onLine) return;
    const store=storeRef.current;
    await prepareOfflineApplication();
    if(storeRef.current!==store)return;
    const saved=await store.loadSnapshot();
    const ids=(saved?.workspace.schemaVersion===15||saved?.workspace.schemaVersion===16)?saved.workspace.trails.selectedIds:[];
    const [workspace,permit]=await Promise.all([loadOfflineWorkspace(undefined,16,ids),store.currentDeviceId().then(async deviceId=>{
        const issued=await enrollRockdevOfflineDevice(deviceId);
        await verifyRockdevOfflinePermit(issued,session.user.id,deviceId);
        return issued;
      })]);
    if(storeRef.current!==store)return;
    await saveSnapshot(workspace,permit);
    // Routes are a convenience beside the workspace: a failed download keeps
    // the earlier saved routes and never fails the workspace refresh.
    try{const climbs=await loadOfflineRopedClimbs();if(storeRef.current===store)await store.saveRopedClimbs(session.user.id,climbs);}
    catch(error){setStatus(error instanceof Error?error.message:'Could not save routes for offline use');}
  }, [saveSnapshot, session.user.id]);
  const readRecordView=useCallback(async(id:string)=>{
    const store=storeRef.current;if(!store)return undefined;
    return store.readRecordView(session.user.id,id);
  },[session.user.id]);
  const cacheRecordView=useCallback(async(view:RecordViewV2)=>{
    const store=storeRef.current;if(store)await store.saveRecordView(session.user.id,view);
  },[session.user.id]);
  const saveRopedOffline=useCallback(async()=>{
    const store=storeRef.current;if(!store||!navigator.onLine)throw Error('Connect and unlock offline storage to save routes.');
    const climbs=await loadOfflineRopedClimbs();if(storeRef.current!==store)throw Error('Offline storage was locked during the download.');
    await store.saveRopedClimbs(session.user.id,climbs);
  },[session.user.id]);
  const readRopedOffline=useCallback(async()=>{
    const store=storeRef.current;if(!store)return undefined;
    const current=await store.loadSnapshot();if(!current||current.identity.id!==session.user.id)return undefined;
    const [saved,entries]=await Promise.all([store.readRopedClimbs(session.user.id),store.queueEntries()]);
    return ropedOfflineView(current.workspace.placeHierarchy.places as readonly {record?:unknown;updatedAt?:unknown}[],saved,entries,session.user.id);
  },[session.user.id]);
  const queueRopedBatch=useCallback(async(input:ClimbingCommandBatch,bases:readonly ClimbingRecord[])=>{
    const store=storeRef.current;if(!store)throw Error('Unlock offline storage to save roped climbing.');
    const current=await store.loadSnapshot();
    if(!current||current.identity.id!==session.user.id||current.deviceRevokedAt||!current.permit)
      throw Error('Refresh this account’s offline workspace before saving roped climbing.');
    const persistent=await requestRockdevOfflinePersistence();setPersistence(persistent);
    if(persistent!=='PERSISTENT')throw Error('Persistent browser storage is required for offline roped climbing.');
    const deviceId=await store.currentDeviceId(),identity=await store.nextBatchIdentity();
    if(identity.deviceId!==deviceId)throw Error('Offline device identity changed while saving.');
    // The same permit permissions the owner checks for this batch online.
    for(const permission of ropedCapturePermissions(input,bases))await verifyRockdevOfflinePermit(current.permit,session.user.id,deviceId,permission);
    const edited=new Set(input.commands.flatMap(command=>command.operation==='EDIT'?[command.id]:[]));
    const batch=RockdevOfflineSyncBatchV13Schema.parse({schemaVersion:13,contract:ROCKDEV_OFFLINE_SYNC_V13_CONTRACT,batchId:crypto.randomUUID(),
      deviceId,createdAt:new Date().toISOString(),operations:[{operationId:input.mutationId,kind:'ROPED_BATCH',capture:ropedCapture(input),
        observedAt:new Date().toISOString(),batch:input,bases:bases.filter(base=>edited.has(base.id))}]});
    if(storeRef.current!==store)throw Error('Offline storage was locked while saving.');
    const retained={...batch,accountId:session.user.id,submissionState:'NEVER_ATTEMPTED' as const,objects:[],sequence:identity.sequence};
    await store.enqueue(retained);await refreshPending();setStatus('Roped climbing saved on this device.');return retained;
  },[refreshPending,session.user.id]);

  useEffect(()=>{
    if(!unlocked||!online||!snapshot||permitRenewalInProgress.current)return;
    const renew=()=>{
      if(!offlinePermitRenewalDue(snapshot.permit)||permitRenewalInProgress.current)return;
      permitRenewalInProgress.current=true;
      void cacheWorkspace().catch((error:unknown)=>setStatus(error instanceof Error?error.message:
        "Could not renew this device's offline permit")).finally(()=>{permitRenewalInProgress.current=false;});
    };
    renew();
    const timer=window.setInterval(renew,6*60*60*1000);
    return()=>window.clearInterval(timer);
  },[cacheWorkspace,online,snapshot,unlocked]);

  const cachePlaceMedia = useCallback(async (
    placeId: string,
    media: RockdevPlaceMediaResponse,
  ) => {
    const store=storeRef.current;
    if(!store||!snapshot)return;
    const next=await store.updateSnapshot(current=>{
      if(current.identity.id!==session.user.id)throw new Error("This offline workspace belongs to another Topomare account");
      return {...current,mediaByPlace:{...current.mediaByPlace,[placeId]:media},cachedAt:new Date().toISOString()};
    });
    if(storeRef.current===store)setSnapshot(next);
  }, [session.user.id,snapshot]);

  const cacheAreaPhotos=useCallback(async(bounds:SavedAreaBounds,onProgress?:(saved:number,total:number)=>void)=>{
    const store=storeRef.current,current=snapshot;
    if(!online||!store||!current||current.identity.id!==session.user.id)
      throw new Error("Unlock this account's saved workspace and reconnect before saving photos");
    const persistence=await requestRockdevOfflinePersistence();
    setPersistence(persistence);
    if(persistence!=="PERSISTENT")throw new Error("Persistent browser storage is required for protected photos");
    const feed=await loadMapNodeViewport({...bounds,zoom:19,limit:5_000,includeArchived:false,
      archive:"ACTIVE",q:"",characteristicFilters:[]});
    if(feed.truncated)throw new Error("This area contains too many places. Zoom in and save smaller areas to include all photos.");
    const boulders=feed.places.filter(place=>{
      if(!['BOULDER','CLIFF','REGION','AREA','SECTOR'].includes(place.kind))return false;
      const point=place.kind==='BOULDER'?place.location:place.labelPoint;
      return point&&insideSavedArea(point.coordinates as [number,number],bounds);
    });
    if(boulders.length>2_000)throw new Error("Zoom in before downloading protected photos for this area");
    const media: {placeId:string;result:RockdevPlaceMediaResponse}[]=[];
    for(const place of boulders){
      if(storeRef.current!==store)throw new Error("Offline workspace changed during the photo download");
      media.push({placeId:place.placeId,result:await loadPlaceMedia(place.placeId,undefined,
        {boulderCharacteristicFilters:[],problemCharacteristicFilters:[]})});
    }
    const pendingViews=boulders.map(place=>place.placeId),savedViews=new Set<string>(),savedMedia=new Set<string>();
    let sharedBytes=0;
    for(let offset=0;offset<pendingViews.length;offset++){
      const id=pendingViews[offset]!;if(savedViews.has(id))continue;
      if(savedViews.size>=2000)throw Error('Save a smaller area to include every shared record');
      if(storeRef.current!==store)throw Error('Offline workspace changed during the download');
      const {view}=await loadClimbingAttribution(id);if(!view)throw Error('The shared record view is unavailable');
      await store.saveRecordView(session.user.id,view);savedViews.add(id);
      pendingViews.push(...view.children.filter(c=>['PROBLEM','ROUTE','PITCH'].includes(c.kind)&&!savedViews.has(c.id)).map(c=>c.id));
      sharedBytes+=await saveRecordMedia(view,id=>store.getProtectedObject(id,session.user.id),(id,bytes)=>{
        if(storeRef.current!==store)throw Error('Offline workspace changed during the download');
        return store.putProtectedObject(id,session.user.id,bytes);
      },savedMedia,512*1024*1024-sharedBytes);
    }
    const total=media.reduce((sum,item)=>sum+item.result.boulders.reduce((count,boulder)=>count+boulder.photos.length,0),0);
    let saved=0,bytes=0;
    onProgress?.(saved,total);
    for(const item of media){
      if(storeRef.current!==store)throw new Error("Offline workspace changed during the photo download");
      for(const photo of item.result.boulders.flatMap(boulder=>boulder.photos)){
        bytes+=await saveVerifiedProtectedPhoto(photo,id=>store.getProtectedObject(id,session.user.id),
          (id,value)=>{
            if(storeRef.current!==store)throw new Error("Offline workspace changed during the photo download");
            return store.putProtectedObject(id,session.user.id,value);
          });
        saved++;onProgress?.(saved,total);
      }
      const next=await store.updateSnapshot(latest=>{
        if(storeRef.current!==store||latest.identity.id!==session.user.id)
          throw new Error("Offline workspace changed during the photo download");
        return {...latest,mediaByPlace:{...latest.mediaByPlace,[item.placeId]:item.result},
          cachedAt:new Date().toISOString()};
      });
      if(storeRef.current===store)setSnapshot(next);
    }
    return {photos:saved,bytes};
  },[online,session.user.id,snapshot]);

  const queueOperations=useCallback(async(inputs:RockdevOfflineOperationV10[],objects:Array<{manifest:RockdevOfflineObjectManifestV1;bytes:Uint8Array}>=[]):Promise<RockdevQueuedOfflineBatch>=>{
    if(!offlineFieldEnabled)throw new Error("Offline field capture is not yet enabled");
    const store=storeRef.current;
    if(!store||!snapshot||snapshot.identity.id!==session.user.id)
      throw new Error("Unlock this account's saved workspace first");
    if(snapshot.deviceRevokedAt)throw new Error("This offline device has been revoked. Saved drafts remain on this device.");
    const persistence=await requestRockdevOfflinePersistence();setPersistence(persistence);
    if(persistence!=="PERSISTENT")throw new Error("Persistent browser storage is required before saving field changes offline");
    const deviceId=await store.currentDeviceId();
    if(!snapshot.permit)throw new Error("Refresh saved places to enroll this offline device");
    const identity=await store.nextBatchIdentity();
    if(identity.deviceId!==deviceId)throw new Error("Offline device identity changed during field capture");
    if(!sharedApproachesEnabled&&inputs.some(isRockdevOfflineApproachOperation))throw new Error('Shared approach capture is not yet enabled');
    if(sharedApproachesEnabled&&inputs.some(isRockdevOfflineApproachOperation))
      throw new Error('Refresh this saved workspace and use the entry-free approach editor. Legacy approach drafts remain retained.');
    const raw={batchId:crypto.randomUUID(),deviceId,createdAt:new Date().toISOString(),operations:inputs};
    const batch=sharedApproachesEnabled?RockdevOfflineSyncBatchV10Schema.parse({...raw,schemaVersion:10,contract:ROCKDEV_OFFLINE_SYNC_V10_CONTRACT}):
      RockdevOfflineSyncBatchV9Schema.parse({...raw,schemaVersion:9,contract:ROCKDEV_OFFLINE_SYNC_V9_CONTRACT});
    const originalQueue=await store.queueEntries();
    const projected=snapshot.workspace.schemaVersion===13?
      approachJournalDrafts(snapshot.workspace.access,originalQueue,session.user.id):undefined;
    const captureWorkspace=projected&&snapshot.workspace.schemaVersion===13?{...snapshot.workspace,access:projected.access}:snapshot.workspace;
    for(const [operationIndex,operation] of batch.operations.entries()){
      await verifyRockdevOfflinePermit(snapshot.permit,session.user.id,deviceId,offlineOperationPermission(operation));
      if(isRockdevOfflineApproachOperation(operation))for(const reference of operation.journalDependencies??[]){
        const source=originalQueue.find(e=>e.batch.batchId===reference.batchId)?.batch;
        if(source?.schemaVersion!==10||source.accountId!==session.user.id||source.deviceId!==deviceId||
          source.sequence>=identity.sequence||!source.operations.some(o=>o.operationId===reference.operationId))
          throw new Error('This approach dependency must refer to an earlier original draft on this device.');
      }
      validateOfflineCapture(operation,captureWorkspace,batch.operations.slice(0,operationIndex));
      if(operation.kind==="PHOTO_REPLACEMENT"||operation.kind==="PHOTO_REPLACEMENT_CONFIRM")
        await verifyRockdevOfflinePermit(snapshot.permit,session.user.id,deviceId,"rockdev.photo.add");
      if(operation.kind==="PHOTO_REPLACEMENT"){
        const source=Object.values(snapshot.mediaByPlace).flatMap(media=>media.boulders.flatMap(boulder=>boulder.photos))
          .find(photo=>photo.id===operation.sourcePhotoId);
        if(!source||source.blobSha256!==operation.sourceBlobSha256)throw new Error("The replacement needs its original saved photo identity");
      }
      if(operation.kind==="PHOTO_REPLACEMENT_CONFIRM"){
        const reference=operation.replacement,retained=queue.find(entry=>entry.batch.batchId===reference.batchId)?.batch;
        const source=(retained?.schemaVersion===9||retained?.schemaVersion===10)&&retained.accountId===session.user.id?
          retained.operations.find(item=>item.operationId===reference.operationId):undefined;
        if(source?.kind!=="PHOTO_REPLACEMENT"||source.localReplacementId!==reference.localReplacementId)
          throw new Error("Confirmation requires this account's original replacement draft");
      }
      if(operation.kind==="TOPO_MARKUP"){
        let objectId:string;
        if(operation.photo.referenceKind==="JOURNAL_PHOTO"){
          const source=operation.photo;
          const retained=queue.find(entry=>entry.batch.batchId===source.batchId)?.batch;
          const photo=(retained?.schemaVersion===9||retained?.schemaVersion===10)&&retained.accountId===session.user.id?
            retained.operations.find(item=>item.operationId===source.operationId):undefined;
          if((photo?.kind!=="PHOTO_ADD"&&photo?.kind!=="PHOTO_REPLACEMENT")||photo.localPhotoId!==source.localPhotoId||
            photo.photo.sha256!==operation.markup.image.sha256||photo.photo.width!==operation.markup.image.width||
            photo.photo.height!==operation.markup.image.height||
          photo.kind==="PHOTO_REPLACEMENT"&&(!operation.problemTarget||!photo.sourceProblems.some(problem=>problem.problemId===operation.problemTarget?.sourceProblemId))||
          photo.kind==="PHOTO_ADD"&&operation.problemTarget)
            throw new Error("Markup needs this account's original device photo");
          objectId=source.localPhotoId;
        }else {
          objectId=operation.photo.photoId;
          const photo=Object.values(snapshot.mediaByPlace).flatMap(media=>media.boulders.flatMap(boulder=>boulder.photos))
            .find(photo=>photo.id===objectId);
          if(!photo||photo.blobSha256!==operation.markup.image.sha256||photo.width!==operation.markup.image.width||
            photo.height!==operation.markup.image.height)
            throw new Error("Markup needs the original photo in this account's saved area");
        }
        const bytes=await store.getProtectedObject(objectId,session.user.id);
        if(!bytes||new IncrementalSha256().update(bytes).digestHex()!==operation.markup.image.sha256)
          throw new Error("The saved drawing background does not match its protected photo");
      }
      if(operation.kind==="BOULDER_POSITION"&&snapshot.workspace.placeHierarchy.places.some(place=>
        place.placeId===operation.placeId&&place.kind==="BOULDER"&&place.location!==null))
        await verifyRockdevOfflinePermit(snapshot.permit,session.user.id,deviceId,"rockdev.curate");
    }
    const photos=[...batch.operations].filter(operation=>(operation.kind==="PHOTO_ADD"||operation.kind==="PHOTO_REPLACEMENT"));
    const ids=new Set<string>();
    for(const object of objects){
      const photo=photos.find(operation=>operation.localPhotoId===object.manifest.objectId);
      if(ids.has(object.manifest.objectId)||object.manifest.kind!=="PHOTO"||!photo||
        photo.photo.sha256!==object.manifest.sha256||photo.photo.byteSize!==object.bytes.length||
        object.manifest.byteSize!==object.bytes.length||photo.photo.mimeType!==object.manifest.mimeType||
        new IncrementalSha256().update(object.bytes).digestHex()!==photo.photo.sha256)
        throw new Error("The saved photo does not match its declared bytes");
      ids.add(object.manifest.objectId);
    }
    if(photos.some(photo=>!ids.has(photo.localPhotoId)))throw new Error("Every photo needs its protected file before the journal can be saved");
    for(const object of objects){
      if(storeRef.current!==store)throw new Error("Offline workspace changed during field capture");
      await store.putProtectedObject(object.manifest.objectId,session.user.id,object.bytes);
    }
    if(storeRef.current!==store)throw new Error("Offline workspace changed during field capture");
    const retained={...batch,accountId:session.user.id,
      submissionState:"NEVER_ATTEMPTED" as const,objects:objects.map(object=>object.manifest),sequence:identity.sequence};
    for(const operation of batch.operations)
      await verifyRockdevOfflinePermit(snapshot.permit,session.user.id,deviceId,offlineOperationPermission(operation));
    if(storeRef.current!==store)throw new Error("Offline workspace changed during field capture");
    await store.enqueue(retained);await refreshPending();
    setStatus("Saved on this device. Rockdev will check grants and revisions when connected.");
    return retained;
  },[queue,refreshPending,session.user.id,snapshot]);

  const readPathTracks=useCallback(async()=>storeRef.current?.readPathTracks(session.user.id)??[],[session.user.id]);
  const savePathTrack=useCallback(async(track:PathTrack)=>{const store=storeRef.current;if(!store)throw Error('Unlock offline storage to retain recorded tracks.');await store.savePathTrack(session.user.id,track);},[session.user.id]);
  const readApproachDraft=useCallback(async(placeId:string)=>storeRef.current?.readApproachDraft(session.user.id,placeId),[session.user.id]);
  const saveApproachDraft=useCallback(async(placeId:string,draft:ApproachEditorDraft|undefined)=>{
    const store=storeRef.current;if(!store)throw Error('Unlock offline storage to retain this drawing.');
    await store.saveApproachDraft(session.user.id,placeId,draft);
  },[session.user.id]);
  const readTrailDraft=useCallback(async()=>storeRef.current?.readTrailDraft(session.user.id),[session.user.id]);
  const saveTrailDraft=useCallback(async(draft:TrailDraft|undefined)=>{
    const store=storeRef.current;if(!store)throw Error('Unlock offline storage to retain this drawing.');
    await store.saveTrailDraft(session.user.id,draft);
  },[session.user.id]);
  const saveTrailsOffline=useCallback(async(ids:readonly string[])=>{
    const store=storeRef.current;if(!store||!navigator.onLine)throw Error('Connect and unlock offline storage to download trails.');
    const current=await store.loadSnapshot();if(current?.identity.id!==session.user.id)throw Error('This saved workspace belongs to another account.');
    const selected=OfflineTrailSelectionSchema.parse([...new Set([...((current.workspace.schemaVersion===15||current.workspace.schemaVersion===16)?current.workspace.trails.selectedIds:[]),...ids])]);
    const next=await loadOfflineWorkspace(undefined,16,selected);
    if(storeRef.current!==store)throw Error('The saved workspace was locked during the download.');
    await saveSnapshot(next);setStatus('Trails saved for offline use.');
  },[saveSnapshot,session.user.id]);
  const queueTrailOperations=useCallback(async(inputs:RockdevOfflineTrailOperation[],recovery?:{batchId:string;operationId:string;revisionKey:string})=>{
    const store=storeRef.current;if(!store)throw Error('Unlock offline storage to save trail changes.');
    const current=await store.loadSnapshot();
    if(!current||current.identity.id!==session.user.id||current.deviceRevokedAt||!current.permit)
      throw Error('Refresh this account’s offline workspace before saving trail changes.');
    const persistent=await requestRockdevOfflinePersistence();setPersistence(persistent);
    if(persistent!=='PERSISTENT')throw Error('Persistent browser storage is required for offline trail changes.');
    const deviceId=await store.currentDeviceId(),identity=await store.nextBatchIdentity(),entries=await store.queueEntries();
    await verifyRockdevOfflinePermit(current.permit,session.user.id,deviceId,'rockdev.curate');
    const projected=new Map(trailJournalRecords((current.workspace.schemaVersion===15||current.workspace.schemaVersion===16)?current.workspace.trails.records:[],entries,session.user.id)
      .map(item=>[item.record.trailId,item]));
    const operations=inputs.map(input=>{
      const operation=RockdevOfflineTrailOperationSchema.parse(input),previous=projected.get(operation.trailId);
      if(previous?.status==='REVIEW'&&(!recovery||recovery.batchId!==previous.batchId||recovery.operationId!==previous.operation?.operationId))throw Error('Review the earlier trail conflict before adding more offline changes.');
      if(!recovery&&operation.kind!=='TRAIL_CREATE'&&(!previous||previous.record.revision!==operation.expectedRevision))
        throw Error('Save this trail for offline use before editing it.');
      const dependencies=!recovery&&previous?.status==='LOCAL'&&previous.batchId&&previous.operation?
        [{batchId:previous.batchId,operationId:previous.operation.operationId}]:[];
      const next={...operation,journalDependencies:dependencies,...(!recovery&&previous?.status==='LOCAL'&&!previous.batchId&&previous.operation?{dependsOn:[previous.operation.operationId]}:{})};
      projected.set(operation.trailId,{record:projectTrailOperation(session.user.id,next),status:'LOCAL',operation:next});
      return next;
    });
    const batch=RockdevOfflineSyncBatchV12Schema.parse({schemaVersion:12,contract:'topomare.rockdev.offline-sync.v12',
      batchId:crypto.randomUUID(),deviceId,createdAt:new Date().toISOString(),operations});
    if(storeRef.current!==store)throw Error('Offline storage was locked while saving.');
    const retained={...batch,accountId:session.user.id,submissionState:'NEVER_ATTEMPTED' as const,objects:[],sequence:identity.sequence,...(recovery?{recoveryOf:recovery}:{})};
    if(recovery&&(!navigator.onLine||inputs.length!==1||!entries.some(entry=>entry.batch.batchId===recovery.batchId&&entry.batch.schemaVersion===12&&entry.batch.accountId===session.user.id&&entry.batch.operations.some(op=>op.operationId===recovery.operationId&&op.trailId===inputs[0]!.trailId))))throw Error('Compare the original trail conflict while connected before recovering it.');
    await store.enqueue(retained);await refreshPending();setStatus('Trail changes saved on this device.');return retained;
  },[refreshPending,session.user.id]);

  const queueAccessOperations=useCallback(async(inputs:RockdevOfflineApproachOperationV11[]):Promise<RockdevQueuedOfflineBatch>=>{
    if(!offlineFieldEnabled||!sharedApproachesEnabled)throw new Error('Entry-free offline approach capture is not yet enabled.');
    const store=storeRef.current,current=snapshot;
    if(!store||!current||current.identity.id!==session.user.id||current.workspace.schemaVersion!==14&&current.workspace.schemaVersion!==15)
      throw new Error("Unlock this account's current entry-free saved workspace first.");
    if(current.deviceRevokedAt)throw new Error('This offline device has been revoked. Saved drafts remain on this device.');
    const persistence=await requestRockdevOfflinePersistence();setPersistence(persistence);
    if(persistence!=='PERSISTENT')throw new Error('Persistent browser storage is required before saving approach changes offline.');
    const deviceId=await store.currentDeviceId();if(!current.permit)throw new Error('Refresh saved places to enroll this offline device.');
    const identity=await store.nextBatchIdentity();if(identity.deviceId!==deviceId)throw new Error('Offline device identity changed during approach capture.');
    const entries=await store.queueEntries(),drafts=approachJournalDraftsV3(current.workspace.access,entries,session.user.id);
    let projected=drafts.access;const operations=inputs.map(input=>RockdevOfflineApproachOperationV11Schema.parse(input));
    for(const operation of operations){
      await verifyRockdevOfflinePermit(current.permit,session.user.id,deviceId,'rockdev.curate');
      for(const reference of operation.journalDependencies??[]){const source=entries.find(entry=>entry.batch.batchId===reference.batchId)?.batch;
        if(source?.schemaVersion!==11||source.accountId!==session.user.id||source.deviceId!==deviceId||source.sequence>=identity.sequence||
          !source.operations.some(candidate=>candidate.operationId===reference.operationId))
          throw new Error('This approach dependency must refer to an earlier original v11 draft on this device.');}
      projected=projectApproachOperationV3(projected,operation,session.user.id);
    }
    const batch=RockdevOfflineSyncBatchV11Schema.parse({schemaVersion:11,contract:ROCKDEV_OFFLINE_SYNC_V11_CONTRACT,
      batchId:crypto.randomUUID(),deviceId,createdAt:new Date().toISOString(),operations});
    const retained={...batch,accountId:session.user.id,submissionState:'NEVER_ATTEMPTED' as const,objects:[],sequence:identity.sequence};
    if(storeRef.current!==store)throw new Error('Offline workspace changed during approach capture.');
    await store.enqueue(retained);await refreshPending();
    setStatus('Approach draft saved on this device. Rockdev will check grants and revisions when connected.');return retained;
  },[refreshPending,session.user.id,snapshot]);

  const queueFieldOperation=useCallback(async(input:RockdevOfflineFieldOperationV8)=>{
    const {mutationId,...field}=RockdevOfflineFieldOperationV8Schema.parse(input);
    return queueOperations([{...field,kind:"FIELD_PATCH",operationId:mutationId}]);
  },[queueOperations]);
  const queueBoulderDraft=useCallback(async(input:Extract<RockdevOfflineOperationV9,{kind:"BOULDER_CREATE"}>)=>
    queueOperations([input]),[queueOperations]);

  const retryStaleField=useCallback(async(batchId:string,mutationId:string)=>{
    if(!offlineFieldEnabled)throw new Error("Offline field capture is not yet enabled");
    const store=storeRef.current;
    if(!store||!online||!snapshot||snapshot.identity.id!==session.user.id)
      throw new Error("Unlock this account's workspace and reconnect before recovering a field draft");
    const entries=await store.queueEntries();
    const entry=entries.find(item=>item.batch.batchId===batchId);
    if(entry?.batch.schemaVersion===9||entry?.batch.schemaVersion===10){
      if(entry.batch.accountId!==session.user.id||!entry.receipt||
        !("schemaVersion" in entry.receipt)||(entry.receipt.schemaVersion!==9&&entry.receipt.schemaVersion!==10))
        throw new Error("This field draft has no recoverable v9 result");
      const result=entry.receipt.results.find(item=>item.operationId===mutationId&&item.status==="STALE");
      const original=entry.batch.operations.find(item=>item.operationId===mutationId);
      if(!result?.fieldRevision||original?.kind!=="FIELD_PATCH")
        throw new Error("This field draft has no current revision to compare");
      if(entries.some(item=>(item.batch.schemaVersion===9||item.batch.schemaVersion===10)&&item.batch.recoveryOf?.batchId===batchId&&
        item.batch.recoveryOf.operationId===mutationId&&item.batch.recoveryOf.fieldRevision===result.fieldRevision))
        throw new Error("This field draft was already queued for recovery");
      await cacheWorkspace();
      if(storeRef.current!==store)throw new Error("Offline workspace changed during recovery");
      const latest=await store.loadSnapshot();
      if(!latest||latest.identity.id!==session.user.id||(latest.workspace.schemaVersion!==11&&latest.workspace.schemaVersion!==12&&
        latest.workspace.schemaVersion!==13&&(latest.workspace.schemaVersion!==14&&latest.workspace.schemaVersion!==15)))
        throw new Error("Refresh the current field workspace before recovering this draft");
      const revision=latest.workspace.fieldRevisions.find(field=>field.recordKind===original.recordKind&&
        field.recordId===original.recordId&&field.fieldKey===original.fieldKey);
      if(revision?.revision!==result.fieldRevision)
        throw new Error("This field changed again. Compare it online before retrying the saved draft.");
      const deviceId=await store.currentDeviceId();
      if(!latest.permit)throw new Error("This device needs a current offline permit");
      await verifyRockdevOfflinePermit(latest.permit,session.user.id,deviceId,
        original.recordKind==="PLACE"?"rockdev.location.transition":"rockdev.topo.draw");
      if(!await checkRockdevOfflineDevice(deviceId))throw new Error("This offline device has been revoked");
      const identity=await store.nextBatchIdentity();
      if(identity.deviceId!==deviceId)throw new Error("Offline device identity changed during recovery");
      if((original.dependsOn??[]).some(id=>entry.receipt&&"results" in entry.receipt&&
        !entry.receipt.results.some(value=>"operationId" in value&&value.operationId===id&&value.status==="APPLIED")))
        throw new Error("This draft's dependencies need review before recovery");
      const {dependsOn:_dependencies,...savedField}=original;
      const operation=RockdevOfflineOperationV9Schema.parse({...savedField,
        operationId:await recoveryId("mutation",batchId,mutationId,result.fieldRevision),
        expectedFieldRevision:revision.revision,observedAt:new Date().toISOString()});
      const rawBatch={
        batchId:await recoveryId("batch",batchId,mutationId,result.fieldRevision),deviceId,
        createdAt:new Date().toISOString(),operations:[operation]};
      const batch=entry.batch.schemaVersion===10?RockdevOfflineSyncBatchV10Schema.parse({...rawBatch,schemaVersion:10,contract:ROCKDEV_OFFLINE_SYNC_V10_CONTRACT}):
        RockdevOfflineSyncBatchV9Schema.parse({...rawBatch,schemaVersion:9,contract:ROCKDEV_OFFLINE_SYNC_V9_CONTRACT});
      try{await store.enqueue({...batch,accountId:session.user.id,
        submissionState:"NEVER_ATTEMPTED",objects:[],sequence:identity.sequence,
        recoveryOf:{batchId,operationId:mutationId,fieldRevision:result.fieldRevision}});}
      catch(error){if((await store.queueEntries()).some(item=>item.batch.batchId===batch.batchId))
        throw new Error("This field draft was already queued for recovery");throw error;}
      await refreshPending();
      setStatus("The saved field value was queued against the current revision. Its earlier receipt remains available.");
      return;
    }
    if(!entry||entry.batch.schemaVersion!==8||!entry.receipt||
      !("schemaVersion" in entry.receipt)||entry.receipt.schemaVersion!==8)
      throw new Error("This field draft has no recoverable result");
    const result=entry.receipt.results.find(item=>item.mutationId===mutationId&&item.status==="STALE");
    const original=entry.batch.operations.find(item=>item.mutationId===mutationId);
    if(!result?.fieldRevision||!original)throw new Error("This field draft has no current revision to compare");
    if(entries.some(item=>item.batch.schemaVersion===8&&item.batch.recoveryOf?.batchId===batchId&&
      item.batch.recoveryOf.mutationId===mutationId&&item.batch.recoveryOf.fieldRevision===result.fieldRevision))
      throw new Error("This field draft was already queued for recovery");
    await cacheWorkspace();
    if(storeRef.current!==store)throw new Error("Offline workspace changed during recovery");
    const latest=await store.loadSnapshot();
    if(!latest||latest.identity.id!==session.user.id||(latest.workspace.schemaVersion!==11&&latest.workspace.schemaVersion!==12&&
      latest.workspace.schemaVersion!==13&&(latest.workspace.schemaVersion!==14&&latest.workspace.schemaVersion!==15)))
      throw new Error("Refresh the current field workspace before recovering this draft");
    const revision=latest.workspace.fieldRevisions.find(field=>field.recordKind===original.recordKind&&
      field.recordId===original.recordId&&field.fieldKey===original.fieldKey);
    if(revision?.revision!==result.fieldRevision)
      throw new Error("This field changed again. Compare it online before retrying the saved draft.");
    const deviceId=await store.currentDeviceId();
    if(!latest.permit)throw new Error("This device needs a current offline permit");
    await verifyRockdevOfflinePermit(latest.permit,session.user.id,deviceId,
      original.recordKind==="PLACE"?"rockdev.location.transition":"rockdev.topo.draw");
    if(!await checkRockdevOfflineDevice(deviceId))throw new Error("This offline device has been revoked");
    const identity=await store.nextBatchIdentity();
    if(identity.deviceId!==deviceId)throw new Error("Offline device identity changed during recovery");
    const operation=RockdevOfflineFieldOperationV8Schema.parse({...original,
      mutationId:await recoveryId("mutation",batchId,mutationId,result.fieldRevision),
      expectedFieldRevision:revision.revision,observedAt:new Date().toISOString()});
    const batch=RockdevOfflineSyncBatchV8Schema.parse({schemaVersion:8,contract:ROCKDEV_OFFLINE_SYNC_V8_CONTRACT,
      batchId:await recoveryId("batch",batchId,mutationId,result.fieldRevision),deviceId,
      createdAt:new Date().toISOString(),operations:[operation]});
    try{await store.enqueue({...batch,submissionState:"NEVER_ATTEMPTED",objects:[],sequence:identity.sequence,
      recoveryOf:{batchId,mutationId,fieldRevision:result.fieldRevision}});}
    catch(error){if((await store.queueEntries()).some(item=>item.batch.batchId===batch.batchId))
      throw new Error("This field draft was already queued for recovery");
      throw error;}
    await refreshPending();
    setStatus("The saved field value was queued again against the current revision. Its earlier receipt remains available.");
  },[cacheWorkspace,online,refreshPending,session.user.id,snapshot]);

  const retryStaleOperation=useCallback(async(batchId:string,operationId:string)=>{
    if(!offlineFieldEnabled)throw new Error("Offline field capture is not yet enabled");
    const store=storeRef.current;
    if(!store||!online||!snapshot||snapshot.identity.id!==session.user.id)
      throw new Error("Unlock this account's workspace and reconnect before recovering a draft");
    const entries=await store.queueEntries(),entry=entries.find(item=>item.batch.batchId===batchId);
    if((entry?.batch.schemaVersion!==9&&entry?.batch.schemaVersion!==10)||entry.batch.accountId!==session.user.id||!entry.receipt||
      !("schemaVersion" in entry.receipt)||(entry.receipt.schemaVersion!==9&&entry.receipt.schemaVersion!==10))
      throw new Error("This draft has no recoverable v9 result");
    const original=entry.batch.operations.find(operation=>operation.operationId===operationId);
    const result=entry.receipt.results.find(result=>result.operationId===operationId&&result.status==="STALE");
    if(!original||!result)throw new Error("This draft has no stale result to compare");
    if(isRockdevOfflineApproachOperation(original))throw new Error("Open the approach draft and compare its changed components before creating a recovery");
    if(original.kind==="FIELD_PATCH")return retryStaleField(batchId,operationId);
    if((original.dependsOn??[]).some(id=>entry.receipt&&"results" in entry.receipt&&
      !entry.receipt.results.some(value=>"operationId" in value&&value.operationId===id&&value.status==="APPLIED")))
      throw new Error("This draft's dependencies need review before recovery");
    if(await requestRockdevOfflinePersistence()!=="PERSISTENT")
      throw new Error("Persistent browser storage is required before retaining a recovery");
    await cacheWorkspace();
    if(storeRef.current!==store)throw new Error("Offline workspace changed during recovery");
    const latest=await store.loadSnapshot();
    if(!latest||latest.identity.id!==session.user.id||latest.deviceRevokedAt)
      throw new Error("Refresh this account's current workspace before recovery");
    const recovered=recoverOfflineStructuralDraft(original,result,latest.workspace);
    if(entries.some(item=>(item.batch.schemaVersion===9||item.batch.schemaVersion===10)&&item.batch.recoveryOf?.batchId===batchId&&
      item.batch.recoveryOf.operationId===operationId&&item.batch.recoveryOf.revisionKey===recovered.revisionKey))
      throw new Error("This draft was already queued for recovery");
    const deviceId=await store.currentDeviceId();
    if(!latest.permit)throw new Error("This device needs a current offline permit");
    await verifyRockdevOfflinePermit(latest.permit,session.user.id,deviceId,offlineOperationPermission(original));
    if(!await checkRockdevOfflineDevice(deviceId))throw new Error("This offline device has been revoked");
    const identity=await store.nextBatchIdentity();
    if(identity.deviceId!==deviceId||storeRef.current!==store)throw new Error("Offline device identity changed during recovery");
    const {dependsOn:_dependencies,...draft}=recovered.operation;
    const operation=RockdevOfflineOperationV9Schema.parse({...draft,
      operationId:await recoveryId("mutation",batchId,operationId,recovered.revisionKey),observedAt:new Date().toISOString()});
    const rawBatch={batchId:await recoveryId("batch",batchId,operationId,recovered.revisionKey),deviceId,createdAt:new Date().toISOString(),operations:[operation]};
    const batch=entry.batch.schemaVersion===10?RockdevOfflineSyncBatchV10Schema.parse({...rawBatch,schemaVersion:10,contract:ROCKDEV_OFFLINE_SYNC_V10_CONTRACT}):
      RockdevOfflineSyncBatchV9Schema.parse({...rawBatch,schemaVersion:9,contract:ROCKDEV_OFFLINE_SYNC_V9_CONTRACT});
    try{await store.enqueue({...batch,accountId:session.user.id,submissionState:"NEVER_ATTEMPTED",objects:[],
      sequence:identity.sequence,recoveryOf:{batchId,operationId,revisionKey:recovered.revisionKey}});}
    catch(error){if((await store.queueEntries()).some(item=>item.batch.batchId===batch.batchId))
      throw new Error("This draft was already queued for recovery");throw error;}
    await refreshPending();setStatus("The saved action was queued against the compared revision. Its earlier receipt remains available.");
  },[cacheWorkspace,online,refreshPending,retryStaleField,session.user.id,snapshot]);

  const recoverApproachDraft=useCallback(async(batchId:string,operationId:string,revisionKey:string,selectedOwners?:LegacyApproachOwnerSelection[])=>{
    if(!offlineFieldEnabled||!sharedApproachesEnabled)throw Error('Shared approach recovery is not yet enabled.');
    const store=storeRef.current;
    if(!store||!online)throw Error('Unlock this account’s workspace and reconnect before recovering a draft.');
    if(await requestRockdevOfflinePersistence()!=='PERSISTENT')throw Error('Persistent browser storage is required before retaining a recovery.');
    const latest=await store.loadSnapshot(),entries=await store.queueEntries();
    if(storeRef.current!==store||latest?.identity.id!==session.user.id||(latest.workspace.schemaVersion!==14&&latest.workspace.schemaVersion!==15)||latest.deviceRevokedAt)
      throw Error('Refresh this account’s current entry-free workspace before recovery.');
    const compared=prepareOfflineApproachRecoveryV3(batchId,operationId,latest.workspace,entries,selectedOwners);
    if(compared.revisionKey!==revisionKey)throw Error('The workspace or dependencies changed. Refresh and compare the draft again.');
    if(entries.some(entry=>entry.batch.schemaVersion===11&&entry.batch.operations.some(operation=>
      isRockdevOfflineApproachOperationV11(operation)&&operation.legacyRecoveryOf?.batchId===batchId&&
      operation.legacyRecoveryOf.operationId===operationId&&operation.legacyRecoveryOf.revisionKey===revisionKey)))
      throw Error('This compared draft was already queued for recovery.');
    const deviceId=await store.currentDeviceId();
    if(deviceId!==compared.deviceId||!latest.permit)throw Error('This original device needs a current offline permit.');
    await verifyRockdevOfflinePermit(latest.permit,session.user.id,deviceId,'rockdev.curate');
    if(!await checkRockdevOfflineDevice(deviceId))throw Error('This offline device has been revoked. Saved drafts remain on this device.');
    const identity=await store.nextBatchIdentity();
    if(storeRef.current!==store||identity.deviceId!==deviceId)throw Error('Offline device identity changed during recovery.');
    const operation=RockdevOfflineApproachOperationV11Schema.parse({...compared.operation,
      operationId:await recoveryId('mutation',batchId,operationId,revisionKey),observedAt:new Date().toISOString()});
    const batch=RockdevOfflineSyncBatchV11Schema.parse({schemaVersion:11,contract:ROCKDEV_OFFLINE_SYNC_V11_CONTRACT,
      batchId:await recoveryId('batch',batchId,operationId,revisionKey),deviceId,createdAt:new Date().toISOString(),operations:[operation]});
    await verifyRockdevOfflinePermit(latest.permit,session.user.id,deviceId,'rockdev.curate');
    if(storeRef.current!==store)throw Error('The offline workspace was locked during recovery.');
    try{await store.enqueue({...batch,accountId:session.user.id,submissionState:'NEVER_ATTEMPTED',objects:[],sequence:identity.sequence,
      recoveryOf:{batchId,operationId,revisionKey}});}catch(error){
      if((await store.queueEntries()).some(entry=>entry.batch.batchId===batch.batchId))throw Error('This compared draft was already queued for recovery.');throw error;
    }
    await refreshPending();setStatus('The compared approach draft is queued. Its original request, dependencies and receipt remain available.');
  },[online,refreshPending,session.user.id]);

  const cacheProtectedObject = useCallback(async (objectId: string, bytes: Uint8Array) => {
    await storeRef.current?.putProtectedObject(objectId,session.user.id,bytes);
  }, [session.user.id]);

  const protectedObject = useCallback(async (objectId: string) =>
    storeRef.current?.getProtectedObject(objectId,session.user.id), [session.user.id]);

  const sync = useCallback(async () => {
    const store = storeRef.current;
    if (!store || !navigator.onLine || syncInProgress.current) return;
    syncInProgress.current = true;
    const abort=new AbortController();syncAbort.current=abort;
    setSyncing(true);
    setStatus("Checking saved drafts against current Rockdev grants and field revisions…");
    let failed = false;
    let applied = false;
    let ropedApplied = false;
    try {
      if(snapshot?.identity.id!==session.user.id)
        throw new Error("Unlock this account's offline workspace before syncing saved work");
      if(snapshot?.permit && (await store.pendingBatches()).length){
        const deviceId=await store.currentDeviceId();
        if(!await checkRockdevOfflineDevice(deviceId)){
          const revoked=await store.updateSnapshot(current=>({...current,deviceRevokedAt:new Date().toISOString()}));
          if(storeRef.current===store){setSnapshot(revoked);setPermitClaims(undefined);}
          throw new Error("This offline device has been revoked. Saved drafts remain on this device.");
        }
      }
      // A roped journal that needs a cliff or route from an earlier journal
      // waits until that one reached the owner.
      const unsent=new Set<string>();
      for(const entry of await store.queueEntries())if(entry.batch.schemaVersion===13){
        const result=entry.receipt&&'schemaVersion' in entry.receipt&&entry.receipt.schemaVersion===13?entry.receipt.results[0]:undefined;
        if(result?.status!=='APPLIED')for(const command of entry.batch.operations[0]!.batch.commands)if(command.operation==='CREATE')unsent.add(command.record.id);}
      for (const batch of await store.pendingBatches()) {
        if (storeRef.current !== store) break;
        if(batch.schemaVersion===13){
          if(batch.accountId!==session.user.id){failed=true;setStatus('Switch to the original account before syncing its roped climbing.');continue;}
          const own=new Set(ropedCommandIds(batch));
          if(ropedDependencies(batch).some(id=>unsent.has(id)&&!own.has(id))){failed=true;setStatus('A saved route waits for its cliff or route to be saved first.');continue;}
          try{await store.markBatchSubmissionAttempted(batch.batchId);
            const response=await submitOfflineRopedBatch(batch,abort.signal);await store.recordBatchReceipt(batch.batchId,response);
            if(response.results[0]!.status==='APPLIED'){applied=true;ropedApplied=true;for(const id of own)unsent.delete(id);}
          }catch(error){failed=true;const message=error instanceof Error?error.message:'Roped synchronization failed';
            await store.recordBatchError(batch.batchId,message);setStatus(message);}
          continue;
        }
        if(batch.schemaVersion===12){
          if(batch.accountId!==session.user.id){failed=true;setStatus('Switch to the original trail account before syncing.');continue;}
          try{await store.markBatchSubmissionAttempted(batch.batchId);
            const response=await submitOfflineSyncBatchV12(batch,abort.signal);await store.recordBatchReceipt(batch.batchId,response);
            applied ||= response.results.some(result=>result.status==='APPLIED');
          }catch(error){failed=true;const message=error instanceof Error?error.message:'Trail synchronization failed';
            await store.recordBatchError(batch.batchId,message);setStatus(message);}
          continue;
        }
        if(batch.schemaVersion===9||batch.schemaVersion===10||batch.schemaVersion===11){
          if(batch.accountId!==session.user.id){failed=true;setStatus("A saved batch belongs to another account; switch back before syncing it.");continue;}
          try{await store.markBatchSubmissionAttempted(batch.batchId);
            let response=batch.schemaVersion===11?await submitOfflineSyncBatchV11(batch,abort.signal):
              batch.schemaVersion===10?await submitOfflineSyncBatchV10(batch,abort.signal):await submitOfflineSyncBatchV9(batch,abort.signal);
            await store.recordBatchReceipt(batch.batchId,response);
            applied ||= response.results.some(result=>result.status==="APPLIED");
            let transferred=false;
            for(const result of response.results){
              if(!result.uploadIntent)continue;
              if(storeRef.current!==store)throw new Error("Offline workspace was locked during synchronization");
              const photo=batch.operations.find(operation=>operation.operationId===result.operationId);
              if((photo?.kind!=="PHOTO_ADD"&&photo?.kind!=="PHOTO_REPLACEMENT")||result.localPhotoId!==photo.localPhotoId)
                throw new Error("The upload response belongs to another saved photo");
              const bytes=await store.getProtectedObject(photo.localPhotoId,session.user.id);
              if(!bytes||bytes.length!==photo.photo.byteSize)throw new Error("The saved photo file is unavailable; its draft has been retained");
              await uploadProtectedPhotoParts(result.uploadIntent,bytes,{signal:abort.signal,onProgress:(received,total)=>
                setStatus(`Uploading ${photo.photo.fileName}: ${Math.round(received/total*100)}%`)});
              transferred=true;
            }
            if(transferred){
              if(storeRef.current!==store)throw new Error("Offline workspace was locked during synchronization");
              response=batch.schemaVersion===11?await submitOfflineSyncBatchV11(batch,abort.signal):
                batch.schemaVersion===10?await submitOfflineSyncBatchV10(batch,abort.signal):await submitOfflineSyncBatchV9(batch,abort.signal);
              await store.recordBatchReceipt(batch.batchId,response);
              applied ||= response.results.some(result=>result.status==="APPLIED");
            }
          }catch(error){failed=true;const message=error instanceof Error?error.message:"Offline sync failed";
            await store.recordBatchError(batch.batchId,message);setStatus(message);}
          continue;
        }
        if(batch.schemaVersion===8){
          try{await store.markBatchSubmissionAttempted(batch.batchId);
            const response=await submitOfflineFieldBatch(batch);
            await store.recordBatchReceipt(batch.batchId,response);
            applied ||= response.results.some(result=>result.status==="APPLIED");
          }catch(error){failed=true;const message=error instanceof Error?error.message:"Field sync failed";
            await store.recordBatchError(batch.batchId,message);setStatus(message);}
          continue;
        }
        failed=true;
        setStatus('An attempted batch from a retired field project needs administrator reconciliation. Its evidence remains saved.');
      }
      if (storeRef.current === store) {
        if(applied){const latest=await store.loadSnapshot();
          const selected=(latest?.workspace.schemaVersion===15||latest?.workspace.schemaVersion===16)?latest.workspace.trails.selectedIds:[];
          const entries=await store.queueEntries(),created=entries.flatMap(entry=>entry.batch.schemaVersion===12&&entry.receipt&&
            'schemaVersion' in entry.receipt&&entry.receipt.schemaVersion===12?entry.receipt.results.flatMap(result=>result.trailMutation?[result.trailMutation.record.trailId]:[]):[]);
          await saveSnapshot(await loadOfflineWorkspace(undefined,16,[...new Set([...selected,...created])].slice(0,500)));
          if(ropedApplied)await store.saveRopedClimbs(session.user.id,await loadOfflineRopedClimbs()).catch(()=>undefined);}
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
      if(syncAbort.current===abort)syncAbort.current=undefined;
      syncInProgress.current = false;
      setSyncing(false);
    }
  }, [refreshPending,saveSnapshot,session.user.id,snapshot?.identity.id,snapshot?.permit]);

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
  }, [online, sync, unlocked, pendingCount]);

  const [mobileDataAllowed,setMobileDataState]=useState<boolean>();
  useEffect(()=>{setMobileDataState(undefined);const store=storeRef.current;if(!unlocked||!store)return;let active=true;
    void store.mobileDataAllowed().then(value=>{if(active)setMobileDataState(value);}).catch(()=>undefined);return()=>{active=false;};},[unlocked]);
  const setMobileDataAllowed = useCallback(async (allowed: boolean) => {
    if (!storeRef.current) throw new Error("Offline workspace is locked");
    await storeRef.current.setMobileDataAllowed(allowed);setMobileDataState(allowed);
  }, []);
  const rememberApproachSnapRadius=useCallback(async(radiusMetres:number)=>{
    const store=storeRef.current;if(!store)return;
    const next=await store.updateSnapshot(current=>{
      if(current.identity.id!==session.user.id)throw new Error('This saved account changed.');
      return {...current,approachSnapRadiusMetres:radiusMetres};});
    if(storeRef.current===store)setSnapshot(next);
  },[session.user.id]);

  const readSavedWorkspace=useCallback(async()=>{
    const store=storeRef.current;if(!store)return undefined;
    const current=await store.loadSnapshot();
    if(storeRef.current!==store||current?.identity.id!==session.user.id)return undefined;
    return current.workspace;
  },[session.user.id]);

  const snapshotView=useMemo(()=>snapshot?readRetiredDevelopmentStages(snapshot) as RockdevOfflineSnapshot:undefined,[snapshot]);
  const value = useMemo<RockdevOfflineController>(() => ({
    canCaptureTrail,queueTrailOperations,saveTrailsOffline,readPathTracks,savePathTrack,readApproachDraft,saveApproachDraft,readTrailDraft,saveTrailDraft,rememberApproachSnapRadius,
    actorId:session.user.id,
    supported,
    checkingSupport,
    ...(persistence ? { persistence } : {}),
    online,canCapture,
    configured,
    unlocked,
    ...(snapshotView ? { snapshot:snapshotView } : {}),
    pendingCount,
    queue,
    discardBatch,
    syncing,
    ...(status ? { status } : {}),
    keyMode,
    requirePin,
    removePin,
    setup,
    unlock,
    lock,
    cacheWorkspace,
    readSavedWorkspace,
    cachePlaceMedia,
    cacheAreaPhotos,
    cacheProtectedObject,
    protectedObject,
    queueOperations,queueAccessOperations,queueFieldOperation,
    queueBoulderDraft,readRecordView,cacheRecordView,saveRopedOffline,readRopedOffline,queueRopedBatch,
    retryStaleField,
    retryStaleOperation,
    recoverApproachDraft,
    sync,
    setMobileDataAllowed,mobileDataAllowed,
  }), [canCaptureTrail,queueTrailOperations,saveTrailsOffline,readPathTracks,savePathTrack,readApproachDraft,saveApproachDraft,readTrailDraft,saveTrailDraft,cacheAreaPhotos,cachePlaceMedia, cacheProtectedObject, cacheWorkspace,readSavedWorkspace,canCapture, checkingSupport, configured, discardBatch, lock, online, queue,
    pendingCount, persistence, protectedObject,queueOperations,queueAccessOperations,queueBoulderDraft,queueFieldOperation,retryStaleField,retryStaleOperation,recoverApproachDraft,
    readRecordView,cacheRecordView,saveRopedOffline,readRopedOffline,queueRopedBatch,
    keyMode, requirePin, removePin, setup, snapshotView, status, supported, sync, syncing, unlock, unlocked, setMobileDataAllowed,mobileDataAllowed,rememberApproachSnapRadius,session.user.id]);

  return <OfflineContext.Provider value={value}><DrawpileWorkflowProvider key={session.user.id}>{children}</DrawpileWorkflowProvider></OfflineContext.Provider>;
}

export function useRockdevOffline(): RockdevOfflineController {
  const context = useContext(OfflineContext);
  if (!context) throw new Error("RockDev offline context is unavailable");
  return context;
}
