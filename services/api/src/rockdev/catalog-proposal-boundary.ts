import { createHash } from "node:crypto";
import {
  canonicalJson,
  CatalogProposalEnvelopeV1Schema,
  CatalogProposalStateSchema,
  RockdbServiceOriginSchema,
  Sha256Schema,
  UuidSchema,
  type CatalogProposalEnvelopeV1,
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
  submitSealedSnapshot(
    client: PoolClient,
    snapshotId: string,
    expectedPayloadSha256: string,
    credential: RockdbRequestCredential,
  ): Promise<StoredProposal>;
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

async function boundedJsonResponse(response: Response): Promise<unknown> {
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
  if (mediaType !== "application/json") {
    throw new RockdevCatalogProposalUnavailableError("RockDB response is not JSON");
  }
  const contentLength = response.headers.get("content-length");
  if (
    contentLength !== null &&
    (!/^[1-9][0-9]*$/u.test(contentLength) || Number(contentLength) > 65_536)
  ) {
    throw new RockdevCatalogProposalUnavailableError("RockDB response exceeds its bound");
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > 65_536) {
    throw new RockdevCatalogProposalUnavailableError("RockDB response is empty or oversized");
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new RockdevCatalogProposalUnavailableError("RockDB response is invalid");
  }
}

export class HttpRockdbCatalogProposalBoundary implements RockdevCatalogProposalSubmitter {
  readonly #origin: string;

  constructor(
    origin: string,
    private readonly timeoutMs = 10_000,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) {
      throw new Error("RockDB proposal timeout must be from 250 to 30000 milliseconds");
    }
  }

  async submitSealedSnapshot(
    client: PoolClient,
    snapshotIdInput: string,
    expectedPayloadSha256Input: string,
    credential: RockdbRequestCredential,
  ): Promise<StoredProposal> {
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    const expectedPayloadSha256 = Sha256Schema.parse(expectedPayloadSha256Input);
    const result = await client.query({
      text: `
        SELECT snapshot.canonical_payload,
               snapshot.payload_sha256,
               snapshot.created_by,
               snapshot.site_aggregate_revision::text AS snapshot_revision,
               site.aggregate_revision::text AS current_revision
        FROM rockdev.promotion_snapshots AS snapshot
        JOIN rockdev.development_sites AS site ON site.id = snapshot.site_id
        WHERE snapshot.id = $1
        FOR UPDATE OF snapshot, site
      `,
      values: [snapshotId],
    });
    const raw = result.rows[0];
    if (!raw) throw new Error("sealed Rockdev promotion snapshot was not found");
    const row = SnapshotEnvelopeRowSchema.parse(raw);
    if (row.current_revision !== row.snapshot_revision) {
      throw new RockdevCatalogProposalConflictError("sealed Rockdev snapshot is stale");
    }
    if (digest(row.canonical_payload) !== row.payload_sha256) {
      throw new Error("sealed Rockdev snapshot digest is invalid");
    }
    const payload = z.object({ envelope: CatalogProposalEnvelopeV1Schema }).passthrough()
      .parse(row.canonical_payload);
    const envelope: CatalogProposalEnvelopeV1 = payload.envelope;
    if (
      envelope.sourceSystem !== "ROCKDEV" ||
      envelope.submittedByUserId !== row.created_by ||
      digest(envelope) !== expectedPayloadSha256
    ) {
      throw new Error("sealed Rockdev proposal envelope binding is invalid");
    }

    return this.#submitEnvelope(envelope, expectedPayloadSha256, credential);
  }

  async submitSealedPlaceSnapshot(
    client: PoolClient,
    snapshotIdInput: string,
    expectedPayloadSha256Input: string,
    credential: RockdbRequestCredential,
  ): Promise<StoredProposal> {
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    const expectedPayloadSha256 = Sha256Schema.parse(expectedPayloadSha256Input);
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
        FOR UPDATE OF snapshot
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
    const payload = z.object({ envelope: CatalogProposalEnvelopeV1Schema }).passthrough()
      .parse(row.canonical_payload);
    const envelope: CatalogProposalEnvelopeV1 = payload.envelope;
    if (envelope.sourceSystem !== "ROCKDEV" ||
        envelope.submittedByUserId !== row.created_by ||
        digest(envelope) !== expectedPayloadSha256) {
      throw new Error("sealed Rockdev place proposal envelope binding is invalid");
    }
    return this.#submitEnvelope(envelope, expectedPayloadSha256, credential);
  }

  async #submitEnvelope(
    envelope: CatalogProposalEnvelopeV1,
    expectedPayloadSha256: string,
    credential: RockdbRequestCredential,
  ): Promise<StoredProposal> {
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.#origin}/v1/catalog/proposals`, {
        method: "POST",
        redirect: "error",
        headers: requestHeaders(credential),
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (error instanceof RockdevCatalogProposalConflictError) throw error;
      throw new RockdevCatalogProposalUnavailableError("RockDB proposal submission failed");
    }
    if (response.status === 409) {
      throw new RockdevCatalogProposalConflictError(
        "RockDB rejected a reused proposal idempotency key",
      );
    }
    if (!response.ok) {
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
