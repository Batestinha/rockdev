import { createHash } from "node:crypto";
import {
  canonicalJson,
  CatalogPublicationReceiptV1Schema,type CatalogPublicationReceiptV1,
  CatalogProposalStateSchema,
  CatalogProposalEnvelopeV4Schema,CatalogProposalEnvelopeV5Schema,CatalogProposalEnvelopeV6Schema,
  requireCatalogCapabilitiesV4,requireCatalogCapabilitiesV5,requireCatalogCapabilitiesV6,
  RockdbApiBaseUrlSchema,
  RockdevCurrentPlacePromotionSnapshotSchema,
  Sha256Schema,
  UuidSchema,
  type CatalogProposalEnvelopeV4,type CatalogProposalEnvelopeV5,type CatalogProposalEnvelopeV6,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { z } from "zod";

export interface StoredProposal {
  id: string;
  state: string;
  payloadSha256: string;
  created: boolean;
}

export interface RockdbRequestCredential {
  authorization?: string;
  cookie?: string;
  host?: string;
  origin?: string;
  csrf?: string;
}

export interface RockdevCatalogProposalSubmitter {
  loadPublicationReceipt(proposalId:string,credential:RockdbRequestCredential,version?:5|6):Promise<CatalogPublicationReceiptV1>;
  submitSealedPlaceSnapshot(
    client: PoolClient,
    snapshotId: string,
    expectedPayloadSha256: string,
    credential: RockdbRequestCredential,
  ): Promise<StoredProposal>;
}

export class RockdevCatalogProposalConflictError extends Error {}
export class RockdevCatalogProposalUnavailableError extends Error {}

const StoredProposalSchema = z
  .object({
    id: UuidSchema,
    state: CatalogProposalStateSchema,
    payloadSha256: Sha256Schema,
    created: z.boolean(),
  })
  .strict();

const SnapshotEnvelopeRowSchema = z
  .object({
    canonical_payload: z.unknown(),
    payload_sha256: Sha256Schema,
    created_by: UuidSchema,
    current_revision: z.string().regex(/^[1-9][0-9]*$/u),
    snapshot_revision: z.string().regex(/^[1-9][0-9]*$/u),
  })
  .strict();

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function requestHeaders(credential: RockdbRequestCredential): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "cache-control": "no-store",
    "content-type": "application/json",
  };
  if (credential.authorization) {
    if (!/^Bearer [!-~]{1,16377}$/u.test(credential.authorization)) {
      throw new Error("RockDB bearer credential is invalid");
    }
    headers.authorization = credential.authorization;
    return headers;
  }
  if (!credential.cookie || !credential.host) {
    throw new Error("RockDB submission requires the original user credential");
  }
  if (credential.cookie.length > 16_384 || credential.host.length > 255) {
    throw new Error("RockDB browser credential exceeds its bound");
  }
  headers.cookie = credential.cookie;
  headers.host = credential.host;
  if (credential.origin) headers.origin = credential.origin;
  if (credential.csrf) headers["x-topomare-csrf"] = credential.csrf;
  return headers;
}

async function boundedJsonResponse(response: Response,maximumBytes=65536): Promise<unknown> {
  const reader = response.body?.getReader();
  try {
    if (response.headers.get("content-type")?.split(";",1)[0]?.trim() !== "application/json") {
      throw new RockdevCatalogProposalUnavailableError("RockDB response is not JSON");
    }
    const contentLength = response.headers.get("content-length");
    if (contentLength !== null && (!/^[1-9][0-9]*$/u.test(contentLength) || Number(contentLength) > maximumBytes)) {
      throw new RockdevCatalogProposalUnavailableError("RockDB response exceeds its bound");
    }
    if (!reader) throw new RockdevCatalogProposalUnavailableError("RockDB response is empty");
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maximumBytes) throw new RockdevCatalogProposalUnavailableError("RockDB response exceeds its bound");
      chunks.push(chunk.value);
    }
    if (length === 0) throw new RockdevCatalogProposalUnavailableError("RockDB response is empty");
    try {
      return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks,length)));
    } catch {
      throw new RockdevCatalogProposalUnavailableError("RockDB response is invalid");
    }
  } finally {
    if (reader) { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
}

export class HttpRockdbCatalogProposalBoundary implements RockdevCatalogProposalSubmitter {
  readonly #origin: string;

  constructor(
    origin: string,
    private readonly timeoutMs = 10_000,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#origin = RockdbApiBaseUrlSchema.parse(origin);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) {
      throw new Error("RockDB proposal timeout must be from 250 to 30000 milliseconds");
    }
  }

  async loadPublicationReceipt(proposalIdInput:string,credential:RockdbRequestCredential,version:5|6=5):Promise<CatalogPublicationReceiptV1> {
    const proposalId=UuidSchema.parse(proposalIdInput);
    try {
      const response=await this.fetchImplementation(`${this.#origin}/v${version}/catalog/proposals/${proposalId}/publication`,{
        method:'GET',redirect:'error',headers:requestHeaders(credential),signal:AbortSignal.timeout(this.timeoutMs),
      });
      if(response.status===409){
        await response.body?.cancel().catch(()=>undefined);
        throw new RockdevCatalogProposalConflictError('RockDB has not supplied a verified accepted publication receipt. Finish RockDB review, then refresh accepted identities.');
      }
      if(!response.ok){
        await response.body?.cancel().catch(()=>undefined);
        throw new RockdevCatalogProposalUnavailableError(`RockDB publication receipt returned ${response.status}`);
      }
      const receipt=CatalogPublicationReceiptV1Schema.parse(await boundedJsonResponse(response,524288));
      if(receipt.result.proposalId!==proposalId||digest(receipt.result)!==receipt.resultSha256)
        throw new RockdevCatalogProposalConflictError('RockDB publication receipt failed its proposal and digest checks');
      return receipt;
    }catch(error){
      if(error instanceof RockdevCatalogProposalConflictError||error instanceof RockdevCatalogProposalUnavailableError)throw error;
      throw new RockdevCatalogProposalUnavailableError('RockDB publication receipt is unavailable or invalid');
    }
  }

  async submitSealedPlaceSnapshot(
    client: PoolClient,
    snapshotIdInput: string,
    expectedPayloadSha256Input: string,
    credential: RockdbRequestCredential,
  ): Promise<StoredProposal> {
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    const expectedPayloadSha256 = Sha256Schema.parse(expectedPayloadSha256Input);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",[`rockdev-place-submission:${snapshotId}`]);
    const result = await client.query({
      text: `
        SELECT snapshot.canonical_payload,
               snapshot.snapshot_sha256 AS payload_sha256,
               snapshot.actor_user_id AS created_by,
               snapshot.selected_aggregate_revision::text AS snapshot_revision,
               coalesce(container.aggregate_revision, boulder.aggregate_revision)::text AS current_revision
        FROM rockdev.place_promotion_snapshots_v2 snapshot
        LEFT JOIN rockdev.development_place_containers container
          ON container.id = snapshot.selected_container_place_id
        LEFT JOIN rockdev.boulders boulder
          ON boulder.id = snapshot.selected_boulder_id
        WHERE snapshot.id = $1
      `,
      values: [snapshotId],
    });
    const raw = result.rows[0];
    if (!raw) throw new Error("sealed Rockdev place promotion snapshot was not found");
    const row = SnapshotEnvelopeRowSchema.parse(raw);
    if (row.current_revision !== row.snapshot_revision) {
      throw new RockdevCatalogProposalConflictError("sealed Rockdev place snapshot is stale");
    }
    if (digest(row.canonical_payload) !== row.payload_sha256) {
      throw new Error("sealed Rockdev place snapshot digest is invalid");
    }
    const payload = RockdevCurrentPlacePromotionSnapshotSchema.parse({
      ...(row.canonical_payload as object),snapshotSha256:row.payload_sha256,
    });
    if (!payload.media) {
      throw new RockdevCatalogProposalConflictError("a new RockDB submission requires a current media-bound snapshot");
    }
    if(![4,5,6].includes(payload.envelope.schemaVersion)){
      throw new RockdevCatalogProposalConflictError("Historical RockDB proposals are read-only; seal a current snapshot before submitting");
    }
    const envelope=payload.schemaVersion===6?CatalogProposalEnvelopeV6Schema.parse(payload.envelope):
      payload.schemaVersion===5?CatalogProposalEnvelopeV5Schema.parse(payload.envelope):CatalogProposalEnvelopeV4Schema.parse(payload.envelope);
    if (envelope.sourceSystem !== "ROCKDEV" ||
        envelope.submittedByUserId !== row.created_by ||
        digest(envelope) !== expectedPayloadSha256) {
      throw new Error("sealed Rockdev place proposal envelope binding is invalid");
    }
    return this.#submitEnvelope(envelope, expectedPayloadSha256, credential);
  }

  async #submitEnvelope(
    envelope:CatalogProposalEnvelopeV4|CatalogProposalEnvelopeV5|CatalogProposalEnvelopeV6,
    expectedPayloadSha256: string,
    credential: RockdbRequestCredential,
  ): Promise<StoredProposal> {
    const headers = requestHeaders(credential);
    const envelopeBytes=JSON.stringify(envelope);
    if(Buffer.byteLength(envelopeBytes)>2_000_000)throw new RockdevCatalogProposalConflictError('Choose a smaller hierarchy or approach geometry; this proposal exceeds the RockDB HTTP limit.');
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    try {
      const advertised = await this.fetchImplementation(`${this.#origin}/v${envelope.schemaVersion}/catalog/capabilities`, {
        method: "GET", redirect: "error", headers, signal,
      });
      if (!advertised.ok) {
        await advertised.body?.cancel().catch(() => undefined);
        throw new RockdevCatalogProposalUnavailableError(`RockDB capability check returned ${advertised.status}`);
      }
      try { const capabilities=await boundedJsonResponse(advertised);
        if(envelope.schemaVersion===6)requireCatalogCapabilitiesV6(envelope,capabilities);
        else if(envelope.schemaVersion===5)requireCatalogCapabilitiesV5(envelope,capabilities);
        else requireCatalogCapabilitiesV4(envelope,capabilities);}
      catch (error) {
        throw new RockdevCatalogProposalUnavailableError(error instanceof z.ZodError
          ? `RockDB does not advertise the exact publication v${envelope.schemaVersion} and characteristic-registry contract`
          : error instanceof Error ? error.message : "RockDB capability contract is invalid");
      }
      response = await this.fetchImplementation(`${this.#origin}/v${envelope.schemaVersion}/catalog/proposals`, {
        method: "POST",
        redirect: "error",
        headers,
        body: envelopeBytes,
        signal,
      });
    } catch (error) {
      if (error instanceof RockdevCatalogProposalConflictError || error instanceof RockdevCatalogProposalUnavailableError) throw error;
      throw new RockdevCatalogProposalUnavailableError("RockDB proposal submission failed");
    }
    if (response.status === 409) {
      await response.body?.cancel().catch(() => undefined);
      throw new RockdevCatalogProposalConflictError(
        "RockDB rejected a reused proposal idempotency key",
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new RockdevCatalogProposalUnavailableError(
        `RockDB proposal submission returned ${response.status}`,
      );
    }
    let proposal: StoredProposal;
    try {
      proposal = StoredProposalSchema.parse(await boundedJsonResponse(response));
    } catch (error) {
      if (error instanceof RockdevCatalogProposalUnavailableError) throw error;
      throw new RockdevCatalogProposalUnavailableError("RockDB response is invalid");
    }
    if (proposal.payloadSha256 !== expectedPayloadSha256) {
      throw new RockdevCatalogProposalConflictError(
        "RockDB proposal response is not bound to the sealed envelope",
      );
    }
    return proposal;
  }
}
