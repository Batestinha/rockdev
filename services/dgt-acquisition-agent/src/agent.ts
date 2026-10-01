import {managedGeodataUsage,managedRoots} from "./managed-geodata.js";
import {open,unlink} from "node:fs/promises";
import {constants} from "node:fs";
import {join} from "node:path";
import { randomUUID } from "node:crypto";
import {
  canonicalJson, NationalRawEvictionSchema, NationalRawReacquisitionSchema,
  RockdevDgtAcquisitionReceiptV2Schema,
  RockdevDgtAgentJobEventSchema,
  RockdevDgtCredentialValidationResponseSchema,
  RockdevDgtCredentialBindingEvidenceSchema,
  RockdevDgtClaimHeartbeatRequestSchema,
  RockdevDgtItemValidationEvidenceSchema,
  RockdevDgtPublicationIntentSchema,
  RockdevDgtPreviewSchema,
  RockdevDgtRetentionEventSchema,
  RockdevDgtAgentAcquisitionWorkSchema,
  RockdevDgtAgentPreviewWorkSchema,
  type RockdevDgtAcquisitionReceiptV2,
  type RockdevDgtAgentJobEvent,
  type RockdevDgtRetentionWork,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { DgtAgentConfig } from "./config.js";
import { PlatformCredentialClient, RockdevAgentApiClient } from "./api-client.js";
import {
  DgtProviderError,
  DgtProviderSession,
  evidenceSha256,
  inventorySha256,
  policySetSha256,
} from "./provider.js";
import {
  DgtStorageError,
  MAXIMUM_DGT_JOB_BYTES,
  downloadItem,
  hasResumableStagingBytes,
  prepareStorage,
  publishContentAddressed,
  purgeRetainedStaging,
  validateGeoTiff,
  verifyPublishedObject,
  verifyStagingObject,
} from "./storage.js";

type AcquisitionWork = z.infer<typeof RockdevDgtAgentAcquisitionWorkSchema>;
type PreviewWork = z.infer<typeof RockdevDgtAgentPreviewWorkSchema>;

export class DgtAcquisitionAgent {
  readonly #api: RockdevAgentApiClient;
  readonly #platform: PlatformCredentialClient;
  readonly #providerFactory: () => DgtProviderSession;
  #lastCatalogRefresh = 0;
  #ready = false;

  static readonly catalogFallbackMilliseconds = 24 * 60 * 60 * 1_000;

  constructor(
    private readonly config: DgtAgentConfig,
    dependencies: {
      api?: RockdevAgentApiClient;
      platform?: PlatformCredentialClient;
      providerFactory?: () => DgtProviderSession;
    } = {},
  ) {
    this.#api = dependencies.api ?? new RockdevAgentApiClient(config);
    this.#platform = dependencies.platform ?? new PlatformCredentialClient(config);
    this.#providerFactory = dependencies.providerFactory ?? (() => new DgtProviderSession());
  }

  ready(): boolean { return this.#ready; }

  async initialize(): Promise<void> {
    await prepareStorage(this.config.storageRoot);
    this.#ready = true;
  }

  async tick(): Promise<boolean> {
    if (!this.#ready) throw new Error("DGT agent is not initialized");
    if (!this.config.enabled) return false;
    if (Date.now() - this.#lastCatalogRefresh >= DgtAcquisitionAgent.catalogFallbackMilliseconds) {
      await this.refreshCatalog();
      return true;
    }
    const validation = await this.#api.nextValidation();
    if (validation?.kind === "CREDENTIAL_VALIDATION") {
      await this.#credentialValidation(validation.validationId);
      return true;
    }
    if(await this.#rawAssets())return true;
    const preview = await this.#api.nextPreview();
    if (preview?.kind === "PREVIEW") {
      await this.#preview(preview);
      return true;
    }
    const acquisition = await this.#api.nextAcquisition();
    if (acquisition?.kind === "ACQUISITION") {
      await this.#acquire(acquisition);
      return true;
    }
    const retention = await this.#api.nextRetention();
    if (retention) {
      await this.#purgeRetention(retention);
      return true;
    }
    return false;
  }

  async #rawAssets():Promise<boolean> {
    {
      const recoverOnly=await managedGeodataUsage(managedRoots(this.config.storageRoot))<480*1024**3;
      const work=z.object({objects:z.array(NationalRawEvictionSchema).max(16)}).strict().parse(await this.#api.rawAssets("evictions",{recoverOnly}));
      for(const item of work.objects) {
        const path=join(this.config.storageRoot,"objects",item.objectKey);
        if(item.objectKey!==`sha256/${item.sha256.slice(0,2)}/${item.sha256}`)throw new DgtStorageError("unsafe_storage","eviction object key mismatch");
        try {
          const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const st=await h.stat();
            if(!st.isFile()||st.size!==item.byteSize||st.uid!==process.getuid?.())throw new DgtStorageError("unsafe_storage","eviction object differs from its receipt");
          }finally{await h.close();}
          if(!await verifyPublishedObject(this.config.storageRoot,item.objectKey,item.byteSize,item.sha256))throw new DgtStorageError("unsafe_storage","eviction checksum mismatch");
          await unlink(path);
        }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
        await this.#api.rawAssets("removed",item);
      }
      if(work.objects.length)return true;
    }
    const response=await this.#api.rawAssets("claim");if(!response)return false;
    const work=NationalRawReacquisitionSchema.parse(response);
    const ack={operationId:work.operationId,sha256:work.sha256,byteSize:work.byteSize,objectKey:work.objectKey};
    try {
      if(work.policy.agentImageDigest!==this.config.imageDigest)throw new DgtProviderError("provider_drift","raw source policy targets another agent image");
      if(!await verifyPublishedObject(this.config.storageRoot,work.objectKey,work.byteSize,work.sha256)) {
        const lease=await this.#platform.lease("DOWNLOAD",work.acquisitionJobId),provider=this.#providerFactory();
        if(await provider.authenticate(lease.login,lease.password)!=="VALID")throw new DgtProviderError("authentication","raw reacquisition authentication failed");
        const refreshed=await provider.refreshItem(work.inventory,work.policy);
        const downloaded=await downloadItem({root:this.config.storageRoot,jobId:work.acquisitionJobId,item:work.inventory,
          refreshed,policy:work.policy,session:provider,remainingBoundedBytes:work.byteSize});
        if(downloaded.contentSha256!==work.sha256||downloaded.byteSize!==work.byteSize)throw new DgtStorageError("unsafe_storage","reacquired source differs from retained content");
        await validateGeoTiff(this.config.gdalinfo,downloaded.path,work.policy.gdalProfile);
        await publishContentAddressed(this.config.storageRoot,downloaded.path,work.sha256,work.byteSize);
      }
      await this.#api.rawAssets("reacquired",ack);return true;
    }catch(e){await this.#api.rawAssets("failed",{operationId:work.operationId,sha256:work.sha256}).catch(()=>undefined);throw e;}
  }
  async #purgeRetention(work: RockdevDgtRetentionWork): Promise<void> {
    const expectedObjectKeySha256 = evidenceSha256({ kind: "STAGING_PREFIX", jobId: work.jobId });
    if (work.objectKeySha256 !== expectedObjectKeySha256 || Date.parse(work.eligibleAt) > Date.now()) {
      throw new DgtStorageError("unsafe_storage", "retention work is not bound to an eligible staging prefix");
    }
    if (work.state === "ELIGIBLE") {
      const retentionEventId = randomUUID();
      const unsigned = {
        retentionEventId,
        jobId: work.jobId,
        action: "PURGE_REQUESTED" as const,
        objectKeySha256: work.objectKeySha256,
        reasonCode: work.reasonCode,
        eligibleAt: work.eligibleAt,
      };
      await this.#api.retentionEvent(RockdevDgtRetentionEventSchema.parse({
        ...unsigned,
        evidenceSha256: evidenceSha256(unsigned),
      }));
    }
    await purgeRetainedStaging(this.config.storageRoot, work.jobId);
    const retentionEventId = randomUUID();
    const acknowledgedAt = new Date().toISOString();
    const unsigned = {
      retentionEventId,
      jobId: work.jobId,
      action: "PURGE_ACKNOWLEDGED" as const,
      objectKeySha256: work.objectKeySha256,
      reasonCode: work.reasonCode,
      eligibleAt: work.eligibleAt,
      acknowledgedAt,
    };
    await this.#api.retentionEvent(RockdevDgtRetentionEventSchema.parse({
      ...unsigned,
      evidenceSha256: evidenceSha256(unsigned),
    }));
  }

  async refreshCatalog(): Promise<void> {
    // Advance the timer even on a bounded failure to avoid hammering Platform or DGT.
    this.#lastCatalogRefresh = Date.now();
    const lease = await this.#platform.lease("PREVIEW");
    const provider = this.#providerFactory();
    const result = await provider.authenticate(lease.login, lease.password);
    if (result !== "VALID") throw new DgtProviderError("authentication", `catalog authentication result: ${result}`);
    await this.#api.submitSnapshot(await provider.catalogSnapshot(this.config.imageDigest));
  }

  async #credentialValidation(validationId: string): Promise<void> {
    const lease = await this.#platform.lease("VALIDATE");
    const checkedAt = new Date().toISOString();
    const result = await this.#providerFactory().authenticate(lease.login, lease.password);
    const unsigned = { validationId, credentialVersion: lease.credentialVersion, result, checkedAt };
    await this.#api.completeValidation(RockdevDgtCredentialValidationResponseSchema.parse({
      ...unsigned,
      evidenceSha256: evidenceSha256(unsigned),
      replayed: false,
    }));
  }

  async #preview(work: PreviewWork): Promise<void> {
    if (work.policies.some((policy) => policy.agentImageDigest !== this.config.imageDigest)) {
      throw new DgtProviderError("provider_drift", "reviewed policy targets another agent image");
    }
    const lease = await this.#platform.lease("PREVIEW");
    const provider = this.#providerFactory();
    const authentication = await provider.authenticate(lease.login, lease.password);
    if (authentication !== "VALID") throw new DgtProviderError("authentication", "preview authentication failed");
    const items = await provider.inventory(work.geometry, work.policies);
    const createdAtMs = Date.now();
    const preview = RockdevDgtPreviewSchema.parse({
      previewId: work.previewId,
      state: "READY",
      geometry: work.geometry,
      polygonAreaSquareMetres: work.polygonAreaSquareMetres,
      envelopeAreaSquareMetres: work.envelopeAreaSquareMetres,
      collections: work.collections,
      inventory: items.map((item) => item.inventory),
      inventorySha256: inventorySha256(items),
      estimatedBytes: items.reduce((sum, item) => sum + item.inventory.estimatedBytes, 0),
      catalogSha256: work.catalogSha256,
      policySetSha256: policySetSha256(work.policies),
      attribution: [...new Set(work.policies.map((policy) => policy.attribution))].sort(),
      licenseSha256: [...new Set(work.policies.map((policy) => policy.licenseSha256))].sort(),
      createdAt: new Date(createdAtMs).toISOString(),
      expiresAt: new Date(createdAtMs + 3_600_000).toISOString(),
    });
    await this.#api.completePreview(preview);
  }

  async #acquire(work: AcquisitionWork): Promise<void> {
    if (work.job.state === "CANCEL_REQUESTED") {
      await this.#terminal(work.job.jobId, "CANCELLED", undefined);
      return;
    }
    if (work.agentImageDigest !== this.config.imageDigest ||
        work.policies.some((policy) => policy.agentImageDigest !== this.config.imageDigest) ||
        policySetSha256(work.policies) !== work.policySetSha256) {
      await this.#terminal(work.job.jobId, "QUARANTINED", "policy_binding_mismatch");
      return;
    }
    await this.#event(work.job.jobId, "CLAIMED", {
      claimId: work.claim.claimId,
      evidence: {
        claimSha256: work.claim.claimSha256,
        workerInstanceId: this.config.workerInstanceId,
      },
    });
    let nextHeartbeatAt = 0;
    const heartbeat = async (force = false): Promise<void> => {
      const now = Date.now();
      if (!force && now < nextHeartbeatAt) return;
      const heartbeatId = randomUUID();
      const occurredAt = new Date(now).toISOString();
      const unsigned = {
        heartbeatId,
        claimId: work.claim.claimId,
        jobId: work.job.jobId,
        workerInstanceId: this.config.workerInstanceId,
        occurredAt,
      };
      await this.#api.heartbeat(RockdevDgtClaimHeartbeatRequestSchema.parse({
        ...unsigned,
        evidenceSha256: evidenceSha256(unsigned),
      }));
      nextHeartbeatAt = Date.now() + 60_000;
    };
    await heartbeat(true);
    let lease;
    try { lease = await this.#platform.lease("DOWNLOAD", work.job.jobId); }
    catch {
      await this.#terminal(work.job.jobId, "FAILED", "credential_lease_unavailable");
      return;
    }
    if (work.credentialVersion !== undefined && work.credentialVersion !== lease.credentialVersion) {
      await this.#terminal(work.job.jobId, "QUARANTINED", "credential_version_drift");
      return;
    }
    if (work.credentialVersion === undefined) {
      const bindingEvidenceId = randomUUID();
      const boundAt = new Date().toISOString();
      const unsignedBinding = {
        bindingEvidenceId,
        jobId: work.job.jobId,
        claimId: work.claim.claimId,
        credentialVersion: lease.credentialVersion,
        boundAt,
      };
      await this.#api.credentialBinding(RockdevDgtCredentialBindingEvidenceSchema.parse({
        ...unsignedBinding,
        bindingSha256: evidenceSha256(unsignedBinding),
      }));
    }
    const provider = this.#providerFactory();
    const authentication = await provider.authenticate(lease.login, lease.password);
    if (authentication !== "VALID") {
      await this.#terminal(work.job.jobId, "FAILED", `credential_${authentication.toLowerCase()}`);
      return;
    }
    const policyByCollection = new Map(work.policies.map((policy) => [policy.collectionId, policy]));
    const validationByOrdinal = new Map(work.itemValidations.map((item) => [item.itemOrdinal, item]));
    const publicationByOrdinal = new Map(work.publicationIntents.map((item) => [item.itemOrdinal, item]));
    const receiptObjects: RockdevDgtAcquisitionReceiptV2["objects"] = [];
    let actualBytes = 0;
    try {
      for (const item of work.inventory) {
        await heartbeat();
        const latest = await this.#api.nextAcquisition();
        if (latest?.kind === "ACQUISITION" && latest.job.jobId === work.job.jobId &&
            latest.job.state === "CANCEL_REQUESTED") {
          await this.#terminal(work.job.jobId, "CANCELLED", undefined);
          return;
        }
        const policy = policyByCollection.get(item.collectionId);
        if (!policy) throw new DgtProviderError("metadata_drift", "inventory has no reviewed collection policy");
        const retainedValidation = validationByOrdinal.get(item.ordinal);
        const retainedPublication = publicationByOrdinal.get(item.ordinal);
        if (retainedPublication) {
          if (!retainedValidation || retainedValidation.contentSha256 !== retainedPublication.contentSha256 ||
              retainedValidation.byteSize !== retainedPublication.byteSize ||
              !await verifyPublishedObject(this.config.storageRoot, retainedPublication.objectKey,
                retainedPublication.byteSize, retainedPublication.contentSha256)) {
            throw new DgtStorageError("unsafe_storage", "published acquisition evidence has no exact local object");
          }
          receiptObjects.push(receiptObject(item, policy, retainedValidation, retainedPublication.objectKey));
          actualBytes += retainedValidation.byteSize;
          continue;
        }
        if (retainedValidation) {
          if (retainedValidation.refreshedMetadataSha256 !== item.stableMetadataSha256 ||
              retainedValidation.gdalProfile !== policy.gdalProfile) {
            throw new DgtStorageError("unsafe_storage", "retained validation evidence differs from work inventory");
          }
          const path = await verifyStagingObject(
            this.config.storageRoot, work.job.jobId, item.ordinal,
            retainedValidation.byteSize, retainedValidation.contentSha256,
          );
          const intent = await this.#createPublicationIntent(
            work.job.jobId, item.ordinal, retainedValidation.validationEvidenceId,
            retainedValidation.contentSha256, retainedValidation.byteSize,
          );
          await publishContentAddressed(
            this.config.storageRoot, path,
            retainedValidation.contentSha256, retainedValidation.byteSize,
          );
          await this.#event(work.job.jobId, "ITEM_PUBLISHED", {
            itemOrdinal: item.ordinal,
            evidence: { intentSha256: intent.intentSha256, objectKeySha256: evidenceSha256(intent.objectKey) },
          });
          receiptObjects.push(receiptObject(item, policy, retainedValidation, intent.objectKey));
          actualBytes += retainedValidation.byteSize;
          continue;
        }
        const resumed = await hasResumableStagingBytes(
          this.config.storageRoot,
          work.job.jobId,
          item.ordinal,
        );
        await this.#event(work.job.jobId, resumed ? "ITEM_RESUMED" : "ITEM_STARTED", {
          itemOrdinal: item.ordinal,
          evidence: { stableMetadataSha256: item.stableMetadataSha256 },
        });
        const refreshed = await provider.refreshItem(item, policy);
        const remainingBoundedBytes = work.inventory.slice(item.ordinal)
          .reduce((sum, pending) => sum + pending.estimatedBytes, 0);
        if (actualBytes + remainingBoundedBytes > MAXIMUM_DGT_JOB_BYTES) {
          throw new DgtStorageError("file_limit", "acquisition exceeds its 128 GiB aggregate bound");
        }
        const downloaded = await downloadItem({
          root: this.config.storageRoot,
          jobId: work.job.jobId,
          item,
          refreshed,
          policy,
          session: provider,
          remainingBoundedBytes,
          onProgress: heartbeat,
        });
        if (actualBytes + downloaded.byteSize > MAXIMUM_DGT_JOB_BYTES) {
          throw new DgtStorageError("file_limit", "actual acquisition bytes exceed 128 GiB");
        }
        const gdalEvidenceSha256 = await validateGeoTiff(
          this.config.gdalinfo, downloaded.path, policy.gdalProfile,
        );
        const validatedAt = new Date().toISOString();
        const validationEvidenceId = randomUUID();
        const unsignedValidation = {
          validationEvidenceId,
          jobId: work.job.jobId,
          itemOrdinal: item.ordinal,
          refreshedMetadataSha256: refreshed.inventory.stableMetadataSha256,
          validatorKind: downloaded.validator.kind,
          validatorSha256: evidenceSha256({
            kind: downloaded.validator.kind,
            value: downloaded.validator.value,
          }),
          gdalProfile: policy.gdalProfile,
          gdalEvidenceSha256,
          byteSize: downloaded.byteSize,
          contentSha256: downloaded.contentSha256,
          validatedAt,
        };
        const validation = RockdevDgtItemValidationEvidenceSchema.parse({
          ...unsignedValidation,
          validationSha256: evidenceSha256(unsignedValidation),
        });
        await this.#api.validationEvidence(validation);
        await this.#event(work.job.jobId, "ITEM_VALIDATED", {
          itemOrdinal: item.ordinal,
          evidence: { validationSha256: validation.validationSha256, gdalEvidenceSha256 },
        });
        const intent = await this.#createPublicationIntent(
          work.job.jobId, item.ordinal, validationEvidenceId,
          downloaded.contentSha256, downloaded.byteSize,
        );
        await publishContentAddressed(
          this.config.storageRoot, downloaded.path,
          downloaded.contentSha256, downloaded.byteSize,
        );
        await this.#event(work.job.jobId, "ITEM_PUBLISHED", {
          itemOrdinal: item.ordinal,
          evidence: { intentSha256: intent.intentSha256, objectKeySha256: evidenceSha256(intent.objectKey) },
        });
        receiptObjects.push(receiptObject(item, policy, validation, intent.objectKey));
        actualBytes += downloaded.byteSize;
      }
      const completedAt = new Date().toISOString();
      await heartbeat();
      const unsignedReceipt = {
        schemaVersion: 2 as const,
        contract: "topomare.rockdev.dgt-cdd-acquisition.v2" as const,
        jobId: work.job.jobId,
        previewId: work.job.previewId,
        inventorySha256: work.job.inventorySha256,
        catalogSha256: work.catalogSha256,
        policySetSha256: work.policySetSha256,
        credentialVersion: lease.credentialVersion,
        agentImageDigest: this.config.imageDigest,
        objects: receiptObjects,
        totalBytes: actualBytes,
        completedAt,
      };
      const receipt = RockdevDgtAcquisitionReceiptV2Schema.parse({
        ...unsignedReceipt,
        receiptSha256: evidenceSha256(unsignedReceipt),
      });
      await this.#api.receipt(receipt);
    } catch (error) {
      const terminal = error instanceof DgtStorageError && error.code === "gdal_rejected" ||
        error instanceof DgtProviderError && ["metadata_drift", "unsafe_metadata"].includes(error.code)
        ? "QUARANTINED" : "FAILED";
      await this.#terminal(work.job.jobId, terminal, sanitizedFailureCode(error));
    }
  }

  async #terminal(
    jobId: string,
    event: "FAILED" | "CANCELLED" | "QUARANTINED",
    failureCode?: string,
  ): Promise<void> {
    const retentionEventId = randomUUID();
    const eligibleAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000).toISOString();
    const unsignedRetention = {
      retentionEventId,
      jobId,
      action: "STAGING_RETAINED" as const,
      objectKeySha256: evidenceSha256({ kind: "STAGING_PREFIX", jobId }),
      reasonCode: failureCode ?? "cancelled_by_user",
      eligibleAt,
    };
    await this.#api.retentionEvent(RockdevDgtRetentionEventSchema.parse({
      ...unsignedRetention,
      evidenceSha256: evidenceSha256(unsignedRetention),
    }));
    await this.#event(jobId, event, {
      ...(failureCode ? { failureCode } : {}),
      evidence: { terminal: event },
    });
  }

  async #createPublicationIntent(
    jobId: string,
    itemOrdinal: number,
    validationEvidenceId: string,
    contentSha256: string,
    byteSize: number,
  ) {
    const publicationIntentId = randomUUID();
    const unsignedIntent = {
      publicationIntentId,
      jobId,
      itemOrdinal,
      validationEvidenceId,
      objectKey: `sha256/${contentSha256.slice(0, 2)}/${contentSha256}`,
      contentSha256,
      byteSize,
    };
    const intent = RockdevDgtPublicationIntentSchema.parse({
      ...unsignedIntent,
      intentSha256: evidenceSha256(unsignedIntent),
    });
    await this.#api.publicationIntent(intent);
    return intent;
  }

  async #event(
    jobId: string,
    event: RockdevDgtAgentJobEvent["event"],
    options: {
      claimId?: string;
      itemOrdinal?: number;
      failureCode?: string;
      evidence: unknown;
    },
  ): Promise<void> {
    const occurredAt = new Date().toISOString();
    const eventId = randomUUID();
    await this.#api.event(RockdevDgtAgentJobEventSchema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.dgt-cdd-agent.v1",
      eventId,
      jobId,
      event,
      ...(options.claimId ? { claimId: options.claimId } : {}),
      ...(options.itemOrdinal === undefined ? {} : { itemOrdinal: options.itemOrdinal }),
      evidenceSha256: evidenceSha256({ eventId, jobId, event, occurredAt, evidence: options.evidence }),
      ...(options.failureCode ? { sanitizedFailureCode: options.failureCode } : {}),
      occurredAt,
    }));
  }
}

export function sanitizedFailureCode(error: unknown): string {
  if (error instanceof DgtStorageError || error instanceof DgtProviderError) return error.code;
  return "internal_failure";
}

function receiptObject(
  item: AcquisitionWork["inventory"][number],
  policy: AcquisitionWork["policies"][number],
  validation: AcquisitionWork["itemValidations"][number],
  objectKey: string,
): RockdevDgtAcquisitionReceiptV2["objects"][number] {
  return {
    collectionId: item.collectionId,
    itemId: item.itemId,
    assetKey: item.assetKey,
    sourceMetadataSha256: item.stableMetadataSha256,
    byteSize: validation.byteSize,
    sha256: validation.contentSha256,
    objectKey,
    gdalProfile: policy.gdalProfile,
    validatedAt: validation.validatedAt,
  };
}

export function canonicalReceiptBytes(receipt: RockdevDgtAcquisitionReceiptV2): Buffer {
  return Buffer.from(canonicalJson(RockdevDgtAcquisitionReceiptV2Schema.parse(receipt)));
}
