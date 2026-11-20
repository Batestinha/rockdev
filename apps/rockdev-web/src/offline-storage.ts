import {readRetiredDevelopmentStages} from '@topomare/rockexplorer/climbing/retired-stage';
import {RockdevOfflineWorkspaceManifestV16Schema} from '@topomare/rockdev-contracts';
import {RecordViewV2Schema,type RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import {type RockdevOfflineWorkspaceManifestV16} from '@topomare/rockdev-contracts';
import {ApproachEditorDraftSchema,type ApproachEditorDraft} from './approach-editor-draft.js';
import {PathTrackSchema,type PathTrack} from '@topomare/rockdev-contracts';
import {RockdevOfflineWorkspaceManifestV15Schema,RockdevOfflineSyncBatchV12Schema,RockdevOfflineSyncReceiptV12Schema,type RockdevOfflineWorkspaceManifestV15,type RockdevOfflineSyncReceiptV12} from '@topomare/rockdev-contracts';
import {TrailDraftSchema,type TrailDraft} from './trail-drawing.js';
import {RockdevOfflineSyncBatchV13Schema,RockdevOfflineSyncReceiptV13Schema,RockdevOfflineRopedClimbsV1Schema,
  type RockdevOfflineSyncReceiptV13,type RockdevOfflineRopedClimbsV1} from '@topomare/rockdev-contracts';
import { z } from "zod";
import {
  IsoDateTimeSchema, UuidSchema, canonicalJson, RockdevOfflineObjectManifestV1Schema,
  ROCKDEV_OFFLINE_V6_CONTRACT,
  RockdevRetainedOfflineSyncBatchSchema,
  RockdevOfflineSyncReceiptV1Schema,
  RockdevOfflineWorkspaceManifestV5Schema,
  RockdevOfflineWorkspaceManifestV6Schema,
  RockdevOfflineWorkspaceManifestV7Schema, RockdevOfflineWorkspaceManifestV8Schema,
  RockdevOfflineWorkspaceManifestV9Schema,
  RockdevOfflineWorkspaceManifestV11Schema,RockdevOfflineWorkspaceManifestV12Schema,RockdevOfflineWorkspaceManifestV13Schema,
  RockdevOfflineWorkspaceManifestV14Schema,
  RockdevOfflineSyncBatchV8Schema,
  RockdevOfflineSyncResponseV8Schema,
  RockdevOfflineSyncBatchV9Schema,
  RockdevOfflineSyncReceiptV9Schema,
  RockdevOfflineSyncBatchV10Schema,RockdevOfflineSyncReceiptV10Schema,isRockdevOfflineApproachOperation,rockdevOfflineApproachTarget,
  RockdevOfflineApproachOperationSchema,
  RockdevOfflineSyncBatchV11Schema,RockdevOfflineSyncReceiptV11Schema,isRockdevOfflineApproachOperationV11,rockdevOfflineApproachTargetV11,
  RockdevOfflineApproachOperationV11Schema,
  RockdevPlaceMediaResponseSchema,
  type RockdevPlaceMediaResponse,
  type RockdevRetainedOfflineSyncBatch,
  type RockdevOfflineSyncReceiptV1,
  type RockdevOfflineWorkspaceManifestV6,
  type RockdevOfflineWorkspaceManifestV7, type RockdevOfflineWorkspaceManifestV8,
  type RockdevOfflineWorkspaceManifestV9,
  type RockdevOfflineWorkspaceManifestV11,type RockdevOfflineWorkspaceManifestV12,type RockdevOfflineWorkspaceManifestV13,
  type RockdevOfflineWorkspaceManifestV14,
  type RockdevOfflineSyncResponseV8,
  type RockdevOfflineSyncReceiptV9,type RockdevOfflineSyncReceiptV10,type RockdevOfflineSyncReceiptV11,
  type RockdevOfflineOperationV10,type RockdevOfflineOperationV11,
  RockdevOfflinePermitEnrollmentResponseV1Schema,
  type RockdevOfflinePermitEnrollmentResponseV1,
} from "@topomare/rockdev-contracts";
import { IncrementalSha256 } from "./sha256-incremental.js";
import {openSnapshotOffThread,sealSnapshotOffThread} from './offline-vault-client.js';
import {prepareOfflineApproachRecovery} from './offline-approach-recovery.js';
import {prepareOfflineApproachRecoveryV3} from './offline-approach-recovery-v3.js';
import {OFFLINE_PIN_PATTERN,derivePinKey as deriveSharedPinKey,deviceWrappingKey as sharedDeviceWrappingKey,unwrapOfflineKey,wrapOfflineKey,type DeviceKeyStore,type WrappedOfflineKey} from '@topomare/rockexplorer/map/offline-key';

const DATABASE_NAME = "topomare-rockdev-offline-v1";
const DATABASE_VERSION = 1;
const KEY_ID = "primary";
const PBKDF2_ITERATIONS = 600_000;

const DEVICE_KEY_ID = "device";
export type RockdevOfflineKeyMode = "NONE" | "DEVICE" | "PIN";
/** DEVICE: wrapped by a non-extractable browser key, so opening needs no PIN. PIN: wrapped by a key derived from a PIN.
 * Records without a mode predate this choice: their next unlock moves them to DEVICE, unless someone chose the PIN. */
// The protection policy (device key, chosen PIN, legacy conversion) is Rockexplorer's; this record adds the row identity.
interface WrappedWorkspaceKey extends WrappedOfflineKey {
  id: typeof KEY_ID;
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

export type RockdevOfflineSnapshot = {identity:{id:string;displayName:string}; workspace:RockdevOfflineWorkspace; mediaByPlace:Record<string,RockdevPlaceMediaResponse>; cachedAt:string; permit?:RockdevOfflinePermitEnrollmentResponseV1|undefined; deviceRevokedAt?:string|undefined; approachSnapRadiusMetres?:number|undefined};
// One schema per saved version, chosen by its schemaVersion. A z.union of the ten versions tried them in order and parsed
// the whole national workspace (~18 MB, 11-20) against every older one before reaching V16, on each vault load, save and
// update. Only the schema with the matching schemaVersion literal can accept a workspace, so the result is the same.
const SavedWorkspaceSchemas:Readonly<Record<number,z.ZodType<RockdevOfflineWorkspace,z.ZodTypeDef,unknown>>>={
  6:RockdevOfflineWorkspaceManifestV6Schema,7:RockdevOfflineWorkspaceManifestV7Schema,8:RockdevOfflineWorkspaceManifestV8Schema,
  9:RockdevOfflineWorkspaceManifestV9Schema,11:RockdevOfflineWorkspaceManifestV11Schema,12:RockdevOfflineWorkspaceManifestV12Schema,
  13:RockdevOfflineWorkspaceManifestV13Schema,14:RockdevOfflineWorkspaceManifestV14Schema,15:RockdevOfflineWorkspaceManifestV15Schema,
  16:RockdevOfflineWorkspaceManifestV16Schema,
};
const SavedWorkspaceSchema=z.unknown().transform((raw,ctx):RockdevOfflineWorkspace=>{
  const version=raw&&typeof raw==='object'?(raw as {schemaVersion?:unknown}).schemaVersion:undefined;
  const schema=typeof version==='number'?SavedWorkspaceSchemas[version]:undefined;
  if(!schema){ctx.addIssue({code:'custom',path:['schemaVersion'],message:'Unsupported saved workspace version'});return z.NEVER;}
  const parsed=schema.safeParse(raw);
  if(!parsed.success){for(const issue of parsed.error.issues)ctx.addIssue(issue);return z.NEVER;}
  return parsed.data;
});
const SnapshotShapeSchema = z.object({
  identity: z.object({ id: UuidSchema, displayName: z.string().min(1).max(1_000) }).strict(),
  workspace: SavedWorkspaceSchema,
  mediaByPlace: z.record(UuidSchema, RockdevPlaceMediaResponseSchema),
  cachedAt: IsoDateTimeSchema,
  permit:RockdevOfflinePermitEnrollmentResponseV1Schema.optional(),
  deviceRevokedAt:IsoDateTimeSchema.optional(),
  approachSnapRadiusMetres:z.number().finite().min(1).max(100).optional(),
}).strict().superRefine((snapshot,context)=>{
  if((snapshot.workspace.schemaVersion===12||snapshot.workspace.schemaVersion===13||snapshot.workspace.schemaVersion===14||(snapshot.workspace.schemaVersion===15||snapshot.workspace.schemaVersion===16))&&
    snapshot.workspace.snapshot.accountId!==snapshot.identity.id)
    context.addIssue({code:"custom",path:["workspace","snapshot","accountId"],
      message:"This snapshot belongs to another account"});

});

// Validate the current read view, then retain digest-bound workspace bytes.
// Presentation decodes the retired stage separately; retries keep their original binding.
const SnapshotSchema:z.ZodType<RockdevOfflineSnapshot,z.ZodTypeDef,unknown>=z.unknown().transform((raw,ctx)=>{
 const checked=SnapshotShapeSchema.safeParse(readRetiredDevelopmentStages(raw));
 if(!checked.success){for(const issue of checked.error.issues)ctx.addIssue(issue);return z.NEVER;}
 const original=(raw as {workspace:Record<string,unknown>}).workspace;
 if([12,13,14,15,16].includes(checked.data.workspace.schemaVersion)){
  const {snapshot,...state}=original,binding=snapshot as {stateSha256:string};
  if(new IncrementalSha256().update(new TextEncoder().encode(canonicalJson(state))).digestHex()!==binding.stateSha256){
   ctx.addIssue({code:'custom',path:['workspace','snapshot'],message:'Saved workspace integrity check failed'});return z.NEVER;
  }
  return {...checked.data,workspace:original as RockdevOfflineWorkspace};
 }
 return checked.data;
});

export type RockdevOfflineWorkspace = RockdevOfflineWorkspaceManifestV6 | RockdevOfflineWorkspaceManifestV7 |
  RockdevOfflineWorkspaceManifestV8|RockdevOfflineWorkspaceManifestV9|RockdevOfflineWorkspaceManifestV11|RockdevOfflineWorkspaceManifestV12|
  RockdevOfflineWorkspaceManifestV13|RockdevOfflineWorkspaceManifestV14|RockdevOfflineWorkspaceManifestV15|RockdevOfflineWorkspaceManifestV16;
const StoredFieldBatchV8Schema=RockdevOfflineSyncBatchV8Schema.innerType().extend({
  submissionState:z.literal("NEVER_ATTEMPTED"),objects:z.array(z.never()).length(0),
  sequence:z.number().int().positive().safe(),
  recoveryOf:z.object({batchId:UuidSchema,mutationId:UuidSchema,
    fieldRevision:z.number().int().positive().safe()}).strict().optional(),
}).strict();
const JournalMetadataShape={
  accountId:UuidSchema,submissionState:z.literal("NEVER_ATTEMPTED"),
  objects:z.array(RockdevOfflineObjectManifestV1Schema.refine(object=>object.kind==="PHOTO","Only declared photos belong in the v9 journal")).max(100),
  sequence:z.number().int().positive().safe(),
  recoveryOf:z.object({batchId:UuidSchema,operationId:UuidSchema,
    fieldRevision:z.number().int().positive().safe().optional(),revisionKey:z.string().min(1).max(100).optional()})
    .strict().refine(value=>(value.fieldRevision!==undefined)!==(value.revisionKey!==undefined),
      "A recovery must identify exactly one compared revision").optional(),
};
function validateJournalObjects(stored:{operations:(RockdevOfflineOperationV10|RockdevOfflineOperationV11)[];
  objects:z.infer<typeof RockdevOfflineObjectManifestV1Schema>[]},context:z.RefinementCtx){
  const photos=stored.operations.filter(operation=>(operation.kind==="PHOTO_ADD"||operation.kind==="PHOTO_REPLACEMENT")),ids=new Set<string>();
  for(const object of stored.objects){
    const photo=photos.find(operation=>operation.localPhotoId===object.objectId);
    if(ids.has(object.objectId)||!photo||photo.photo.sha256!==object.sha256||photo.photo.byteSize!==object.byteSize||
      photo.photo.mimeType!==object.mimeType)context.addIssue({code:"custom",path:["objects"],message:"Protected objects must match their saved photo declarations"});
    ids.add(object.objectId);
  }
  if(photos.some(photo=>!ids.has(photo.localPhotoId)))context.addIssue({code:"custom",path:["objects"],message:"Every photo needs its retained protected object"});
}
const StoredBatchV9Schema=RockdevOfflineSyncBatchV9Schema.innerType().extend(JournalMetadataShape).strict().superRefine((stored,context)=>{
  const {accountId:_account,submissionState:_state,objects:_objects,sequence:_sequence,recoveryOf:_recovery,...batch}=stored;
  const checked=RockdevOfflineSyncBatchV9Schema.safeParse(batch);
  if(!checked.success)for(const issue of checked.error.issues)context.addIssue(issue);
  validateJournalObjects(stored,context);
});
const StoredBatchV10Schema=RockdevOfflineSyncBatchV10Schema.innerType().extend(JournalMetadataShape).strict().superRefine((stored,context)=>{
  const {accountId:_account,submissionState:_state,objects:_objects,sequence:_sequence,recoveryOf:_recovery,...batch}=stored;
  const checked=RockdevOfflineSyncBatchV10Schema.safeParse(batch);
  if(!checked.success)for(const issue of checked.error.issues)context.addIssue(issue);
  validateJournalObjects(stored,context);
});
const StoredBatchV11Schema=RockdevOfflineSyncBatchV11Schema.innerType().extend(JournalMetadataShape).strict().superRefine((stored,context)=>{
  const {accountId:_account,submissionState:_state,objects:_objects,sequence:_sequence,recoveryOf:_recovery,...batch}=stored;
  const checked=RockdevOfflineSyncBatchV11Schema.safeParse(batch);
  if(!checked.success)for(const issue of checked.error.issues)context.addIssue(issue);
  validateJournalObjects(stored,context);
});

const StoredBatchV12Schema=RockdevOfflineSyncBatchV12Schema.innerType().extend({...JournalMetadataShape,objects:z.array(z.never()).length(0)}).strict()
  .superRefine((stored,ctx)=>{const {accountId:_actor,submissionState:_state,objects:_objects,sequence:_sequence,recoveryOf:_recovery,...batch}=stored;
    const checked=RockdevOfflineSyncBatchV12Schema.safeParse(batch);if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);});

// Roped journals are the owner's own idempotent command batches; the device
// keeps them byte-for-byte and replays them unchanged.
const StoredBatchV13Schema=RockdevOfflineSyncBatchV13Schema.innerType().extend({...JournalMetadataShape,objects:z.array(z.never()).length(0)}).strict()
  .superRefine((stored,ctx)=>{const {accountId:_actor,submissionState:_state,objects:_objects,sequence:_sequence,recoveryOf:_recovery,...batch}=stored;
    if(stored.recoveryOf)ctx.addIssue({code:'custom',message:'A roped journal is never a recovery of another draft'});
    const checked=RockdevOfflineSyncBatchV13Schema.safeParse(batch);if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);});
export type RockdevStoredRopedBatch=z.infer<typeof StoredBatchV13Schema>;

export type RockdevQueuedOfflineBatch = RockdevRetainedOfflineSyncBatch |
  z.infer<typeof StoredFieldBatchV8Schema>|z.infer<typeof StoredBatchV9Schema>|z.infer<typeof StoredBatchV10Schema>|
  z.infer<typeof StoredBatchV11Schema>|z.infer<typeof StoredBatchV12Schema>|RockdevStoredRopedBatch;

function currentOfflineMapMetadata(workspace: Record<string, unknown>): { workspace: Record<string, unknown>; changed: boolean } {
  // Digest-bound snapshots are immutable. Read them without metadata rewrites.
  if(workspace.schemaVersion===12||workspace.schemaVersion===13||workspace.schemaVersion===14||(workspace.schemaVersion===15||workspace.schemaVersion===16))return {workspace,changed:false};
  let next = workspace, changed = false;
  if (workspace.schemaVersion === 6 && workspace.mapCatalog !== null) {
    // Retain old field queues, but require a current catalog/map download.
    return { workspace: { ...workspace, mapCatalog: null }, changed: true };
  }
  const limits = z.object({ maximumPortablePackEntries: z.number() }).passthrough().safeParse(workspace.limits);
  if (workspace.schemaVersion === 7 && limits.success && limits.data.maximumPortablePackEntries === 57) {
    next = { ...next, limits: { ...limits.data, maximumPortablePackEntries: 58 } }; changed = true;
  }
  const catalog = z.object({ sources: z.array(z.unknown()) }).passthrough().safeParse(workspace.mapCatalog);
  if (catalog.success) {
    const retired = z.object({ sourceId: z.string(), role: z.literal("LIDAR_DEM"), resolutionClass: z.literal("RENDER"),
      derivation: z.object({ algorithm: z.literal("GAUSSIAN_SIGMA2_RADIUS6_TERRARIUM_V1") }).passthrough() }).passthrough();
    const removed = new Set(catalog.data.sources.flatMap(source => { const parsed = retired.safeParse(source); return parsed.success ? [parsed.data.sourceId] : []; }));
    if (removed.size) {
      const sourceId = (value: unknown) => z.object({ sourceId: z.string() }).passthrough().parse(value).sourceId;
      const mapCatalog = { ...catalog.data, sources: catalog.data.sources.filter(source => !removed.has(sourceId(source))),
        ...(Array.isArray(catalog.data.coverage) ? { coverage: catalog.data.coverage.filter(item =>
          ![...removed].some(id => sourceId(item) === id || sourceId(item).startsWith(`${id}:`))) } : {}) };
      const digest = new IncrementalSha256().update(new TextEncoder().encode(canonicalJson(mapCatalog))).digestHex();
      next = { ...next, mapCatalog: { ...mapCatalog, catalogVersion: `offline-discovery-${digest.slice(0,32)}` } }; changed = true;
    }
  }
  return { workspace: next, changed };
}

// Retired metadata is read only for one atomic upgrade. The original encrypted
// snapshot remains archived; queued requests and submission attempts are untouched.
export function upgradeRockdevOfflineSnapshot(value: unknown): {
  snapshot: RockdevOfflineSnapshot; migrated: boolean; archiveKey?: "snapshot:v5" | "snapshot:before-discovery";
} {
  const candidate = z.object({ workspace: z.object({ schemaVersion: z.number() }).passthrough() })
    .passthrough().parse(value);
  if ([6,7,8,9,11,12,13,14,15,16].includes(candidate.workspace.schemaVersion)) {
    const metadata = currentOfflineMapMetadata(candidate.workspace);
    return { snapshot: SnapshotSchema.parse({ ...candidate, workspace: metadata.workspace }), migrated: metadata.changed,
      ...(metadata.changed ? { archiveKey: "snapshot:before-discovery" as const } : {}) };
  }
  if (candidate.workspace.schemaVersion !== 5) {
    throw new Error("This saved workspace format is retired. Its encrypted data has been preserved.");
  }
  const old = RockdevOfflineWorkspaceManifestV5Schema.parse(readRetiredDevelopmentStages(currentOfflineMapMetadata(candidate.workspace).workspace));
  const { assignments: _retiredAssignments, ...places } = old;
  const { snapshot } = upgradeRockdevOfflineSnapshot({
    identity: candidate.identity,
    workspace: {
      ...places, schemaVersion: 6, contract: ROCKDEV_OFFLINE_V6_CONTRACT,
      mapCatalog: old.mapCatalog.schemaVersion === 3 ? old.mapCatalog : null,
    },
    mediaByPlace: candidate.mediaByPlace ?? {},
    cachedAt: candidate.cachedAt,
  });
  return { snapshot, migrated: true, archiveKey: "snapshot:v5" };
}

/** The saved snapshot record's plaintext (UTF-8 JSON) after validation, and back. offline-vault-worker.ts runs these
 * off the page's main thread (11-20: the national workspace is ~18 MB); the store falls back to them on the page. */
export function encodeSavedSnapshot(snapshot:unknown):Uint8Array<ArrayBuffer>{
  return new TextEncoder().encode(JSON.stringify(SnapshotSchema.parse(snapshot)));
}
export function decodeSavedSnapshot(plaintext:ArrayBuffer):ReturnType<typeof upgradeRockdevOfflineSnapshot>{
  return upgradeRockdevOfflineSnapshot(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(plaintext)));
}

const SavedRopedClimbsSchema=z.object({accountId:UuidSchema,savedAt:IsoDateTimeSchema}).passthrough();

const QueueStateSchema = z.object({
  attempts: z.number().int().nonnegative().safe(),
  earlierAttemptsUnknown: z.boolean(),
  lastAttemptAt: IsoDateTimeSchema.optional(),
  receipt: z.union([RockdevOfflineSyncReceiptV1Schema,RockdevOfflineSyncResponseV8Schema,
    RockdevOfflineSyncReceiptV9Schema,RockdevOfflineSyncReceiptV10Schema,RockdevOfflineSyncReceiptV11Schema,RockdevOfflineSyncReceiptV12Schema,
    RockdevOfflineSyncReceiptV13Schema]).optional(),
  error: z.string().max(2_000).optional(),
}).strict();
type QueueState = z.infer<typeof QueueStateSchema>;
export interface RockdevOfflineQueueEntry extends QueueState {
  batch: RockdevQueuedOfflineBatch;
  submissionState: "NEVER_ATTEMPTED" | "SUBMISSION_ATTEMPTED";
}
export function isTerminalOfflineReceipt(receipt?: RockdevOfflineSyncReceiptV1|RockdevOfflineSyncResponseV8|
  RockdevOfflineSyncReceiptV9|RockdevOfflineSyncReceiptV10|RockdevOfflineSyncReceiptV11|RockdevOfflineSyncReceiptV12|RockdevOfflineSyncReceiptV13): boolean {
  if(!receipt)return false;
  if("schemaVersion" in receipt&&receipt.schemaVersion===13)return true;
  if("schemaVersion" in receipt&&(receipt.schemaVersion===9||receipt.schemaVersion===10||receipt.schemaVersion===11||receipt.schemaVersion===12))
    return receipt.stage!=="RETRY_PENDING";
  return "results" in receipt?receipt.results.every(result=>result.status!=="DEFERRED"):
    ["APPLIED", "QUARANTINED", "FAILED"].includes(receipt.stage);
}

function sameRecord(left?: EncryptedRecord, right?: EncryptedRecord): boolean {
  if (!left || !right) return left === right;
  const a = new Uint8Array(left.iv);
  const b = new Uint8Array(right.iv);
  return left.updatedAt === right.updatedAt && a.length === b.length && a.every((value, index) => value === b[index]);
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
  if (!OFFLINE_PIN_PATTERN.test(pin)) throw new Error("RockDev offline PIN must contain 6 to 12 digits");
  return deriveSharedPinKey(pin, salt, iterations);
}

async function readWrappedKey(database: IDBDatabase): Promise<WrappedWorkspaceKey | undefined> {
  const transaction = database.transaction("keys", "readonly");
  const done = transactionPromise(transaction);
  const value = await requestPromise(transaction.objectStore("keys").get(KEY_ID));
  await done;
  return value as WrappedWorkspaceKey | undefined;
}

function deviceKeyStore(database: IDBDatabase): DeviceKeyStore {
  const read = async () => {
    const transaction = database.transaction("keys", "readonly");
    const done = transactionPromise(transaction);
    const value = await requestPromise(transaction.objectStore("keys").get(DEVICE_KEY_ID)) as { key: CryptoKey } | undefined;
    await done;
    return value?.key;
  };
  return { get: read, add: async key => {
    const transaction = database.transaction("keys", "readwrite");
    const done = transactionPromise(transaction);
    transaction.objectStore("keys").add({ id: DEVICE_KEY_ID, key });
    await done;
  } };
}
const deviceWrappingKey = (database: IDBDatabase) => sharedDeviceWrappingKey(deviceKeyStore(database));
async function putWrappedKey(database: IDBDatabase, wrapped: WrappedOfflineKey, createdAt: string) {
  const transaction = database.transaction("keys", "readwrite");
  const done = transactionPromise(transaction);
  transaction.objectStore("keys").put({ id: KEY_ID, ...wrapped, createdAt } satisfies WrappedWorkspaceKey);
  await done;
}
async function rewrapForDevice(database: IDBDatabase, workspaceKey: CryptoKey, createdAt: string) {
  await putWrappedKey(database, await wrapOfflineKey(workspaceKey, { device: await deviceWrappingKey(database) }), createdAt);
}
async function unwrapWithDevice(database: IDBDatabase, wrapped: WrappedWorkspaceKey, extractable: boolean) {
  return unwrapOfflineKey(wrapped, { device: await deviceWrappingKey(database) }, extractable);
}
async function unwrapWithPin(wrapped: WrappedWorkspaceKey, pin: string, extractable: boolean) {
  if (!OFFLINE_PIN_PATTERN.test(pin)) throw new Error("RockDev offline PIN must contain 6 to 12 digits");
  return unwrapOfflineKey(wrapped, { pin }, extractable);
}
export async function rockdevOfflineKeyMode(): Promise<RockdevOfflineKeyMode> {
  if (!supportsRockdevOfflineStorage()) return "NONE";
  const database = await openDatabase();
  try { const wrapped = await readWrappedKey(database); return !wrapped ? "NONE" : wrapped.mode === "DEVICE" ? "DEVICE" : "PIN"; }
  finally { database.close(); }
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

  static async create(pin: string|undefined,deviceId?:string,initialSnapshot?:RockdevOfflineSnapshot): Promise<RockdevEncryptedOfflineStore> {
    const database = await openDatabase();
    try {
      if (await readWrappedKey(database)) throw new Error("RockDev offline workspace is already configured");
      const workspaceKey = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"],
      );
      if (pin !== undefined && !OFFLINE_PIN_PATTERN.test(pin)) throw new Error("RockDev offline PIN must contain 6 to 12 digits");
      const record: WrappedWorkspaceKey = { id: KEY_ID, createdAt: new Date().toISOString(),
        ...await wrapOfflineKey(workspaceKey, pin === undefined ? { device: await deviceWrappingKey(database) } : { pin }) };
      const store = new RockdevEncryptedOfflineStore(database, workspaceKey);
      const initialRecord = initialSnapshot
        ? await store.encryptSnapshot(initialSnapshot) : undefined;
      const transaction = database.transaction(["keys", "settings", "records"], "readwrite");
      const done = transactionPromise(transaction);
      try {
        transaction.objectStore("keys").add(record);
        if (deviceId) transaction.objectStore("settings").add({ id: "device-sequence", deviceId, sequence: 0 });
        if (initialRecord) transaction.objectStore("records").add(initialRecord);
        await done;
        return store;
      } catch (error) {
        try { transaction.abort(); } catch { /* Already aborted or completed. */ }
        await done.catch(() => undefined);
        throw error;
      }
    } catch (error) {
      database.close();
      throw error;
    }
  }

  static async unlock(pin: string): Promise<RockdevEncryptedOfflineStore> {
    const database = await openDatabase();
    try {
      const wrapped = await readWrappedKey(database);
      if (!wrapped) throw new Error("RockDev offline workspace is not configured");
      if (wrapped.pinChosen) return new RockdevEncryptedOfflineStore(database, await unwrapWithPin(wrapped, pin, false));
      // A PIN from before the device key: use it this one last time.
      await rewrapForDevice(database, await unwrapWithPin(wrapped, pin, true), wrapped.createdAt);
      const current = await readWrappedKey(database);
      return new RockdevEncryptedOfflineStore(database, await unwrapWithDevice(database, current!, false));
    } catch {
      database.close();
      throw new Error("RockDev offline PIN is incorrect or the workspace is damaged");
    }
  }

  /** Opens a store protected by this browser's device key. Undefined when it needs a PIN or does not exist. */
  static async openOnDevice(): Promise<RockdevEncryptedOfflineStore | undefined> {
    const database = await openDatabase();
    try {
      const wrapped = await readWrappedKey(database);
      if (wrapped?.mode !== "DEVICE") { database.close(); return undefined; }
      return new RockdevEncryptedOfflineStore(database, await unwrapWithDevice(database, wrapped, false));
    } catch {
      database.close();
      throw new Error("The offline workspace on this device is damaged");
    }
  }

  /** For shared devices: the next start asks for this PIN. */
  async requirePin(pin: string) {
    const wrapped = await readWrappedKey(this.database);
    if (wrapped?.mode !== "DEVICE") throw new Error("This workspace already has a PIN");
    if (!OFFLINE_PIN_PATTERN.test(pin)) throw new Error("RockDev offline PIN must contain 6 to 12 digits");
    const workspaceKey = await unwrapWithDevice(this.database, wrapped, true);
    await putWrappedKey(this.database, await wrapOfflineKey(workspaceKey, { pin }), wrapped.createdAt);
  }

  async removePin(pin: string) {
    const wrapped = await readWrappedKey(this.database);
    if (!wrapped || wrapped.mode === "DEVICE") return;
    let workspaceKey: CryptoKey;
    try { workspaceKey = await unwrapWithPin(wrapped, pin, true); } catch { throw new Error("RockDev offline PIN is incorrect or the workspace is damaged"); }
    await rewrapForDevice(this.database, workspaceKey, wrapped.createdAt);
  }

  close(): void {
    this.database.close();
  }

  async savePathTrack(accountId:string,input:PathTrack){
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    const track=PathTrackSchema.parse(input);await this.putEncrypted(`path-track:${accountId}:${track.trackId}`,track);
  }
  async readPathTracks(accountId:string):Promise<PathTrack[]>{
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    const prefix=`path-track:${accountId}:`,transaction=this.database.transaction('records','readonly'),done=transactionPromise(transaction);
    const records=await requestPromise(transaction.objectStore('records').getAll(IDBKeyRange.bound(prefix,prefix+'\uffff'),100)) as EncryptedRecord[];
    await done;return Promise.all(records.map(async r=>{const track=PathTrackSchema.parse(await this.decryptRecord(r));return track.status==='RECORDING'?{...track,status:'PAUSED' as const}:track;}));
  }

  async readApproachDraft(accountId:string,placeId:string):Promise<ApproachEditorDraft|undefined>{
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    const record=await this.getRecord('approach-draft:'+accountId+':'+placeId);if(!record)return;
    const value=await this.decryptRecord(record);return value===null?undefined:ApproachEditorDraftSchema.parse(value);
  }
  async saveApproachDraft(accountId:string,placeId:string,draft:ApproachEditorDraft|undefined){
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    await this.putEncrypted('approach-draft:'+accountId+':'+placeId,draft?ApproachEditorDraftSchema.parse(draft):null);
  }

  async readTrailDraft(accountId:string):Promise<TrailDraft|undefined>{
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    const record=await this.getRecord('trail-draft:'+accountId);if(!record)return;
    const value=await this.decryptRecord(record);return value===null?undefined:TrailDraftSchema.parse(value);
  }
  async saveTrailDraft(accountId:string,draft:TrailDraft|undefined){
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    await this.putEncrypted('trail-draft:'+accountId,draft?TrailDraftSchema.parse(draft):null);
  }

  /** The account's saved cliffs, routes and pitches, kept beside the snapshot. */
  async readRecordView(accountId:string,id:string):Promise<RecordViewV2|undefined>{
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    const record=await this.getRecord('record-view-v2:'+accountId+':'+id);
    return record?RecordViewV2Schema.parse(await this.decryptRecord(record)):undefined;
  }
  async saveRecordView(accountId:string,view:RecordViewV2){
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    const parsed=RecordViewV2Schema.parse(view);
    await this.putEncrypted('record-view-v2:'+accountId+':'+parsed.record.id,parsed);
  }

  async readRopedClimbs(accountId:string):Promise<RockdevOfflineRopedClimbsV1&{savedAt:string}|undefined>{
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    const record=await this.getRecord('roped-climbs:'+accountId);if(!record)return;
    const value=SavedRopedClimbsSchema.parse(await this.decryptRecord(record));
    if(value.accountId!==accountId)throw Error('Saved roped climbing belongs to another account.');
    const {accountId:_account,savedAt,...climbs}=value;return {...RockdevOfflineRopedClimbsV1Schema.parse(readRetiredDevelopmentStages(climbs)),savedAt};
  }
  async saveRopedClimbs(accountId:string,climbs:RockdevOfflineRopedClimbsV1){
    const snapshot=await this.loadSnapshot();if(snapshot?.identity.id!==accountId)throw Error('Unlock this account’s saved workspace.');
    await this.putEncrypted('roped-climbs:'+accountId,SavedRopedClimbsSchema.parse({...RockdevOfflineRopedClimbsV1Schema.parse(readRetiredDevelopmentStages(climbs)),accountId,savedAt:new Date().toISOString()}));
  }

  async saveSnapshot(snapshot: RockdevOfflineSnapshot): Promise<void> {
    const record = await this.encryptSnapshot(snapshot);
    const transaction = this.database.transaction("records", "readwrite");
    transaction.objectStore("records").put(record);
    await transactionPromise(transaction);
  }

  async updateSnapshot(update:(current:RockdevOfflineSnapshot)=>RockdevOfflineSnapshot):Promise<RockdevOfflineSnapshot>{
    // Encrypt outside the IndexedDB transaction, then compare the source bytes
    // before replacing it. Two browser tabs can safely merge their changes.
    for(let retry=0;retry<5;retry++){
      const source=await this.getRecord("snapshot");
      if(!source)throw new Error("The encrypted offline workspace is missing");
      const upgraded=await this.decryptSnapshot(source);
      if(upgraded.migrated){await this.loadSnapshot();continue;}
      const current=upgraded.snapshot;
      const next=update(current);
      const replacement=await this.encryptSnapshot(next);
      const transaction=this.database.transaction("records","readwrite");
      const done=transactionPromise(transaction),records=transaction.objectStore("records");
      const persisted=await requestPromise(records.get("snapshot")) as EncryptedRecord|undefined;
      if(!sameRecord(persisted,source)){
        transaction.abort();await done.catch(()=>undefined);continue;
      }
      records.put(replacement);await done;return next;
    }
    throw new Error("The saved workspace changed in another window. Retry this action.");
  }

  async loadSnapshot(): Promise<RockdevOfflineSnapshot | undefined> {
    const source = await this.getRecord("snapshot");
    if (!source) return undefined;
    const { snapshot, migrated, archiveKey } = await this.decryptSnapshot(source);
    // Retired sync formats fail before migration; neither queue nor snapshot is destroyed.
    await this.queueEntries();
    if (migrated) {
      const replacement = await this.encryptSnapshot(snapshot);
      const transaction = this.database.transaction("records", "readwrite");
      const done = transactionPromise(transaction);
      const records = transaction.objectStore("records");
      const current = await requestPromise(records.get("snapshot")) as EncryptedRecord | undefined;
      if (!sameRecord(current, source)) {
        transaction.abort();
        await done.catch(() => undefined);
        throw new Error("The saved workspace changed in another window. Unlock it again to finish upgrading.");
      }
      const archiveId = archiveKey === "snapshot:v5" ? archiveKey
        : `snapshot:before-discovery:${source.updatedAt}:${[...new Uint8Array(source.iv)].map(value => value.toString(16).padStart(2,"0")).join("")}`;
      records.add({ ...source, id: archiveId } satisfies EncryptedRecord);
      records.put(replacement);
      await done;
    }
    return snapshot;
  }

  async enqueue(batchInput: RockdevQueuedOfflineBatch): Promise<void> {
    const batch = batchInput.schemaVersion===13?StoredBatchV13Schema.parse(batchInput):batchInput.schemaVersion===12?StoredBatchV12Schema.parse(batchInput):batchInput.schemaVersion===11?StoredBatchV11Schema.parse(batchInput):
      batchInput.schemaVersion===10?StoredBatchV10Schema.parse(batchInput):batchInput.schemaVersion===9?StoredBatchV9Schema.parse(batchInput):
      batchInput.schemaVersion===8?StoredFieldBatchV8Schema.parse(batchInput):
      RockdevRetainedOfflineSyncBatchSchema.parse(batchInput);
    if (batch.submissionState !== "NEVER_ATTEMPTED") throw new Error("New local work must be unsubmitted");
    const sourceRecords:EncryptedRecord[]=[];
    let recoveryView:{records:Array<{id:string;record:EncryptedRecord|undefined}>;indexes:QueueIndex[]}|undefined;
    if(batch.schemaVersion===10&&batch.recoveryOf&&batch.operations.some(isRockdevOfflineApproachOperation)){
      if(batch.operations.length!==1||!batch.recoveryOf.revisionKey)throw Error('An approach recovery requires one explicitly compared draft.');
      // Capture the encrypted comparison inputs before reading them. The final
      // write checks every record and queue identity in one IDB transaction.
      const read=this.database.transaction(['queue','records'],'readonly'),readDone=transactionPromise(read);
      const indexes=await requestPromise(read.objectStore('queue').getAll()) as QueueIndex[];
      const ids=['snapshot',...indexes.flatMap(i=>[`queue:${i.id}`,`queue-state:${i.id}`])];
      const encrypted=await Promise.all(ids.map(id=>requestPromise(read.objectStore('records').get(id)) as Promise<EncryptedRecord|undefined>));
      await readDone;recoveryView={indexes,records:ids.map((id,i)=>({id,record:encrypted[i]}))};
      const snapshot=await this.loadSnapshot(),entries=await this.queueEntries(),op=batch.operations[0]!;
      if(!snapshot||snapshot.identity.id!==batch.accountId||snapshot.workspace.schemaVersion!==13||snapshot.deviceRevokedAt)
        throw Error('Refresh this account’s current workspace before approach recovery.');
      if(!isRockdevOfflineApproachOperation(op))throw Error('An approach recovery requires its original action.');
      const compared=prepareOfflineApproachRecovery(batch.recoveryOf.batchId,batch.recoveryOf.operationId,snapshot.workspace,entries,
        op.kind==='APPROACH_SEGMENT'?op.selectedPathIds:undefined);
      if(compared.deviceId!==batch.deviceId||compared.revisionKey!==batch.recoveryOf.revisionKey||
        canonicalJson(op)!==canonicalJson({...compared.operation,operationId:op.operationId,observedAt:op.observedAt})||
        op.operationId===compared.original.operationId||entries.some(e=>e.batch.sequence>=batch.sequence))
        throw Error('The workspace or draft changed. Refresh and compare this approach again.');
    }
    if(batch.schemaVersion===11&&batch.recoveryOf&&batch.operations.some(operation=>
      isRockdevOfflineApproachOperationV11(operation)&&operation.legacyRecoveryOf)){
      if(batch.operations.length!==1||!batch.recoveryOf.revisionKey)throw Error('A legacy access recovery requires one explicitly compared draft.');
      const read=this.database.transaction(['queue','records'],'readonly'),readDone=transactionPromise(read);
      const indexes=await requestPromise(read.objectStore('queue').getAll()) as QueueIndex[];
      const ids=['snapshot',...indexes.flatMap(index=>[`queue:${index.id}`,`queue-state:${index.id}`])];
      const encrypted=await Promise.all(ids.map(id=>requestPromise(read.objectStore('records').get(id)) as Promise<EncryptedRecord|undefined>));
      await readDone;recoveryView={indexes,records:ids.map((id,index)=>({id,record:encrypted[index]}))};
      const snapshot=await this.loadSnapshot(),entries=await this.queueEntries(),operation=batch.operations[0]!;
      if(!snapshot||snapshot.identity.id!==batch.accountId||(snapshot.workspace.schemaVersion!==14&&snapshot.workspace.schemaVersion!==15)||snapshot.deviceRevokedAt)
        throw Error('Refresh this account’s current entry-free workspace before access recovery.');
      if(!isRockdevOfflineApproachOperationV11(operation)||!operation.legacyRecoveryOf)
        throw Error('A legacy access recovery requires its original v10 action.');
      const legacy=operation.legacyRecoveryOf,selected=operation.kind==='APPROACH_SEGMENT'?operation.selectedOwners:undefined;
      const compared=prepareOfflineApproachRecoveryV3(legacy.batchId,legacy.operationId,snapshot.workspace,entries,selected);
      if(compared.deviceId!==batch.deviceId||legacy.operationSha256!==compared.operationSha256||
        compared.revisionKey!==batch.recoveryOf.revisionKey||legacy.revisionKey!==compared.revisionKey||
        canonicalJson(operation)!==canonicalJson({...compared.operation,operationId:operation.operationId,observedAt:operation.observedAt})||
        operation.operationId===compared.original.operationId||entries.some(entry=>entry.batch.sequence>=batch.sequence))
        throw Error('The workspace or legacy draft changed. Refresh and compare this access recovery again.');
    }
    if(batch.schemaVersion===13){
      const snapshot=await this.loadSnapshot(),operation=batch.operations[0]!;
      if(snapshot?.identity.id!==batch.accountId||snapshot.deviceRevokedAt)throw Error('Unlock the original account before saving roped climbing.');
      // One saved journal per owner mutation identity: saving the same batch
      // twice keeps the first copy.
      if((await this.queueEntries()).some(entry=>entry.batch.schemaVersion===13&&entry.batch.operations[0]!.operationId===operation.operationId))
        throw Error('This roped change is already saved on this device.');
    }
    if(batch.schemaVersion===12){
      const snapshot=await this.loadSnapshot();
      if(snapshot?.identity.id!==batch.accountId||snapshot.deviceRevokedAt)throw Error('Unlock the original trail account before saving.');
      for(const operation of batch.operations)for(const reference of operation.journalDependencies??[]){
        const source=await this.readQueue(reference.batchId),previous=source.entry.batch;
        if(previous.schemaVersion!==12||previous.accountId!==batch.accountId||previous.deviceId!==batch.deviceId||previous.sequence>=batch.sequence||
          !previous.operations.some(op=>op.operationId===reference.operationId&&op.trailId===operation.trailId))
          throw Error('A trail edit requires its original account, device and earlier trail journal.');
        sourceRecords.push(source.batchRecord);
      }
      if(batch.recoveryOf){const source=await this.readQueue(batch.recoveryOf.batchId),previous=source.entry.batch;
        const result=source.entry.receipt&&'results' in source.entry.receipt?source.entry.receipt.results.find(r=>'operationId' in r&&r.operationId===batch.recoveryOf!.operationId):undefined;
        if(batch.operations.length!==1||previous.schemaVersion!==12||previous.accountId!==batch.accountId||previous.deviceId!==batch.deviceId||
          !previous.operations.some(op=>op.operationId===batch.recoveryOf!.operationId&&op.trailId===batch.operations[0]!.trailId)||
          !result||!['STALE','REJECTED','REVOKED'].includes(result.status))throw Error('A trail recovery requires its retained failed receipt.');
        sourceRecords.push(source.batchRecord);
      }
    }
    if(batch.schemaVersion===9||batch.schemaVersion===10||batch.schemaVersion===11)for(const operation of batch.operations){
      const references=batch.schemaVersion===11&&isRockdevOfflineApproachOperationV11(operation)?operation.journalDependencies:
        batch.schemaVersion===10&&isRockdevOfflineApproachOperation(operation)?operation.journalDependencies:undefined;
      for(const reference of references??[]){
        const source=await this.readQueue(reference.batchId),sourceBatch=source.entry.batch;
        if(sourceBatch.schemaVersion!==batch.schemaVersion||sourceBatch.accountId!==batch.accountId||sourceBatch.deviceId!==batch.deviceId||
          sourceBatch.sequence>=batch.sequence||!sourceBatch.operations.some(o=>o.operationId===reference.operationId))
          throw new Error('An approach draft requires its original account and device journal dependency.');
        sourceRecords.push(source.batchRecord);
      }
      if(operation.kind==="PHOTO_REPLACEMENT_CONFIRM"){
        if(operation.replacement.batchId===batch.batchId)continue;
        const reference=operation.replacement,source=await this.readQueue(reference.batchId),sourceBatch=source.entry.batch;
        const replacement=(sourceBatch.schemaVersion===9||sourceBatch.schemaVersion===10||sourceBatch.schemaVersion===11)?
          sourceBatch.operations.find(item=>item.operationId===reference.operationId):undefined;
        if((sourceBatch.schemaVersion!==9&&sourceBatch.schemaVersion!==10&&sourceBatch.schemaVersion!==11)||
          sourceBatch.accountId!==batch.accountId||replacement?.kind!=="PHOTO_REPLACEMENT"||
          replacement.localReplacementId!==reference.localReplacementId)throw new Error("Confirmation requires the original account replacement journal");
        sourceRecords.push(source.batchRecord);continue;
      }
      if(operation.kind!=="TOPO_MARKUP"||operation.photo.referenceKind!=="JOURNAL_PHOTO"||operation.photo.batchId===batch.batchId)continue;
      const reference=operation.photo,source=await this.readQueue(reference.batchId),sourceBatch=source.entry.batch;
      const photo=(sourceBatch.schemaVersion===9||sourceBatch.schemaVersion===10||sourceBatch.schemaVersion===11)?
        sourceBatch.operations.find(item=>item.operationId===reference.operationId):undefined;
      if((sourceBatch.schemaVersion!==9&&sourceBatch.schemaVersion!==10&&sourceBatch.schemaVersion!==11)||
        sourceBatch.accountId!==batch.accountId||(photo?.kind!=="PHOTO_ADD"&&photo?.kind!=="PHOTO_REPLACEMENT")||
        photo.localPhotoId!==operation.photo.localPhotoId||photo.photo.sha256!==operation.markup.image.sha256||
        photo.photo.width!==operation.markup.image.width||photo.photo.height!==operation.markup.image.height||
          photo.kind==="PHOTO_REPLACEMENT"&&(!operation.problemTarget||!photo.sourceProblems.some(problem=>problem.problemId===operation.problemTarget?.sourceProblemId))||
          photo.kind==="PHOTO_ADD"&&operation.problemTarget)
        throw new Error("A saved drawing requires its original account's matching photo journal");
      sourceRecords.push(source.batchRecord);
    }
    const record = await this.encryptRecord(`queue:${batch.batchId}`, batch);
    const transaction = this.database.transaction(["queue", "records"], "readwrite");
    const done=transactionPromise(transaction);
    const records=transaction.objectStore("records");
    const [retained,recoveryRecords,indexes]=await Promise.all([
      Promise.all(sourceRecords.map(source=>requestPromise(records.get(source.id)) as Promise<EncryptedRecord|undefined>)),
      Promise.all((recoveryView?.records??[]).map(source=>requestPromise(records.get(source.id)) as Promise<EncryptedRecord|undefined>)),
      recoveryView?requestPromise(transaction.objectStore('queue').getAll()) as Promise<QueueIndex[]>:Promise.resolve([]),
    ]);
    if(retained.some((source,index)=>!sameRecord(source,sourceRecords[index]))||recoveryView&&(
      recoveryRecords.some((record,i)=>!sameRecord(record,recoveryView.records[i]?.record))||
      canonicalJson([...indexes].sort((a,b)=>a.id.localeCompare(b.id)))!==canonicalJson([...recoveryView.indexes].sort((a,b)=>a.id.localeCompare(b.id))))){
      transaction.abort();await done.catch(()=>undefined);
      throw new Error("The saved workspace or source journal changed. Compare the draft again before saving.");
    }
    transaction.objectStore("records").add(record);
    transaction.objectStore("queue").add({
      id: batch.batchId, createdAt: batch.createdAt, submissionState: batch.submissionState,
    } satisfies QueueIndex);
    await done;
  }

  private async readQueue(batchId: string) {
    const transaction = this.database.transaction(["queue", "records"], "readonly");
    const done = transactionPromise(transaction);
    const [index, batchRecord, stateRecord] = await Promise.all([
      requestPromise(transaction.objectStore("queue").get(batchId)) as Promise<QueueIndex | undefined>,
      requestPromise(transaction.objectStore("records").get(`queue:${batchId}`)) as Promise<EncryptedRecord | undefined>,
      requestPromise(transaction.objectStore("records").get(`queue-state:${batchId}`)) as Promise<EncryptedRecord | undefined>,
    ]);
    await done;
    if (!index || !batchRecord) throw new Error("The encrypted offline queue is incomplete; its data has been preserved");
    const raw = await this.decryptRecord(batchRecord);
    const view=readRetiredDevelopmentStages(raw);
    if((raw as {schemaVersion?:unknown})?.schemaVersion===13)StoredBatchV13Schema.parse(view);
    else if((raw as {schemaVersion?:unknown})?.schemaVersion===12)StoredBatchV12Schema.parse(view);
    else if((raw as {schemaVersion?:unknown})?.schemaVersion===11)StoredBatchV11Schema.parse(view);
    else if((raw as {schemaVersion?:unknown})?.schemaVersion===10)StoredBatchV10Schema.parse(view);
    else if((raw as {schemaVersion?:unknown})?.schemaVersion===9)StoredBatchV9Schema.parse(view);
    else if((raw as {schemaVersion?:unknown})?.schemaVersion===8)StoredFieldBatchV8Schema.parse(view);
    else RockdevRetainedOfflineSyncBatchSchema.parse(view);
    // Validation must never rewrite the saved request used for idempotent retries.
    const batch = raw as RockdevQueuedOfflineBatch;
    if (batch.batchId !== batchId) throw new Error("Offline queue identity mismatch");
    const state = stateRecord ? QueueStateSchema.parse(readRetiredDevelopmentStages(await this.decryptRecord(stateRecord))) : {
      attempts: 0, earlierAttemptsUnknown: index.submissionState !== "NEVER_ATTEMPTED" ||
        batch.submissionState !== "NEVER_ATTEMPTED",
    };
    if (state.receipt && state.receipt.batchId !== batchId) throw new Error("Offline receipt identity mismatch");
    const submissionState = index.submissionState === "NEVER_ATTEMPTED" &&
      batch.submissionState === "NEVER_ATTEMPTED" && state.attempts === 0 && !state.earlierAttemptsUnknown && !state.receipt
      ? "NEVER_ATTEMPTED" as const : "SUBMISSION_ATTEMPTED" as const;
    return { index, batchRecord, stateRecord, entry: { ...state, batch, submissionState } };
  }

  async queueEntries(): Promise<RockdevOfflineQueueEntry[]> {
    const transaction = this.database.transaction("queue", "readonly");
    const done = transactionPromise(transaction);
    const indexes = await requestPromise(transaction.objectStore("queue").getAll()) as QueueIndex[];
    await done;
    const entries=await Promise.all(indexes.map(async index=>(await this.readQueue(index.id)).entry));
    return entries.sort((a,b)=>a.batch.sequence-b.batch.sequence||a.batch.createdAt.localeCompare(b.batch.createdAt)||
      a.batch.batchId.localeCompare(b.batch.batchId));
  }

  async pendingBatches(): Promise<RockdevQueuedOfflineBatch[]> {
    return (await this.queueEntries()).filter((entry) => !isTerminalOfflineReceipt(entry.receipt))
      .map((entry) => entry.batch);
  }

  private async updateQueueState(batchId: string, update: (state: QueueState) => QueueState): Promise<void> {
    for (let retry = 0; retry < 3; retry += 1) {
      const prior = await this.readQueue(batchId);
      const { batch: _batch, submissionState: _submission, ...state } = prior.entry;
      const next = QueueStateSchema.parse(update(state));
      const record = await this.encryptRecord(`queue-state:${batchId}`, next);
      const transaction = this.database.transaction(["queue", "records"], "readwrite");
      const done = transactionPromise(transaction);
      const records = transaction.objectStore("records");
      const queue = transaction.objectStore("queue");
      const [currentIndex, currentState] = await Promise.all([
        requestPromise(queue.get(batchId)) as Promise<QueueIndex | undefined>,
        requestPromise(records.get(`queue-state:${batchId}`)) as Promise<EncryptedRecord | undefined>,
      ]);
      if (!currentIndex || currentIndex.submissionState !== prior.index.submissionState ||
          !sameRecord(currentState, prior.stateRecord)) {
        transaction.abort();
        await done.catch(() => undefined);
        if (!currentIndex) throw new Error("Offline batch disappeared before submission");
        continue;
      }
      records.put(record);
      queue.put({ ...currentIndex, submissionState: "SUBMISSION_ATTEMPTED" } satisfies QueueIndex);
      await done;
      return;
    }
    throw new Error("Offline work changed in another window; retry synchronization");
  }

  async markBatchSubmissionAttempted(batchId: string): Promise<void> {
    await this.updateQueueState(batchId, (state) => {
      if (isTerminalOfflineReceipt(state.receipt)) throw new Error("This batch already has a terminal receipt");
      const { error: _error, ...previous } = state;
      return { ...previous, attempts: state.attempts + 1, lastAttemptAt: new Date().toISOString() };
    });
  }

  async recordBatchReceipt(batchId: string, input: RockdevOfflineSyncReceiptV1|RockdevOfflineSyncResponseV8|
    RockdevOfflineSyncReceiptV9|RockdevOfflineSyncReceiptV10|RockdevOfflineSyncReceiptV11|RockdevOfflineSyncReceiptV12|RockdevOfflineSyncReceiptV13): Promise<void> {
    if("schemaVersion" in input&&input.schemaVersion===13){
      const receipt=RockdevOfflineSyncReceiptV13Schema.parse(input),queued=(await this.readQueue(batchId)).entry.batch;
      if(receipt.batchId!==batchId||queued.schemaVersion!==13)throw new Error("Offline receipt protocol does not match its saved batch");
      const operation=queued.operations[0]!,result=receipt.results[0]!;
      const ids=new Set(operation.batch.commands.map(command=>command.operation==='CREATE'?command.record.id:command.id));
      if(result.operationId!==operation.operationId||result.records&&(result.records.length!==ids.size||result.records.some(record=>!ids.has(record.id))))
        throw new Error('The roped receipt does not match its saved batch');
      await this.updateQueueState(batchId,state=>isTerminalOfflineReceipt(state.receipt)?state:{...state,receipt});
      return;
    }
    const receipt = "schemaVersion" in input&&input.schemaVersion===12?RockdevOfflineSyncReceiptV12Schema.parse(input):
      "schemaVersion" in input&&input.schemaVersion===11?RockdevOfflineSyncReceiptV11Schema.parse(input):
      "schemaVersion" in input&&input.schemaVersion===10?RockdevOfflineSyncReceiptV10Schema.parse(input):
      "schemaVersion" in input&&input.schemaVersion===9?RockdevOfflineSyncReceiptV9Schema.parse(input):
      "results" in input?RockdevOfflineSyncResponseV8Schema.parse(input):RockdevOfflineSyncReceiptV1Schema.parse(input);
    if (receipt.batchId !== batchId) throw new Error("Offline receipt identity mismatch");
    const queued=(await this.readQueue(batchId)).entry.batch;
    if((queued.schemaVersion===12)!==("schemaVersion" in receipt&&receipt.schemaVersion===12)||
      (queued.schemaVersion===11)!==("schemaVersion" in receipt&&receipt.schemaVersion===11)||
      (queued.schemaVersion===10)!==("schemaVersion" in receipt&&receipt.schemaVersion===10)||
      (queued.schemaVersion===9)!==("schemaVersion" in receipt&&receipt.schemaVersion===9)||
      (queued.schemaVersion===8)!==("schemaVersion" in receipt&&receipt.schemaVersion===8))
      throw new Error("Offline receipt protocol does not match its saved batch");
    if((queued.schemaVersion===9||queued.schemaVersion===10||queued.schemaVersion===11||queued.schemaVersion===12)&&"schemaVersion" in receipt&&
      (receipt.schemaVersion===9||receipt.schemaVersion===10||receipt.schemaVersion===11||receipt.schemaVersion===12)){
      const ids=new Set(receipt.results.map(result=>result.operationId));
      if(ids.size!==queued.operations.length||receipt.results.length!==queued.operations.length||
        queued.operations.some(operation=>!ids.has(operation.operationId)))throw new Error("Offline receipt operations do not match the saved batch");
      if(queued.schemaVersion===12&&receipt.schemaVersion===12)for(const operation of queued.operations){
        const result=receipt.results.find(value=>value.operationId===operation.operationId)!;
        if(result.status==='APPLIED'&&(!result.trailMutation||result.trailMutation.record.trailId!==operation.trailId))
          throw new Error('The trail receipt does not match its saved record.');
      }
      for(const operation of queued.operations){
        const result=receipt.results.find(value=>value.operationId===operation.operationId)!;
        const approachOperation=queued.schemaVersion===11?isRockdevOfflineApproachOperationV11(operation):
          queued.schemaVersion===10&&isRockdevOfflineApproachOperation(operation);
        if(approachOperation&&result.status==='APPLIED'){
          const expected=queued.schemaVersion===11?
            rockdevOfflineApproachTargetV11(RockdevOfflineApproachOperationV11Schema.parse(operation)):
            rockdevOfflineApproachTarget(RockdevOfflineApproachOperationSchema.parse(operation)),
            mutation=receipt.schemaVersion===10||receipt.schemaVersion===11?
              receipt.results.find(value=>value.operationId===operation.operationId)?.approachMutation:undefined;
          if(!mutation||mutation.mutationId!==operation.operationId||mutation.resourceKind!==expected.resourceKind||
            mutation.resourceId!==expected.resourceId||result.recordId!==expected.resourceId)
            throw new Error('The approach receipt does not bind its original operation and resource');
        }
        if((operation.kind==="PHOTO_ADD"||operation.kind==="PHOTO_REPLACEMENT")&&result.status==="APPLIED"&&
          (!result.recordId||result.localPhotoId!==operation.localPhotoId||result.blobSha256!==operation.photo.sha256))
          throw new Error("The photo receipt does not match the saved file");
        if((operation.kind==="PHOTO_REPLACEMENT"||operation.kind==="PHOTO_REPLACEMENT_CONFIRM")&&result.status==="APPLIED"&&
          (!result.replacementId||result.localReplacementId!==(operation.kind==="PHOTO_REPLACEMENT"?operation.localReplacementId:operation.replacement.localReplacementId)))
          throw new Error("The replacement receipt differs from its original journal");
        if(operation.kind==="TOPO_MARKUP"&&result.status==="APPLIED"&&
          (!result.recordId||result.localProblemId!==operation.localProblemId||!result.stableCode||
            !result.assignedNumber||!result.drawingRevisionId||!result.renderedPngSha256))
          throw new Error("The drawing receipt does not bind a verified numbered revision");
      }
    }
    await this.updateQueueState(batchId, (state) => isTerminalOfflineReceipt(state.receipt)
      ? state : { ...state, receipt });
  }

  async recordBatchError(batchId: string, error: string): Promise<void> {
    await this.updateQueueState(batchId, (state) => ({ ...state, error: error.slice(0, 2_000) }));
  }

  async discardBatch(batchId: string): Promise<void> {
    const prior = await this.readQueue(batchId);
    if (prior.entry.submissionState !== "NEVER_ATTEMPTED") throw new Error("Only never-submitted local work can be discarded");
    const entries=await this.queueEntries();
    if(entries.some(entry=>entry.batch.schemaVersion===12&&entry.batch.batchId!==batchId&&entry.batch.operations.some(op=>op.journalDependencies?.some(ref=>ref.batchId===batchId))))
      throw Error('This trail journal is required by a later draft. Discard the dependent draft first.');
    if(entries.some(entry=>(entry.batch.schemaVersion===10||entry.batch.schemaVersion===11)&&entry.batch.batchId!==batchId&&
      entry.batch.operations.some(op=>entry.batch.schemaVersion===11&&isRockdevOfflineApproachOperationV11(op)?
        op.journalDependencies?.some(reference=>reference.batchId===batchId):entry.batch.schemaVersion===10&&isRockdevOfflineApproachOperation(op)?
          op.journalDependencies?.some(reference=>reference.batchId===batchId):false)))
      throw new Error('This approach journal is required by a later draft. Discard the dependent draft first.');
    if(entries.some(entry=>(entry.batch.schemaVersion===9||entry.batch.schemaVersion===10||entry.batch.schemaVersion===11)&&entry.batch.batchId!==batchId&&
      entry.batch.operations.some(operation=>operation.kind==="TOPO_MARKUP"&&
        operation.photo.referenceKind==="JOURNAL_PHOTO"&&operation.photo.batchId===batchId||
        operation.kind==="PHOTO_REPLACEMENT_CONFIRM"&&operation.replacement.batchId===batchId)))
      throw new Error("This photo journal is required by a saved drawing. Discard the drawing first.");
    const transaction = this.database.transaction(["queue", "records"], "readwrite");
    const done = transactionPromise(transaction);
    const queue = transaction.objectStore("queue");
    const records = transaction.objectStore("records");
    const [current, state, indices] = await Promise.all([
      requestPromise(queue.get(batchId)) as Promise<QueueIndex | undefined>,
      requestPromise(records.get(`queue-state:${batchId}`)) as Promise<EncryptedRecord | undefined>,
      requestPromise(queue.getAll()) as Promise<QueueIndex[]>,
    ]);
    const ids=new Set(entries.map(entry=>entry.batch.batchId));
    if (!current || current.submissionState !== "NEVER_ATTEMPTED" || !sameRecord(state, prior.stateRecord)||
      indices.length!==ids.size||indices.some(index=>!ids.has(index.id))) {
      transaction.abort();
      await done.catch(() => undefined);
      throw new Error("Offline work changed before discard; refresh the queue");
    }
    queue.delete(batchId);
    records.delete(`queue:${batchId}`);
    records.delete(`queue-state:${batchId}`);
    await done;
  }

  async retireLocalAssignmentDrafts():Promise<number>{
    // Historical callers used this upgrade marker to discard pending batches.
    // Keep the marker for compatibility, but preserve every immutable request.
    const settings=this.database.transaction("settings","readonly");
    const done=transactionPromise(settings);
    const prior=await requestPromise(settings.objectStore("settings").get("assignment-drafts-retired-v11")) as
      {count?:number}|undefined;
    await done;
    if(prior)return 0;
    let retained=0;
    for(const entry of await this.queueEntries()){
      if(entry.batch.schemaVersion===8||entry.batch.schemaVersion===9||entry.batch.schemaVersion===10||entry.batch.schemaVersion===11||entry.batch.schemaVersion===12||entry.batch.schemaVersion===13||
        entry.submissionState!=="NEVER_ATTEMPTED")continue;
      retained+=1;
    }
    const transaction=this.database.transaction("settings","readwrite");
    transaction.objectStore("settings").put({id:"assignment-drafts-retired-v11",count:retained,
      retiredAt:new Date().toISOString()});
    await transactionPromise(transaction);
    return retained;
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

  async currentDeviceId():Promise<string>{
    const transaction=this.database.transaction("settings","readwrite");
    const done=transactionPromise(transaction);
    const store=transaction.objectStore("settings");
    const current=await requestPromise(store.get("device-sequence")) as
      {id:"device-sequence";deviceId:string;sequence:number}|undefined;
    const deviceId=current?.deviceId??crypto.randomUUID();
    if(!current)store.add({id:"device-sequence",deviceId,sequence:0});
    await done;
    return deviceId;
  }

  async putProtectedObject(objectId: string, accountId: string, bytes: Uint8Array): Promise<void> {
    UuidSchema.parse(objectId);UuidSchema.parse(accountId);
    const write=async()=>{
    const existing=await this.getProtectedObject(objectId,accountId);
    if(existing){
      if(existing.length!==bytes.length||existing.some((value,index)=>value!==bytes[index]))
        throw new Error("This protected object identity already contains different bytes");
      return;
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      this.encryptionKey,
      Uint8Array.from(bytes),
    );
    const root = await navigator.storage.getDirectory();
    const protectedRoot = await root.getDirectoryHandle("rockdev-protected-v1", { create: true });
    const directory = await protectedRoot.getDirectoryHandle(accountId, { create: true });
    const handle = await directory.getFileHandle(`${objectId}.enc`, { create: true });
    const writable = await handle.createWritable();
    const header = new Uint8Array(16);
    header.set([0x52, 0x44, 0x4f, 0x31], 0);
    header.set(iv, 4);
    try{
      await writable.write(header);
      await writable.write(new Uint8Array(ciphertext));
      await writable.close();
    }catch(error){await writable.abort().catch(()=>undefined);throw error;}
    };
    if(navigator.locks)await navigator.locks.request(`rockdev:protected:${accountId}:${objectId}`,write);
    else await write();
  }

  async getProtectedObject(objectId: string, accountId: string): Promise<Uint8Array | undefined> {
    UuidSchema.parse(objectId);UuidSchema.parse(accountId);
    try {
      const root = await navigator.storage.getDirectory();
      const protectedRoot = await root.getDirectoryHandle("rockdev-protected-v1");
      let handle:FileSystemFileHandle,legacy=false;
      try{handle=await (await protectedRoot.getDirectoryHandle(accountId)).getFileHandle(`${objectId}.enc`);}
      catch(error){
        if(!(error instanceof DOMException&&error.name==="NotFoundError"))throw error;
        handle=await protectedRoot.getFileHandle(`${objectId}.enc`);legacy=true;
      }
      const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
      if (bytes.length < 17 || bytes[0] !== 0x52 || bytes[1] !== 0x44 || bytes[2] !== 0x4f || bytes[3] !== 0x31) {
        throw new Error("invalid protected-object header");
      }
      let plaintext:ArrayBuffer;
      try{plaintext=await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(4, 16) },
        this.encryptionKey,bytes.slice(16));}
      catch(error){if(legacy)return undefined;throw error;}
      return new Uint8Array(plaintext);
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return undefined;
      throw error;
    }
  }

  /** Encrypt the snapshot record: validated, serialized and encrypted in the vault worker when it runs, else on the page. */
  private async encryptSnapshot(snapshot: unknown): Promise<EncryptedRecord> {
    const sealed = await sealSnapshotOffThread(this.encryptionKey, snapshot);
    if (sealed) return { id: "snapshot", iv: sealed.iv, ciphertext: sealed.ciphertext, updatedAt: new Date().toISOString() };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.encryptionKey, encodeSavedSnapshot(snapshot));
    return { id: "snapshot", iv: iv.buffer, ciphertext, updatedAt: new Date().toISOString() };
  }

  /** Decrypt, parse and upgrade the snapshot record, in the vault worker when it runs, else on the page. */
  private async decryptSnapshot(record: EncryptedRecord): Promise<ReturnType<typeof upgradeRockdevOfflineSnapshot>> {
    const opened = await openSnapshotOffThread(this.encryptionKey, record);
    if (opened) return opened;
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: record.iv }, this.encryptionKey, record.ciphertext);
    return decodeSavedSnapshot(plaintext);
  }

  private async encryptRecord(id: string, value: unknown): Promise<EncryptedRecord> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, this.encryptionKey,
      new TextEncoder().encode(JSON.stringify(value)),
    );
    return { id, iv: iv.buffer, ciphertext, updatedAt: new Date().toISOString() };
  }

  private async putEncrypted(id: string, value: unknown): Promise<void> {
    const record = await this.encryptRecord(id, value);
    const transaction = this.database.transaction("records", "readwrite");
    transaction.objectStore("records").put(record);
    await transactionPromise(transaction);
  }

  private async getRecord(id: string): Promise<EncryptedRecord | undefined> {
    const transaction = this.database.transaction("records", "readonly");
    const done = transactionPromise(transaction);
    const record = await requestPromise(transaction.objectStore("records").get(id)) as EncryptedRecord | undefined;
    await done;
    return record;
  }

  private async decryptRecord(record: EncryptedRecord): Promise<unknown> {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: record.iv }, this.encryptionKey, record.ciphertext,
    );
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  }
}
