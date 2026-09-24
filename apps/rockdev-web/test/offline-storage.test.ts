import { apiRequest } from "@topomare/rockdev-web-ui";
import { readFileSync } from "node:fs";
import { loadOfflineWorkspace, submitOfflineFieldBatch } from "../src/offline-api.js";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RockdevOfflineSyncBatchV3Schema, RockdevOfflineSyncBatchV4Schema, RockdevOfflineSyncBatchV8Schema, RockdevOfflineWorkspaceManifestV6Schema, RockdevOfflineWorkspaceManifestV7Schema, RockdevOfflineWorkspaceManifestV11Schema } from "@topomare/rockdev-contracts";
import { catalog } from "../../../packages/contracts/test/fixtures/map-catalog-v1.js";
import { RockdevEncryptedOfflineStore, upgradeRockdevOfflineSnapshot } from "../src/offline-storage.js";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";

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
const fieldBatch=()=>RockdevOfflineSyncBatchV8Schema.parse({
  schemaVersion:8,contract:"topomare.rockdev.offline-sync.v8",
  batchId:"00000000-0000-4000-8000-000000000008",deviceId:id,createdAt:timestamp,
  operations:[{mutationId:"00000000-0000-4000-8000-000000000009",recordKind:"PLACE",
    recordId:id,fieldKey:"NAME",expectedFieldRevision:2,value:"My draft",observedAt:timestamp}],
});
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
