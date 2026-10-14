import {scrubRaw} from './raw-scrub.js';
import {PipelineYield,PipelineIoGate} from '@topomare/rockdev-contracts/pipeline-io';
import {open,unlink} from "node:fs/promises";
import {constants} from "node:fs";
import {join} from "node:path";
import { randomUUID } from "node:crypto";
import {verifyRawFile,saveRawRecord,type VerifiedRawFile} from '@topomare/rockdev-contracts/native-file';
import {
  canonicalJson, RawStorageResponseSchema, NationalRawEvictionSchema, NationalRawReacquisitionSchema,
  RockdevDgtAcquisitionReceiptSchema,RockdevDgtAcquisitionReceiptV3Schema,LEGACY_DGT_ACCOUNT_ID,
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
  type RockdevDgtAcquisitionReceipt,type RockdevDgtAcquisitionReceiptV3,
  type RockdevDgtAgentJobEvent,
  type RockdevDgtRetentionWork,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { DgtAgentConfig } from "./config.js";
import { PlatformCredentialClient, RockdevAgentApiClient } from "./api-client.js";
import { DgtServiceError, DgtTerminalError } from './service-error.js';
import { SafeNetworkError } from './safe-network.js';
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
  readPreviewCheckpoint,
  removePreviewCheckpoint,
  writePreviewCheckpoint,
  validateGeoTiff,
  verifyPublishedObject,
  verifyStagingObject,
} from "./storage.js";

type AcquisitionWork = z.infer<typeof RockdevDgtAgentAcquisitionWorkSchema>;
type PreviewWork = z.infer<typeof RockdevDgtAgentPreviewWorkSchema>;
type AccountLease=Awaited<ReturnType<PlatformCredentialClient['lease']>>;
type AuthenticatedAccount={lease:AccountLease;provider:DgtProviderSession};

export class DgtAcquisitionAgent {
  readonly #api: RockdevAgentApiClient;
  readonly #platform: PlatformCredentialClient;
  readonly #providerFactory: () => DgtProviderSession;
  #lastCatalogRefresh = process.env.TOPOMARE_WORK_JOB==='rockdev-acquisition'?Date.now():0;
  #ready = false;
  #requiredStorageBytes=0;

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

  private readonly ioGate=new PipelineIoGate();
  private resourceWait=false;
  private scrubUsed=false;
  waitingForResources(){return this.resourceWait;}
  ready(): boolean { return this.#ready; }

  async initialize(): Promise<void> {
    await prepareStorage(this.config.storageRoot);
    this.#ready = true;
  }

  async tick(shouldYield: () => boolean = () => false): Promise<boolean> {
    this.resourceWait=false;
    if (!this.#ready) throw new Error("DGT agent is not initialized");
    if (!this.config.enabled || shouldYield()) return false;
    if (Date.now() - this.#lastCatalogRefresh >= DgtAcquisitionAgent.catalogFallbackMilliseconds) {
      await this.refreshCatalog();
      return true;
    }
    const validation = await this.#api.nextValidation();
    if (shouldYield()) return false;
    if (validation?.kind === "CREDENTIAL_VALIDATION") {
      await this.#credentialValidation(validation.validationId,validation.accountId,validation.credentialVersion);
      return true;
    }
    if(await this.#rawAssets(shouldYield))return true;
    if (shouldYield()) return false;
    const preview = await this.#api.nextPreview();
    if (shouldYield()) return false;
    if (preview?.kind === "PREVIEW") {
      await this.#preview(preview, shouldYield);
      return true;
    }
    const acquisition = await this.#api.nextAcquisition();
    if (acquisition?.kind === "ACQUISITION") {
      this.#api.setAcquisitionClaim(acquisition.job.jobId,acquisition.claim.claimId);
      let outcome:'YIELDED'|'COMPLETED'|'FAILED'='YIELDED',reason='frontier_checkpoint';
      try {if(!shouldYield())outcome=(await this.#acquire(acquisition,shouldYield))??'YIELDED';}
      catch(error){if(error instanceof DgtTerminalError)outcome='FAILED';reason=isTransientDgtError(error)?'provider_retry':'worker_interrupted';throw error;}
      finally{
        try{await this.#api.checkpoint({jobId:acquisition.job.jobId,claimId:acquisition.claim.claimId,outcome,reason});}
        finally{this.#api.clearAcquisitionClaim();}
      }
      return true;
    }
    const retention = await this.#api.nextRetention();
    if (shouldYield()) return false;
    if (retention) {
      await this.#purgeRetention(retention);
      return true;
    }
    if(!this.scrubUsed&&!shouldYield()){
      this.scrubUsed=true;
      const work=await this.#api.rawAssets('claim',{contract:'topomare.rockdev.raw-scrub-claim.v1'});
      if(work){await this.#api.rawAssets('reacquired',await scrubRaw(this.config.storageRoot,work,()=>shouldYield()||!this.ioGate.allowed('bulk')));return true;}
    }
    return false;
  }

  async #rawAssets(shouldYield: () => boolean):Promise<boolean> {
    {
      const work=z.object({objects:z.array(NationalRawEvictionSchema).max(16)}).strict().parse(await this.#api.rawAssets("evictions",
        {recoverOnly:this.#requiredStorageBytes===0,requiredBytes:this.#requiredStorageBytes}));
      for(const item of work.objects) {
        if (shouldYield()) return true;
        const path=join(this.config.storageRoot,"objects",item.objectKey);
        if(item.objectKey!==`sha256/${item.sha256.slice(0,2)}/${item.sha256}`)throw new DgtStorageError("unsafe_storage","eviction object key mismatch");
        try {
          const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const st=await h.stat();
            if(!st.isFile()||st.size!==item.byteSize||st.uid!==process.getuid?.())throw new DgtStorageError("unsafe_storage","eviction object differs from its receipt");
          }finally{await h.close();}
          // A retained eviction lease authorizes this exact owned object. Reading
          // every byte immediately before unlinking it serves no integrity purpose.
          await unlink(path);
        }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
        await this.#api.rawAssets("removed",item);
        this.#requiredStorageBytes=Math.max(0,this.#requiredStorageBytes-item.byteSize);
      }
      if(work.objects.length)return true;
    }
    if (shouldYield()) return false;
    const response=await this.#api.rawAssets("claim");if(!response)return false;
    const work=NationalRawReacquisitionSchema.parse(response);
    this.#api.setRawOperation(work.operationId,work.sha256);
    const ack={operationId:work.operationId,sha256:work.sha256,byteSize:work.byteSize,objectKey:work.objectKey};
    try {
      if(work.policy.agentImageDigest!==this.config.imageDigest)throw new DgtProviderError("provider_drift","raw source policy targets another agent image");
      if(!await verifyPublishedObject(this.config.storageRoot,work.objectKey,work.byteSize,work.sha256)) {
        const {provider}=await this.#authenticated("DOWNLOAD",work.acquisitionJobId);
        const refreshed=await provider.refreshItem(work.inventory,work.policy);
        await this.#reserveFile(work.acquisitionJobId,work.inventory.ordinal);
        const downloaded=await downloadItem({root:this.config.storageRoot,jobId:work.acquisitionJobId,item:work.inventory,
          refreshed,policy:work.policy,session:provider,remainingBoundedBytes:work.byteSize,shouldYield});
        if(downloaded.contentSha256!==work.sha256||downloaded.byteSize!==work.byteSize)throw new DgtStorageError("unsafe_storage","reacquired source differs from retained content");
        let native: VerifiedRawFile['native'];
        await validateGeoTiff(this.config.gdalinfo,downloaded.path,work.policy.gdalProfile, value => {native=value;});
        await publishContentAddressed(this.config.storageRoot,downloaded.path,work.sha256,work.byteSize,
          {chunks: downloaded.chunks, ...(native ? {native} : {})});
      }
      if(work.publicationIntentId&&work.policy.gdalProfile==='DGT_LAZ_14_V1')
        await this.#publishFileReady(work.acquisitionJobId,work.inventory.ordinal,work.publicationIntentId,work.objectKey,work.sha256,work.byteSize);
      await this.#api.rawAssets("reacquired",ack);
      return true;
    }catch(e){if(e instanceof PipelineYield||e instanceof DgtStorageError&&e.code==='storage_exhausted'){
      if(e instanceof DgtStorageError)this.#requiredStorageBytes=Math.min(64*1024**3,e.requiredBytes);
      this.resourceWait=true;await this.#api.rawAssets("failed",{operationId:work.operationId,sha256:work.sha256,reason:"YIELD"});return true;}await this.#api.rawAssets("failed",{operationId:work.operationId,sha256:work.sha256}).catch(()=>undefined);throw e;}
    finally{this.#api.clearRawOperation();}
  }
  async #purgeRetention(work: RockdevDgtRetentionWork): Promise<void> {
    const expectedObjectKeySha256 = evidenceSha256({ kind: "STAGING_PREFIX", jobId: work.jobId });
    if (work.objectKeySha256 !== expectedObjectKeySha256 || Date.parse(work.eligibleAt) > Date.now()) {
      throw new DgtStorageError("unsafe_storage", "retention work is not bound to an eligible staging prefix");
    }
    {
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
    await purgeRetainedStaging(this.config.storageRoot, work.jobId,()=>!this.ioGate.allowed('bulk'));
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
    const {provider}=await this.#authenticated("PREVIEW");
    await this.#api.submitSnapshot(await provider.catalogSnapshot(this.config.imageDigest));
  }

  async #credentialValidation(validationId: string,accountId?:string,credentialVersion?:number): Promise<void> {
    const lease = await this.#platform.lease("VALIDATE",undefined,
      accountId&&credentialVersion?{accountId,expectedCredentialVersion:credentialVersion}:{});
    const checkedAt = new Date().toISOString();
    const result = await this.#providerFactory().authenticate(lease.login, lease.password);
    await this.#platform.observe(lease.accountId,{credentialVersion:lease.credentialVersion,result,checkedAt,source:'WORKER'});
    const unsigned = { validationId, ...(accountId?{accountId:lease.accountId}:{}),
      credentialVersion: lease.credentialVersion, result, checkedAt };
    await this.#api.completeValidation(RockdevDgtCredentialValidationResponseSchema.parse({
      ...unsigned,
      evidenceSha256: evidenceSha256(unsigned),
      replayed: false,
    }));
  }

  async #preview(work: PreviewWork, shouldYield: () => boolean): Promise<void> {
    if (work.policies.some((policy) => policy.agentImageDigest !== this.config.imageDigest)) {
      throw new DgtProviderError("provider_drift", "reviewed policy targets another agent image");
    }
    const {provider}=await this.#authenticated("PREVIEW");
    const checkpointBinding = evidenceSha256({
      previewId: work.previewId,
      geometry: work.geometry,
      catalogSha256: work.catalogSha256,
      policySetSha256: policySetSha256(work.policies),
    });
    const measurements = await readPreviewCheckpoint(
      this.config.storageRoot, work.previewId, checkpointBinding,
    );
    const measurementKey = (item: { collectionId: string; itemId: string; assetKey: string }) =>
      `${item.collectionId}\0${item.itemId}\0${item.assetKey}`;
    const durableMeasurements = new Map(measurements.map((measurement) =>
      [measurementKey(measurement), measurement]));
    const items = await provider.inventory(work.geometry, work.policies, {
      measurements,
      shouldYield,
      afterMeasurement: async (measurement) => {
        durableMeasurements.set(measurementKey(measurement), measurement);
        await writePreviewCheckpoint(
          this.config.storageRoot, work.previewId, checkpointBinding,
          [...durableMeasurements.values()].sort((left, right) =>
            left.collectionId.localeCompare(right.collectionId) ||
            left.itemId.localeCompare(right.itemId) ||
            left.assetKey.localeCompare(right.assetKey)),
        );
      },
    });
    if (!items) return;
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
    await removePreviewCheckpoint(this.config.storageRoot, work.previewId);
  }

  async #fileReady(work:AcquisitionWork,intent:z.infer<typeof RockdevDgtPublicationIntentSchema>,profile:string){
    if(work.pipeline!=='incremental-files-v1'||profile!=='DGT_LAZ_14_V1')return;
    await this.#publishFileReady(work.job.jobId,intent.itemOrdinal,intent.publicationIntentId,intent.objectKey,intent.contentSha256,intent.byteSize);
  }
  async #publishFileReady(jobId:string,itemOrdinal:number,publicationIntentId:string,objectKey:string,sha256:string,byteSize:number){
    const root=join(this.config.storageRoot,'objects'),path=join(root,objectKey),records=join(root,'verification');
    let checked;
    try{checked=await verifyRawFile(path,{sha256,byteSize},{recordDirectories:[records],writeDirectory:records,
      shouldYield:()=>!this.ioGate.allowed('bulk')});}
    catch(e){if((e as NodeJS.ErrnoException).code==='WORK_YIELD')throw new PipelineYield();throw e;}
    if(!checked.record.native){
      let native:VerifiedRawFile['native'];
      await validateGeoTiff(this.config.gdalinfo,path,'DGT_LAZ_14_V1',value=>{native=value;});
      if(!native)throw new DgtStorageError('pdal_rejected','Native file metadata is missing');
      checked.record.native=native;await saveRawRecord(records,checked.record);
    }
    await this.#api.fileReady({contract:'topomare.rockdev.raw-file-ready.v1',jobId,itemOrdinal,publicationIntentId,record:checked.record});
  }
  async #reserveFile(jobId:string,itemOrdinal:number){
    const result=RawStorageResponseSchema.parse(await this.#api.rawAssets('claim',{
      contract:'topomare.rockdev.raw-storage.v1',jobId,itemOrdinal}));
    if(!result.admitted){this.#requiredStorageBytes=result.requiredBytes;throw new PipelineYield();}
  }
  async #acquire(work: AcquisitionWork, shouldYield: () => boolean): Promise<'COMPLETED'|undefined> {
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
    let active:AuthenticatedAccount;
    const excluded:string[]=[];
    try { active = await this.#authenticated("DOWNLOAD",work.job.jobId,undefined,excluded); }
    catch(error) {
      if(isTransientDgtError(error))throw error;
      const code=error instanceof DgtServiceError?error.code:'credential_lease_unavailable';
      await this.#terminal(work.job.jobId, "FAILED", code);
      throw new DgtTerminalError(code);
    }
    await this.#bindAccount(work,active.lease);
    const policyByCollection = new Map(work.policies.map((policy) => [policy.collectionId, policy]));
    const validationByOrdinal = new Map(work.itemValidations.map((item) => [item.itemOrdinal, item]));
    const publicationByOrdinal = new Map(work.publicationIntents.map((item) => [item.itemOrdinal, item]));
    const receiptObjects: RockdevDgtAcquisitionReceiptV3["objects"] = [];
    let actualBytes = 0;
    let phase='file_checkpoint',itemOrdinal:number|undefined;
    try {
      const required=work.itemOrder?new Set(work.itemOrder):undefined;
      // Existing publications are metadata-only receipt members. Only frontier
      // dependencies may initiate download or native validation in this turn.
      const ordered=work.itemOrder?[
        ...work.itemOrder.map(ordinal=>work.inventory.find(item=>item.ordinal===ordinal)!),
        ...work.inventory.filter(item=>!required!.has(item.ordinal)),
      ]:work.inventory;
      for (const item of ordered) {
        itemOrdinal=item.ordinal;phase='file_checkpoint';
        // Publications and validation evidence are durable per file. A normal
        // yield leaves the claim resumable, without a failure or partial job
        // receipt. Never interrupt an in-flight download/validation/publication.
        if (shouldYield()) return;
        await heartbeat();
        const latest = await this.#api.acquisitionStatus(work.job.jobId,work.claim.claimId);
        if(latest.state==='YIELD')return;
        if(latest.state==='CANCEL'){
          await this.#terminal(work.job.jobId,'CANCELLED',undefined);return;
        }
        const policy = policyByCollection.get(item.collectionId);
        if (!policy) throw new DgtProviderError("metadata_drift", "inventory has no reviewed collection policy");
        const retainedValidation = validationByOrdinal.get(item.ordinal);
        const retainedPublication = publicationByOrdinal.get(item.ordinal);
        if(required&&!required.has(item.ordinal)&&retainedValidation&&retainedPublication){
          receiptObjects.push(receiptObject(item,policy,retainedValidation,retainedPublication.objectKey,
            retainedValidation.accountId??LEGACY_DGT_ACCOUNT_ID,retainedValidation.credentialVersion??work.credentialVersion));
          actualBytes+=retainedValidation.byteSize;continue;
        }
        if(required&&!required.has(item.ordinal))continue;
        if (retainedPublication) {
          if (!retainedValidation || retainedValidation.contentSha256 !== retainedPublication.contentSha256 ||
              retainedValidation.byteSize !== retainedPublication.byteSize ||
              !await verifyPublishedObject(this.config.storageRoot, retainedPublication.objectKey,
                retainedPublication.byteSize, retainedPublication.contentSha256)) {
            throw new DgtStorageError("unsafe_storage", "published acquisition evidence has no exact local object");
          }
          await this.#event(work.job.jobId,'ITEM_PUBLISHED',{itemOrdinal:item.ordinal,
            evidence:{intentSha256:retainedPublication.intentSha256,objectKeySha256:evidenceSha256(retainedPublication.objectKey)}});
          await this.#fileReady(work,retainedPublication,policy.gdalProfile);
          receiptObjects.push(receiptObject(item, policy, retainedValidation, retainedPublication.objectKey,
            retainedValidation.accountId??LEGACY_DGT_ACCOUNT_ID,retainedValidation.credentialVersion??work.credentialVersion));
          actualBytes += retainedValidation.byteSize;
          continue;
        }
        if (retainedValidation) {
          if (retainedValidation.refreshedMetadataSha256 !== item.stableMetadataSha256 ||
              retainedValidation.gdalProfile !== policy.gdalProfile) {
            throw new DgtStorageError("unsafe_storage", "retained validation evidence differs from work inventory");
          }
          let path:string;
          if(await hasResumableStagingBytes(this.config.storageRoot,work.job.jobId,item.ordinal)){
            path=await verifyStagingObject(this.config.storageRoot,work.job.jobId,item.ordinal,
              retainedValidation.byteSize,retainedValidation.contentSha256);
          }else{
            // Retained validation is evidence, not a promise that temporary
            // staging bytes survived. Recover the exact frozen source once.
            await this.#reserveFile(work.job.jobId,item.ordinal);
            const refreshed=await active.provider.refreshItem(item,policy);
            const recovered=await downloadItem({root:this.config.storageRoot,jobId:work.job.jobId,item,refreshed,policy,
              session:active.provider,remainingBoundedBytes:retainedValidation.byteSize,onProgress:heartbeat,shouldYield});
            if(recovered.byteSize!==retainedValidation.byteSize||recovered.contentSha256!==retainedValidation.contentSha256)
              throw new DgtStorageError('unsafe_storage','Recovered bytes differ from retained validation');
            path=recovered.path;
          }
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
          await this.#fileReady(work,intent,policy.gdalProfile);
          receiptObjects.push(receiptObject(item, policy, retainedValidation, intent.objectKey,
            retainedValidation.accountId??LEGACY_DGT_ACCOUNT_ID,retainedValidation.credentialVersion??work.credentialVersion));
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
        // Re-authenticate at the file boundary. A failed account can be replaced
        // without discarding earlier immutable publications or this item's
        // validator-bound partial bytes.
        const remainingBoundedBytes = item.estimatedBytes;
        await this.#reserveFile(work.job.jobId,item.ordinal);
        if (actualBytes + remainingBoundedBytes > MAXIMUM_DGT_JOB_BYTES) {
          throw new DgtStorageError("file_limit", "acquisition exceeds its 128 GiB aggregate bound");
        }
        let refreshed:Awaited<ReturnType<DgtProviderSession['refreshItem']>>;
        let downloaded:Awaited<ReturnType<typeof downloadItem>>;
        const retriedSessions=new Set<string>();
        for(;;){
          phase='authentication';
          const boundaryResult=await this.#observeAuthentication(active);
          if(boundaryResult!=="VALID"){
            active=await this.#replaceAccount(work,active,boundaryResult,excluded);
            continue;
          }
          try{
            phase='metadata_refresh';
            refreshed=await active.provider.refreshItem(item,policy);
            phase='download';
            downloaded=await downloadItem({root:this.config.storageRoot,jobId:work.job.jobId,item,refreshed,policy,
              session:active.provider,remainingBoundedBytes,onProgress:heartbeat,shouldYield});
            break;
          }catch(error){
            if(error instanceof PipelineYield||isTransientDgtError(error)||error instanceof SafeNetworkError)throw error;
            // A partial has an immutable validator sidecar. If the account lost
            // authentication, another account can safely resume that same file.
            // One fresh session retry also handles an expired cookie without
            // turning a transient provider failure into an unbounded loop.
            if(error instanceof DgtProviderError&&['metadata_drift','unsafe_metadata','inventory_limit','catalog_incomplete']
              .includes(error.code))throw error;
            const result=await this.#observeAuthentication(active);
            if(result!=="VALID"){
              active=await this.#replaceAccount(work,active,result,excluded);
              continue;
            }
            if(retriedSessions.has(active.lease.accountId))throw error;
            retriedSessions.add(active.lease.accountId);
          }
        }
        if (actualBytes + downloaded.byteSize > MAXIMUM_DGT_JOB_BYTES) {
          throw new DgtStorageError("file_limit", "actual acquisition bytes exceed 128 GiB");
        }
        phase='gdal_validation';
        let native: VerifiedRawFile['native'];
        const gdalEvidenceSha256 = await validateGeoTiff(
          this.config.gdalinfo, downloaded.path, policy.gdalProfile, value => {native=value;},
        );
        const validatedAt = new Date().toISOString();
        const validationEvidenceId = randomUUID();
        const unsignedValidation = {
          validationEvidenceId,
          jobId: work.job.jobId,
          itemOrdinal: item.ordinal,
          accountId:active.lease.accountId,
          credentialVersion:active.lease.credentialVersion,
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
        phase='validation_report';
        await this.#api.validationEvidence(validation);
        await this.#event(work.job.jobId, "ITEM_VALIDATED", {
          itemOrdinal: item.ordinal,
          evidence: { validationSha256: validation.validationSha256, gdalEvidenceSha256 },
        });
        phase='publication_intent';
        const intent = await this.#createPublicationIntent(
          work.job.jobId, item.ordinal, validationEvidenceId,
          downloaded.contentSha256, downloaded.byteSize,
        );
        phase='object_publication';
        await publishContentAddressed(
          this.config.storageRoot, downloaded.path,
          downloaded.contentSha256, downloaded.byteSize,
          {chunks: downloaded.chunks, ...(native ? {native} : {})},
        );
        phase='publication_report';
        await this.#event(work.job.jobId, "ITEM_PUBLISHED", {
          itemOrdinal: item.ordinal,
          evidence: { intentSha256: intent.intentSha256, objectKeySha256: evidenceSha256(intent.objectKey) },
        });
        await this.#fileReady(work,intent,policy.gdalProfile);
        receiptObjects.push(receiptObject(item, policy, validation, intent.objectKey,
          active.lease.accountId,active.lease.credentialVersion));
        actualBytes += downloaded.byteSize;
      }
      if(receiptObjects.length!==work.inventory.length)return;
      const ordinals=new Map(work.inventory.map(i=>[`${i.collectionId}\0${i.itemId}\0${i.assetKey}`,i.ordinal]));
      receiptObjects.sort((a,b)=>ordinals.get(`${a.collectionId}\0${a.itemId}\0${a.assetKey}`)!-ordinals.get(`${b.collectionId}\0${b.itemId}\0${b.assetKey}`)!);
      phase='receipt';
      const completedAt = new Date().toISOString();
      await heartbeat();
      const unsignedReceipt = {
        schemaVersion: 3 as const,
        contract: "topomare.rockdev.dgt-cdd-acquisition.v3" as const,
        jobId: work.job.jobId,
        previewId: work.job.previewId,
        inventorySha256: work.job.inventorySha256,
        catalogSha256: work.catalogSha256,
        policySetSha256: work.policySetSha256,
        agentImageDigest: this.config.imageDigest,
        objects: receiptObjects,
        totalBytes: actualBytes,
        completedAt,
      };
      const receipt = RockdevDgtAcquisitionReceiptV3Schema.parse({
        ...unsignedReceipt,
        receiptSha256: evidenceSha256(unsignedReceipt),
      });
      await this.#api.receipt(receipt);
      return 'COMPLETED';
    } catch (error) {
      if(error instanceof PipelineYield||error instanceof DgtStorageError&&error.code==='storage_exhausted'){
        if(error instanceof DgtStorageError)this.#requiredStorageBytes=Math.min(64*1024**3,error.requiredBytes);
        this.resourceWait=true;return;
      }
      // Diagnostic allowlist only: no exception text, stack, provider body,
      // URL, credential, account details or storage path.
      console.error(JSON.stringify({event:'dgt_acquisition_interrupted',jobId:work.job.jobId,
        itemOrdinal,phase,code:sanitizedFailureCode(error),retryable:isTransientDgtError(error)}));
      // Keep the exact job, validator-bound partial bytes and published files.
      // A non-zero one-shot exit uses the existing scheduler's 1/5/15/60 minute
      // backoff; it must not turn an outage into an irrecoverable FAILED job.
      if(isTransientDgtError(error))throw error;
      const terminal = error instanceof DgtStorageError && ["gdal_rejected","pdal_rejected"].includes(error.code) ||
        error instanceof DgtProviderError && ["metadata_drift", "unsafe_metadata"].includes(error.code)
        ? "QUARANTINED" : "FAILED";
      await this.#terminal(work.job.jobId, terminal, sanitizedFailureCode(error));
      throw new DgtTerminalError(sanitizedFailureCode(error));
    }
  }

  async #authenticated(purpose:'PREVIEW'|'DOWNLOAD',jobId?:string,exact?:{accountId:string;credentialVersion:number},
    excluded:string[]=[]):Promise<AuthenticatedAccount>{
    const metadata=await this.#platform.metadata();
    const maximum=exact?1:metadata.accounts.filter(account=>account.enabled&&!excluded.includes(account.accountId)).length;
    for(let attempt=0;attempt<maximum;attempt+=1){
      const lease=await this.#platform.lease(purpose,jobId,exact
        ?{accountId:exact.accountId,expectedCredentialVersion:exact.credentialVersion}
        :{excludedAccountIds:excluded});
      const provider=this.#providerFactory(),result=await provider.authenticate(lease.login,lease.password);
      await this.#platform.observe(lease.accountId,{credentialVersion:lease.credentialVersion,result,
        checkedAt:new Date().toISOString(),source:'WORKER'});
      if(result==='VALID')return {lease,provider};
      if(result==='NETWORK_ERROR')throw new DgtProviderError('provider_unavailable','provider authentication is temporarily unavailable');
      if(result==='PROVIDER_DRIFT')
        throw new DgtProviderError('provider_drift',`provider authentication unavailable: ${result}`);
      excluded.push(lease.accountId);
    }
    throw new DgtProviderError('authentication','No enabled DGT account authenticated');
  }

  async #observeAuthentication(active:AuthenticatedAccount){
    const result=await active.provider.authenticate(active.lease.login,active.lease.password);
    await this.#platform.observe(active.lease.accountId,{credentialVersion:active.lease.credentialVersion,result,
      checkedAt:new Date().toISOString(),source:'WORKER'});
    return result;
  }

  async #replaceAccount(work:AcquisitionWork,active:AuthenticatedAccount,
    result:Awaited<ReturnType<DgtProviderSession['authenticate']>>,excluded:string[]){
    if(result==='NETWORK_ERROR')throw new DgtProviderError('provider_unavailable','provider authentication is temporarily unavailable');
    if(result==='PROVIDER_DRIFT')
      throw new DgtProviderError('provider_drift',`provider authentication unavailable: ${result}`);
    if(!excluded.includes(active.lease.accountId))excluded.push(active.lease.accountId);
    const replacement=await this.#authenticated('DOWNLOAD',work.job.jobId,undefined,excluded);
    await this.#bindAccount(work,replacement.lease);
    return replacement;
  }

  async #bindAccount(work:AcquisitionWork,lease:AccountLease):Promise<void>{
    const bindingEvidenceId=randomUUID(),boundAt=new Date().toISOString();
    const unsigned={bindingEvidenceId,jobId:work.job.jobId,claimId:work.claim.claimId,
      accountId:lease.accountId,credentialVersion:lease.credentialVersion,boundAt};
    await this.#api.credentialBinding(RockdevDgtCredentialBindingEvidenceSchema.parse({
      ...unsigned,bindingSha256:evidenceSha256(unsigned),
    }));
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
  if(error instanceof DgtServiceError||error instanceof DgtTerminalError)return error.code;
  if(error instanceof SafeNetworkError)return `provider_${error.code}`;
  if(error instanceof z.ZodError)return 'invalid_response';
  if (error instanceof DgtStorageError || error instanceof DgtProviderError) return error.code;
  return "internal_failure";
}

export function isTransientDgtError(error:unknown):boolean {
  return error instanceof DgtServiceError&&error.retryable ||
    error instanceof SafeNetworkError&&['timeout','transport_failed'].includes(error.code) ||
    (error instanceof DgtProviderError||error instanceof DgtStorageError)&&error.code==='provider_unavailable';
}

function receiptObject(
  item: AcquisitionWork["inventory"][number],
  policy: AcquisitionWork["policies"][number],
  validation: AcquisitionWork["itemValidations"][number],
  objectKey: string,
  accountId:string,
  credentialVersion:number|undefined,
): RockdevDgtAcquisitionReceiptV3["objects"][number] {
  if(credentialVersion===undefined)throw new DgtProviderError('authentication','Legacy credential provenance is unavailable');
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
    accountId,credentialVersion,
  };
}

export function canonicalReceiptBytes(receipt: RockdevDgtAcquisitionReceipt): Buffer {
  return Buffer.from(canonicalJson(RockdevDgtAcquisitionReceiptSchema.parse(receipt)));
}
