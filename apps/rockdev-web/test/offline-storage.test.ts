import {RockdevOfflineWorkspaceManifestV15Schema,RockdevOfflineSyncBatchV12Schema,createTrailRecord,trailFields} from '@topomare/rockdev-contracts';
import {newTrailDraft} from '../src/trail-drawing.js';
import {createHash} from "node:crypto";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { readFileSync } from "node:fs";
import { loadOfflineWorkspace, submitOfflineFieldBatch,submitOfflineSyncBatchV9,submitOfflineSyncBatchV10,submitOfflineSyncBatchV11 } from "../src/offline-api.js";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RockdevOfflineSyncBatchV3Schema, RockdevOfflineSyncBatchV4Schema, RockdevOfflineSyncBatchV8Schema, RockdevOfflineSyncBatchV9Schema, RockdevOfflineWorkspaceManifestV6Schema, RockdevOfflineWorkspaceManifestV7Schema, RockdevOfflineWorkspaceManifestV11Schema,RockdevOfflineWorkspaceManifestV12Schema,canonicalJson } from "@topomare/rockdev-contracts";
import { catalog } from "../../../packages/contracts/test/fixtures/map-catalog-v1.js";
import { RockdevEncryptedOfflineStore, upgradeRockdevOfflineSnapshot } from "../src/offline-storage.js";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import {RockdevOfflineWorkspaceManifestV13Schema,RockdevOfflineSyncBatchV10Schema,
  RockdevOfflineWorkspaceManifestV14Schema,RockdevOfflineSyncBatchV11Schema} from '@topomare/rockdev-contracts';
import {prepareOfflineApproachRecovery} from '../src/offline-approach-recovery.js';
import {prepareOfflineApproachRecoveryV3} from '../src/offline-approach-recovery-v3.js';

vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: vi.fn() }));

const id = "00000000-0000-4000-8000-000000000001";
const timestamp = "2026-09-12T10:00:00.000Z";
const workspaceV5 = () => ({
  identity: { id, displayName: "Field tester" }, cachedAt: timestamp,
  sites: { retained: "historical cache" }, mediaBySite: { retained: "historical media" }, mediaByPlace: {},
  workspace: {
    schemaVersion: 5, contract: "topomare.rockdev.offline.v5", fieldSchemaVersion: "rockdev-field-v2",
    projectId: "field-current", projectVersion: 7, generatedAt: timestamp,
    assignments: [], placeAssignments: [], mapCatalog: catalog(),
    placeHierarchy: { rootPlaceIds: [], places: [], generatedAt: timestamp },
    limits: { maximumPortablePackBytes: 17_179_869_184, maximumPortablePackEntries: 3,
      maximumRegionalCacheTiles: 20_000, maximumPackZoom: 19, portablePackRetentionDays: 7,
      routingGraphMaximumBytes: 67_108_864, mobileDataAllowedByDefault: false },
  },
});
const batch = () => RockdevOfflineSyncBatchV3Schema.parse({
  schemaVersion: 3, contract: "topomare.rockdev.offline-sync.v3", batchId: id, deviceId: id, sequence: 1,
  projectId: "field-current", baseProjectVersion: 7, createdAt: timestamp, submissionState: "NEVER_ATTEMPTED",
  operations: [{ kind: "PLACE_RENAME", operationId: id, target: { referenceKind: "ASSIGNED_PLACE",
    placeId: id, sourceFeatureId: id, expectedAggregateRevision: 2, expectedGeometryRevision: 1 },
    expectedName: "Old name", name: "New name", observedAt: timestamp }], objects: [],
});
const nationalWorkspace = () => {
  const { snapshot } = upgradeRockdevOfflineSnapshot(workspaceV5());
  return RockdevOfflineWorkspaceManifestV7Schema.parse({ ...snapshot.workspace,
    schemaVersion: 7, contract: "topomare.rockdev.offline.v7", fieldSchemaVersion: "rockdev-field-v3",
    projectId: null, projectVersion: null,
    limits: { ...snapshot.workspace.limits, maximumPortablePackEntries: 58 },
    placeHierarchy: { ...snapshot.workspace.placeHierarchy, truncated: false },
  });
};
const nationalBatch = () => RockdevOfflineSyncBatchV4Schema.parse({ ...batch(),
  batchId: "00000000-0000-4000-8000-000000000002", sequence: 2,
  schemaVersion: 4, contract: "topomare.rockdev.offline-sync.v4", fieldSchemaVersion: "rockdev-field-v3",
  projectId: "field-national",
  operations: [{ kind: "PLACE_CREATE", operationId: id, featureId: id, placeKind: "BOULDER", parent: null,
    name: "Standalone", location: { type: "Point", coordinates: [-25.5,37.8] }, observedAt: timestamp }],
});
const workspaceV11=()=>{
  const {placeAssignments:_oldAssignments,...legacy}=nationalWorkspace();
  return RockdevOfflineWorkspaceManifestV11Schema.parse({...legacy,
    schemaVersion:11,contract:"topomare.rockdev.offline.v11",fieldSchemaVersion:"rockdev-field-v7",
    projectedPlaces:[],problems:[],fieldRevisions:[]});
};
const workspaceV12=()=>{
  const state={...workspaceV11(),schemaVersion:12,contract:"topomare.rockdev.offline.v12",
    fieldProblems:[],drawingBases:[]};
  return RockdevOfflineWorkspaceManifestV12Schema.parse({...state,snapshot:{snapshotId:id,accountId:id,
    stateSha256:createHash("sha256").update(canonicalJson(state)).digest("hex")}});
};
const workspaceV13=()=>{
  const {snapshot:_old,...old}=workspaceV12();
  const state={...old,schemaVersion:13,contract:'topomare.rockdev.offline.v13',access:{approaches:[],parkings:[],entryPoints:[],
    ownerContext:[],sectorPreferences:[],networkReleases:[],currentNetwork:null,snapRadiusMetres:25}};
  return RockdevOfflineWorkspaceManifestV13Schema.parse({...state,snapshot:{snapshotId:crypto.randomUUID(),accountId:id,
    stateSha256:createHash('sha256').update(canonicalJson(state)).digest('hex')}});
};
const workspaceV14=()=>{
  const {snapshot:_binding,access:_old,...old}=workspaceV13();
  const state={...old,schemaVersion:14,contract:'topomare.rockdev.offline.v14',access:{approaches:[],parkings:[],
    ownerContext:[],sectorPreferences:[],networkReleases:[],currentNetwork:null,snapRadiusMetres:25}};
  return RockdevOfflineWorkspaceManifestV14Schema.parse({...state,snapshot:{snapshotId:crypto.randomUUID(),accountId:id,
    stateSha256:createHash('sha256').update(canonicalJson(state)).digest('hex')}});
};
const approachBatch=()=>RockdevOfflineSyncBatchV10Schema.parse({schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',
  batchId:crypto.randomUUID(),deviceId:id,createdAt:timestamp,operations:[{kind:'APPROACH_PREFERENCES',operationId:crypto.randomUUID(),
    observedAt:timestamp,sectorId:id,expectedRevision:1,preferences:[]}]});
const approachBatchV11=()=>RockdevOfflineSyncBatchV11Schema.parse({schemaVersion:11,contract:'topomare.rockdev.offline-sync.v11',
  batchId:crypto.randomUUID(),deviceId:id,createdAt:timestamp,operations:[{kind:'APPROACH_PREFERENCES',operationId:crypto.randomUUID(),
    observedAt:timestamp,sectorId:id,expectedRevision:1,preferences:[]}]});
const fieldBatch=()=>RockdevOfflineSyncBatchV8Schema.parse({
  schemaVersion:8,contract:"topomare.rockdev.offline-sync.v8",
  batchId:"00000000-0000-4000-8000-000000000008",deviceId:id,createdAt:timestamp,
  operations:[{mutationId:"00000000-0000-4000-8000-000000000009",recordKind:"PLACE",
    recordId:id,fieldKey:"NAME",expectedFieldRevision:2,value:"My draft",observedAt:timestamp}],
});
const geotaggedBatch=()=>RockdevOfflineSyncBatchV9Schema.parse({schemaVersion:9,
  contract:"topomare.rockdev.offline-sync.v9",batchId:"00000000-0000-4000-8000-000000000019",
  deviceId:id,createdAt:timestamp,operations:[{kind:"BOULDER_CREATE",
    operationId:"00000000-0000-4000-8000-000000000020",
    localPlaceId:"00000000-0000-4000-8000-000000000021",observedAt:timestamp,
    name:"Unmapped field boulder",featureKind:"BOULDER",
    location:{type:"Point",coordinates:[-25.5,37.8]},positionSource:"GPS"}]});
const stores: RockdevEncryptedOfflineStore[] = [];
async function createStore() {
  const store = await RockdevEncryptedOfflineStore.create("123456");
  stores.push(store);
  return store;
}
function seed(store: RockdevEncryptedOfflineStore, key: string, value: unknown) {
  // Seed the existing encrypted record format, without adding a production import path.
  return (store as unknown as { putEncrypted(id: string, value: unknown): Promise<void> }).putEncrypted(key, value);
}
async function record(key: string): Promise<unknown> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("topomare-rockdev-offline-v1");
    open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction("records").objectStore("records").get(key);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
  } finally { database.close(); }
}

beforeEach(() => vi.stubGlobal("indexedDB", new IDBFactory()));
afterEach(() => { for (const store of stores.splice(0)) store.close(); vi.unstubAllGlobals(); });

describe("encrypted current offline workspace", () => {
  it('preserves a retired stage inside an intact snapshot and rejects tampering before decoding it',async()=>{
    const store=await createStore(),workspace=workspaceV12();
    const place={placeId:id,kind:'BOULDER',featureKind:'BOULDER',name:'Retained boulder',parentPlaceId:null,depth:0,
      source:'DIRECT',lifecycle:'POTENTIAL_UNVISITED',aggregateRevision:3,geometryRevision:2,
      location:{type:'Point',coordinates:[-9,38]},positionSource:'GPS',originatingCandidateId:null,characteristics:[],
      createdAt:timestamp,updatedAt:timestamp,management:{renameMode:'DIRECT',deletion:{status:'ALLOWED',blockers:[]}}};
    const {snapshot:binding,...state}=workspace;
    const retained={...state,placeHierarchy:{...state.placeHierarchy,rootPlaceIds:[id],places:[place]}};
    const original={identity:{id,displayName:'Field tester'},cachedAt:timestamp,mediaByPlace:{},
      workspace:{...retained,snapshot:{...binding,stateSha256:createHash('sha256').update(canonicalJson(retained)).digest('hex')}}};
    await seed(store,'snapshot',original);const ciphertext=await record('snapshot');
    expect((await store.loadSnapshot())?.workspace).toEqual(original.workspace);
    expect(await record('snapshot')).toEqual(ciphertext);
    await store.updateSnapshot(current=>({...current,approachSnapRadiusMetres:30}));
    expect((await store.loadSnapshot())?.workspace).toEqual(original.workspace);
    const tampered=structuredClone(original);tampered.workspace.placeHierarchy.places[0]!.name='Changed';
    expect(()=>upgradeRockdevOfflineSnapshot(tampered)).toThrow(/integrity/);
  });

  it('a saved vault keeps the owner\'s unverified marks on its records (core 2.6.0 strict reader)',async()=>{
    const {accessRecord}=await import('@topomare/rockexplorer/climbing/access-projection');
    const {ClimbingRecordSchema}=await import('@topomare/rockexplorer/climbing/model');
    const verification={unverified:[{field:'name',reason:'DOUBTFUL',sourceIds:[id],since:timestamp,note:'name read from a blurred page'}]};
    const cliff=ClimbingRecordSchema.parse({...accessRecord('cliff-1','CLIFF','Parede das Tormentas','PUBLIC'),verification});
    const climbs={schemaVersion:1 as const,contract:'rockdev.offline-roped-climbs.v1' as const,revision:'r1',records:[{record:cliff,updatedAt:timestamp}],segments:[]};
    // Roped climbs are saved beside the account's unlocked workspace, as the download does.
    const store=await createStore();await store.saveSnapshot({identity:{id,displayName:'Field tester'},cachedAt:timestamp,mediaByPlace:{},workspace:workspaceV14()});
    await store.saveRopedClimbs(id,climbs);
    const read=await store.readRopedClimbs(id);
    expect(read?.records[0]?.record.verification).toEqual(verification);
  });
  it('the vault worker seals and opens a saved snapshot exactly as the page does (11-20)',async()=>{
    const {handleVaultRequest}=await import('../src/offline-vault-worker-core.js');
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']);
    const snapshot={identity:{id,displayName:'Field tester'},cachedAt:timestamp,mediaByPlace:{},workspace:workspaceV14()};
    const sealed=await handleVaultRequest({id:1,op:'seal',key,snapshot});
    if(!sealed.response.ok||!sealed.response.sealed)throw Error(JSON.stringify(sealed.response));
    const opened=await handleVaultRequest({id:2,op:'open',key,...sealed.response.sealed});
    if(!opened.response.ok||!opened.response.opened)throw Error(JSON.stringify(opened.response));
    expect(opened.response.opened).toEqual(upgradeRockdevOfflineSnapshot(JSON.parse(JSON.stringify(snapshot))));
    expect(opened.response.opened.snapshot.workspace).toEqual(snapshot.workspace);
  });
  it('retains v14 state and v11 receipts without reinterpreting v10 journals',async()=>{
    const store=await createStore(),workspace=workspaceV14();await store.saveSnapshot({identity:{id,displayName:'Field tester'},
      cachedAt:timestamp,mediaByPlace:{},workspace});
    const old={...approachBatch(),accountId:id,sequence:1,submissionState:'NEVER_ATTEMPTED' as const,objects:[]},
      current={...approachBatchV11(),accountId:id,sequence:2,submissionState:'NEVER_ATTEMPTED' as const,objects:[]};
    await store.enqueue(old);await store.enqueue(current);await store.markBatchSubmissionAttempted(current.batchId);
    const operation=current.operations[0]!;
    await store.recordBatchReceipt(current.batchId,{schemaVersion:11,contract:'topomare.rockdev.offline-sync.v11',batchId:current.batchId,
      stage:'COMMITTED',replayed:false,acceptedAt:timestamp,results:[{operationId:operation.operationId,status:'APPLIED',recordId:id,
        approachMutation:{schemaVersion:3,contract:'topomare.rockdev.access.v3',mutationId:operation.operationId,
          resourceKind:'PREFERENCES',resourceId:id,revisions:{preference:2},replayed:false}}]});
    store.close();const reopened=await RockdevEncryptedOfflineStore.unlock('123456');stores.push(reopened);
    const entries=await reopened.queueEntries();expect(entries.map(entry=>entry.batch.schemaVersion)).toEqual([10,11]);
    expect(entries[0]!.batch).toEqual(old);expect(entries[1]!.receipt).toMatchObject({schemaVersion:11,stage:'COMMITTED'});
    expect((await reopened.loadSnapshot())?.workspace).toEqual(workspace);expect((await reopened.pendingBatches()).map(value=>value.batchId)).toEqual([old.batchId]);
  });
  it('atomically retains an explicit v11 recovery beside its unchanged unsubmitted v10 draft',async()=>{
    const store=await createStore(),workspace=workspaceV14(),parkingId=crypto.randomUUID();
    workspace.access.parkings.push({parkingId,name:'Current parking',notes:'',location:{type:'Point',coordinates:[-9,38]},
      provenance:{source:'MANUAL'},placeIds:[id],aggregateRevision:3,geometryRevision:1});
    const {snapshot:binding,...state}=workspace;workspace.snapshot={...binding,
      stateSha256:createHash('sha256').update(canonicalJson(state)).digest('hex')};
    await store.saveSnapshot({identity:{id,displayName:'Tester'},workspace,mediaByPlace:{},cachedAt:timestamp});
    const operationId=crypto.randomUUID(),source={...RockdevOfflineSyncBatchV10Schema.parse({schemaVersion:10,
      contract:'topomare.rockdev.offline-sync.v10',batchId:crypto.randomUUID(),deviceId:id,createdAt:timestamp,operations:[{
        kind:'APPROACH_PARKING_UPDATE',operationId,observedAt:timestamp,parkingId,expectedRevision:1,name:'Recovered parking',notes:'Device note',
        location:{type:'Point',coordinates:[-9,38]},placeIds:[id],provenance:{source:'MANUAL'},ownerContext:[],
      }]}),accountId:id,submissionState:'NEVER_ATTEMPTED' as const,objects:[],sequence:1};
    await store.enqueue(source);const compared=prepareOfflineApproachRecoveryV3(source.batchId,operationId,workspace,await store.queueEntries());
    const operation={...compared.operation,operationId:crypto.randomUUID()},recovery={...RockdevOfflineSyncBatchV11Schema.parse({schemaVersion:11,
      contract:'topomare.rockdev.offline-sync.v11',batchId:crypto.randomUUID(),deviceId:id,createdAt:timestamp,operations:[operation]}),
      accountId:id,submissionState:'NEVER_ATTEMPTED' as const,objects:[],sequence:2,
      recoveryOf:{batchId:source.batchId,operationId,revisionKey:compared.revisionKey}};
    const original=await record(`queue:${source.batchId}`);
    await expect(store.enqueue({...recovery,recoveryOf:{...recovery.recoveryOf,revisionKey:'c'.repeat(64)}})).rejects.toThrow('Refresh and compare');
    await store.enqueue(recovery);expect(await record(`queue:${source.batchId}`)).toEqual(original);
    store.close();const reopened=await RockdevEncryptedOfflineStore.unlock('123456');stores.push(reopened);
    const entries=await reopened.queueEntries();expect(entries.map(entry=>entry.batch.schemaVersion)).toEqual([10,11]);
    expect(entries[1]!.batch).toEqual(recovery);expect((entries[1]!.batch.operations[0] as typeof operation).legacyRecoveryOf)
      .toEqual(compared.operation.legacyRecoveryOf);
  });
  it('retains a compared approach recovery, its original receipt and mixed dependencies across restart',async()=>{
    const store=await createStore(),w=workspaceV13(),parkingId=crypto.randomUUID();
    w.access.parkings.push({parkingId,name:'Parking',location:{type:'Point',coordinates:[-9,38]},provenance:{source:'MANUAL'},
      placeIds:[id],notes:'Current server note',aggregateRevision:3,geometryRevision:1});
    const {snapshot:binding,...state}=w;w.snapshot={...binding,stateSha256:createHash('sha256').update(canonicalJson(state)).digest('hex')};
    await store.saveSnapshot({identity:{id,displayName:'Tester'},workspace:w,mediaByPlace:{},cachedAt:timestamp});
    const fieldId=crypto.randomUUID(),operationId=crypto.randomUUID();
    const source={...RockdevOfflineSyncBatchV10Schema.parse({schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',
      batchId:crypto.randomUUID(),deviceId:id,createdAt:timestamp,operations:[
        {kind:'FIELD_PATCH',operationId:fieldId,observedAt:timestamp,recordKind:'PLACE',recordId:id,fieldKey:'NAME',expectedFieldRevision:1,value:'Name'},
        {kind:'APPROACH_PARKING_UPDATE',operationId,observedAt:timestamp,parkingId,expectedRevision:1,name:'Parking',notes:'Device note',
          location:{type:'Point',coordinates:[-9,38]},placeIds:[id],provenance:{source:'MANUAL'},ownerContext:[],dependsOn:[fieldId]},
      ]}),accountId:id,submissionState:'NEVER_ATTEMPTED' as const,objects:[],sequence:1};
    await store.enqueue(source);await store.markBatchSubmissionAttempted(source.batchId);
    await store.recordBatchReceipt(source.batchId,{schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',batchId:source.batchId,
      acceptedAt:timestamp,replayed:false,stage:'NEEDS_REVIEW',results:[{operationId:fieldId,status:'APPLIED',recordId:id,fieldRevision:2},
        {operationId,status:'STALE',reason:'component_changed'}]});
    const entries=await store.queueEntries(),compared=prepareOfflineApproachRecovery(source.batchId,operationId,w,entries);
    const recovery={...RockdevOfflineSyncBatchV10Schema.parse({schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',batchId:crypto.randomUUID(),
      deviceId:id,createdAt:timestamp,operations:[{...compared.operation,operationId:crypto.randomUUID()}]}),accountId:id,
      submissionState:'NEVER_ATTEMPTED' as const,objects:[],sequence:2,recoveryOf:{batchId:source.batchId,operationId,revisionKey:compared.revisionKey}};
    const originalBytes=await record(`queue:${source.batchId}`),receiptBytes=await record(`queue-state:${source.batchId}`);
    await expect(store.enqueue({...recovery,recoveryOf:{...recovery.recoveryOf,revisionKey:'b'.repeat(64)}})).rejects.toThrow('Refresh and compare');
    const internal=store as unknown as {encryptRecord:(key:string,value:unknown)=>Promise<unknown>},encrypt=internal.encryptRecord.bind(store);
    const race=vi.spyOn(internal,'encryptRecord').mockImplementation(async(key,value)=>{
      const encrypted=await encrypt(key,value);
      if(key===`queue:${recovery.batchId}`)await store.updateSnapshot(current=>({...current,cachedAt:'2026-09-12T10:01:00.000Z'}));
      return encrypted;
    });
    await expect(store.enqueue(recovery)).rejects.toThrow('source journal changed');race.mockRestore();
    expect((await store.queueEntries()).map(e=>e.batch.batchId)).toEqual([source.batchId]);
    await store.enqueue(recovery);
    expect(await record(`queue:${source.batchId}`)).toEqual(originalBytes);expect(await record(`queue-state:${source.batchId}`)).toEqual(receiptBytes);
    expect(JSON.stringify(await record(`queue:${recovery.batchId}`))).not.toContain('Device note');
    store.close();const reopened=await RockdevEncryptedOfflineStore.unlock('123456');stores.push(reopened);
    expect((await reopened.queueEntries()).find(e=>e.batch.batchId===recovery.batchId)?.batch).toEqual(recovery);
    expect((await reopened.pendingBatches()).map(b=>b.batchId)).toEqual([recovery.batchId]);
    const recoveredOperation=recovery.operations[0]!;
    expect(recoveredOperation).toMatchObject({expectedRevision:3,journalDependencies:[{batchId:source.batchId,operationId:fieldId}]});
    expect((await reopened.loadSnapshot())?.workspace).toEqual(w);
  });
  it('retains cross-batch approach dependencies across restart and prevents orphaning a dependent draft',async()=>{
    const store=await createStore(),source={...approachBatch(),accountId:id,sequence:1,submissionState:'NEVER_ATTEMPTED' as const,objects:[]};
    const operation=source.operations[0]!;
    const dependent={...approachBatch(),accountId:id,sequence:2,submissionState:'NEVER_ATTEMPTED' as const,objects:[]};
    dependent.operations=dependent.operations.map(op=>({...op,journalDependencies:[{batchId:source.batchId,operationId:operation.operationId}]}));
    await store.enqueue(source);await store.enqueue(dependent);
    await expect(store.discardBatch(source.batchId)).rejects.toThrow('later draft');
    await expect(store.enqueue({...dependent,batchId:crypto.randomUUID(),deviceId:crypto.randomUUID()})).rejects.toThrow('account and device');
    store.close();const reopened=await RockdevEncryptedOfflineStore.unlock('123456');stores.push(reopened);
    expect((await reopened.queueEntries()).find(e=>e.batch.batchId===dependent.batchId)?.batch).toEqual(dependent);
    expect(JSON.stringify(await record(`queue:${dependent.batchId}`))).not.toContain('journalDependencies');
    await reopened.discardBatch(dependent.batchId);await reopened.discardBatch(source.batchId);expect(await reopened.queueEntries()).toEqual([]);
  });
  it('retains a v13 account snapshot and mixed v9/v10 journals across restart and lost acknowledgements',async()=>{
    const store=await createStore(),workspace=workspaceV13();
    await store.saveSnapshot({identity:{id,displayName:'Field tester'},cachedAt:timestamp,mediaByPlace:{},workspace});
    const old={...geotaggedBatch(),accountId:id,sequence:1,submissionState:'NEVER_ATTEMPTED' as const,objects:[]};
    const current={...approachBatch(),accountId:id,sequence:2,submissionState:'NEVER_ATTEMPTED' as const,objects:[]};
    await store.enqueue(old);await store.enqueue(current);const original=await record(`queue:${old.batchId}`);
    await store.markBatchSubmissionAttempted(current.batchId);
    const op=current.operations[0]!;
    const receipt={schemaVersion:10 as const,contract:'topomare.rockdev.offline-sync.v10' as const,batchId:current.batchId,
      stage:'COMMITTED' as const,acceptedAt:timestamp,replayed:true,results:[{operationId:op.operationId,status:'APPLIED' as const,
        recordId:id,approachMutation:{schemaVersion:2 as const,contract:'topomare.rockdev.access.v2' as const,mutationId:op.operationId,
          resourceKind:'PREFERENCES' as const,resourceId:id,revisions:{preference:2},replayed:true}}]};
    await expect(store.recordBatchReceipt(current.batchId,{...receipt,schemaVersion:9,contract:'topomare.rockdev.offline-sync.v9'} as never)).rejects.toThrow();
    await expect(store.recordBatchReceipt(current.batchId,{...receipt,results:[{operationId:op.operationId,status:'APPLIED',recordId:id}]})).rejects.toThrow('original operation and resource');
    await expect(store.recordBatchReceipt(current.batchId,{...receipt,results:[{...receipt.results[0]!,
      approachMutation:{...receipt.results[0]!.approachMutation,resourceKind:'APPROACH'}}]})).rejects.toThrow('original operation and resource');
    store.close();const reopened=await RockdevEncryptedOfflineStore.unlock('123456');stores.push(reopened);
    expect((await reopened.loadSnapshot())?.workspace).toEqual(workspace);
    expect((await reopened.queueEntries()).find(e=>e.batch.batchId===current.batchId)).toMatchObject({attempts:1,batch:current});
    await reopened.recordBatchReceipt(current.batchId,receipt);
    expect(await record(`queue:${old.batchId}`)).toEqual(original);
    expect(await reopened.pendingBatches()).toEqual([old]);
    expect(JSON.stringify(await record(`queue:${current.batchId}`))).not.toContain('APPROACH_PREFERENCES');
    const altered=structuredClone(workspace);altered.access.snapRadiusMetres=30;
    await expect(reopened.saveSnapshot({identity:{id,displayName:'Field tester'},cachedAt:timestamp,mediaByPlace:{},workspace:altered})).rejects.toThrow('integrity');
  });
  it("retains markup dependencies and rejects numbered acknowledgements without native revision evidence",async()=>{
    const store=await createStore(),sourceId=crypto.randomUUID(),localPhotoId=crypto.randomUUID(),photoOperationId=crypto.randomUUID();
    const photo={kind:"PHOTO_ADD",operationId:photoOperationId,localPhotoId,observedAt:timestamp,
      boulder:{referenceKind:"PLACE",placeId:id},photo:{fileName:"field.png",sha256:"a".repeat(64),byteSize:10,
        mimeType:"image/png",width:100,height:100,capturedAt:timestamp}};
    const source=RockdevOfflineSyncBatchV9Schema.parse({schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",
      batchId:sourceId,deviceId:id,createdAt:timestamp,operations:[photo]});
    await store.enqueue({...source,accountId:id,sequence:1,submissionState:"NEVER_ATTEMPTED",objects:[{
      objectId:localPhotoId,kind:"PHOTO",relativePath:`photos/${localPhotoId}.png`,sha256:"a".repeat(64),byteSize:10,mimeType:"image/png"}]});
    const operationId=crypto.randomUUID(),localProblemId=crypto.randomUUID();
    const drawing=RockdevOfflineSyncBatchV9Schema.parse({...source,batchId:crypto.randomUUID(),operations:[{
      kind:"TOPO_MARKUP",operationId,localProblemId,observedAt:timestamp,provisionalNumber:1,
      photo:{referenceKind:"JOURNAL_PHOTO",batchId:sourceId,operationId:photoOperationId,localPhotoId},
      markup:{schemaVersion:1,contract:"topomare.rockdev.offline-markup.v1",image:{sha256:"a".repeat(64),width:100,height:100},
        strokes:[{colour:"RED",widthFraction:0.01,points:[{x:0.1,y:0.2},{x:0.4,y:0.5}]}]},
      problem:{description:"Start low, finish at the lip",characteristics:[]}}]});
    const request={...drawing,accountId:id,sequence:2,submissionState:"NEVER_ATTEMPTED" as const,objects:[]};
    await expect(store.enqueue({...request,accountId:crypto.randomUUID()})).rejects.toThrow("original account");
    await store.enqueue(request);
    await expect(store.discardBatch(sourceId)).rejects.toThrow("required by a saved drawing");
    await store.discardBatch(drawing.batchId);
    expect((await store.queueEntries()).map(entry=>entry.batch.batchId)).toEqual([sourceId]);
    await store.enqueue(request);
    const receipt={schemaVersion:9 as const,contract:"topomare.rockdev.offline-sync.v9" as const,batchId:drawing.batchId,
      stage:"COMMITTED" as const,replayed:false,acceptedAt:timestamp,results:[{operationId,status:"APPLIED" as const,
        recordId:crypto.randomUUID(),localProblemId,stableCode:"R000003"}]};
    await expect(store.recordBatchReceipt(drawing.batchId,receipt)).rejects.toThrow("verified numbered revision");
    const verified={...receipt,results:[{...receipt.results[0]!,drawingRevisionId:crypto.randomUUID(),
      renderedPngSha256:"c".repeat(64),assignedNumber:2}]};
    await store.recordBatchReceipt(drawing.batchId,verified);
    store.close();const reopened=await RockdevEncryptedOfflineStore.unlock("123456");stores.push(reopened);
    expect((await reopened.queueEntries()).find(entry=>entry.batch.batchId===drawing.batchId)?.receipt).toEqual(verified);
    await expect(reopened.discardBatch(sourceId)).rejects.toThrow("required by a saved drawing");
  });
  it("retains an account-scoped geotagged v9 draft outside saved map coverage across restart",async()=>{
    const store=await createStore(),request={...geotaggedBatch(),accountId:id,
      submissionState:"NEVER_ATTEMPTED" as const,objects:[] as [],sequence:1};
    const draft=request.operations[0]!;
    if(draft.kind!=="BOULDER_CREATE")throw new Error("Invalid geotagged fixture");
    await store.enqueue(request);
    expect(JSON.stringify(await record(`queue:${request.batchId}`))).not.toContain("Unmapped field boulder");
    store.close();const reopened=await RockdevEncryptedOfflineStore.unlock("123456");stores.push(reopened);
    expect((await reopened.pendingBatches())[0]).toEqual(request);
    await reopened.markBatchSubmissionAttempted(request.batchId);
    const pending={schemaVersion:9 as const,contract:"topomare.rockdev.offline-sync.v9" as const,
      batchId:request.batchId,stage:"RETRY_PENDING" as const,replayed:false,acceptedAt:timestamp,
      results:[{operationId:draft.operationId,status:"DEFERRED" as const}]};
    await reopened.recordBatchReceipt(request.batchId,pending);
    expect((await reopened.pendingBatches()).map(item=>item.batchId)).toEqual([request.batchId]);
    await reopened.recordBatchReceipt(request.batchId,{...pending,stage:"COMMITTED",
      results:[{operationId:draft.operationId,status:"APPLIED",
        localPlaceId:draft.localPlaceId,recordId:id}]});
    expect(await reopened.pendingBatches()).toEqual([]);
    expect((await reopened.queueEntries())[0]?.receipt).toMatchObject({stage:"COMMITTED",
      results:[{localPlaceId:draft.localPlaceId,recordId:id}]});
    await expect(reopened.recordBatchReceipt(request.batchId,{schemaVersion:8,
      contract:"topomare.rockdev.offline-sync.v8",batchId:request.batchId,
      results:[{mutationId:draft.operationId,status:"APPLIED"}]})).rejects.toThrow(/protocol/);
  });
  it("retains a stale v8 receipt while journaling its new field recovery separately",async()=>{
    const store=await createStore(),original=fieldBatch();
    await store.enqueue({...original,submissionState:"NEVER_ATTEMPTED",objects:[],sequence:1});
    await store.recordBatchReceipt(original.batchId,{schemaVersion:8,contract:"topomare.rockdev.offline-sync.v8",
      batchId:original.batchId,results:[{mutationId:original.operations[0]!.mutationId,status:"STALE",
        fieldRevision:3,currentValue:"Current",draftValue:"My draft"}]});
    const recovered={...original,batchId:"00000000-0000-4000-8000-000000000010",
      operations:[{...original.operations[0]!,mutationId:"00000000-0000-4000-8000-000000000011",
        expectedFieldRevision:3}],submissionState:"NEVER_ATTEMPTED" as const,objects:[] as [],sequence:2,
      recoveryOf:{batchId:original.batchId,mutationId:original.operations[0]!.mutationId,fieldRevision:3}};
    await store.enqueue(recovered);
    const reopened=await RockdevEncryptedOfflineStore.unlock("123456");stores.push(reopened);
    const entries=await reopened.queueEntries();
    expect(entries).toHaveLength(2);
    expect(entries[0]?.receipt).toMatchObject({batchId:original.batchId,results:[{status:"STALE"}]});
    expect(entries[1]?.batch).toMatchObject({batchId:recovered.batchId,recoveryOf:recovered.recoveryOf});
    expect((await reopened.pendingBatches()).map(item=>item.batchId)).toEqual([recovered.batchId]);
  });
  it("preserves v8 queued identities during an atomic v12 snapshot refresh and restart",async()=>{
    const store=await createStore();
    await store.saveSnapshot({identity:{id,displayName:"Field tester"},workspace:workspaceV11(),mediaByPlace:{},cachedAt:timestamp});
    const original={...fieldBatch(),submissionState:"NEVER_ATTEMPTED" as const,objects:[] as [],sequence:1};
    await store.enqueue(original);await store.markBatchSubmissionAttempted(original.batchId);
    const queuedBefore=await record(`queue:${original.batchId}`);
    await store.updateSnapshot(current=>({...current,workspace:workspaceV12()}));
    const reopened=await RockdevEncryptedOfflineStore.unlock("123456");stores.push(reopened);
    expect((await reopened.loadSnapshot())?.workspace.schemaVersion).toBe(12);
    expect(await record(`queue:${original.batchId}`)).toEqual(queuedBefore);
    expect(await reopened.pendingBatches()).toEqual([original]);
    const next=workspaceV12();next.snapshot.accountId="00000000-0000-4000-8000-000000000099";
    await expect(store.updateSnapshot(current=>({...current,workspace:next}))).rejects.toThrow("another account");
    expect((await store.loadSnapshot())?.workspace).toEqual(workspaceV12());
  });

  it("merges snapshot changes from two tabs without losing protected media metadata",async()=>{
    const first=await createStore();
    await first.saveSnapshot({identity:{id,displayName:"Field tester"},workspace:workspaceV11(),
      mediaByPlace:{},cachedAt:timestamp});
    const second=await RockdevEncryptedOfflineStore.unlock("123456");stores.push(second);
    const media=(placeId:string)=>({schemaVersion:2 as const,contract:"topomare.rockdev.place-media.v2" as const,
      placeId,scopeKind:"SECTOR" as const,acceptsNewBoulderMedia:false,boulders:[],
      capabilities:{canAddBoulder:false,canAddPhoto:false,canDrawTopo:false,isAdmin:false}});
    const otherId="00000000-0000-4000-8000-000000000002";
    await Promise.all([first.updateSnapshot(current=>({...current,
      mediaByPlace:{...current.mediaByPlace,[id]:media(id)}})),
    second.updateSnapshot(current=>({...current,
      mediaByPlace:{...current.mediaByPlace,[otherId]:media(otherId)}}))]);
    expect(Object.keys((await first.loadSnapshot())?.mediaByPlace??{}).sort()).toEqual([id,otherId]);
  });
  it("keeps protected photo files inside the account directory across restart",async()=>{
    class Directory{
      directories=new Map<string,Directory>();files=new Map<string,Uint8Array>();
      async getDirectoryHandle(name:string,options?:{create?:boolean}){
        let value=this.directories.get(name);
        if(!value&&options?.create){value=new Directory();this.directories.set(name,value);}
        if(!value)throw new DOMException("missing","NotFoundError");return value;
      }
      async getFileHandle(name:string,options?:{create?:boolean}){
        if(!this.files.has(name)&&!options?.create)throw new DOMException("missing","NotFoundError");
        const owner=this;
        return {getFile:async()=>new File([Uint8Array.from(owner.files.get(name)??new Uint8Array())],name),
          createWritable:async()=>{const chunks:Uint8Array[]=[];return{
            write:async(value:Uint8Array)=>{chunks.push(value.slice());},
            close:async()=>{owner.files.set(name,Uint8Array.from(chunks.flatMap(chunk=>[...chunk])));},
          };}};
      }
    }
    const root=new Directory();
    vi.stubGlobal("navigator",{storage:{getDirectory:async()=>root}});
    const store=await createStore(),photoId="00000000-0000-4000-8000-000000000009";
    const bytes=new Uint8Array([1,2,3,4]);
    await store.putProtectedObject(photoId,id,bytes);
    expect(await store.getProtectedObject(photoId,id)).toEqual(bytes);
    await store.putProtectedObject(photoId,id,bytes);
    await expect(store.putProtectedObject(photoId,id,new Uint8Array([4,3,2,1]))).rejects.toThrow("different bytes");
    expect(await store.getProtectedObject(photoId,"00000000-0000-4000-8000-000000000002")).toBeUndefined();
    const reopened=await RockdevEncryptedOfflineStore.unlock("123456");stores.push(reopened);
    expect(await reopened.getProtectedObject(photoId,id)).toEqual(bytes);
  });
  it("requires each photo file manifest to match its durable journal declaration",async()=>{
    const store=await createStore(),creation=geotaggedBatch(),create=creation.operations[0]!;
    if(create.kind!=="BOULDER_CREATE")throw new Error("Wrong fixture");
    const operation={kind:"PHOTO_ADD" as const,operationId:crypto.randomUUID(),localPhotoId:crypto.randomUUID(),
      observedAt:timestamp,boulder:{referenceKind:"LOCAL_PLACE" as const,localPlaceId:create.localPlaceId},dependsOn:[create.operationId],
      photo:{fileName:"field.png",sha256:"a".repeat(64),byteSize:10,mimeType:"image/png" as const,width:2,height:2,capturedAt:timestamp}};
    const request={...creation,operations:[create,operation],accountId:id,sequence:1,submissionState:"NEVER_ATTEMPTED" as const,
      objects:[{objectId:operation.localPhotoId,kind:"PHOTO" as const,relativePath:`photos/${operation.localPhotoId}.png`,
        sha256:operation.photo.sha256,byteSize:10,mimeType:operation.photo.mimeType}]};
    await expect(store.enqueue({...request,objects:[]})).rejects.toThrow("retained protected object");
    await expect(store.enqueue({...request,objects:[{...request.objects[0]!,sha256:"b".repeat(64)}]})).rejects.toThrow("saved photo declarations");
    await store.enqueue(request);
    const receipt={schemaVersion:9 as const,contract:"topomare.rockdev.offline-sync.v9" as const,batchId:request.batchId,
      stage:"COMMITTED" as const,replayed:false,acceptedAt:timestamp,results:[
        {operationId:create.operationId,status:"APPLIED" as const,recordId:id,localPlaceId:create.localPlaceId},
        {operationId:operation.operationId,status:"APPLIED" as const,recordId:crypto.randomUUID(),
          localPhotoId:operation.localPhotoId,blobSha256:operation.photo.sha256}]};
    await expect(store.recordBatchReceipt(request.batchId,{...receipt,results:receipt.results.slice(0,1)})).rejects.toThrow("operations do not match");
    await expect(store.recordBatchReceipt(request.batchId,{...receipt,results:[receipt.results[0]!,
      {...receipt.results[1]!,blobSha256:"b".repeat(64)}]})).rejects.toThrow("saved file");
    await store.recordBatchReceipt(request.batchId,receipt);
    const reopened=await RockdevEncryptedOfflineStore.unlock("123456");stores.push(reopened);
    expect((await reopened.queueEntries())[0]?.batch).toEqual(request);
    expect((await reopened.queueEntries())[0]?.receipt).toEqual(receipt);
  });
  it("binds enrollment identity atomically and keeps its permit encrypted across restart",async()=>{
    const deviceId="00000000-0000-4000-8000-000000000042";
    const permit={schemaVersion:1 as const,contract:"topomare.platform.rockdev-offline-permit.v1" as const,
      token:"x".repeat(100),keyId:"test-key",publicKey:{kty:"OKP" as const,crv:"Ed25519" as const,
        x:"A".repeat(43)}};
    const initial={identity:{id,displayName:"Field tester"},cachedAt:timestamp,
      mediaByPlace:{},workspace:workspaceV11(),permit};
    const store=await RockdevEncryptedOfflineStore.create("123456",deviceId,initial);stores.push(store);
    expect(await store.currentDeviceId()).toBe(deviceId);
    expect(JSON.stringify(await record("snapshot"))).not.toContain(permit.token);
    store.close();
    const reopened=await RockdevEncryptedOfflineStore.unlock("123456");stores.push(reopened);
    expect((await reopened.loadSnapshot())?.permit).toEqual(permit);
    expect(await reopened.nextBatchIdentity()).toEqual({deviceId,sequence:1});
  });

  it("does not configure an empty vault when the initial workspace is invalid",async()=>{
    const invalid={identity:{id,displayName:"Field tester"},cachedAt:"invalid",
      mediaByPlace:{},workspace:workspaceV11()};
    await expect(RockdevEncryptedOfflineStore.create("123456",id,
      invalid as unknown as Parameters<typeof RockdevEncryptedOfflineStore.create>[2])).rejects.toThrow();
    await expect(RockdevEncryptedOfflineStore.unlock("123456")).rejects.toThrow();
  });

  it("migrates v5 once and retains the original ciphertext, exact request and submission attempts", async () => {
    const store = await createStore();
    await seed(store, "snapshot", workspaceV5());
    await store.enqueue(batch());
    await store.markBatchSubmissionAttempted(id);
    const original = await record("snapshot") as Record<string, unknown>;
    const queued = await record(`queue:${id}`);
    const migrated = await store.loadSnapshot();
    expect(migrated?.workspace.schemaVersion).toBe(6);
    expect(migrated?.workspace.mapCatalog).toBeNull();
    expect(migrated).not.toHaveProperty("sites");
    expect(migrated?.workspace).not.toHaveProperty("assignments");
    expect(await record("snapshot:v5")).toEqual({ ...original, id: "snapshot:v5" });
    expect(await record(`queue:${id}`)).toEqual(queued);
    expect(JSON.stringify((await store.pendingBatches())[0])).toBe(JSON.stringify(batch()));
    await expect(store.discardBatch(id)).rejects.toThrow(/never-submitted/);
    store.close();
    const reopened = await RockdevEncryptedOfflineStore.unlock("123456"); stores.push(reopened);
    expect(await reopened.loadSnapshot()).toEqual(migrated);
    expect(await record("snapshot:v5")).toEqual({ ...original, id: "snapshot:v5" });
    expect((await reopened.queueEntries())[0]?.attempts).toBe(1);
  });

  it("saves a map-only national workspace and preserves mixed old and new queue versions across unlock", async () => {
    const store = await createStore();
    const snapshot = { identity: { id, displayName: "Field tester" }, cachedAt: timestamp,
      mediaByPlace: {}, workspace: nationalWorkspace() };
    await store.saveSnapshot(snapshot);
    await store.enqueue(batch()); await store.enqueue(nationalBatch());
    await store.markBatchSubmissionAttempted(id);
    const oldBytes = await record(`queue:${id}`);
    store.close();
    const reopened = await RockdevEncryptedOfflineStore.unlock("123456"); stores.push(reopened);
    expect(await reopened.loadSnapshot()).toEqual(snapshot);
    expect(await reopened.pendingBatches()).toEqual([batch(), nationalBatch()]);
    expect(await record(`queue:${id}`)).toEqual(oldBytes);
  });

  it("retains never-submitted legacy drafts during the one-time workspace upgrade", async () => {
    const store=await createStore();
    await store.enqueue(batch());
    const before=await record(`queue:${id}`);
    expect(await store.retireLocalAssignmentDrafts()).toBe(1);
    expect(await record(`queue:${id}`)).toEqual(before);
    expect((await store.pendingBatches()).map(value=>value.batchId)).toEqual([id]);
    expect(await store.retireLocalAssignmentDrafts()).toBe(0);
  });

  it("upgrades retired map metadata once while preserving field requests and original encrypted evidence", async () => {
    const store = await createStore();
    const fixture = JSON.parse(readFileSync(new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8"));
    const savedCatalog = structuredClone(nationalMapCatalog(fixture.catalog));
    const render = savedCatalog.sources.find(source => "resolutionClass" in source && source.resolutionClass === "RENDER")!;
    (render as unknown as {derivation:{algorithm:string}}).derivation.algorithm = "GAUSSIAN_SIGMA2_RADIUS6_TERRARIUM_V1";
    const old = { identity: { id, displayName: "Field tester" }, cachedAt: timestamp, mediaByPlace: {},
      workspace: { ...nationalWorkspace(), mapCatalog: savedCatalog,
        limits: { ...nationalWorkspace().limits, maximumPortablePackEntries: 57 } } };
    await seed(store,"snapshot",old);await store.enqueue(nationalBatch());
    await store.markBatchSubmissionAttempted(nationalBatch().batchId);
    const original = await record("snapshot") as {updatedAt:string;iv:ArrayBuffer};
    const queued = await record(`queue:${nationalBatch().batchId}`);
    const migrated = await store.loadSnapshot();
    expect(migrated?.workspace.limits.maximumPortablePackEntries).toBe(58);
    expect(migrated?.workspace.mapCatalog?.sources.some(source => source.sourceId === render.sourceId)).toBe(false);
    expect(migrated?.workspace.mapCatalog?.catalogVersion).not.toBe(savedCatalog.catalogVersion);
    const archiveId = `snapshot:before-discovery:${original.updatedAt}:${[...new Uint8Array(original.iv)].map(value=>value.toString(16).padStart(2,"0")).join("")}`;
    expect(await record(archiveId)).toEqual({...original,id:archiveId});
    expect(await record(`queue:${nationalBatch().batchId}`)).toEqual(queued);
    expect((await store.queueEntries())[0]?.attempts).toBe(1);
    expect(await store.loadSnapshot()).toEqual(migrated);
    expect(upgradeRockdevOfflineSnapshot(migrated).migrated).toBe(false);
  });

  it("treats the current workspace format as readable",()=>{
    expect(()=>upgradeRockdevOfflineSnapshot({workspace:{schemaVersion:16}})).not.toThrow(/retired/);
  });

  it.each([1, 2, 3, 4])("rejects workspace v%s without modifying saved bytes", async (version) => {
    const store = await createStore(); const old = workspaceV5(); old.workspace.schemaVersion = version;
    await seed(store, "snapshot", old); const original = await record("snapshot");
    await expect(store.loadSnapshot()).rejects.toThrow(/retired/);
    expect(await record("snapshot")).toEqual(original);
    expect(await record("snapshot:v5")).toBeUndefined();
  });

  it.each([1, 2])("rejects sync v%s before migrating and preserves queued bytes", async (version) => {
    const store = await createStore(); await seed(store, "snapshot", workspaceV5());
    await store.enqueue(batch()); await seed(store, `queue:${id}`, { ...batch(), schemaVersion: version });
    const original = await record("snapshot"); const queued = await record(`queue:${id}`);
    await expect(store.loadSnapshot()).rejects.toThrow();
    expect(await record("snapshot")).toEqual(original);
    expect(await record(`queue:${id}`)).toEqual(queued);
  });

  it("retains errors and terminal receipts while rejecting crossed receipts and batch overwrites", async () => {
    const store = await createStore(); await store.enqueue(batch());
    await expect(store.enqueue({ ...batch(), sequence: 2 })).rejects.toThrow();
    expect((await store.pendingBatches())[0]?.sequence).toBe(1);
    await store.markBatchSubmissionAttempted(id);
    await store.recordBatchError(id, "Connection interrupted");
    expect((await store.queueEntries())[0]?.error).toBe("Connection interrupted");
    await expect(store.recordBatchReceipt(id, { batchId: "00000000-0000-4000-8000-000000000002",
      stage: "APPLIED", acceptedAt: timestamp, replayed: false })).rejects.toThrow(/identity/);
    const receipt = { batchId: id, stage: "QUARANTINED" as const, acceptedAt: timestamp, replayed: false,
      failureCode: "source_changed" };
    await store.recordBatchReceipt(id, receipt);
    await store.recordBatchReceipt(id, { ...receipt, stage: "QUEUED" });
    expect(await store.pendingBatches()).toEqual([]);
    expect((await store.queueEntries())[0]?.receipt).toEqual(receipt);
    await expect(store.discardBatch(id)).rejects.toThrow();
    await expect(store.markBatchSubmissionAttempted(id)).rejects.toThrow(/terminal/);
    store.close(); const reopened = await RockdevEncryptedOfflineStore.unlock("123456"); stores.push(reopened);
    expect((await reopened.queueEntries())[0]?.receipt).toEqual(receipt);
  });

  it("serializes submission against local discard without resurrecting a deleted batch", async () => {
    const store = await createStore(); await store.enqueue(batch());
    const result = await Promise.allSettled([store.markBatchSubmissionAttempted(id), store.discardBatch(id)]);
    expect(result.filter((entry) => entry.status === "fulfilled")).toHaveLength(1);
    const entries = await store.queueEntries();
    if (entries.length) expect(entries[0]?.submissionState).toBe("SUBMISSION_ATTEMPTED");
    else expect(await record(`queue:${id}`)).toBeUndefined();
  });

  it("accepts only v6 and current map data after the one-time migration", () => {
    const { snapshot } = upgradeRockdevOfflineSnapshot(workspaceV5());
    expect(() => RockdevOfflineWorkspaceManifestV6Schema.parse({ ...snapshot.workspace, assignments: [] })).toThrow();
    expect(() => RockdevOfflineWorkspaceManifestV6Schema.parse({ ...snapshot.workspace, mapCatalog: catalog() })).toThrow();
    expect(upgradeRockdevOfflineSnapshot(snapshot).migrated).toBe(false);
  });

  it("keeps a rejected v8 field draft encrypted and visible after reopening",async()=>{
    const store=await createStore();
    await store.saveSnapshot({identity:{id,displayName:"Field tester"},cachedAt:timestamp,
      mediaByPlace:{},workspace:workspaceV11()});
    const request={...fieldBatch(),sequence:1,submissionState:"NEVER_ATTEMPTED" as const,objects:[]};
    await store.enqueue(request);
    await store.markBatchSubmissionAttempted(request.batchId);
    await store.recordBatchReceipt(request.batchId,{schemaVersion:8,contract:"topomare.rockdev.offline-sync.v8",
      batchId:request.batchId,results:[{mutationId:request.operations[0]!.mutationId,status:"STALE",
        fieldRevision:3,currentValue:"Other editor",draftValue:"My draft"}]});
    const ciphertext=await record(`queue:${request.batchId}`);
    expect(JSON.stringify(ciphertext)).not.toContain("My draft");
    store.close();
    const reopened=await RockdevEncryptedOfflineStore.unlock("123456");stores.push(reopened);
    expect((await reopened.queueEntries())[0]).toMatchObject({batch:request,
      receipt:{results:[{status:"STALE",currentValue:"Other editor",draftValue:"My draft"}]}});
    expect(await reopened.pendingBatches()).toEqual([]);
  });
});

describe("current offline HTTP transport", () => {
  it('verifies v14 snapshots and sends v11 access operations without journal metadata',async()=>{
    const workspace=workspaceV14(),request=vi.mocked(apiRequest);request.mockReset();request.mockResolvedValueOnce(new Response(JSON.stringify(workspace)));
    expect(await loadOfflineWorkspace(undefined,14)).toEqual(workspace);expect(request).toHaveBeenCalledWith('/v14/rockdev/offline/workspace');
    const saved=approachBatchV11(),operation=saved.operations[0]!;
    const receipt={schemaVersion:11,contract:'topomare.rockdev.offline-sync.v11',batchId:saved.batchId,stage:'COMMITTED',replayed:false,
      acceptedAt:timestamp,results:[{operationId:operation.operationId,status:'APPLIED',recordId:id,approachMutation:{schemaVersion:3,
        contract:'topomare.rockdev.access.v3',mutationId:operation.operationId,resourceKind:'PREFERENCES',resourceId:id,
        revisions:{preference:2},replayed:false}}]};
    request.mockResolvedValueOnce(new Response(JSON.stringify(receipt)));expect(await submitOfflineSyncBatchV11(saved)).toEqual(receipt);
    expect(request).toHaveBeenLastCalledWith('/v11/rockdev/offline/batches',expect.objectContaining({body:JSON.stringify(saved)}));
  });
  it('verifies v13 snapshots and sends original v10 identities without stored metadata',async()=>{
    const workspace=workspaceV13(),request=vi.mocked(apiRequest);request.mockReset();
    request.mockResolvedValueOnce(new Response(JSON.stringify(workspace)));
    expect(await loadOfflineWorkspace(undefined,13)).toEqual(workspace);
    expect(request).toHaveBeenCalledWith('/v13/rockdev/offline/workspace');
    const saved=approachBatch(),op=saved.operations[0]!;
    const receipt={schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',batchId:saved.batchId,
      stage:'NEEDS_REVIEW',replayed:false,acceptedAt:timestamp,results:[{operationId:op.operationId,status:'STALE',draftValue:op}]};
    request.mockResolvedValueOnce(new Response(JSON.stringify(receipt)));
    expect(await submitOfflineSyncBatchV10(saved)).toEqual(receipt);
    expect(request).toHaveBeenLastCalledWith('/v10/rockdev/offline/batches',expect.objectContaining({body:JSON.stringify(saved)}));
  });
  it("verifies a v12 download before it can replace the saved workspace",async()=>{
    vi.mocked(apiRequest).mockResolvedValueOnce(new Response(JSON.stringify(workspaceV12()),{status:200}));
    expect((await loadOfflineWorkspace(undefined,true)).schemaVersion).toBe(12);
    const damaged=workspaceV12();damaged.generatedAt="2026-09-27T12:00:00.000Z";
    vi.mocked(apiRequest).mockResolvedValueOnce(new Response(JSON.stringify(damaged),{status:200}));
    await expect(loadOfflineWorkspace(undefined,true)).rejects.toThrow("integrity check failed");
  });

  it("posts the immutable v9 payload and validates the commit receipt",async()=>{
    const request=vi.mocked(apiRequest);request.mockReset();
    const saved=geotaggedBatch(),draft=saved.operations[0]!;
    if(draft.kind!=="BOULDER_CREATE")throw new Error("Invalid geotagged fixture");
    const result={schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",
      batchId:saved.batchId,stage:"COMMITTED",replayed:false,acceptedAt:timestamp,
      results:[{operationId:draft.operationId,status:"APPLIED",
        localPlaceId:draft.localPlaceId,
        recordId:id}]};
    request.mockResolvedValue(new Response(JSON.stringify(result),{status:200}));
    expect(await submitOfflineSyncBatchV9(saved)).toEqual(result);
    expect(request).toHaveBeenCalledWith("/v9/rockdev/offline/batches",
      expect.objectContaining({body:JSON.stringify(saved)}));
  });
  it("posts only v8 field operations and validates each result", async () => {
    const request = vi.mocked(apiRequest); request.mockReset();
    const saved=fieldBatch();
    const response={schemaVersion:8,contract:"topomare.rockdev.offline-sync.v8",batchId:saved.batchId,
      results:[{mutationId:saved.operations[0]!.mutationId,status:"APPLIED",fieldRevision:3}]};
    request.mockResolvedValue(new Response(JSON.stringify(response),{status:200}));
    expect(await submitOfflineFieldBatch(saved)).toEqual(response);
    expect(request).toHaveBeenCalledWith("/v8/rockdev/offline/field-batches",
      expect.objectContaining({body:JSON.stringify(saved)}));
    request.mockClear();
    await expect(submitOfflineFieldBatch({...saved,schemaVersion:7} as unknown as typeof saved)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("accepts workspace v11 and refuses an older server response", async () => {
    const request = vi.mocked(apiRequest); request.mockReset();
    request.mockResolvedValueOnce(new Response(JSON.stringify(workspaceV5().workspace), { status: 200 }));
    await expect(loadOfflineWorkspace()).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("/v8/rockdev/offline/workspace");
    const workspace=workspaceV11();
    request.mockResolvedValueOnce(new Response(JSON.stringify(workspace), { status: 200 }));
    expect(await loadOfflineWorkspace()).toEqual(workspace);
  });
});

describe('encrypted trail drafts and journals',()=>{
 it('retains trail drawings across lock and reload, checks account binding, and preserves earlier approach journals',async()=>{
  const store=await createStore(),{snapshot:_snapshot,...old}=workspaceV14();
  const trail=createTrailRecord(id,crypto.randomUUID(),{name:'Local ridge',notes:'',difficulty:'T4',geometry:{type:'LineString',coordinates:[[-9,38],[-8.9,38.1]]}},timestamp);
  const state={...old,schemaVersion:15,contract:'topomare.rockdev.offline.v15',trails:{selectedIds:[trail.trailId],records:[trail]}};
  const workspace=RockdevOfflineWorkspaceManifestV15Schema.parse({...state,snapshot:{snapshotId:crypto.randomUUID(),accountId:id,stateSha256:createHash('sha256').update(canonicalJson(state)).digest('hex')}});
  await store.saveSnapshot({identity:{id,displayName:'Trail tester'},cachedAt:timestamp,mediaByPlace:{},workspace});
  const draft=newTrailDraft(trail);draft.name='Unfinished ridge';await store.saveTrailDraft(id,draft);
  await expect(store.readTrailDraft(crypto.randomUUID())).rejects.toThrow();
  const placeId=crypto.randomUUID(),approachDraft={kind:'NEW' as const,value:{approachId:crypto.randomUUID(),pathId:crypto.randomUUID(),segmentId:crypto.randomUUID(),name:''}};
  await store.saveApproachDraft(id,placeId,approachDraft);
  await expect(store.readApproachDraft(crypto.randomUUID(),placeId)).rejects.toThrow();
  const earlier={...approachBatchV11(),accountId:id,sequence:1,submissionState:'NEVER_ATTEMPTED' as const,objects:[]};await store.enqueue(earlier);
  const operation={kind:'TRAIL_UPDATE' as const,operationId:crypto.randomUUID(),observedAt:timestamp,trailId:trail.trailId,expectedRevision:1,base:trail,...trailFields(trail),name:'Edited ridge'};
  const batch={...RockdevOfflineSyncBatchV12Schema.parse({schemaVersion:12,contract:'topomare.rockdev.offline-sync.v12',batchId:crypto.randomUUID(),deviceId:id,createdAt:timestamp,operations:[operation]}),accountId:id,sequence:2,submissionState:'NEVER_ATTEMPTED' as const,objects:[]};
  await store.enqueue(batch);await store.markBatchSubmissionAttempted(batch.batchId);
  const record={...trail,name:'Edited ridge',revision:2};
  await expect(store.recordBatchReceipt(batch.batchId,{schemaVersion:12,contract:'topomare.rockdev.offline-sync.v12',batchId:batch.batchId,stage:'COMMITTED',replayed:false,acceptedAt:timestamp,results:[{operationId:operation.operationId,status:'APPLIED',recordId:trail.trailId,trailMutation:{mutationId:operation.operationId,record:{...record,trailId:crypto.randomUUID()}}}]})).rejects.toThrow();
  await store.recordBatchReceipt(batch.batchId,{schemaVersion:12,contract:'topomare.rockdev.offline-sync.v12',batchId:batch.batchId,stage:'COMMITTED',replayed:false,acceptedAt:timestamp,results:[{operationId:operation.operationId,status:'APPLIED',recordId:trail.trailId,trailMutation:{mutationId:operation.operationId,record}}]});
  store.close();const reopened=await RockdevEncryptedOfflineStore.unlock('123456');stores.push(reopened);
  expect(await reopened.readApproachDraft(id,placeId)).toEqual(approachDraft);
  expect(await reopened.readApproachDraft(id,crypto.randomUUID())).toBeUndefined();
  await reopened.saveApproachDraft(id,placeId,undefined);expect(await reopened.readApproachDraft(id,placeId)).toBeUndefined();
  expect(await reopened.readTrailDraft(id)).toEqual(draft);expect((await reopened.loadSnapshot())?.workspace).toEqual(workspace);
  expect((await reopened.queueEntries())[0]!.batch).toEqual(earlier);expect((await reopened.pendingBatches()).map(batch=>batch.schemaVersion)).toEqual([11]);

 });
});
