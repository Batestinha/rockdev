import { randomUUID } from "node:crypto";
import {
  ROCKDEV_PROVIDER_INTERNAL_PATH,ProviderAccountListSchema,ProviderCredentialGrantRequestSchema,
  ProviderCredentialGrantSchema,ProviderCredentialLeaseSchema,ProviderCredentialLeaseRequestSchema,
  RawFileReadySchema,RawFileStatusSchema, type RawFileReady,
  LEGACY_DGT_ACCOUNT_ID,type ProviderValidationSchema,
  RockdevDgtAcquisitionJobSchema,
  RockdevDgtAcquisitionReceiptSchema,
  RockdevDgtAgentSnapshotSubmissionSchema,
  RockdevDgtAgentWorkSchema,
  RockdevDgtCredentialBindingEvidenceSchema,
  RockdevDgtClaimHeartbeatRequestSchema,
  RockdevDgtClaimHeartbeatResponseSchema,
  RockdevDgtCredentialLeaseResponseSchema,
  RockdevDgtCredentialValidationResponseSchema,
  RockdevDgtItemValidationEvidenceSchema,
  RockdevDgtPublicationIntentSchema,
  RockdevDgtRetentionEventSchema,
  RockdevDgtRetentionWorkSchema,
  RockdevDgtPreviewSchema,
  type RockdevDgtAcquisitionReceipt,
  type RockdevDgtAgentJobEvent,
  type RockdevDgtAgentSnapshotSubmission,
  type RockdevDgtAgentWork,
  type RockdevDgtCredentialLeaseResponse,
  type RockdevDgtCredentialBindingEvidence,
  type RockdevDgtClaimHeartbeatRequest,
  type RockdevDgtClaimHeartbeatResponse,
  type RockdevDgtItemValidationEvidence,
  type RockdevDgtPublicationIntent,
  type RockdevDgtRetentionEvent,
  type RockdevDgtRetentionWork,
  type RockdevDgtPreview,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { DgtAgentConfig } from "./config.js";
import { readPrivateSecret } from "./config.js";
import { DgtServiceError, serviceFetch } from './service-error.js';

const MAXIMUM_JSON_BYTES = 16 * 1_048_576;
const OAuthResponseSchema = z.object({
  access_token: z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u)
    .min(32).max(8_192),
  token_type: z.string().transform((value) => value.toLowerCase()).pipe(z.literal("bearer")),
  expires_in: z.number().int().min(30).max(86_400),
}).passthrough();

const RecordedSchema = z.object({ recorded: z.literal(true) }).passthrough();
const SnapshotRecordedSchema = z.object({ snapshotId: z.string().uuid(), replayed: z.boolean() }).strict();

async function boundedJson(response: Response, maximum = MAXIMUM_JSON_BYTES,
  service:DgtServiceError['service']='rockdev'): Promise<unknown> {
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
  if (contentType !== "application/json") throw new DgtServiceError(service,'invalid_response');
  const declared = response.headers.get("content-length");
  if (declared && (!/^[0-9]+$/u.test(declared) || Number(declared) > maximum)) {
    throw new DgtServiceError(service,'invalid_response');
  }
  if(!response.body)throw new DgtServiceError(service,'invalid_response');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{
    for(;;){
      let part:Awaited<ReturnType<typeof reader.read>>;
      try{part=await reader.read();}
      catch{throw new DgtServiceError(service,'transport');}
      if(part.done)break;
      size+=part.value.byteLength;
      if(size>maximum)throw new DgtServiceError(service,'invalid_response');
      chunks.push(part.value);
    }
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  const bytes=Buffer.concat(chunks);
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new DgtServiceError(service,'invalid_response'); }
}

async function checkedFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maximum = MAXIMUM_JSON_BYTES,
  service: DgtServiceError['service'] = 'platform',
): Promise<Response> {
  const response = await serviceFetch(service,url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: "application/json", ...init.headers },
  });
  if (!response.ok) {
    // Consume only a small bounded body and never echo it: Platform errors can be sensitive.
    await boundedJson(response, 64 * 1_024).catch(() => undefined);
    throw new DgtServiceError(service,response.status);
  }
  return response;
}

export class PlatformCredentialClient {
  #token?: { value: string; refreshAt: number };

  constructor(private readonly config: DgtAgentConfig) {}

  async lease(
    purpose: "VALIDATE" | "PREVIEW" | "DOWNLOAD",
    acquisitionJobId?: string,
    selection:{accountId?:string;expectedCredentialVersion?:number;excludedAccountIds?:string[]}={},
  ): Promise<RockdevDgtCredentialLeaseResponse & {accountId:string}> {
    const token = await this.#serviceToken();
    const requestId = randomUUID();
    const grantRequest = ProviderCredentialGrantRequestSchema.parse({
      schemaVersion: 2,provider:'dgt-cdd',...selection,
      ...(purpose==='VALIDATE'&&!selection.accountId?{accountId:LEGACY_DGT_ACCOUNT_ID}:{}),
      requestId,
      purpose,
      ...(acquisitionJobId ? { acquisitionJobId } : {}),
      requestedTtlSeconds: 300,
    });
    const grantResponse = await checkedFetch(
      `${this.config.platformOrigin}${ROCKDEV_PROVIDER_INTERNAL_PATH}/dgt-cdd/grants`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(grantRequest),
      },
      this.config.requestTimeoutMilliseconds,
      64 * 1_024,
    );
    const grant = ProviderCredentialGrantSchema.parse(await boundedJson(grantResponse, 64 * 1_024,'platform'));
    if (grant.requestId !== requestId || selection.accountId&&grant.accountId!==selection.accountId ||
      selection.expectedCredentialVersion!==undefined&&grant.credentialVersion!==selection.expectedCredentialVersion || Date.parse(grant.expiresAt) <= Date.now()) {
      throw new Error("Platform returned an unbound or expired DGT credential grant");
    }
    const leaseRequestId = randomUUID();
    const leaseRequest = ProviderCredentialLeaseRequestSchema.parse({
      schemaVersion: 2,accountId:grant.accountId,credentialVersion:grant.credentialVersion,
      requestId: leaseRequestId,
      grantId: grant.grantId,
      workerSubject: "rockdev.dgt.worker",
      ...(acquisitionJobId ? { acquisitionJobId } : {}),
    });
    const leaseResponse = await checkedFetch(
      `${this.config.platformOrigin}${ROCKDEV_PROVIDER_INTERNAL_PATH}/dgt-cdd/leases`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(leaseRequest),
      },
      this.config.requestTimeoutMilliseconds,
      64 * 1_024,
    );
    const lease = ProviderCredentialLeaseSchema.parse(await boundedJson(leaseResponse, 64 * 1_024,'platform'));
    if (lease.credential.provider!=='dgt-cdd'||lease.accountId!==grant.accountId||lease.requestId !== leaseRequestId || lease.credentialVersion !== grant.credentialVersion ||
        Date.parse(lease.expiresAt) <= Date.now()) {
      throw new Error("Platform returned an unbound or expired DGT credential lease");
    }
    return {schemaVersion:1,requestId:lease.requestId,leaseId:lease.leaseId,credentialVersion:lease.credentialVersion,
      accountId:lease.accountId,login:lease.credential.login,password:lease.credential.password,expiresAt:lease.expiresAt};
  }

  async metadata(){
    const response=await checkedFetch(`${this.config.platformOrigin}${ROCKDEV_PROVIDER_INTERNAL_PATH}/dgt-cdd/metadata`,{
      method:'POST',headers:{authorization:`Bearer ${await this.#serviceToken()}`,'content-type':'application/json'},body:'{}',
    },this.config.requestTimeoutMilliseconds);
    return ProviderAccountListSchema.parse(await boundedJson(response,65536,'platform'));
  }
  async observe(accountId:string,validation:z.infer<typeof ProviderValidationSchema>){
    const response=await checkedFetch(`${this.config.platformOrigin}${ROCKDEV_PROVIDER_INTERNAL_PATH}/dgt-cdd/validations`,{
      method:'POST',headers:{authorization:`Bearer ${await this.#serviceToken()}`,'content-type':'application/json'},
      body:JSON.stringify({accountId,validation}),
    },this.config.requestTimeoutMilliseconds);
    await response.body?.cancel();
  }

  async #serviceToken(): Promise<string> {
    if (this.#token && Date.now() < this.#token.refreshAt) return this.#token.value;
    const secret = await readPrivateSecret(this.config.platformClientSecretFile);
    const form = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.config.platformClientId,
      client_secret: secret,
      audience: "topomare-api",
    });
    const endpoint = `${this.config.platformIssuer}/protocol/openid-connect/token`;
    const response = await checkedFetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
    }, this.config.requestTimeoutMilliseconds, 64 * 1_024, 'identity');
    const oauth = OAuthResponseSchema.parse(await boundedJson(response, 64 * 1_024,'identity'));
    this.#token = {
      value: oauth.access_token,
      refreshAt: Date.now() + Math.min(300_000, oauth.expires_in * 1_000) - 30_000,
    };
    return oauth.access_token;
  }
}

export class RockdevAgentApiClient {
  private rawOperation:{id:string;sha:string}|undefined;
  setRawOperation(id:string,sha:string){this.rawOperation={id,sha};}
  clearRawOperation(){this.rawOperation=undefined;}
  private activeClaim:{jobId:string;claimId:string}|undefined;
  setAcquisitionClaim(jobId:string,claimId:string){this.activeClaim={jobId,claimId};}
  clearAcquisitionClaim(){this.activeClaim=undefined;}
  async checkpoint(input:{jobId:string;claimId:string;outcome:'YIELDED'|'COMPLETED'|'FAILED'|'RETIRED';reason:string;itemOrdinal?:number}){
    return this.#json('/internal/v1/rockdev/dgt-claim-checkpoints',{...input,workerInstanceId:this.config.workerInstanceId});
  }

  constructor(private readonly config: DgtAgentConfig) {}

  async nextValidation(): Promise<RockdevDgtAgentWork | undefined> {
    return this.#getWork("/internal/v1/rockdev/dgt-work/next-validation");
  }

  async nextPreview(): Promise<RockdevDgtAgentWork | undefined> {
    return this.#getWork("/internal/v1/rockdev/dgt-work/next-preview");
  }

  async nextAcquisition(): Promise<RockdevDgtAgentWork | undefined> {
    return this.#getWork(`/internal/v1/rockdev/dgt-work/next-acquisition?workerInstanceId=${
      encodeURIComponent(this.config.workerInstanceId)}&pipeline=incremental-files-v1`);
  }

  async fileReady(value:RawFileReady){
    RawFileReadySchema.parse(value);
    return this.rawAssets('reacquired',value);
  }
  async acquisitionStatus(jobId:string,claimId:string){
    const query=new URLSearchParams({status:'1',workerInstanceId:this.config.workerInstanceId,jobId,claimId});
    const response=await this.#request('/internal/v1/rockdev/dgt-work/next-acquisition?'+query,{method:'GET'});
    if(!response.ok)throw new DgtServiceError('rockdev',response.status);
    return RawFileStatusSchema.parse(await boundedJson(response,4096));
  }
  async rawAssets(action:"claim"|"evictions"|"removed"|"reacquired"|"failed",body:unknown={}):Promise<unknown> {
    const response=await this.#request(`/internal/v1/rockdev/dgt-raw-assets/${action}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    if(response.status===204)return undefined;
    if(!response.ok)throw new DgtServiceError('rockdev',response.status);
    return boundedJson(response,256*1024);
  }
  async nextRetention(): Promise<RockdevDgtRetentionWork | undefined> {
    const response = await this.#request("/internal/v1/rockdev/dgt-work/next-retention", {
      method: "GET",
    });
    if (response.status === 204) return undefined;
    if (!response.ok) throw new DgtServiceError('rockdev',response.status);
    return RockdevDgtRetentionWorkSchema.parse(await boundedJson(response, 64 * 1_024));
  }

  async submitSnapshot(input: RockdevDgtAgentSnapshotSubmission): Promise<void> {
    RockdevDgtAgentSnapshotSubmissionSchema.parse(input);
    SnapshotRecordedSchema.parse(await this.#json("/internal/v1/rockdev/dgt-catalog-snapshots", input));
  }

  async completeValidation(input: unknown): Promise<void> {
    const parsed = RockdevDgtCredentialValidationResponseSchema.parse(input);
    RockdevDgtCredentialValidationResponseSchema.parse(
      await this.#json("/internal/v1/rockdev/dgt-credential-validations", parsed),
    );
  }

  async completePreview(input: RockdevDgtPreview): Promise<void> {
    const parsed = RockdevDgtPreviewSchema.parse(input);
    RockdevDgtPreviewSchema.parse(await this.#json(
      `/internal/v1/rockdev/dgt-previews/${encodeURIComponent(parsed.previewId)}/completion`,
      parsed,
    ));
  }

  async event(input: RockdevDgtAgentJobEvent): Promise<void> {
    RecordedSchema.parse(await this.#json("/internal/v1/rockdev/dgt-job-events", input));
  }

  async heartbeat(input: RockdevDgtClaimHeartbeatRequest): Promise<RockdevDgtClaimHeartbeatResponse> {
    const parsed = RockdevDgtClaimHeartbeatRequestSchema.parse(input);
    return RockdevDgtClaimHeartbeatResponseSchema.parse(
      await this.#json("/internal/v1/rockdev/dgt-claim-heartbeats", parsed),
    );
  }

  async validationEvidence(input: RockdevDgtItemValidationEvidence): Promise<void> {
    RockdevDgtItemValidationEvidenceSchema.parse(input);
    RecordedSchema.parse(await this.#json("/internal/v1/rockdev/dgt-item-validations", input));
  }

  async credentialBinding(input: RockdevDgtCredentialBindingEvidence): Promise<void> {
    RockdevDgtCredentialBindingEvidenceSchema.parse(input);
    RecordedSchema.parse(await this.#json("/internal/v1/rockdev/dgt-credential-bindings", input));
  }

  async publicationIntent(input: RockdevDgtPublicationIntent): Promise<void> {
    RockdevDgtPublicationIntentSchema.parse(input);
    RecordedSchema.parse(await this.#json("/internal/v1/rockdev/dgt-publication-intents", input));
  }

  async retentionEvent(input: RockdevDgtRetentionEvent): Promise<void> {
    RockdevDgtRetentionEventSchema.parse(input);
    RecordedSchema.parse(await this.#json("/internal/v1/rockdev/dgt-retention-events", input));
  }

  async receipt(input: RockdevDgtAcquisitionReceipt): Promise<void> {
    RockdevDgtAcquisitionReceiptSchema.parse(
      await this.#json("/internal/v1/rockdev/dgt-receipts", input),
    );
  }

  async #getWork(path: string): Promise<RockdevDgtAgentWork | undefined> {
    const response = await this.#request(path, { method: "GET" });
    if (response.status === 204) return undefined;
    if (!response.ok) throw new DgtServiceError('rockdev',response.status);
    return RockdevDgtAgentWorkSchema.parse(await boundedJson(response));
  }

  async #json(path: string, value: unknown): Promise<unknown> {
    const response = await this.#request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
    if (!response.ok) {
      await boundedJson(response, 64 * 1_024).catch(() => undefined);
      throw new DgtServiceError('rockdev',response.status);
    }
    return boundedJson(response);
  }

  async #request(path: string, init: RequestInit): Promise<Response> {
    if (!path.startsWith("/internal/v1/rockdev/dgt-")) throw new Error("agent API path is not allowlisted");
    const token = await readPrivateSecret(this.config.machineDelegationFile);
    if (!/^[A-Za-z0-9_-]{43,128}$/u.test(token)) throw new Error("machine delegation is invalid");
    return serviceFetch('rockdev',`${this.config.apiOrigin}${path}`, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(this.config.requestTimeoutMilliseconds),
      headers: {
        accept: "application/json",
        "x-topomare-machine-delegation": `Bearer ${token}`,
        ...(this.rawOperation?{'x-rockdev-raw-operation':this.rawOperation.id,'x-rockdev-raw-sha256':this.rawOperation.sha}:{}),
        ...(this.activeClaim?{'x-rockdev-acquisition-claim':this.activeClaim.claimId,
          'x-rockdev-worker-instance':this.config.workerInstanceId}:{}),
        ...init.headers,
      },
    });
  }
}

export function parseJob(value: unknown) {
  return RockdevDgtAcquisitionJobSchema.parse(value);
}
