import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RockdevDgtAgentAcquisitionWorkSchema, RockdevDgtAcquisitionReceiptV3Schema, RockdevDgtCollectionPolicySchema } from "@topomare/rockdev-contracts";
import { DgtAcquisitionAgent, isTransientDgtError, sanitizedFailureCode } from "./agent.js";
import { DgtServiceError, DgtTerminalError } from './service-error.js';
import { SafeNetworkError } from './safe-network.js';
import type { DgtAgentConfig } from "./config.js";
import type { PlatformCredentialClient, RockdevAgentApiClient } from "./api-client.js";
import { DgtProviderSession, evidenceSha256, policySetSha256 } from "./provider.js";
import * as storage from "./storage.js";
import { runDgtQuantum } from "./quantum.js";

vi.mock("./managed-geodata.js", () => ({ managedRoots: () => [], managedGeodataUsage: async () => 0 }));
vi.mock("./storage.js", async (original) => ({
  ...await original<typeof import("./storage.js")>(),
  prepareStorage: vi.fn(async () => undefined),
  hasResumableStagingBytes: vi.fn(async () => false),
  downloadItem: vi.fn(),
  validateGeoTiff: vi.fn(async () => "a".repeat(64)),
  publishContentAddressed: vi.fn(async () => undefined),
  verifyPublishedObject: vi.fn(async () => true),
}));

beforeEach(() => vi.clearAllMocks());

async function fixture() {
  const digest = `sha256:${"1".repeat(64)}`, accountId = randomUUID(), workerInstanceId = randomUUID();
  const policy = RockdevDgtCollectionPolicySchema.parse({
    policyId: randomUUID(), collectionKey: "MDT_50CM", collectionId: "MDT-50cm",
    providerCatalogSha256: "2".repeat(64), allowedAssetKeys: ["data"],
    allowedOrigins: ["https://provider.example.test"], allowedPathPrefixes: ["/download/"],
    gdalProfile: "DGT_MDT_50CM_GEOTIFF_V1", licenseSha256: "3".repeat(64), attribution: "Fixture",
    agentImageDigest: digest, policySha256: "4".repeat(64),
    approvedAt: new Date().toISOString(), approvedBy: randomUUID(),
  });
  const work = RockdevDgtAgentAcquisitionWorkSchema.parse({
    kind: "ACQUISITION", agentImageDigest: digest, credentialVersion: 1,
    catalogSha256: policy.providerCatalogSha256, policySetSha256: policySetSha256([policy]),
    claim: { claimId: randomUUID(), workerInstanceId, claimedAt: new Date().toISOString(),
      leaseExpiresAt: new Date(Date.now() + 300000).toISOString(), claimSha256: "5".repeat(64) },
    job: { jobId: randomUUID(), previewId: randomUUID(), inventorySha256: "6".repeat(64),
      state: "QUEUED", itemCount: 3, completedItemCount: 0, actualBytes: 0, queuedAt: new Date().toISOString() },
    policies: [policy], itemValidations: [], publicationIntents: [],
    inventory: [0, 1, 2].map(ordinal => ({ ordinal, collectionId: "MDT-50cm", itemId: `tile-${ordinal}`,
      assetKey: "data", stableMetadataSha256: evidenceSha256({ ordinal }), estimatedBytes: 100,
      footprint: { type: "Polygon", coordinates: [[[-9, 38], [-8.9, 38], [-8.9, 38.1], [-9, 38.1], [-9, 38]]] } })),
  });
  let elapsed = 0, stopped = false, finished = false;
  let onDownload = () => { elapsed += 101; };
  const sequence: string[] = [];
  const api = {
    setAcquisitionClaim: vi.fn(), clearAcquisitionClaim: vi.fn(),
    checkpoint: vi.fn(async (_request: {jobId:string;claimId:string;outcome:string;reason:string}) => undefined),
    acquisitionStatus: vi.fn(async()=>({contract:'topomare.rockdev.acquisition-status.v1',state:'CONTINUE'})),
    submitSnapshot: vi.fn(async () => undefined), nextValidation: vi.fn(async () => null),
    nextPreview: vi.fn(async () => null), nextRetention: vi.fn(async () => null),
    rawAssets: vi.fn(async (action: string,body?:{contract?:string}) => action === "evictions" ? { objects: [] } :
      body?.contract==='topomare.rockdev.raw-storage.v1'?{contract:body.contract,admitted:true,accountedBytes:0,requiredBytes:100}:null),
    nextAcquisition: vi.fn(async () => finished ? null : structuredClone(work)),
    heartbeat: vi.fn(async () => undefined), credentialBinding: vi.fn(async () => undefined),
    validationEvidence: vi.fn(async (value: typeof work.itemValidations[number]) => {
      sequence.push(`validated:${value.itemOrdinal}`); work.itemValidations.push(value);
    }),
    publicationIntent: vi.fn(async (value: typeof work.publicationIntents[number]) => {
      sequence.push(`intent:${value.itemOrdinal}`); work.publicationIntents.push(value);
    }),
    event: vi.fn(async (value: { event: string; itemOrdinal?: number }) => {
      sequence.push(`${value.event}:${value.itemOrdinal ?? "job"}`);
    }),
    retentionEvent: vi.fn(async () => undefined),
    receipt: vi.fn(async (value: unknown) => {
      RockdevDgtAcquisitionReceiptV3Schema.parse(value); finished = true;
    }),
  };
  const platform = {
    metadata: vi.fn(async () => ({ accounts: [{ accountId, enabled: true }] })),
    lease: vi.fn(async () => ({ accountId, credentialVersion: 1, login: "fixture", password: "fixture" })),
    observe: vi.fn(async () => undefined),
  };
  const provider = {
    authenticate: vi.fn(async () => "VALID"), catalogSnapshot: vi.fn(async () => ({})),
    refreshItem: vi.fn(async (inventory: typeof work.inventory[number]) => ({ inventory })),
  };
  vi.mocked(storage.downloadItem).mockImplementation(async ({ item }) => {
    sequence.push(`download:${item.ordinal}`); onDownload();
    return { path: `/fixture/staging/${item.ordinal}`, byteSize: 100,
      contentSha256: evidenceSha256({ file: item.ordinal }), chunks:[evidenceSha256({file:item.ordinal})],
      validator: { kind: "ETAG", value: '"fixture"' } };
  });
  const config = { enabled: true, imageDigest: digest, workerInstanceId,
    storageRoot: "/fixture/storage", gdalinfo: "/fixture/gdalinfo" } as DgtAgentConfig;
  const makeAgent = async () => {
    const agent = new DgtAcquisitionAgent(config, { api: api as unknown as RockdevAgentApiClient,
      platform: platform as unknown as PlatformCredentialClient,
      providerFactory: () => provider as unknown as DgtProviderSession });
    await agent.initialize(); await agent.refreshCatalog();
    return agent;
  };
  const run = async (milliseconds = 100) => runDgtQuantum(await makeAgent(), {
    milliseconds, stopped: () => stopped, now: () => elapsed, afterStep: async () => undefined,
  });
  return { api, platform, provider, work, sequence, run, makeAgent,
    setDownload: (callback: () => void) => { onDownload = callback; },
    stop: (value: boolean) => { stopped = value; } };
}

describe("multi-file acquisition admission checkpoints", () => {
  it("finishes the in-flight file, yields without a terminal receipt, and resumes persisted publications", async () => {
    const f = await fixture();
    expect(await f.run()).toBe(1);
    expect(f.sequence).toContain("ITEM_PUBLISHED:0");
    expect(f.work.itemValidations).toHaveLength(1);
    expect(f.work.publicationIntents).toHaveLength(1);
    expect(f.api.receipt).not.toHaveBeenCalled();
    expect(f.api.retentionEvent).not.toHaveBeenCalled();
    expect(storage.downloadItem).toHaveBeenCalledTimes(1);
    expect(storage.publishContentAddressed).toHaveBeenCalledTimes(1);
    expect(f.api.setAcquisitionClaim).toHaveBeenCalledWith(f.work.job.jobId,f.work.claim.claimId);
    expect(f.api.checkpoint).toHaveBeenLastCalledWith({jobId:f.work.job.jobId,claimId:f.work.claim.claimId,
      outcome:'YIELDED',reason:'frontier_checkpoint'});
    expect(f.api.clearAcquisitionClaim).toHaveBeenCalledOnce();

    // A new process with the stable worker ID receives the durable checkpoint.
    expect(await f.run()).toBe(1);
    expect(f.work.publicationIntents).toHaveLength(2);
    expect(f.api.receipt).not.toHaveBeenCalled();
    expect(await f.run()).toBe(1);
    expect(storage.downloadItem).toHaveBeenCalledTimes(3);
    expect(storage.verifyPublishedObject).toHaveBeenCalledTimes(3);
    expect(f.api.receipt).toHaveBeenCalledOnce();
    expect(f.api.checkpoint.mock.calls.map(([request])=>request.outcome)).toEqual(['YIELDED','YIELDED','COMPLETED']);
    const receipt = RockdevDgtAcquisitionReceiptV3Schema.parse(f.api.receipt.mock.calls[0]![0]);
    expect(receipt.totalBytes).toBe(300);
    expect(receipt.objects.map(object => object.itemId)).toEqual(["tile-0", "tile-1", "tile-2"]);
    expect(f.api.event.mock.calls.some(([event]) => ["FAILED", "QUARANTINED", "CANCELLED"].includes(event.event))).toBe(false);
  });

  it("handles a stop signal only after the downloaded file is validated and published", async () => {
    const f = await fixture();
    f.setDownload(() => f.stop(true));
    expect(await f.run(720000)).toBe(1);
    expect(f.sequence.slice(-3)).toEqual(["ITEM_VALIDATED:0", "intent:0", "ITEM_PUBLISHED:0"]);
    expect(f.api.receipt).not.toHaveBeenCalled();
    expect(f.api.retentionEvent).not.toHaveBeenCalled();
    f.stop(false); f.setDownload(() => undefined);
    await f.run(720000);
    expect(storage.downloadItem).toHaveBeenCalledTimes(3);
    expect(f.api.receipt).toHaveBeenCalledOnce();
  });

  it("retains the legacy single-tick admission and never claims work after an existing stop", async () => {
    const f = await fixture();
    const agent = await f.makeAgent();
    expect(await agent.tick(() => true)).toBe(false);
    expect(f.api.nextAcquisition).not.toHaveBeenCalled();
    expect(await f.run(0)).toBe(1);
    expect(storage.downloadItem).toHaveBeenCalledTimes(3);
    expect(f.api.receipt).toHaveBeenCalledOnce();
  });

  it("still rejects a changed published object when resuming", async () => {
    const f = await fixture();
    await f.run();
    vi.mocked(storage.verifyPublishedObject).mockResolvedValueOnce(false);
    // Direct tick avoids immediately polling the fake failed job again.
    await expect((await f.makeAgent()).tick()).rejects.toBeInstanceOf(DgtTerminalError);
    expect(storage.downloadItem).toHaveBeenCalledTimes(1);
    expect(f.api.retentionEvent).toHaveBeenCalledOnce();
    expect(f.api.event.mock.calls.some(([event]) => event.event === "FAILED")).toBe(true);
    expect(f.api.receipt).not.toHaveBeenCalled();
  });

  it.each(['platform','identity','rockdev'] as const)('keeps published files through a temporary %s outage and resumes the same job',async service=>{
    const f=await fixture();await f.run();
    const agent=await f.makeAgent(),error=new DgtServiceError(service,503);
    // Simulate loss of dependency availability at the next file boundary.
    f.platform.observe.mockResolvedValueOnce(undefined).mockRejectedValueOnce(error);
    await expect(agent.tick()).rejects.toBe(error);
    expect(f.api.checkpoint).toHaveBeenLastCalledWith(expect.objectContaining({outcome:'YIELDED',reason:'provider_retry'}));
    expect(f.api.clearAcquisitionClaim).toHaveBeenCalledTimes(2);
    expect(f.work.publicationIntents).toHaveLength(1);
    expect(f.api.retentionEvent).not.toHaveBeenCalled();
    expect(f.api.event.mock.calls.some(([event])=>['FAILED','QUARANTINED'].includes(event.event))).toBe(false);
    expect(sanitizedFailureCode(error)).toBe(`dependency_${service}_http_503`);
    await f.run(720000);
    expect(storage.downloadItem).toHaveBeenCalledTimes(3);
    expect(f.api.receipt).toHaveBeenCalledOnce();
    expect(f.api.receipt.mock.calls[0]?.[0]).toMatchObject({jobId:f.work.job.jobId,totalBytes:300});
  });

  it('does not terminally fail or rotate accounts on a provider timeout',async()=>{
    const f=await fixture(),agent=await f.makeAgent(),error=new SafeNetworkError('timeout','sensitive URL must not escape');
    f.provider.refreshItem.mockRejectedValueOnce(error);
    await expect(agent.tick()).rejects.toBe(error);
    expect(f.api.retentionEvent).not.toHaveBeenCalled();
    expect(storage.downloadItem).not.toHaveBeenCalled();
    expect(sanitizedFailureCode(error)).toBe('provider_timeout');
    expect(f.platform.lease).toHaveBeenCalledTimes(2); // catalog + acquisition, no account switch
    await f.run(720000);expect(f.api.receipt).toHaveBeenCalledOnce();
  });

  it('does not convert a lease-service outage into a credential failure',async()=>{
    const f=await fixture(),agent=await f.makeAgent(),error=new DgtServiceError('platform',502);
    f.platform.lease.mockRejectedValueOnce(error);
    await expect(agent.tick()).rejects.toBe(error);
    expect(f.api.retentionEvent).not.toHaveBeenCalled();
    expect(f.api.event.mock.calls.some(([event])=>event.event==='FAILED')).toBe(false);
  });

  it('retains security failures as terminal errors, never as automatic retries',async()=>{
    const f=await fixture(),agent=await f.makeAgent();
    f.provider.refreshItem.mockRejectedValueOnce(new SafeNetworkError('unsafe_address','private address'));
    await expect(agent.tick()).rejects.toMatchObject({code:'provider_unsafe_address'});
    expect(f.api.retentionEvent).toHaveBeenCalledOnce();
    expect(storage.downloadItem).not.toHaveBeenCalled();
    for(const error of [new DgtServiceError('rockdev',403),new DgtServiceError('platform',400),
      new SafeNetworkError('unsafe_url','x'),new storage.DgtStorageError('validator_drift','x'),new Error('opaque')])
      expect(isTransientDgtError(error)).toBe(false);
  });
});
