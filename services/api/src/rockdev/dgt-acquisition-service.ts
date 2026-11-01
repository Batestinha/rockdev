import {NationalRawAssetsService} from './national-raw-assets-service.js';
import {pinPointDownloadPlan} from './incremental-source-service.js';
import {acquisitionWorkPlan} from './dgt-work-plan.js';
import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  LEGACY_DGT_ACCOUNT_ID,
  RockdevDgtAcquisitionHistoryResponseSchema,
  RockdevDgtAcquisitionJobSchema,
  RockdevDgtAcquisitionReceiptSchema,
  RockdevDgtAgentJobEventSchema,
  RockdevDgtAgentSnapshotSubmissionSchema,
  RockdevDgtAgentAcquisitionWorkSchema,
  RockdevDgtAgentCredentialValidationWorkSchema,
  RockdevDgtAgentPreviewWorkSchema,
  RockdevDgtCredentialValidationAcceptedSchema,
  RockdevDgtCredentialValidationRequestSchema,
  RockdevDgtCredentialValidationResponseSchema,
  RockdevDgtCredentialValidationStatusSchema,
  RockdevDgtCollectionKeySchema,
  RockdevDgtClaimHeartbeatRequestSchema,
  RockdevDgtClaimHeartbeatResponseSchema,
  RockdevDgtConfigurationResponseSchema,
  RockdevDgtCollectionPolicyCreateRequestSchema,
  RockdevDgtCollectionPolicySchema,
  RockdevDgtCollectionPolicyMutationResponseSchema,
  RockdevDgtMainlandBoundaryCreateRequestSchema,
  RockdevDgtMainlandBoundaryMutationResponseSchema,
  RockdevDgtCredentialBindingEvidenceSchema,
  RockdevDgtItemValidationEvidenceSchema,
  RockdevDgtJobMutationRequestSchema,
  RockdevDgtPublicationIntentSchema,
  RockdevDgtRetentionEventSchema,
  RockdevDgtRetentionWorkSchema,
  RockdevDgtPreviewAcceptedSchema,
  RockdevDgtPreviewConfirmationRequestSchema,
  RockdevDgtPreviewCreateRequestSchema,
  RockdevDgtPreviewSchema,
  type RockdevDgtAcquisitionJob,
  type RockdevDgtAcquisitionReceipt,
  type RockdevDgtCollectionPolicyCreateRequest,
  type RockdevDgtMainlandBoundaryCreateRequest,
  type RockdevDgtAgentJobEvent,
  type RockdevDgtAgentSnapshotSubmission,
  type RockdevDgtCredentialBindingEvidence,
  type RockdevDgtClaimHeartbeatRequest,
  type RockdevDgtItemValidationEvidence,
  type RockdevDgtPublicationIntent,
  type RockdevDgtRetentionEvent,
  type RockdevDgtPreview,
  type RockdevDgtPreviewCreateRequest,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { DatabasePool } from "../database.js";

export class RockdevDgtAcquisitionError extends Error {
  constructor(
    readonly code:
      | "idempotency_conflict"
      | "configuration_digest_mismatch"
      | "mainland_boundary_unavailable"
      | "invalid_acquisition_geometry"
      | "preview_not_found"
      | "validation_not_found"
      | "preview_not_ready"
      | "preview_expired"
      | "inventory_mismatch"
      | "policy_drift"
      | "job_not_found"
      | "invalid_job_transition"
      | "receipt_not_found"
      | "agent_submission_mismatch",
    message: string,
  ) {
    super(message);
  }
}

interface PreviewDbRow {
  id: string;
  actor_user_id: string;
  request_sha256: string;
  geometry: string;
  polygon_area_square_metres: number;
  envelope_area_square_metres: number;
  collection_keys: unknown;
  catalog_sha256: string;
  policy_set_sha256: string;
  inventory_sha256: string;
  estimated_bytes: string;
  created_at: Date;
  expires_at: Date;
}

interface JobDbRow {
  id: string;
  preview_id: string;
  inventory_sha256: string;
  queued_at: Date;
  state: RockdevDgtAcquisitionJob["state"];
  item_count: string;
  completed_item_count: string;
  actual_bytes: string;
  started_at: Date | null;
  completed_at: Date | null;
  failure_code: string | null;
}

interface PolicyDbRow {
  id: string;
  collection_key: string;
  provider_collection_id: string;
  provider_catalog_sha256: string;
  allowed_asset_keys: unknown;
  allowed_origins: unknown;
  allowed_path_prefixes: unknown;
  gdal_profile: string;
  license_sha256: string;
  attribution: string;
  agent_image_digest: string;
  policy_sha256: string;
  approved_at: Date;
  approved_by: string | null;
  approval_evidence: unknown | null;
}

// Materialize the small compiled/manual frontier once per DGT queue read.
// A correlated scanning_acquisition_allowed() call repeatedly calculates the
// manual-stage ordinal, even for rows a cheaper anti-join later discards.
import {scanningCurrentAcquisitionJobSql,scanningEligibleAcquisitionIdsCtes} from './scanning-acquisition-frontier.js';

export class RockdevDgtAcquisitionService {
  constructor(private readonly pool: DatabasePool, private readonly agentImageDigest?: string) {}

  async retainedPolicy(id:string,client:Pick<DatabasePool,'query'>=this.pool) {
    const row=(await client.query<PolicyDbRow>('SELECT * FROM rockdev.dgt_collection_policies WHERE id=$1',[id])).rows[0];
    return row?this.policyRecord(row):undefined;
  }

  async configuration() {
    const [policies, boundaries, snapshots] = await Promise.all([
      this.pool.query<PolicyDbRow>(`
        SELECT id, collection_key, provider_collection_id, provider_catalog_sha256,
               allowed_asset_keys, allowed_origins, allowed_path_prefixes, gdal_profile,
               license_sha256, attribution, agent_image_digest, policy_sha256,
               approved_at, approved_by, approval_evidence
        FROM rockdev.dgt_collection_policies ORDER BY approved_at DESC, id LIMIT 64
      `),
      this.pool.query<{
        id: string; source_sha256: string; reviewed_by: string; reviewed_at: Date;
      }>(`
        SELECT id, source_sha256, reviewed_by, reviewed_at
        FROM rockdev.dgt_reviewed_mainland_boundaries
        ORDER BY reviewed_at DESC, id
        LIMIT 16
      `),
      this.pool.query(`
        SELECT DISTINCT ON (collection.provider_collection_id)
               collection.id AS "snapshotId", collection.observed_at AS "observedAt",
               collection.provider_collection_id AS "providerCollectionId",
               collection.normalized_sha256 AS "normalizedCollectionSha256",
               CASE WHEN collection.extent IS NULL THEN NULL ELSE ST_AsGeoJSON(collection.extent)::json END AS extent,
               collection.matched_policy_id AS "matchedPolicyId",
               collection.review_status AS "reviewStatus", collection.title
        FROM rockdev.dgt_collection_snapshots collection
        ORDER BY collection.provider_collection_id, collection.observed_at DESC, collection.id DESC
      `),
    ]);
    return RockdevDgtConfigurationResponseSchema.parse({
      enabled: true,
      refreshIntervalSeconds: 900,
      supportedCollections: ["MDT_50CM", "ORTOS_2025", "LIDAR_LAZ"],
      policies: policies.rows.map((policy) => this.policyRecord(policy)),
      mainlandBoundaries: boundaries.rows.map((boundary) => ({
        boundaryId: boundary.id,
        sourceSha256: boundary.source_sha256,
        reviewedBy: boundary.reviewed_by,
        reviewedAt: boundary.reviewed_at.toISOString(),
      })),
      collections: (snapshots.rows as Array<Record<string, unknown>>).map((snapshot) => ({
        snapshotId: snapshot.snapshotId,
        observedAt: (snapshot.observedAt as Date).toISOString(),
        providerCollectionId: snapshot.providerCollectionId,
        normalizedCollectionSha256: snapshot.normalizedCollectionSha256,
        ...(snapshot.extent ? { extent: snapshot.extent } : {}),
        ...(snapshot.matchedPolicyId ? { matchedPolicyId: snapshot.matchedPolicyId } : {}),
        reviewStatus: snapshot.reviewStatus,
        title: snapshot.title,
      })),
    });
  }

  async addCollectionPolicy(
    actorUserId: string,
    input: RockdevDgtCollectionPolicyCreateRequest,
  ) {
    const request = RockdevDgtCollectionPolicyCreateRequestSchema.parse(input);
    if (this.digest(request.policy) !== request.policySha256) {
      throw new RockdevDgtAcquisitionError(
        "configuration_digest_mismatch",
        "DGT collection policy digest does not bind the canonical policy",
      );
    }
    const requestSha256 = this.digest(request);
    const inserted = await this.pool.query<{ id: string }>(`
      INSERT INTO rockdev.dgt_collection_policies (
        id, mutation_id, collection_key, provider_collection_id,
        provider_catalog_sha256, allowed_asset_keys, allowed_origins,
        allowed_path_prefixes, gdal_profile, license_sha256, attribution,
        agent_image_digest, policy_document, policy_sha256, request_sha256,
        approved_by
      ) VALUES (
        $1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13::jsonb,$14,$15,$16
      ) ON CONFLICT DO NOTHING
      RETURNING id
    `, [
      request.policyId,
      request.mutationId,
      request.policy.collectionKey,
      request.policy.collectionId,
      request.policy.providerCatalogSha256,
      JSON.stringify(request.policy.allowedAssetKeys),
      JSON.stringify(request.policy.allowedOrigins),
      JSON.stringify(request.policy.allowedPathPrefixes),
      request.policy.gdalProfile,
      request.policy.licenseSha256,
      request.policy.attribution,
      request.policy.agentImageDigest,
      JSON.stringify(request.policy),
      request.policySha256,
      requestSha256,
      actorUserId,
    ]);
    const retained = await this.pool.query<PolicyDbRow & { request_sha256: string; mutation_id: string }>(`
      SELECT id, mutation_id, collection_key, provider_collection_id,
             provider_catalog_sha256, allowed_asset_keys, allowed_origins,
             allowed_path_prefixes, gdal_profile, license_sha256, attribution,
             agent_image_digest, policy_sha256, request_sha256, approved_at, approved_by, approval_evidence
      FROM rockdev.dgt_collection_policies
      WHERE id = $1 OR (approved_by = $2 AND mutation_id = $3)
      ORDER BY (id = $1) DESC
      LIMIT 1
    `, [request.policyId, actorUserId, request.mutationId]);
    const row = retained.rows[0];
    if (!row || row.id !== request.policyId || row.approved_by !== actorUserId ||
        row.request_sha256 !== requestSha256) {
      throw new RockdevDgtAcquisitionError(
        "idempotency_conflict",
        "policy identifier or mutation ID already binds different DGT configuration",
      );
    }
    return RockdevDgtCollectionPolicyMutationResponseSchema.parse({
      policy: this.policyRecord(row),
      replayed: inserted.rows.length === 0,
    });
  }

  async addMainlandBoundary(
    actorUserId: string,
    input: RockdevDgtMainlandBoundaryCreateRequest,
    national = false,
  ) {
    const boundary = z.object({type:z.literal("MultiPolygon"),coordinates:z.array(z.array(z.array(z.tuple([
      z.number().min(-180).max(180),z.number().min(-90).max(90)])).min(4).max(200000)).min(1).max(1000)).min(1).max(1000)}).strict();
    const request = (national?RockdevDgtMainlandBoundaryCreateRequestSchema.omit({boundary:true}).extend({boundary}):RockdevDgtMainlandBoundaryCreateRequestSchema).parse(input);
    if(national && Buffer.byteLength(JSON.stringify(request))>8*1024*1024)throw new RockdevDgtAcquisitionError("invalid_acquisition_geometry","national boundary exceeds its byte limit");
    const requestSha256 = this.digest(request);
    const inserted = await this.pool.query<{ id: string }>(`
      INSERT INTO rockdev.dgt_reviewed_mainland_boundaries (
        id, mutation_id, boundary, source_sha256, request_sha256, reviewed_by, reviewed_at
      ) VALUES (
        $1,$2,ST_SetSRID(ST_GeomFromGeoJSON($3::text),4326)::geometry(MultiPolygon,4326),
        $4,$5,$6,$7
      ) ON CONFLICT DO NOTHING
      RETURNING id
    `, [request.boundaryId, request.mutationId, JSON.stringify(request.boundary),
      request.sourceSha256, requestSha256, actorUserId, request.reviewedAt]);
    const retained = await this.pool.query<{
      id: string; mutation_id: string; source_sha256: string; request_sha256: string;
      reviewed_by: string; reviewed_at: Date;
    }>(`
      SELECT id, mutation_id, source_sha256, request_sha256, reviewed_by, reviewed_at
      FROM rockdev.dgt_reviewed_mainland_boundaries
      WHERE id = $1 OR (reviewed_by = $2 AND mutation_id = $3)
      ORDER BY (id = $1) DESC
      LIMIT 1
    `, [request.boundaryId, actorUserId, request.mutationId]);
    const row = retained.rows[0];
    if (!row || row.id !== request.boundaryId || row.reviewed_by !== actorUserId ||
        row.request_sha256 !== requestSha256) {
      throw new RockdevDgtAcquisitionError(
        "idempotency_conflict",
        "boundary identifier or mutation ID already binds different DGT configuration",
      );
    }
    return RockdevDgtMainlandBoundaryMutationResponseSchema.parse({
      boundary: {
        boundaryId: row.id,
        sourceSha256: row.source_sha256,
        reviewedBy: row.reviewed_by,
        reviewedAt: row.reviewed_at.toISOString(),
      },
      replayed: inserted.rows.length === 0,
    });
  }

  async requestCredentialValidation(actorUserId: string, input: unknown) {
    const request = RockdevDgtCredentialValidationRequestSchema.parse(input);
    const requestSha256 = this.digest(request);
    const id = randomUUID();
    const inserted = await this.pool.query<{ id: string; request_sha256: string; requested_at: Date }>(`
      INSERT INTO rockdev.dgt_credential_validation_requests (
        id, mutation_id, actor_user_id, request_sha256, account_id, credential_version
      ) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (actor_user_id, mutation_id) DO NOTHING
      RETURNING id, request_sha256, requested_at
    `, [id, request.mutationId, actorUserId, requestSha256,
      request.accountId ?? null, request.credentialVersion ?? null]);
    const row = inserted.rows[0] ?? (await this.pool.query<{
      id: string; request_sha256: string; requested_at: Date;
    }>(
      `SELECT id, request_sha256, requested_at
       FROM rockdev.dgt_credential_validation_requests
       WHERE actor_user_id = $1 AND mutation_id = $2`,
      [actorUserId, request.mutationId],
    )).rows[0]!;
    if (row.request_sha256 !== requestSha256) {
      throw new RockdevDgtAcquisitionError("idempotency_conflict", "validation mutation ID has different content");
    }
    return RockdevDgtCredentialValidationAcceptedSchema.parse({
      validationId: row.id,
      state: "QUEUED",
      requestedAt: row.requested_at.toISOString(),
      replayed: row.id !== id,
    });
  }

  async credentialValidation(actorUserId: string, validationId: string) {
    const result = await this.pool.query<{
      id: string;
      requested_at: Date;
      credential_version: string | null;
      result: "VALID" | "INVALID" | "MFA_REQUIRED" | "CAPTCHA_REQUIRED" |
        "CONSENT_REQUIRED" | "PROVIDER_DRIFT" | null;
      checked_at: Date | null;
      evidence_sha256: string | null;
    }>(`
      SELECT request.id, request.requested_at, evidence.credential_version,
             evidence.result, evidence.checked_at, evidence.evidence_sha256
      FROM rockdev.dgt_credential_validation_requests request
      LEFT JOIN rockdev.dgt_credential_validation_evidence evidence
        ON evidence.actor_user_id = request.actor_user_id
       AND evidence.mutation_id = request.id
      WHERE request.id = $1 AND request.actor_user_id = $2
    `, [validationId, actorUserId]);
    const row = result.rows[0];
    if (!row) {
      throw new RockdevDgtAcquisitionError(
        "validation_not_found",
        "DGT credential validation was not found",
      );
    }
    return RockdevDgtCredentialValidationStatusSchema.parse(row.result === null ? {
      validationId: row.id,
      state: "QUEUED",
      requestedAt: row.requested_at.toISOString(),
    } : {
      validationId: row.id,
      state: "COMPLETED",
      requestedAt: row.requested_at.toISOString(),
      credentialVersion: Number(row.credential_version),
      result: row.result,
      checkedAt: row.checked_at!.toISOString(),
      evidenceSha256: row.evidence_sha256,
    });
  }

  async requestPreview(actorUserId: string, input: RockdevDgtPreviewCreateRequest, nationalCell?: {x:number;y:number}) {
    const request = RockdevDgtPreviewCreateRequestSchema.parse(input);
    if(nationalCell) {
      if(!Number.isInteger(nationalCell.x)||!Number.isInteger(nationalCell.y)||Math.abs(nationalCell.x)>100||Math.abs(nationalCell.y)>100)
        throw new RockdevDgtAcquisitionError("invalid_acquisition_geometry","invalid national mainland cell");
      const expected=(await this.pool.query<{geometry:unknown}>(`SELECT ST_AsGeoJSON(ST_Envelope(ST_Transform(
        ST_Segmentize(ST_MakeEnvelope($1*8000-512,$2*8000-512,($1+1)*8000+512,($2+1)*8000+512,3763),1000),4326)))::jsonb geometry`,[nationalCell.x,nationalCell.y])).rows[0]!.geometry;
      if(this.digest(expected)!==this.digest(request.geometry))throw new RockdevDgtAcquisitionError("invalid_acquisition_geometry","national preview must match its fixed native cell and halo");
    }
    const requestSha256 = this.digest(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const validation = await client.query<{
        polygon_area: number;
        envelope_area: number;
        covered: boolean;
      }>(`
        WITH requested AS (
          SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326)::geometry(Polygon,4326) AS geometry
        )
        SELECT ST_Area(geometry::geography)::double precision AS polygon_area,
               ST_Area(ST_Envelope(geometry)::geography)::double precision AS envelope_area,
               EXISTS (
                 SELECT 1 FROM rockdev.dgt_reviewed_mainland_boundaries boundary
                 WHERE CASE WHEN $2::boolean THEN ST_Intersects(requested.geometry, boundary.boundary) ELSE ST_CoveredBy(requested.geometry, boundary.boundary) END
               ) AS covered
        FROM requested
      `, [JSON.stringify(request.geometry),nationalCell!==undefined]);
      const geometry = validation.rows[0];
      if (!geometry) throw new RockdevDgtAcquisitionError("invalid_acquisition_geometry", "could not validate acquisition polygon");
      const boundaryCount = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM rockdev.dgt_reviewed_mainland_boundaries",
      );
      if (boundaryCount.rows[0]?.count === "0") {
        throw new RockdevDgtAcquisitionError("mainland_boundary_unavailable", "reviewed mainland boundary is not installed");
      }
      if (!geometry.covered || geometry.polygon_area > 1_000_000_000 ||
          geometry.envelope_area > 1_000_000_000) {
        throw new RockdevDgtAcquisitionError(
          "invalid_acquisition_geometry",
          "polygon must be inside reviewed mainland coverage and both polygon and envelope must be at most 1,000 km²",
        );
      }
      const policyCoverage = await client.query<{ count: string }>(`
        WITH latest AS (
          SELECT id FROM rockdev.dgt_catalog_snapshots
          ORDER BY observed_at DESC, submitted_at DESC, id DESC LIMIT 1
        )
        SELECT count(DISTINCT policy.collection_key)::text AS count
        FROM latest
        JOIN rockdev.dgt_collection_snapshots collection
          ON collection.catalog_snapshot_id = latest.id
        JOIN rockdev.dgt_collection_policies policy ON policy.id = collection.matched_policy_id
        WHERE collection.review_status = 'DOWNLOADABLE'
          AND policy.collection_key = ANY($1::text[])
      `, [request.collections]);
      if (Number(policyCoverage.rows[0]?.count ?? 0) !== request.collections.length) {
        throw new RockdevDgtAcquisitionError(
          "policy_drift",
          "requested collections do not all match the latest reviewed provider index and policy set",
        );
      }
      const previewId = randomUUID();
      const inserted = await client.query<{ id: string; request_sha256: string; requested_at: Date }>(`
        INSERT INTO rockdev.dgt_acquisition_preview_requests (
          id, mutation_id, actor_user_id, request_sha256, geometry, collection_keys
        ) VALUES (
          $1,$2,$3,$4,
          ST_SetSRID(ST_GeomFromGeoJSON($5),4326)::geometry(Polygon,4326),
          $6::jsonb
        )
        ON CONFLICT (actor_user_id, mutation_id) DO NOTHING
        RETURNING id, request_sha256, requested_at
      `, [previewId, request.mutationId, actorUserId, requestSha256,
        JSON.stringify(request.geometry), JSON.stringify(request.collections)]);
      const row = inserted.rows[0] ?? (await client.query<{
        id: string; request_sha256: string; requested_at: Date;
      }>(
        `SELECT id, request_sha256, requested_at
         FROM rockdev.dgt_acquisition_preview_requests
         WHERE actor_user_id = $1 AND mutation_id = $2`,
        [actorUserId, request.mutationId],
      )).rows[0]!;
      if (row.request_sha256 !== requestSha256) {
        throw new RockdevDgtAcquisitionError("idempotency_conflict", "preview mutation ID has different content");
      }
      if (inserted.rows.length > 0) {
        await this.enqueue(client, row.id, "dgt.preview.requested", {
          previewId: row.id,
          requestedAt: row.requested_at.toISOString(),
        });
      }
      await client.query("COMMIT");
      return RockdevDgtPreviewAcceptedSchema.parse({
        previewId: row.id,
        state: "BUILDING",
        requestedAt: row.requested_at.toISOString(),
        replayed: row.id !== previewId,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async preview(actorUserId: string, previewId: string): Promise<RockdevDgtPreview | { previewId: string; state: "BUILDING" }> {
    const request = await this.pool.query<{ id: string }>(
      "SELECT id FROM rockdev.dgt_acquisition_preview_requests WHERE id = $1 AND actor_user_id = $2",
      [previewId, actorUserId],
    );
    if (!request.rows[0]) throw new RockdevDgtAcquisitionError("preview_not_found", "DGT preview was not found");
    const preview = await this.loadPreview(this.pool, previewId);
    return preview ?? { previewId, state: "BUILDING" };
  }

  async confirm(actorUserId: string, previewId: string, input: unknown) {
    const request = RockdevDgtPreviewConfirmationRequestSchema.parse(input);
    const requestSha256 = this.digest(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.lockDgtEntity(client, "preview", previewId);
      const preview = await this.loadPreview(client, previewId);
      if (!preview) throw new RockdevDgtAcquisitionError("preview_not_ready", "DGT preview is still building");
      const ownership = await client.query<{ actor_user_id: string }>(
        "SELECT actor_user_id FROM rockdev.dgt_acquisition_preview_requests WHERE id = $1",
        [previewId],
      );
      if (ownership.rows[0]?.actor_user_id !== actorUserId) {
        throw new RockdevDgtAcquisitionError("preview_not_found", "DGT preview was not found");
      }
      if (preview.expiresAt <= new Date().toISOString()) {
        throw new RockdevDgtAcquisitionError("preview_expired", "DGT preview expired after 60 minutes");
      }
      if (preview.inventory.length === 0) {
        throw new RockdevDgtAcquisitionError(
          "preview_not_ready",
          "DGT preview contains no downloadable inventory",
        );
      }
      if (preview.inventorySha256 !== request.inventorySha256) {
        throw new RockdevDgtAcquisitionError("inventory_mismatch", "confirmation must bind the exact preview inventory SHA-256");
      }
      const existing = await client.query<{ id: string; request_sha256: string }>(`
        SELECT id, request_sha256 FROM rockdev.dgt_acquisition_jobs
        WHERE actor_user_id = $1 AND confirmation_mutation_id = $2
      `, [actorUserId, request.mutationId]);
      if (existing.rows[0]) {
        if (existing.rows[0].request_sha256 !== requestSha256) {
          throw new RockdevDgtAcquisitionError("idempotency_conflict", "confirmation mutation ID has different content");
        }
        await client.query("COMMIT");
        return { job: await this.readJob(actorUserId, existing.rows[0].id), replayed: true };
      }
      const policyImages = await client.query<{ agent_image_digest: string }>(`
        SELECT DISTINCT policy.agent_image_digest
        FROM rockdev.dgt_acquisition_inventory inventory
        JOIN rockdev.dgt_acquisition_previews preview ON preview.id = inventory.preview_id
        JOIN rockdev.dgt_collection_snapshots collection
          ON collection.catalog_snapshot_id = preview.catalog_snapshot_id
         AND collection.provider_collection_id = inventory.collection_id
        JOIN rockdev.dgt_collection_policies policy ON policy.id = collection.matched_policy_id
        WHERE inventory.preview_id = $1
      `, [previewId]);
      if (policyImages.rows.length !== 1) {
        throw new RockdevDgtAcquisitionError("policy_drift", "inventory no longer resolves to one reviewed agent policy set");
      }
      const jobId = randomUUID();
      await client.query(`
        INSERT INTO rockdev.dgt_acquisition_jobs (
          id, preview_id, confirmation_mutation_id, actor_user_id, request_sha256,
          inventory_sha256, credential_version, policy_set_sha256, agent_image_digest
        ) VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8)
      `, [jobId, previewId, request.mutationId, actorUserId, requestSha256,
        request.inventorySha256, preview.policySetSha256, policyImages.rows[0]!.agent_image_digest]);
      await client.query(`
        INSERT INTO rockdev.dgt_acquisition_job_events (
          id, job_id, state, evidence_sha256, actor_user_id, occurred_at
        ) VALUES ($1,$2,'QUEUED',$3,$4,clock_timestamp())
      `, [randomUUID(), jobId, this.digest({ jobId, state: "QUEUED", requestSha256 }), actorUserId]);
      await this.enqueue(client, jobId, "dgt.job.queued", { jobId, previewId, inventorySha256: request.inventorySha256 });
      await client.query("COMMIT");
      return { job: await this.readJob(actorUserId, jobId), replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async history(actorUserId: string, limit: number, offset: number) {
    const result = await this.pool.query<JobDbRow>(`${this.jobQuery()}
      WHERE job.actor_user_id = $1 ORDER BY job.queued_at DESC, job.id DESC LIMIT $2 OFFSET $3`,
    [actorUserId, limit, offset]);
    return RockdevDgtAcquisitionHistoryResponseSchema.parse({
      jobs: result.rows.map((row) => this.jobRecord(row)),
      limit,
      offset,
    });
  }

  async readJob(actorUserId: string, jobId: string) {
    const result = await this.pool.query<JobDbRow>(`${this.jobQuery()}
      WHERE job.id = $1 AND job.actor_user_id = $2`, [jobId, actorUserId]);
    if (!result.rows[0]) throw new RockdevDgtAcquisitionError("job_not_found", "DGT acquisition job was not found");
    return this.jobRecord(result.rows[0]);
  }

  async mutateJob(actorUserId: string, jobId: string, operation: "CANCEL" | "RESUME", input: unknown) {
    const request = RockdevDgtJobMutationRequestSchema.parse(input);
    const requestSha256 = this.digest({ jobId, operation, request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.lockDgtEntity(client, "job", jobId);
      const locked = await client.query<{ id: string }>(`
        SELECT id FROM rockdev.dgt_acquisition_jobs
        WHERE id = $1 AND actor_user_id = $2
      `, [jobId, actorUserId]);
      if (!locked.rows[0]) {
        throw new RockdevDgtAcquisitionError("job_not_found", "DGT acquisition job was not found");
      }
      const replay = await client.query<{ job_id: string; request_sha256: string }>(`
        SELECT job_id, request_sha256
        FROM rockdev.dgt_acquisition_job_events
        WHERE actor_user_id = $1 AND mutation_id = $2
      `, [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        if (replay.rows[0].job_id !== jobId || replay.rows[0].request_sha256 !== requestSha256) {
          throw new RockdevDgtAcquisitionError(
            "idempotency_conflict",
            "job mutation ID was already used for a different request",
          );
        }
        await client.query("COMMIT");
        return this.readJob(actorUserId, jobId);
      }
      const current = await client.query<{ state: RockdevDgtAcquisitionJob["state"] }>(`
        SELECT state
        FROM rockdev.dgt_acquisition_job_events
        WHERE job_id = $1
        ORDER BY occurred_at DESC, recorded_at DESC, id DESC
        LIMIT 1
      `, [jobId]);
      const currentState = current.rows[0]?.state;
      const permitted = operation === "CANCEL"
        ? ["QUEUED", "DOWNLOADING", "VALIDATING", "PUBLISHING"].includes(currentState ?? "")
        : ["FAILED", "CANCELLED", "QUARANTINED"].includes(currentState ?? "");
      if (!permitted) {
        throw new RockdevDgtAcquisitionError(
          "invalid_job_transition",
          `${operation.toLowerCase()} is not allowed from ${currentState ?? "unknown"}`,
        );
      }
      const state = operation === "CANCEL" ? "CANCEL_REQUESTED" : "QUEUED";
      const eventId = randomUUID();
      const evidenceSha256 = this.digest({ eventId, jobId, state, requestSha256, actorUserId });
      await client.query(`
        INSERT INTO rockdev.dgt_acquisition_job_events (
          id, job_id, state, evidence_sha256, actor_user_id,
          mutation_id, request_sha256, occurred_at
        ) VALUES ($1,$2,$3::rockdev.dgt_acquisition_job_state,$4,$5,$6,$7,clock_timestamp())
      `, [eventId, jobId, state, evidenceSha256, actorUserId,
        request.mutationId, requestSha256]);
      await this.enqueue(client, jobId, operation === "CANCEL" ? "dgt.job.cancel_requested" : "dgt.job.resumed", {
        jobId,
        mutationId: request.mutationId,
      });
      await client.query("COMMIT");
      return this.readJob(actorUserId, jobId);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async receipt(actorUserId: string, jobId: string): Promise<RockdevDgtAcquisitionReceipt> {
    await this.readJob(actorUserId, jobId);
    const result = await this.pool.query<{ receipt: unknown }>(
      "SELECT receipt FROM rockdev.dgt_acquisition_receipts WHERE job_id = $1",
      [jobId],
    );
    if (!result.rows[0]) throw new RockdevDgtAcquisitionError("receipt_not_found", "sanitized acquisition receipt is not available");
    return RockdevDgtAcquisitionReceiptSchema.parse(result.rows[0].receipt);
  }

  async nextCredentialValidation() {
    const result = await this.pool.query<{ id: string; requested_at: Date; account_id:string|null; credential_version:string|null }>(`
      SELECT request.id, request.requested_at,request.account_id,request.credential_version
      FROM rockdev.dgt_credential_validation_requests request
      WHERE NOT EXISTS (
        SELECT 1 FROM rockdev.dgt_credential_validation_evidence evidence
        WHERE evidence.actor_user_id = request.actor_user_id
          AND evidence.mutation_id = request.id
      )
      ORDER BY request.requested_at, request.id LIMIT 1
    `);
    const row = result.rows[0];
    return row ? RockdevDgtAgentCredentialValidationWorkSchema.parse({
      kind: "CREDENTIAL_VALIDATION",
      validationId: row.id,
      ...(row.account_id?{accountId:row.account_id,credentialVersion:Number(row.credential_version)}:{}),
      requestedAt: row.requested_at.toISOString(),
    }) : undefined;
  }

  async nextPreviewRequest() {
    const result = await this.pool.query<{
      id: string; geometry: string; collection_keys: unknown; requested_at: Date;
      polygon_area_square_metres: number; envelope_area_square_metres: number;
    }>(`${scanningEligibleAcquisitionIdsCtes}
      SELECT request.id, ST_AsGeoJSON(request.geometry)::text AS geometry,
             request.collection_keys, request.requested_at,
             ST_Area(request.geometry::geography) AS polygon_area_square_metres,
             ST_Area(ST_Envelope(request.geometry)::geography) AS envelope_area_square_metres
      FROM rockdev.dgt_acquisition_preview_requests request
      WHERE NOT EXISTS (
        SELECT 1 FROM rockdev.dgt_acquisition_previews preview WHERE preview.id = request.id
      )
        AND NOT EXISTS (
          SELECT 1
          FROM rockdev.audit_events event
          WHERE event.action = 'rockdev.dgt_preview_request.superseded'
            AND event.target_type = 'dgt_acquisition_preview_request'
            AND event.target_id = request.id::text
        )
      AND NOT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells cell
        LEFT JOIN eligible_ids eligible ON eligible.id=cell.id
        WHERE cell.preview_id=request.id AND eligible.id IS NULL)
      ORDER BY request.requested_at, request.id LIMIT 32
    `);
    if (!result.rows.length) return undefined;
    const catalog = await this.pool.query<{ id: string; catalog_sha256: string }>(`
      SELECT id, catalog_sha256 FROM rockdev.dgt_catalog_snapshots
      ORDER BY observed_at DESC, submitted_at DESC, id DESC LIMIT 1
    `);
    const catalogRow = catalog.rows[0];
    if (!catalogRow) return undefined;
    // A request whose matched policies target another agent image cannot run;
    // the agent would reject it on every tick. Skip it so it neither fails the
    // worker nor blocks later requests and the catalog refresh.
    for (const row of result.rows) {
      const work = await this.previewWork(row, catalogRow);
      if (work) return work;
    }
    return undefined;
  }

  private async previewWork(row: {
    id: string; geometry: string; collection_keys: unknown; requested_at: Date;
    polygon_area_square_metres: number; envelope_area_square_metres: number;
  }, catalogRow: { id: string; catalog_sha256: string }) {
    const collectionKeys = z.array(RockdevDgtCollectionKeySchema).min(1).max(8)
      .parse(row.collection_keys);
    const policies = await this.pool.query<PolicyDbRow>(`
      SELECT policy.id, policy.collection_key, policy.provider_collection_id,
             policy.provider_catalog_sha256, policy.allowed_asset_keys, policy.allowed_origins,
             policy.allowed_path_prefixes, policy.gdal_profile, policy.license_sha256,
             policy.attribution, policy.agent_image_digest, policy.policy_sha256,
             policy.approved_at, policy.approved_by, policy.approval_evidence
      FROM rockdev.dgt_collection_snapshots collection
      JOIN rockdev.dgt_collection_policies policy ON policy.id = collection.matched_policy_id
      WHERE collection.catalog_snapshot_id = $1
        AND collection.review_status = 'DOWNLOADABLE'
        AND policy.collection_key = ANY($2::text[])
      ORDER BY policy.collection_key
    `, [catalogRow.id, collectionKeys]);
    if (policies.rows.length !== collectionKeys.length) return undefined;
    // The preview binds the snapshot's matched policies (completePreview and the
    // acquisition job check that exact set). The agent refuses policies for
    // another image, so such a request waits until a catalog refresh re-matches
    // its collections to a policy approved for the executing image.
    if (this.agentImageDigest &&
        policies.rows.some((policy) => policy.agent_image_digest !== this.agentImageDigest)) return undefined;
    return RockdevDgtAgentPreviewWorkSchema.parse({
      kind: "PREVIEW",
      previewId: row.id,
      geometry: JSON.parse(row.geometry),
      polygonAreaSquareMetres: row.polygon_area_square_metres,
      envelopeAreaSquareMetres: row.envelope_area_square_metres,
      collections: collectionKeys,
      catalogSha256: catalogRow.catalog_sha256,
      policies: policies.rows.map((policy) => this.policyRecord(policy)),
      requestedAt: row.requested_at.toISOString(),
    });
  }

  async networkWorkPending(agentImageDigest = this.agentImageDigest) {
    const plan=await acquisitionWorkPlan(this.pool);
    return plan.jobs.length>0||plan.frontier.missing.length>0||
      Boolean(await this.approvedImageQuarantine(this.pool,agentImageDigest));
  }

  async nextAcquisitionJob(workerInstanceId: string,pipeline?:"incremental-files-v1") {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query('SELECT singleton FROM rockdev.scanning_control FOR UPDATE');
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('rockdev:dgt:global-network-job', 0))",
      );
      const plan=await acquisitionWorkPlan(client),frontier=plan.frontier;
      if(pipeline){
        await new NationalRawAssetsService(this.pool).prepareFrontier(frontier.missing,client);
        await pinPointDownloadPlan(client,frontier);
      }
      const result=await client.query<JobDbRow>(`${this.jobQuery()} WHERE job.id=ANY($1::uuid[])
        ORDER BY array_position($1::uuid[],job.id)`,[plan.jobs.map(j=>j.id)]);
      let itemOrder:number[]|undefined;
      let row:JobDbRow|undefined;
      for(const candidate of result.rows){
        const national=(await client.query(`SELECT 1 FROM rockdev.national_acquisition_cells a
          JOIN rockdev.national_acquisition_plans p ON p.id=a.plan_id
          WHERE a.acquisition_job_id=$1 AND p.configuration->>'engine'='POINT_CLOUD_V1'`,[candidate.id])).rowCount;
        const order=pipeline&&national?frontier!.orders.get(candidate.id)??[]:undefined;
        if(order?.length===0&&candidate.state!=='CANCEL_REQUESTED'){
          const complete=(await client.query<{complete:boolean}>(`SELECT
            (SELECT count(*) FROM rockdev.dgt_raw_publications WHERE job_id=$1)=
            (SELECT count(*) FROM rockdev.dgt_acquisition_inventory WHERE preview_id=$2) complete`,[candidate.id,candidate.preview_id])).rows[0]!.complete;
          if(!complete)continue;
        }
        if((await client.query('SELECT 1 FROM rockdev.dgt_staging_purge_leases WHERE job_id=$1 AND expires_at>clock_timestamp()',[candidate.id])).rowCount)continue;
        const claimed=(await client.query(`SELECT 1 FROM rockdev.dgt_acquisition_claims c
          WHERE c.job_id=$1 AND c.worker_instance_id<>$2 AND
            rockdev.dgt_claim_live(c.id)
          ORDER BY c.claimed_at DESC,c.id DESC LIMIT 1`,[candidate.id,workerInstanceId])).rowCount;
        if(claimed)continue;
        row=candidate;itemOrder=order;break;
      }
      if (!row) {
        const recoverable = await this.approvedImageQuarantine(client, this.agentImageDigest);
        if (recoverable) {
          await this.lockDgtEntity(client, "job", recoverable.jobId);
          const latest = await client.query<{ id: string }>(`SELECT id FROM rockdev.dgt_acquisition_job_events
            WHERE job_id=$1 ORDER BY occurred_at DESC,recorded_at DESC,id DESC LIMIT 1`, [recoverable.jobId]);
          if (latest.rows[0]?.id === recoverable.eventId) {
            const eventId = randomUUID(), detail = { jobId: recoverable.jobId, previousEventId: recoverable.eventId,
              reasonCode: "approved_image_equivalence", agentImageDigest: recoverable.execution.agentImageDigest,
              policySetSha256: recoverable.execution.policySetSha256 };
            await client.query(`INSERT INTO rockdev.dgt_acquisition_job_events
              (id,job_id,state,evidence_sha256,actor_service,occurred_at)
              VALUES($1,$2,'QUEUED',$3,'rockdev.dgt.worker',clock_timestamp())`,
              [eventId, recoverable.jobId, this.digest({ eventId, ...detail })]);
            await this.enqueue(client, recoverable.jobId, "dgt.job.resumed", detail);
            // Re-enter the ordinary bounded frontier selection on the next tick.
            // Recovery must never bypass its item order or live-claim checks.
          }
        }
      }
      if (!row) {
        await client.query("COMMIT");
        return undefined;
      }
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:dgt:lifecycle:${row.id}`]);
      if((await client.query("SELECT 1 FROM rockdev.scanning_work_retirements WHERE kind='ACQUISITION' AND job_id=$1",[row.id])).rowCount){
        await client.query('COMMIT');return undefined;
      }
      const existingClaim = await client.query<{
        id: string; worker_instance_id: string; claimed_at: Date;
        lease_expires_at: Date; claim_sha256: string; active: boolean;
      }>(`
        SELECT claim.id, claim.worker_instance_id, claim.claimed_at,
               claim.lease_expires_at,
               claim.claim_sha256,
               rockdev.dgt_claim_live(claim.id) AS active
        FROM rockdev.dgt_acquisition_claims claim
        LEFT JOIN LATERAL (
          SELECT max(lease_expires_at) AS lease_expires_at
          FROM rockdev.dgt_acquisition_claim_heartbeats
          WHERE claim_id = claim.id
        ) heartbeat ON true
        WHERE job_id = $1 ORDER BY claimed_at DESC, id DESC LIMIT 1
      `, [row.id]);
      let claim = existingClaim.rows[0];
      if (claim?.active && claim.worker_instance_id !== workerInstanceId) {
        await client.query("COMMIT");
        return undefined;
      }
      if (!claim?.active) {
        const times = (await client.query<{ claimed_at: Date; lease_expires_at: Date }>(`
          SELECT clock_timestamp() AS claimed_at,
                 clock_timestamp() + interval '5 minutes' AS lease_expires_at
        `)).rows[0]!;
        const claimId = randomUUID();
        const claimDocument = {
          claimId,
          jobId: row.id,
          workerInstanceId,
          claimedAt: times.claimed_at.toISOString(),
          leaseExpiresAt: times.lease_expires_at.toISOString(),
        };
        const claimSha256 = this.digest(claimDocument);
        claim = (await client.query<{
          id: string; worker_instance_id: string; claimed_at: Date;
          lease_expires_at: Date; claim_sha256: string; active: boolean;
        }>(`
          INSERT INTO rockdev.dgt_acquisition_claims (
            id, job_id, worker_instance_id, claimed_at, lease_expires_at, claim_sha256
          ) VALUES ($1,$2,$3,$4,$5,$6)
          RETURNING id, worker_instance_id, claimed_at, lease_expires_at,
                    claim_sha256, true AS active
        `, [claimId, row.id, workerInstanceId, times.claimed_at,
          times.lease_expires_at, claimSha256])).rows[0]!;
      }
      const binding = await client.query<{
      catalog_sha256: string; policy_set_sha256: string; agent_image_digest: string;
      credential_version: string | null;
    }>(`
      SELECT preview.catalog_sha256, job.policy_set_sha256, job.agent_image_digest,
             credential.credential_version
      FROM rockdev.dgt_acquisition_jobs job
      JOIN rockdev.dgt_acquisition_previews preview ON preview.id = job.preview_id
      LEFT JOIN rockdev.dgt_acquisition_credential_bindings credential ON credential.job_id = job.id
      WHERE job.id = $1
    `, [row.id]);
      const inventory = await client.query<{
      ordinal: number; collection_id: string; item_id: string; footprint: string;
      asset_key: string; stable_metadata_sha256: string; estimated_bytes: string;
    }>(`
      SELECT ordinal, collection_id, item_id, ST_AsGeoJSON(footprint,17)::text AS footprint,
             asset_key, stable_metadata_sha256, estimated_bytes
      FROM rockdev.dgt_acquisition_inventory WHERE preview_id = $1 ORDER BY ordinal
    `, [row.preview_id]);
      const execution = await this.executionPolicyBinding(client, row.preview_id, binding.rows[0]!);
      const validations = await client.query<{
        id: string; item_ordinal: number; refreshed_metadata_sha256: string;
        validator_kind: string; validator_sha256: string; gdal_profile: string;
        gdal_evidence_sha256: string; byte_size: string; content_sha256: string;
        validation_sha256: string; validated_at: Date;account_id:string|null;credential_version:string|null;
      }>(`
        SELECT id, item_ordinal,account_id,credential_version, refreshed_metadata_sha256, validator_kind,
               validator_sha256, gdal_profile, gdal_evidence_sha256, byte_size,
               content_sha256, validation_sha256, validated_at
        FROM rockdev.dgt_acquisition_item_validation_evidence
        WHERE job_id = $1 ORDER BY item_ordinal
      `, [row.id]);
      const publications = await client.query<{
        id: string; item_ordinal: number; validation_evidence_id: string;
        object_key: string; content_sha256: string; byte_size: string; intent_sha256: string;
      }>(`
        SELECT id, item_ordinal, validation_evidence_id, object_key,
               content_sha256, byte_size, intent_sha256
        FROM rockdev.dgt_acquisition_publication_intents
        WHERE job_id = $1 ORDER BY item_ordinal
      `, [row.id]);
      if(pipeline)await client.query(`INSERT INTO rockdev.dgt_pipeline_claims(claim_id,protocol) VALUES($1,$2) ON CONFLICT DO NOTHING`,[claim.id,pipeline]);
      const work = RockdevDgtAgentAcquisitionWorkSchema.parse({
        kind: "ACQUISITION",...(pipeline?{pipeline}:{}),...(itemOrder?{itemOrder}:{}),
        claim: {
          claimId: claim.id,
          workerInstanceId: claim.worker_instance_id,
          claimedAt: claim.claimed_at.toISOString(),
          leaseExpiresAt: claim.lease_expires_at.toISOString(),
          claimSha256: claim.claim_sha256,
        },
        job: this.jobRecord(row),
        catalogSha256: binding.rows[0]!.catalog_sha256,
        policySetSha256: execution.policySetSha256,
        agentImageDigest: execution.agentImageDigest,
        ...(binding.rows[0]!.credential_version === null
          ? {} : { credentialVersion: Number(binding.rows[0]!.credential_version) }),
        inventory: inventory.rows.map((item) => ({
          ordinal: item.ordinal,
          collectionId: item.collection_id,
          itemId: item.item_id,
          footprint: JSON.parse(item.footprint),
          assetKey: item.asset_key,
          stableMetadataSha256: item.stable_metadata_sha256,
          estimatedBytes: Number(item.estimated_bytes),
        })),
        policies: execution.policies,
        itemValidations: validations.rows.map((evidence) => ({
          validationEvidenceId: evidence.id,
          jobId: row.id,
          itemOrdinal: evidence.item_ordinal,
          ...(evidence.account_id?{accountId:evidence.account_id,credentialVersion:Number(evidence.credential_version)}:{}),
          refreshedMetadataSha256: evidence.refreshed_metadata_sha256,
          validatorKind: evidence.validator_kind,
          validatorSha256: evidence.validator_sha256,
          gdalProfile: evidence.gdal_profile,
          gdalEvidenceSha256: evidence.gdal_evidence_sha256,
          byteSize: Number(evidence.byte_size),
          contentSha256: evidence.content_sha256,
          validationSha256: evidence.validation_sha256,
          validatedAt: evidence.validated_at.toISOString(),
        })),
        publicationIntents: publications.rows.map((intent) => ({
          publicationIntentId: intent.id,
          jobId: row.id,
          itemOrdinal: intent.item_ordinal,
          validationEvidenceId: intent.validation_evidence_id,
          objectKey: intent.object_key,
          contentSha256: intent.content_sha256,
          byteSize: Number(intent.byte_size),
          intentSha256: intent.intent_sha256,
        })),
      });
      await client.query("COMMIT");
      return work;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async heartbeatClaim(input: RockdevDgtClaimHeartbeatRequest) {
    const heartbeat = RockdevDgtClaimHeartbeatRequestSchema.parse(input);
    const { evidenceSha256: _evidenceSha256, ...unsigned } = heartbeat;
    if (this.digest(unsigned) !== heartbeat.evidenceSha256) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT claim heartbeat digest is not canonical",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:dgt:claim:${heartbeat.claimId}`,
      ]);
      if(!(await client.query('SELECT rockdev.dgt_claim_live($1) live',[heartbeat.claimId])).rows[0]?.live)
        throw new RockdevDgtAcquisitionError('agent_submission_mismatch','DGT claim has ended');
      const replay = await client.query<{
        claim_id: string; job_id: string; worker_instance_id: string;
        occurred_at: Date; lease_expires_at: Date; evidence_sha256: string;
      }>(`
        SELECT claim_id, job_id, worker_instance_id, occurred_at,
               lease_expires_at, evidence_sha256
        FROM rockdev.dgt_acquisition_claim_heartbeats WHERE id = $1
      `, [heartbeat.heartbeatId]);
      if (replay.rows[0]) {
        const row = replay.rows[0];
        if (row.claim_id !== heartbeat.claimId || row.job_id !== heartbeat.jobId ||
            row.worker_instance_id !== heartbeat.workerInstanceId ||
            row.occurred_at.getTime() !== Date.parse(heartbeat.occurredAt) ||
            row.evidence_sha256 !== heartbeat.evidenceSha256) {
          throw new RockdevDgtAcquisitionError(
            "agent_submission_mismatch",
            "DGT claim heartbeat UUID conflicts",
          );
        }
        await client.query("COMMIT");
        return RockdevDgtClaimHeartbeatResponseSchema.parse({
          heartbeatId: heartbeat.heartbeatId,
          claimId: heartbeat.claimId,
          leaseExpiresAt: row.lease_expires_at.toISOString(),
          replayed: true,
        });
      }
      const claim = await client.query<{
        claimed_at: Date; effective_expiry: Date; now: Date;
      }>(`
        SELECT claim.claimed_at,
               GREATEST(claim.lease_expires_at,
                 coalesce(max(extension.lease_expires_at), claim.lease_expires_at)) AS effective_expiry,
               clock_timestamp() AS now
        FROM rockdev.dgt_acquisition_claims claim
        LEFT JOIN rockdev.dgt_acquisition_claim_heartbeats extension
          ON extension.claim_id = claim.id
        WHERE claim.id = $1 AND claim.job_id = $2 AND claim.worker_instance_id = $3
          AND rockdev.dgt_claim_live(claim.id)
        GROUP BY claim.id
      `, [heartbeat.claimId, heartbeat.jobId, heartbeat.workerInstanceId]);
      const binding = claim.rows[0];
      const occurredAt = Date.parse(heartbeat.occurredAt);
      if (!binding || occurredAt < binding.claimed_at.getTime() - 1_000 ||
          occurredAt > binding.now.getTime() + 60_000 ||
          binding.effective_expiry.getTime() < occurredAt - 30_000) {
        throw new RockdevDgtAcquisitionError(
          "agent_submission_mismatch",
          "DGT heartbeat does not bind an active worker claim",
        );
      }
      const inserted = await client.query<{ lease_expires_at: Date }>(`
        INSERT INTO rockdev.dgt_acquisition_claim_heartbeats (
          id, claim_id, job_id, worker_instance_id, occurred_at,
          lease_expires_at, evidence_sha256
        ) VALUES ($1,$2,$3,$4,$5,clock_timestamp() + interval '5 minutes',$6)
        RETURNING lease_expires_at
      `, [heartbeat.heartbeatId, heartbeat.claimId, heartbeat.jobId,
        heartbeat.workerInstanceId, heartbeat.occurredAt, heartbeat.evidenceSha256]);
      await client.query("COMMIT");
      return RockdevDgtClaimHeartbeatResponseSchema.parse({
        heartbeatId: heartbeat.heartbeatId,
        claimId: heartbeat.claimId,
        leaseExpiresAt: inserted.rows[0]!.lease_expires_at.toISOString(),
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async submitCatalogSnapshot(input: RockdevDgtAgentSnapshotSubmission) {
    const submission = RockdevDgtAgentSnapshotSubmissionSchema.parse(input);
    if (this.agentImageDigest && submission.agentImageDigest !== this.agentImageDigest) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT provider-index snapshot targets another deployed agent image",
      );
    }
    const requestSha256 = this.digest(submission);
    const normalizedCollections = submission.collections.map((collection) => ({
      providerCollectionId: collection.providerCollectionId,
      title: collection.title,
      normalizedCollectionSha256: collection.normalizedCollectionSha256,
      ...(collection.extent ? { extent: collection.extent } : {}),
    })).sort((left, right) => left.providerCollectionId.localeCompare(right.providerCollectionId));
    if (this.digest({ collections: normalizedCollections }) !== submission.catalogSha256 ||
        submission.collections.some((collection) => this.digest({
          providerCollectionId: collection.providerCollectionId,
          title: collection.title,
          ...(collection.extent ? { extent: collection.extent } : {}),
        }) !== collection.normalizedCollectionSha256)) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT provider-index snapshot differs from its canonical digest",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const reviewed = await client.query<{
        id: string; provider_collection_id: string; provider_catalog_sha256: string;
      }>(`
        SELECT DISTINCT ON (provider_collection_id, provider_catalog_sha256)
               id, provider_collection_id, provider_catalog_sha256
        FROM rockdev.dgt_collection_policies
        ORDER BY provider_collection_id, provider_catalog_sha256, approved_at DESC, id DESC
      `);
      const reviewBindings = new Map<string, {
        reviewStatus: "DOWNLOADABLE" | "REVIEW_REQUIRED" | "POLICY_DRIFT" | "OUTSIDE_MAINLAND";
        matchedPolicyId?: string;
      }>();
      for (const collection of submission.collections) {
        const sameCollection = reviewed.rows.filter((policy) =>
          policy.provider_collection_id === collection.providerCollectionId);
        const exact = sameCollection.find((policy) =>
          policy.provider_catalog_sha256 === submission.catalogSha256);
        let expectedStatus: "DOWNLOADABLE" | "REVIEW_REQUIRED" | "POLICY_DRIFT" | "OUTSIDE_MAINLAND" =
          sameCollection.length === 0 ? "REVIEW_REQUIRED" : exact ? "DOWNLOADABLE" : "POLICY_DRIFT";
        if (exact) {
          const mainland = collection.extent ? await client.query<{ intersects: boolean }>(`
            SELECT EXISTS (
              SELECT 1 FROM rockdev.dgt_reviewed_mainland_boundaries
              WHERE ST_Intersects(
                boundary,
                ST_SetSRID(ST_GeomFromGeoJSON($1::text),4326)::geometry(Polygon,4326)
              )
            ) AS intersects
          `, [JSON.stringify(collection.extent)]) : { rows: [{ intersects: false }] };
          if (mainland.rows[0]?.intersects !== true) expectedStatus = "OUTSIDE_MAINLAND";
        }
        const expectedPolicyId = expectedStatus === "DOWNLOADABLE" ? exact?.id : undefined;
        reviewBindings.set(collection.providerCollectionId, {
          reviewStatus: expectedStatus,
          ...(expectedPolicyId ? { matchedPolicyId: expectedPolicyId } : {}),
        });
      }
      const retainedCollections = submission.collections.map((collection) => ({
        ...collection,
        ...reviewBindings.get(collection.providerCollectionId)!,
        ...(reviewBindings.get(collection.providerCollectionId)?.matchedPolicyId
          ? {} : { matchedPolicyId: undefined }),
      }));
      const snapshotId = randomUUID();
      const inserted = await client.query<{ id: string }>(`
        INSERT INTO rockdev.dgt_catalog_snapshots (
          id, mutation_id, request_sha256, observed_at, catalog_sha256,
          normalized_catalog, submitted_by_service
        ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,'rockdev.dgt.worker')
        ON CONFLICT (mutation_id) DO NOTHING
        RETURNING id
      `, [snapshotId, submission.mutationId, requestSha256, submission.observedAt,
        submission.catalogSha256, JSON.stringify({
          agentImageDigest: submission.agentImageDigest,
          collections: retainedCollections,
        })]);
      const retained = inserted.rows[0] ? undefined : (await client.query<{
        id: string; request_sha256: string;
      }>(
        `SELECT id, request_sha256 FROM rockdev.dgt_catalog_snapshots
         WHERE mutation_id = $1`,
        [submission.mutationId],
      )).rows[0];
      if (!inserted.rows[0] && retained?.request_sha256 !== requestSha256) {
        throw new RockdevDgtAcquisitionError(
          "agent_submission_mismatch",
          "DGT provider-index mutation ID already binds a different immutable observation",
        );
      }
      const actualId = inserted.rows[0]?.id ?? retained!.id;
      if (actualId === snapshotId) {
        for (const collection of retainedCollections) {
          await client.query(`
            INSERT INTO rockdev.dgt_collection_snapshots (
              id, catalog_snapshot_id, provider_collection_id, title,
              normalized_sha256, extent, review_status, matched_policy_id, observed_at
            ) VALUES (
              $1,$2,$3,$4,$5,
              CASE WHEN $6::jsonb IS NULL THEN NULL ELSE
                ST_SetSRID(ST_GeomFromGeoJSON($6::text),4326)::geometry(Polygon,4326) END,
              $7::rockdev.dgt_collection_review_status,$8,$9
            )
          `, [collection.snapshotId, actualId, collection.providerCollectionId,
            collection.title, collection.normalizedCollectionSha256,
            collection.extent ? JSON.stringify(collection.extent) : null,
            collection.reviewStatus, collection.matchedPolicyId ?? null, collection.observedAt]);
        }
      }
      await client.query("COMMIT");
      return { snapshotId: actualId, replayed: actualId !== snapshotId };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async completeCredentialValidation(input: unknown) {
    const response = RockdevDgtCredentialValidationResponseSchema.parse(input);
    const { evidenceSha256, replayed: _replayed, ...unsigned } = response;
    if (this.digest(unsigned) !== evidenceSha256) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "credential validation evidence digest is not canonical",
      );
    }
    const request = await this.pool.query<{ actor_user_id: string;account_id:string|null;credential_version:string|null }>(
      "SELECT actor_user_id,account_id,credential_version FROM rockdev.dgt_credential_validation_requests WHERE id = $1",
      [response.validationId],
    );
    if (!request.rows[0]||(request.rows[0].account_id??null)!==(response.accountId??null)||
      request.rows[0].credential_version!=null&&Number(request.rows[0].credential_version)!==response.credentialVersion)
      throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "validation request binding does not match");
    const inserted = await this.pool.query<{
      credential_version: string; result: string; evidence_sha256: string; checked_at: Date;
    }>(`
      INSERT INTO rockdev.dgt_credential_validation_evidence (
        id, mutation_id, actor_user_id, account_id, credential_version, result,
        evidence_sha256, checked_at
      ) VALUES ($1,$1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (actor_user_id, mutation_id) DO NOTHING
      RETURNING credential_version, result, evidence_sha256, checked_at
    `, [response.validationId, request.rows[0].actor_user_id,response.accountId??null, response.credentialVersion,
      response.result, response.evidenceSha256, response.checkedAt]);
    const retained = inserted.rows[0] ?? (await this.pool.query<{
      credential_version: string; result: string; evidence_sha256: string; checked_at: Date;
    }>(
      `SELECT credential_version, result, evidence_sha256, checked_at
       FROM rockdev.dgt_credential_validation_evidence
       WHERE actor_user_id = $1 AND mutation_id = $2`,
      [request.rows[0].actor_user_id, response.validationId],
    )).rows[0]!;
    if (Number(retained.credential_version) !== response.credentialVersion ||
        retained.result !== response.result || retained.evidence_sha256 !== response.evidenceSha256 ||
        retained.checked_at.getTime() !== Date.parse(response.checkedAt)) {
      throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "credential validation result conflicts");
    }
    return RockdevDgtCredentialValidationResponseSchema.parse({
      ...response,
      replayed: inserted.rows.length === 0,
    });
  }

  async completePreview(input: RockdevDgtPreview) {
    const preview = RockdevDgtPreviewSchema.parse(input);
    if (preview.state !== "READY") {
      throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "agent may complete only a READY preview");
    }
    const request = await this.pool.query<{
      actor_user_id: string; request_sha256: string; mutation_id: string;
      geometry: string; collection_keys: unknown; requested_at: Date;
      polygon_area_square_metres: number; envelope_area_square_metres: number;
    }>(
      `SELECT actor_user_id, request_sha256, mutation_id,
              ST_AsGeoJSON(geometry)::text AS geometry, collection_keys, requested_at,
              ST_Area(geometry::geography) AS polygon_area_square_metres,
              ST_Area(ST_Envelope(geometry)::geography) AS envelope_area_square_metres
       FROM rockdev.dgt_acquisition_preview_requests WHERE id = $1`,
      [preview.previewId],
    );
    if (!request.rows[0]) throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "preview request does not exist");
    if (canonicalJson(JSON.parse(request.rows[0].geometry)) !== canonicalJson(preview.geometry) ||
        canonicalJson(request.rows[0].collection_keys) !== canonicalJson(preview.collections) ||
        Math.abs(request.rows[0].polygon_area_square_metres -
          preview.polygonAreaSquareMetres) > 0.001 ||
        Math.abs(request.rows[0].envelope_area_square_metres -
          preview.envelopeAreaSquareMetres) > 0.001 ||
        Date.parse(preview.createdAt) < request.rows[0].requested_at.getTime() ||
        Date.parse(preview.createdAt) > Date.now() + 60_000) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "completed preview differs from its requested geometry or collections",
      );
    }
    const canonicalInventorySha256 = this.digest(preview.inventory.map((item) => ({
      collectionId: item.collectionId,
      itemId: item.itemId,
      footprint: item.footprint,
      assetKey: item.assetKey,
      stableMetadataSha256: item.stableMetadataSha256,
      estimatedBytes: item.estimatedBytes,
    })));
    if (canonicalInventorySha256 !== preview.inventorySha256) {
      throw new RockdevDgtAcquisitionError("inventory_mismatch", "preview inventory digest is not canonical");
    }
    const catalog = await this.pool.query<{ id: string }>(
      `SELECT id FROM rockdev.dgt_catalog_snapshots
       WHERE catalog_sha256 = $1
       ORDER BY observed_at DESC, submitted_at DESC, id DESC
       LIMIT 1`,
      [preview.catalogSha256],
    );
    if (!catalog.rows[0]) throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "preview provider-index snapshot is not registered");
    const policies = await this.pool.query<{
      collection_key: string; provider_collection_id: string; policy_sha256: string;
      attribution: string; license_sha256: string;
    }>(`
      SELECT policy.collection_key, policy.provider_collection_id, policy.policy_sha256,
             policy.attribution, policy.license_sha256
      FROM rockdev.dgt_collection_snapshots collection
      JOIN rockdev.dgt_collection_policies policy ON policy.id = collection.matched_policy_id
      WHERE collection.catalog_snapshot_id = $1
        AND collection.review_status = 'DOWNLOADABLE'
        AND policy.collection_key = ANY($2::text[])
      ORDER BY policy.collection_key, policy.policy_sha256
    `, [catalog.rows[0].id, preview.collections]);
    const providerCollectionIds = new Set(policies.rows.map((policy) => policy.provider_collection_id));
    const expectedAttribution = [...new Set(policies.rows.map((policy) => policy.attribution))].sort();
    const expectedLicenses = [...new Set(policies.rows.map((policy) => policy.license_sha256))].sort();
    const estimatedBytes = preview.inventory.reduce((sum, item) => sum + item.estimatedBytes, 0);
    if (policies.rows.length !== preview.collections.length ||
        preview.inventory.some((item) => !providerCollectionIds.has(item.collectionId)) ||
        estimatedBytes !== preview.estimatedBytes ||
        canonicalJson(preview.attribution) !== canonicalJson(expectedAttribution) ||
        canonicalJson(preview.licenseSha256) !== canonicalJson(expectedLicenses) ||
        this.digest(policies.rows.map((policy) => policy.policy_sha256)) !== preview.policySetSha256) {
      throw new RockdevDgtAcquisitionError(
        "policy_drift",
        "completed preview does not bind the exact reviewed policy, licensing, and inventory set",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query<{ id: string }>(`
        INSERT INTO rockdev.dgt_acquisition_previews (
          id, mutation_id, actor_user_id, request_sha256, geometry,
          polygon_area_square_metres, envelope_area_square_metres, collection_keys,
          catalog_snapshot_id, catalog_sha256, policy_set_sha256, inventory_sha256,
          estimated_bytes, created_at, expires_at
        ) VALUES (
          $1,$2,$3,$4,ST_SetSRID(ST_GeomFromGeoJSON($5),4326)::geometry(Polygon,4326),
          $6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15
        )
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `, [preview.previewId, request.rows[0].mutation_id, request.rows[0].actor_user_id,
        request.rows[0].request_sha256, JSON.stringify(preview.geometry), preview.polygonAreaSquareMetres,
        preview.envelopeAreaSquareMetres, JSON.stringify(preview.collections), catalog.rows[0].id,
        preview.catalogSha256, preview.policySetSha256, preview.inventorySha256,
        preview.estimatedBytes, preview.createdAt, preview.expiresAt]);
      if (inserted.rows.length === 0) {
        const retained = await this.loadPreview(client, preview.previewId);
        if (!retained || canonicalJson(retained) !== canonicalJson(preview)) {
          throw new RockdevDgtAcquisitionError(
            "agent_submission_mismatch",
            "DGT preview completion conflicts with retained immutable evidence",
          );
        }
        await client.query("COMMIT");
        return retained;
      }
      for (const item of preview.inventory) {
        await client.query(`
          INSERT INTO rockdev.dgt_acquisition_inventory (
            preview_id, ordinal, collection_id, item_id, footprint, asset_key,
            stable_metadata, stable_metadata_sha256, estimated_bytes
          ) VALUES (
            $1,$2,$3,$4,ST_SetSRID(ST_GeomFromGeoJSON($5),4326)::geometry(Polygon,4326),
            $6,$7::jsonb,$8,$9
          ) ON CONFLICT (preview_id, ordinal) DO NOTHING
        `, [preview.previewId, item.ordinal, item.collectionId, item.itemId,
          JSON.stringify(item.footprint), item.assetKey,
          JSON.stringify({ digest: item.stableMetadataSha256 }), item.stableMetadataSha256,
          item.estimatedBytes]);
      }
      await client.query("COMMIT");
      return preview;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async recordCredentialBinding(input: RockdevDgtCredentialBindingEvidence) {
    const binding = RockdevDgtCredentialBindingEvidenceSchema.parse(input);
    const { bindingSha256: _bindingSha256, ...unsigned } = binding;
    if (this.digest(unsigned) !== binding.bindingSha256) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT credential-version binding digest is not canonical",
      );
    }
    const claim = await this.pool.query<{ valid: boolean }>(`
      SELECT claim.job_id = $2 AND claim.claimed_at <= $3::timestamptz
             AND GREATEST(claim.lease_expires_at,
               coalesce(max(heartbeat.lease_expires_at), claim.lease_expires_at))
               >= $3::timestamptz AS valid
      FROM rockdev.dgt_acquisition_claims claim
      LEFT JOIN rockdev.dgt_acquisition_claim_heartbeats heartbeat
        ON heartbeat.claim_id = claim.id
      WHERE claim.id = $1
      GROUP BY claim.id
    `, [binding.claimId, binding.jobId, binding.boundAt]);
    if (claim.rows[0]?.valid !== true) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT credential version does not bind an active acquisition claim",
      );
    }
    if(binding.accountId){
      const result=await this.pool.query<{id:string}>(`INSERT INTO rockdev.dgt_acquisition_account_bindings
        (id,job_id,claim_id,account_id,credential_version,bound_at,binding_sha256)
        VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(job_id,account_id,credential_version) DO NOTHING RETURNING id`,[
        binding.bindingEvidenceId,binding.jobId,binding.claimId,binding.accountId,binding.credentialVersion,
        binding.boundAt,binding.bindingSha256]);
      const id=result.rows[0]?.id??(await this.pool.query<{id:string}>(`SELECT id FROM
        rockdev.dgt_acquisition_account_bindings WHERE job_id=$1 AND account_id=$2 AND credential_version=$3`,
        [binding.jobId,binding.accountId,binding.credentialVersion])).rows[0]?.id;
      if(!id)throw new RockdevDgtAcquisitionError('agent_submission_mismatch','DGT account binding was not retained');
      return {bindingEvidenceId:id,recorded:true};
    }
    const inserted = await this.pool.query<{
      id: string; claim_id: string; credential_version: string;
      bound_at: Date; binding_sha256: string;
    }>(`
      INSERT INTO rockdev.dgt_acquisition_credential_bindings (
        id, job_id, claim_id, credential_version, bound_at, binding_sha256
      ) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (job_id) DO NOTHING
      RETURNING id, claim_id, credential_version, bound_at, binding_sha256
    `, [binding.bindingEvidenceId, binding.jobId, binding.claimId,
      binding.credentialVersion, binding.boundAt, binding.bindingSha256]);
    const row = inserted.rows[0] ?? (await this.pool.query<{
      id: string; claim_id: string; credential_version: string;
      bound_at: Date; binding_sha256: string;
    }>(`
      SELECT id, claim_id, credential_version, bound_at, binding_sha256
      FROM rockdev.dgt_acquisition_credential_bindings WHERE job_id = $1
    `, [binding.jobId])).rows[0];
    if (!row || row.id !== binding.bindingEvidenceId || row.claim_id !== binding.claimId ||
        Number(row.credential_version) !== binding.credentialVersion ||
        row.bound_at.getTime() !== Date.parse(binding.boundAt) ||
        row.binding_sha256 !== binding.bindingSha256) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT job already binds another credential version",
      );
    }
    return { bindingEvidenceId: binding.bindingEvidenceId, recorded: true };
  }

  async recordItemValidation(input: RockdevDgtItemValidationEvidence) {
    const evidence = RockdevDgtItemValidationEvidenceSchema.parse(input);
    const { validationSha256: _validationSha256, ...unsigned } = evidence;
    if (this.digest(unsigned) !== evidence.validationSha256) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT item validation digest is not canonical",
      );
    }
    const expected = await this.pool.query<{
      stable_metadata_sha256: string;
      gdal_profile: string;
    }>(`
      SELECT inventory.stable_metadata_sha256, policy.gdal_profile
      FROM rockdev.dgt_acquisition_jobs job
      JOIN rockdev.dgt_acquisition_inventory inventory
        ON inventory.preview_id = job.preview_id AND inventory.ordinal = $2
      JOIN rockdev.dgt_acquisition_previews preview ON preview.id = job.preview_id
      JOIN rockdev.dgt_collection_snapshots collection
        ON collection.catalog_snapshot_id = preview.catalog_snapshot_id
       AND collection.provider_collection_id = inventory.collection_id
      JOIN rockdev.dgt_collection_policies policy ON policy.id = collection.matched_policy_id
      WHERE job.id = $1
    `, [evidence.jobId, evidence.itemOrdinal]);
    const binding = expected.rows[0];
    if (!binding || binding.stable_metadata_sha256 !== evidence.refreshedMetadataSha256 ||
        binding.gdal_profile !== evidence.gdalProfile) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT item validation differs from the frozen inventory or reviewed GDAL policy",
      );
    }
    const inserted = await this.pool.query<{
      id: string; job_id: string; item_ordinal: number; refreshed_metadata_sha256: string;
      validator_kind: string; validator_sha256: string; gdal_profile: string;
      gdal_evidence_sha256: string; account_id:string|null;credential_version:string|null;
      byte_size: string; content_sha256: string; validation_sha256: string; validated_at: Date;
    }>(`
      INSERT INTO rockdev.dgt_acquisition_item_validation_evidence (
        id, job_id, item_ordinal,account_id,credential_version, refreshed_metadata_sha256, validator_kind,
        validator_sha256, gdal_profile, gdal_evidence_sha256, byte_size, content_sha256,
        validation_sha256, validated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (job_id, item_ordinal) DO NOTHING
      RETURNING *
    `, [evidence.validationEvidenceId, evidence.jobId, evidence.itemOrdinal,
      evidence.accountId??null,evidence.credentialVersion??null,
      evidence.refreshedMetadataSha256, evidence.validatorKind, evidence.validatorSha256,
      evidence.gdalProfile, evidence.gdalEvidenceSha256, evidence.byteSize,
      evidence.contentSha256, evidence.validationSha256, evidence.validatedAt]);
    const row = inserted.rows[0] ?? (await this.pool.query<{
      id: string; job_id: string; item_ordinal: number; refreshed_metadata_sha256: string;
      validator_kind: string; validator_sha256: string; gdal_profile: string;
      gdal_evidence_sha256: string;account_id:string|null;credential_version:string|null;
      byte_size: string; content_sha256: string; validation_sha256: string; validated_at: Date;
    }>(`
      SELECT * FROM rockdev.dgt_acquisition_item_validation_evidence
      WHERE job_id = $1 AND item_ordinal = $2
    `, [evidence.jobId, evidence.itemOrdinal])).rows[0];
    if (!row || row.id !== evidence.validationEvidenceId || row.job_id !== evidence.jobId ||
        row.item_ordinal !== evidence.itemOrdinal ||
        row.account_id!==(evidence.accountId??null)||
        (row.credential_version===null?undefined:Number(row.credential_version))!==evidence.credentialVersion||
        row.refreshed_metadata_sha256 !== evidence.refreshedMetadataSha256 ||
        row.validator_kind !== evidence.validatorKind ||
        row.validator_sha256 !== evidence.validatorSha256 ||
        row.gdal_profile !== evidence.gdalProfile ||
        row.gdal_evidence_sha256 !== evidence.gdalEvidenceSha256 ||
        Number(row.byte_size) !== evidence.byteSize ||
        row.content_sha256 !== evidence.contentSha256 ||
        row.validation_sha256 !== evidence.validationSha256 ||
        row.validated_at.getTime() !== Date.parse(evidence.validatedAt)) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT item ordinal already has different validation evidence",
      );
    }
    return { validationEvidenceId: evidence.validationEvidenceId, recorded: true };
  }

  async recordRetentionEvent(input: RockdevDgtRetentionEvent) {
    const event = RockdevDgtRetentionEventSchema.parse(input);
    const { evidenceSha256: _evidenceSha256, ...unsigned } = event;
    if (this.digest(unsigned) !== event.evidenceSha256) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT retention event digest is not canonical",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:dgt:global-network-job',0))");
      await this.lockDgtEntity(client, "job", event.jobId);
      if(event.reasonCode==='work_retired'&&event.action!=='PURGE_ACKNOWLEDGED'&&
        !(await client.query('SELECT rockdev.dgt_retired_staging_safe($1) safe',[event.jobId])).rows[0]?.safe)
        throw new RockdevDgtAcquisitionError('agent_submission_mismatch','Retired staging acquired a consumer or live claim');
      const job = await client.query<{ id: string }>(
        "SELECT id FROM rockdev.dgt_acquisition_jobs WHERE id = $1",
        [event.jobId],
      );
      if (!job.rows[0]) {
        throw new RockdevDgtAcquisitionError("job_not_found", "DGT retention job was not found");
      }
      if(event.action==='PURGE_REQUESTED'){
        if((await client.query(`SELECT 1 FROM rockdev.national_raw_cache WHERE acquisition_job_id=$1 AND lease_until>clock_timestamp()
          UNION ALL SELECT 1 FROM rockdev.dgt_acquisition_claims WHERE job_id=$1 AND rockdev.dgt_claim_live(id) LIMIT 1`,[event.jobId])).rowCount)
          throw new RockdevDgtAcquisitionError('agent_submission_mismatch','Staging is still leased by a worker');
        const lease=await client.query(`INSERT INTO rockdev.dgt_staging_purge_leases(job_id,request_id,expires_at)
          VALUES($1,$2,clock_timestamp()+interval '5 minutes') ON CONFLICT(job_id) DO UPDATE
          SET request_id=$2,expires_at=excluded.expires_at
          WHERE dgt_staging_purge_leases.expires_at<=clock_timestamp() OR dgt_staging_purge_leases.request_id=$2 RETURNING job_id`,[event.jobId,event.retentionEventId]);
        if(!lease.rowCount)throw new RockdevDgtAcquisitionError('agent_submission_mismatch','Staging purge is already leased');
      }else if(event.action==='PURGE_ACKNOWLEDGED')await client.query('UPDATE rockdev.dgt_staging_purge_leases SET expires_at=clock_timestamp() WHERE job_id=$1',[event.jobId]);
      const replay = await client.query<{
        job_id: string; item_ordinal: number | null; action: string;
        object_key_sha256: string; reason_code: string; eligible_at: Date;
        acknowledged_at: Date | null; evidence_sha256: string;
      }>(`
        SELECT job_id, item_ordinal, action, object_key_sha256, reason_code,
               eligible_at, acknowledged_at, evidence_sha256
        FROM rockdev.dgt_acquisition_retention_ledger WHERE id = $1
      `, [event.retentionEventId]);
      if (replay.rows[0]) {
        const row = replay.rows[0];
        if (row.job_id !== event.jobId || row.item_ordinal !== (event.itemOrdinal ?? null) ||
            row.action !== event.action || row.object_key_sha256 !== event.objectKeySha256 ||
            row.reason_code !== event.reasonCode ||
            row.eligible_at.getTime() !== Date.parse(event.eligibleAt) ||
            (row.acknowledged_at?.getTime() ?? null) !==
              (event.acknowledgedAt ? Date.parse(event.acknowledgedAt) : null) ||
            row.evidence_sha256 !== event.evidenceSha256) {
          throw new RockdevDgtAcquisitionError(
            "agent_submission_mismatch",
            "DGT retention event UUID conflicts",
          );
        }
        await client.query("COMMIT");
        return { retentionEventId: event.retentionEventId, recorded: true };
      }
      const equivalent = await client.query<{ id: string }>(`
        SELECT id FROM rockdev.dgt_acquisition_retention_ledger
        WHERE job_id = $1 AND item_ordinal IS NOT DISTINCT FROM $2::integer
          AND action = $3 AND object_key_sha256 = $4 AND reason_code = $5
        ORDER BY recorded_at, id LIMIT 1
      `, [event.jobId, event.itemOrdinal ?? null, event.action,
        event.objectKeySha256, event.reasonCode]);
      if (equivalent.rows[0]) {
        await client.query("COMMIT");
        return { retentionEventId: equivalent.rows[0].id, recorded: true };
      }
      if (event.action !== "STAGING_RETAINED") {
        const prerequisite = await client.query<{ valid: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM rockdev.dgt_acquisition_retention_ledger prior
            WHERE prior.job_id = $1
              AND prior.item_ordinal IS NOT DISTINCT FROM $2::integer
              AND prior.object_key_sha256 = $3
              AND prior.reason_code = $4
              AND prior.action = $5
              AND prior.eligible_at = $6::timestamptz
          ) AS valid
        `, [event.jobId, event.itemOrdinal ?? null, event.objectKeySha256, event.reasonCode,
          event.action === "PURGE_REQUESTED" ? "STAGING_RETAINED" : "PURGE_REQUESTED",
          event.eligibleAt]);
        const now = Date.now();
        const eligibleAt = Date.parse(event.eligibleAt);
        const acknowledgedAt = event.acknowledgedAt ? Date.parse(event.acknowledgedAt) : undefined;
        if (prerequisite.rows[0]?.valid !== true || eligibleAt > now ||
            (acknowledgedAt !== undefined && (acknowledgedAt < eligibleAt || acknowledgedAt > now + 60_000))) {
          throw new RockdevDgtAcquisitionError(
            "agent_submission_mismatch",
            "DGT retention transition has no exact eligible immutable prerequisite",
          );
        }
      }
      await client.query(`
        INSERT INTO rockdev.dgt_acquisition_retention_ledger (
          id, job_id, item_ordinal, action, object_key_sha256, reason_code,
          eligible_at, acknowledged_at, evidence_sha256
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      `, [event.retentionEventId, event.jobId, event.itemOrdinal ?? null, event.action,
        event.objectKeySha256, event.reasonCode, event.eligibleAt,
        event.acknowledgedAt ?? null, event.evidenceSha256]);
      if(event.action==='PURGE_ACKNOWLEDGED')await client.query(`DELETE FROM rockdev.dgt_staging_reservations
        WHERE job_id=$1 AND ($2::integer IS NULL OR item_ordinal=$2)`,[event.jobId,event.itemOrdinal??null]);
      await client.query("COMMIT");
      return { retentionEventId: event.retentionEventId, recorded: true };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if ((error as { code?: string }).code === "23505") {
        throw new RockdevDgtAcquisitionError(
          "agent_submission_mismatch",
          "DGT retention transition was already recorded",
        );
      }
      throw error;
    } finally { client.release(); }
  }

  async nextRetentionWork() {
    const result = await this.pool.query<{
      job_id: string;
      object_key_sha256: string;
      reason_code: string;
      eligible_at: Date;
      purge_requested: boolean;
    }>(`
      SELECT retained.job_id, retained.object_key_sha256, retained.reason_code,
             retained.eligible_at,
             EXISTS (
               SELECT 1
               FROM rockdev.dgt_acquisition_retention_ledger requested
               WHERE requested.job_id = retained.job_id
                 AND requested.item_ordinal IS NOT DISTINCT FROM retained.item_ordinal
                 AND requested.object_key_sha256 = retained.object_key_sha256
                 AND requested.reason_code = retained.reason_code
                 AND requested.action = 'PURGE_REQUESTED'
             ) AS purge_requested
      FROM rockdev.dgt_acquisition_retention_ledger retained
      WHERE retained.action = 'STAGING_RETAINED'
        AND retained.item_ordinal IS NULL
        AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_staging_purge_leases purge WHERE purge.job_id=retained.job_id AND purge.expires_at>clock_timestamp())
        AND (retained.reason_code<>'work_retired' OR rockdev.dgt_retired_staging_safe(retained.job_id))
        AND retained.eligible_at <= clock_timestamp()
        AND NOT EXISTS (
          SELECT 1
          FROM rockdev.dgt_acquisition_retention_ledger acknowledged
          WHERE acknowledged.job_id = retained.job_id
            AND acknowledged.item_ordinal IS NOT DISTINCT FROM retained.item_ordinal
            AND acknowledged.object_key_sha256 = retained.object_key_sha256
            AND acknowledged.reason_code = retained.reason_code
            AND acknowledged.action = 'PURGE_ACKNOWLEDGED'
        )
      ORDER BY retained.eligible_at, retained.recorded_at, retained.id
      LIMIT 1
    `);
    const row = result.rows[0];
    if (!row) return undefined;
    return RockdevDgtRetentionWorkSchema.parse({
      kind: "RETENTION",
      jobId: row.job_id,
      state: row.purge_requested ? "PURGE_REQUESTED" : "ELIGIBLE",
      objectKeySha256: row.object_key_sha256,
      reasonCode: row.reason_code,
      eligibleAt: row.eligible_at.toISOString(),
    });
  }

  async recordPublicationIntent(input: RockdevDgtPublicationIntent) {
    const intent = RockdevDgtPublicationIntentSchema.parse(input);
    const { intentSha256: _intentSha256, ...unsigned } = intent;
    if (this.digest(unsigned) !== intent.intentSha256) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT publication intent digest is not canonical",
      );
    }
    const validation = await this.pool.query<{
      id: string; job_id: string; item_ordinal: number; content_sha256: string; byte_size: string;
    }>(`
      SELECT id, job_id, item_ordinal, content_sha256, byte_size
      FROM rockdev.dgt_acquisition_item_validation_evidence WHERE id = $1
    `, [intent.validationEvidenceId]);
    const binding = validation.rows[0];
    if (!binding || binding.job_id !== intent.jobId || binding.item_ordinal !== intent.itemOrdinal ||
        binding.content_sha256 !== intent.contentSha256 ||
        Number(binding.byte_size) !== intent.byteSize) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT publication intent differs from immutable validation evidence",
      );
    }
    const inserted = await this.pool.query<{
      id: string; validation_evidence_id: string; object_key: string; intent_sha256: string;
    }>(`
      INSERT INTO rockdev.dgt_acquisition_publication_intents (
        id, job_id, item_ordinal, validation_evidence_id,
        object_key, content_sha256, byte_size, intent_sha256
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (job_id, item_ordinal) DO NOTHING
      RETURNING id, validation_evidence_id, object_key, intent_sha256
    `, [intent.publicationIntentId, intent.jobId, intent.itemOrdinal,
      intent.validationEvidenceId, intent.objectKey, intent.contentSha256,
      intent.byteSize, intent.intentSha256]);
    const row = inserted.rows[0] ?? (await this.pool.query<{
      id: string; validation_evidence_id: string; object_key: string; intent_sha256: string;
    }>(`
      SELECT id, validation_evidence_id, object_key, intent_sha256
      FROM rockdev.dgt_acquisition_publication_intents
      WHERE job_id = $1 AND item_ordinal = $2
    `, [intent.jobId, intent.itemOrdinal])).rows[0];
    if (!row || row.id !== intent.publicationIntentId ||
        row.validation_evidence_id !== intent.validationEvidenceId ||
        row.object_key !== intent.objectKey || row.intent_sha256 !== intent.intentSha256) {
      throw new RockdevDgtAcquisitionError(
        "agent_submission_mismatch",
        "DGT item ordinal already has a different publication intent",
      );
    }
    return { publicationIntentId: intent.publicationIntentId, recorded: true };
  }

  async recordAgentJobEvent(input: RockdevDgtAgentJobEvent) {
    const event = RockdevDgtAgentJobEventSchema.parse(input);
    const state = event.event === "CLAIMED" || event.event === "ITEM_STARTED" || event.event === "ITEM_RESUMED"
      ? "DOWNLOADING"
      : event.event === "ITEM_VALIDATED" ? "VALIDATING"
        : event.event === "ITEM_PUBLISHED" ? "PUBLISHING" : event.event;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.lockDgtEntity(client, "job", event.jobId);
      const lockedJob = await client.query<{ queued_at: Date }>(`
        SELECT queued_at FROM rockdev.dgt_acquisition_jobs
        WHERE id = $1
      `, [event.jobId]);
      if (!lockedJob.rows[0]) {
        throw new RockdevDgtAcquisitionError("job_not_found", "DGT acquisition job was not found");
      }
      const existing = await client.query<{
        job_id: string; state: string; item_ordinal: number | null;
        evidence_sha256: string; failure_code: string | null; occurred_at: Date;
      }>(`
        SELECT job_id, state::text, item_ordinal, evidence_sha256, failure_code, occurred_at
        FROM rockdev.dgt_acquisition_job_events WHERE id = $1
      `, [event.eventId]);
      if (existing.rows[0]) {
        const row = existing.rows[0];
        if (row.job_id !== event.jobId || row.state !== state ||
            row.item_ordinal !== (event.itemOrdinal ?? null) ||
            row.evidence_sha256 !== event.evidenceSha256 ||
            row.failure_code !== (event.sanitizedFailureCode ?? null) ||
            row.occurred_at.getTime() !== Date.parse(event.occurredAt)) {
          throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "DGT agent event UUID conflicts");
        }
        await client.query("COMMIT");
        return { eventId: event.eventId, recorded: true };
      }
      const occurredAt = Date.parse(event.occurredAt);
      if (occurredAt < lockedJob.rows[0].queued_at.getTime() - 1_000 ||
          occurredAt > Date.now() + 60_000) {
        throw new RockdevDgtAcquisitionError(
          "agent_submission_mismatch",
          "DGT agent event time is outside the job lifetime",
        );
      }
      const latest = await client.query<{ state: RockdevDgtAcquisitionJob["state"] }>(`
        SELECT state FROM rockdev.dgt_acquisition_job_events
        WHERE job_id = $1
        ORDER BY occurred_at DESC, recorded_at DESC, id DESC LIMIT 1
      `, [event.jobId]);
      const current = latest.rows[0]?.state;
      const allowed =
        event.event === "CLAIMED"
          ? ["QUEUED", "DOWNLOADING", "VALIDATING", "PUBLISHING"].includes(current ?? "")
          : event.event === "ITEM_STARTED" || event.event === "ITEM_RESUMED"
            ? ["DOWNLOADING", "VALIDATING", "PUBLISHING"].includes(current ?? "")
            : event.event === "ITEM_VALIDATED"
              ? ["DOWNLOADING", "VALIDATING"].includes(current ?? "")
              : event.event === "ITEM_PUBLISHED"
                ? ["VALIDATING", "PUBLISHING"].includes(current ?? "")
                : event.event === "CANCELLED"
                  ? current === "CANCEL_REQUESTED"
                  : event.event === "FAILED" || event.event === "QUARANTINED"
                    ? ["QUEUED", "DOWNLOADING", "VALIDATING", "PUBLISHING"].includes(current ?? "")
                    : false;
      if (!allowed) {
        throw new RockdevDgtAcquisitionError(
          "invalid_job_transition",
          `agent event ${event.event} is not allowed from ${current ?? "unknown"}`,
        );
      }
      if (event.event === "CLAIMED") {
        const claim = await client.query<{
          valid: boolean; claim_sha256: string; worker_instance_id: string;
        }>(`
          SELECT claim.job_id = $2 AND GREATEST(claim.lease_expires_at,
                   coalesce(max(heartbeat.lease_expires_at), claim.lease_expires_at))
                   > $3::timestamptz AS valid,
                 claim.claim_sha256,
                 claim.worker_instance_id
          FROM rockdev.dgt_acquisition_claims claim
          LEFT JOIN rockdev.dgt_acquisition_claim_heartbeats heartbeat
            ON heartbeat.claim_id = claim.id
          WHERE claim.id = $1
          GROUP BY claim.id
        `, [event.claimId, event.jobId, event.occurredAt]);
        const binding = claim.rows[0];
        const expectedEvidenceSha256 = binding && this.digest({
          eventId: event.eventId,
          jobId: event.jobId,
          event: event.event,
          occurredAt: event.occurredAt,
          evidence: {
            claimSha256: binding.claim_sha256,
            workerInstanceId: binding.worker_instance_id,
          },
        });
        if (binding?.valid !== true || expectedEvidenceSha256 !== event.evidenceSha256) {
          throw new RockdevDgtAcquisitionError(
            "agent_submission_mismatch",
            "DGT CLAIMED event does not bind the active immutable database claim",
          );
        }
      }
      if (event.itemOrdinal !== undefined) {
        const item = await client.query<{ valid: boolean; previous_complete: boolean }>(`
          SELECT EXISTS (
                   SELECT 1
                   FROM rockdev.dgt_acquisition_jobs job
                   JOIN rockdev.dgt_acquisition_inventory inventory
                     ON inventory.preview_id = job.preview_id
                   WHERE job.id = $1 AND inventory.ordinal = $2
                 ) AS valid,
                 NOT EXISTS (
                   SELECT 1
                   FROM generate_series(0, $2 - 1) ordinal
                   WHERE NOT EXISTS (
                     SELECT 1 FROM rockdev.dgt_acquisition_publication_intents publication
                     WHERE publication.job_id = $1 AND publication.item_ordinal = ordinal
                   )
                 ) AS previous_complete
        `, [event.jobId, event.itemOrdinal]);
        const incremental=(await client.query(`SELECT 1 FROM rockdev.dgt_pipeline_claims p
          JOIN rockdev.dgt_acquisition_claims c ON c.id=p.claim_id WHERE c.job_id=$1
          AND c.id=(SELECT id FROM rockdev.dgt_acquisition_claims WHERE job_id=$1 ORDER BY claimed_at DESC,id DESC LIMIT 1)`,[event.jobId])).rowCount;
        if (!item.rows[0]?.valid || !item.rows[0].previous_complete&&!incremental) {
          throw new RockdevDgtAcquisitionError(
            "agent_submission_mismatch",
            "DGT item event is outside the frozen sequential inventory",
          );
        }
      }
      if (event.event === "ITEM_VALIDATED" || event.event === "ITEM_PUBLISHED") {
        const evidenceTable = event.event === "ITEM_VALIDATED"
          ? "dgt_acquisition_item_validation_evidence"
          : "dgt_acquisition_publication_intents";
        const evidence = await client.query<{ present: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM rockdev.${evidenceTable}
            WHERE job_id = $1 AND item_ordinal = $2
          ) AS present
        `, [event.jobId, event.itemOrdinal]);
        if (evidence.rows[0]?.present !== true) {
          throw new RockdevDgtAcquisitionError(
            "agent_submission_mismatch",
            `${event.event} requires its immutable item evidence first`,
          );
        }
      }
      await client.query(`
        INSERT INTO rockdev.dgt_acquisition_job_events (
          id, job_id, state, item_ordinal, evidence_sha256,
          failure_code, actor_service, occurred_at
        ) VALUES ($1,$2,$3::rockdev.dgt_acquisition_job_state,$4,$5,$6,'rockdev.dgt.worker',$7)
      `, [event.eventId, event.jobId, state, event.itemOrdinal ?? null,
        event.evidenceSha256, event.sanitizedFailureCode ?? null, event.occurredAt]);
      if(event.event==='ITEM_PUBLISHED')await client.query('DELETE FROM rockdev.dgt_staging_reservations WHERE job_id=$1 AND item_ordinal=$2',[event.jobId,event.itemOrdinal]);
      await client.query("COMMIT");
      return { eventId: event.eventId, recorded: true };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async publishReceipt(input: RockdevDgtAcquisitionReceipt) {
    const receipt = RockdevDgtAcquisitionReceiptSchema.parse(input);
    const { receiptSha256: _receiptSha256, ...unsignedReceipt } = receipt;
    if (this.digest(unsignedReceipt) !== receipt.receiptSha256) {
      throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "receipt digest is not canonical");
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.lockDgtEntity(client, "job", receipt.jobId);
      const job = await client.query<{
        preview_id: string; inventory_sha256: string; policy_set_sha256: string;
        agent_image_digest: string; catalog_sha256: string; credential_version: string;
        inventory_count: string;
      }>(`
        SELECT job.preview_id, job.inventory_sha256, job.policy_set_sha256,
               job.agent_image_digest, preview.catalog_sha256,
               credential.credential_version,
               (SELECT count(*) FROM rockdev.dgt_acquisition_inventory inventory
                 WHERE inventory.preview_id=job.preview_id)::text AS inventory_count
        FROM rockdev.dgt_acquisition_jobs job
        JOIN rockdev.dgt_acquisition_previews preview ON preview.id = job.preview_id
        LEFT JOIN rockdev.dgt_acquisition_credential_bindings credential ON credential.job_id = job.id
        WHERE job.id = $1
      `, [receipt.jobId]);
      const binding = job.rows[0];
      if (!binding || binding.preview_id !== receipt.previewId ||
          binding.inventory_sha256 !== receipt.inventorySha256 ||
          binding.catalog_sha256 !== receipt.catalogSha256 ||
          (receipt.schemaVersion===2&&Number(binding.credential_version) !== receipt.credentialVersion)) {
        throw new RockdevDgtAcquisitionError(
          "agent_submission_mismatch",
          "receipt differs from the immutable acquisition job",
        );
      }
      // Exact historical receipts remain replayable after another image release.
      // A new completion must bind the currently configured, explicitly approved
      // equivalent reader, without rewriting the frozen job or source policies.
      const existing = await client.query<{ receipt_sha256: string }>(
        "SELECT receipt_sha256 FROM rockdev.dgt_acquisition_receipts WHERE job_id=$1", [receipt.jobId],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].receipt_sha256 !== receipt.receiptSha256)
          throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "job already has a different receipt");
        await client.query("COMMIT");
        return receipt;
      }
      const execution = await this.executionPolicyBinding(client, binding.preview_id, binding);
      if (execution.policySetSha256 !== receipt.policySetSha256 ||
          execution.agentImageDigest !== receipt.agentImageDigest) {
        throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "receipt differs from the approved execution policy");
      }
      const published = await client.query<{
        collection_id: string; item_id: string; asset_key: string;
        stable_metadata_sha256: string; byte_size: string; content_sha256: string;
        object_key: string; gdal_profile: string; validated_at: Date;
        account_id:string|null;credential_version:string|null;
      }>(`
        SELECT inventory.collection_id, inventory.item_id, inventory.asset_key,
               inventory.stable_metadata_sha256, validation.byte_size,
               validation.content_sha256, publication.object_key,
               validation.gdal_profile, validation.validated_at,
               validation.account_id,validation.credential_version
        FROM rockdev.dgt_acquisition_inventory inventory
        JOIN rockdev.dgt_acquisition_item_validation_evidence validation
          ON validation.job_id = $1 AND validation.item_ordinal = inventory.ordinal
        JOIN rockdev.dgt_acquisition_publication_intents publication
          ON publication.job_id = $1 AND publication.item_ordinal = inventory.ordinal
        WHERE inventory.preview_id = $2
        ORDER BY inventory.ordinal
      `, [receipt.jobId, receipt.previewId]);
      const expectedObjects = published.rows.map((row) => ({
        collectionId: row.collection_id,
        itemId: row.item_id,
        assetKey: row.asset_key,
        sourceMetadataSha256: row.stable_metadata_sha256,
        byteSize: Number(row.byte_size),
        sha256: row.content_sha256,
        objectKey: row.object_key,
        gdalProfile: row.gdal_profile,
        validatedAt: row.validated_at.toISOString(),
        ...(receipt.schemaVersion===3?{accountId:row.account_id??LEGACY_DGT_ACCOUNT_ID,
          credentialVersion:Number(row.credential_version??binding.credential_version)}:{}),
      }));
      if (expectedObjects.length !== Number(binding.inventory_count) ||
          canonicalJson(expectedObjects) !== canonicalJson(receipt.objects)) {
        throw new RockdevDgtAcquisitionError(
          "agent_submission_mismatch",
          "receipt objects differ from validated atomic publication intents",
        );
      }
      const inserted = await client.query<{ receipt_sha256: string }>(`
        INSERT INTO rockdev.dgt_acquisition_receipts (
          id, job_id, schema_version, contract, receipt, receipt_sha256,
          total_bytes, completed_at
        ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
        ON CONFLICT (job_id) DO NOTHING
        RETURNING receipt_sha256
      `, [randomUUID(), receipt.jobId,receipt.schemaVersion, receipt.contract, JSON.stringify(receipt),
        receipt.receiptSha256, receipt.totalBytes, receipt.completedAt]);
      const retainedReceiptSha256 = inserted.rows[0]?.receipt_sha256 ??
        (await client.query<{ receipt_sha256: string }>(
          "SELECT receipt_sha256 FROM rockdev.dgt_acquisition_receipts WHERE job_id = $1",
          [receipt.jobId],
        )).rows[0]!.receipt_sha256;
      if (retainedReceiptSha256 !== receipt.receiptSha256) {
        throw new RockdevDgtAcquisitionError("agent_submission_mismatch", "job already has a different receipt");
      }
      const completedEvidenceSha256 = this.digest({
        kind: "RECEIPT_ACCEPTED",
        jobId: receipt.jobId,
        receiptSha256: receipt.receiptSha256,
      });
      const completion = await client.query<{ id: string }>(`
        INSERT INTO rockdev.dgt_acquisition_job_events (
          id, job_id, state, evidence_sha256, actor_service, occurred_at
        ) SELECT $1, $2, 'COMPLETED', $3, 'rockdev.dgt.worker', $4
        WHERE NOT EXISTS (
          SELECT 1 FROM rockdev.dgt_acquisition_job_events
          WHERE job_id = $2 AND state = 'COMPLETED'
        )
        RETURNING id
      `, [randomUUID(), receipt.jobId, completedEvidenceSha256, receipt.completedAt]);
      if (completion.rows[0]) {
        await this.enqueue(client, receipt.jobId, "dgt.acquisition.completed", {
          jobId: receipt.jobId,
          receiptSha256: receipt.receiptSha256,
          totalBytes: receipt.totalBytes,
        });
      }
      await client.query("COMMIT");
      return receipt;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async executionPolicyBinding(
    client: Pick<DatabasePool, "query">,
    previewId: string,
    binding: { policy_set_sha256: string; agent_image_digest: string },
    imageDigest = this.agentImageDigest,
  ) {
    const rows = await client.query<PolicyDbRow>(`
      SELECT DISTINCT policy.id, policy.collection_key, policy.provider_collection_id,
             policy.provider_catalog_sha256, policy.allowed_asset_keys, policy.allowed_origins,
             policy.allowed_path_prefixes, policy.gdal_profile, policy.license_sha256,
             policy.attribution, policy.agent_image_digest, policy.policy_sha256,
             policy.approved_at, policy.approved_by, policy.approval_evidence
      FROM rockdev.dgt_acquisition_inventory inventory
      JOIN rockdev.dgt_acquisition_previews preview ON preview.id = inventory.preview_id
      JOIN rockdev.dgt_collection_snapshots collection
        ON collection.catalog_snapshot_id = preview.catalog_snapshot_id
       AND collection.provider_collection_id = inventory.collection_id
      JOIN rockdev.dgt_collection_policies policy ON policy.id = collection.matched_policy_id
      WHERE inventory.preview_id = $1 ORDER BY policy.collection_key
    `, [previewId]);
    const original = rows.rows.map(row => RockdevDgtCollectionPolicySchema.parse(this.policyRecord(row)));
    if (!original.length || this.digest(original.map(policy => policy.policySha256)) !== binding.policy_set_sha256 ||
        original.some(policy => policy.agentImageDigest !== binding.agent_image_digest)) {
      throw new RockdevDgtAcquisitionError("policy_drift", "frozen acquisition policies differ from their job binding");
    }
    const agentImageDigest = imageDigest ?? binding.agent_image_digest;
    const policies = [];
    // Resolve lazily: the release-policy service also uses this service to read
    // retained policy records. No policy is inferred from an image tag or label.
    const { dgtPolicyForImage } = await import("./dgt-release-policy-service.js");
    for (const policy of original) {
      const resolved = policy.agentImageDigest === agentImageDigest ? policy :
        await dgtPolicyForImage(this.pool, policy.policyId, agentImageDigest, client);
      if (!resolved) throw new RockdevDgtAcquisitionError("policy_drift", "acquisition image has no approved equivalent policy chain");
      policies.push(resolved);
    }
    return { policies, agentImageDigest, policySetSha256: this.digest(policies.map(policy => policy.policySha256)) };
  }

  private async approvedImageQuarantine(client: Pick<DatabasePool, "query">, agentImageDigest: string | undefined) {
    if (!agentImageDigest) return undefined;
    // A reviewed equivalent image may repair either a stale image binding or
    // the native LAS reader itself. Retry once per approved image, retaining
    // the original bytes and requiring full native validation again. Other
    // quarantines, cancellations and paused/out-of-plan cells stay untouched.
    const candidates = await client.query<{ id: string; event_id: string; preview_id: string;
      policy_set_sha256: string; agent_image_digest: string; failure_code: string }>(`${scanningEligibleAcquisitionIdsCtes}
      SELECT job.id,latest.id event_id,job.preview_id,job.policy_set_sha256,job.agent_image_digest,latest.failure_code
      FROM rockdev.dgt_acquisition_jobs job
      JOIN LATERAL (SELECT id,state,failure_code FROM rockdev.dgt_acquisition_job_events
        WHERE job_id=job.id ORDER BY occurred_at DESC,recorded_at DESC,id DESC LIMIT 1) latest ON true
      WHERE latest.state='QUARANTINED' AND latest.failure_code IN ('policy_binding_mismatch','pdal_rejected')
        AND ${scanningCurrentAcquisitionJobSql('job.id')}
        AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='ACQUISITION' AND r.job_id=job.id)
        AND job.agent_image_digest<>$1
        AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_outbox recovered
          WHERE recovered.aggregate_id=job.id AND recovered.event_kind='dgt.job.resumed'
            AND recovered.payload->>'reasonCode'='approved_image_equivalence'
            AND recovered.payload->>'agentImageDigest'=$1)
        AND NOT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells cell
          LEFT JOIN eligible_ids eligible ON eligible.id=cell.id
          WHERE cell.acquisition_job_id=job.id AND eligible.id IS NULL)
        AND NOT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells cell
          JOIN rockdev.national_processing_control control ON control.territory='MAINLAND'
          WHERE cell.acquisition_job_id=job.id AND control.paused)
      ORDER BY job.queued_at,job.id LIMIT 16`, [agentImageDigest]);
    for (const row of candidates.rows) {
      try {
        const execution = await this.executionPolicyBinding(client, row.preview_id, row, agentImageDigest);
        if (row.failure_code === 'pdal_rejected' &&
            execution.policies.some(policy => policy.gdalProfile !== 'DGT_LAZ_14_V1')) continue;
        return { jobId: row.id, eventId: row.event_id, execution };
      } catch (error) {
        if (!(error instanceof RockdevDgtAcquisitionError) || error.code !== "policy_drift") throw error;
      }
    }
    return undefined;
  }

  private async lockDgtEntity(
    client: PoolClient,
    entity: "job" | "preview",
    id: string,
  ): Promise<void> {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`rockdev:dgt:${entity}:${id}`],
    );
  }

  private async loadPreview(
    queryable: Pick<DatabasePool, "query"> | PoolClient,
    previewId: string,
  ): Promise<RockdevDgtPreview | undefined> {
    const result = await queryable.query<PreviewDbRow>(`
      SELECT preview.id, preview.actor_user_id, preview.request_sha256,
             ST_AsGeoJSON(preview.geometry)::text AS geometry,
             preview.polygon_area_square_metres, preview.envelope_area_square_metres,
             preview.collection_keys, preview.catalog_sha256, preview.policy_set_sha256,
             preview.inventory_sha256, preview.estimated_bytes, preview.created_at, preview.expires_at
      FROM rockdev.dgt_acquisition_previews preview WHERE preview.id = $1
    `, [previewId]);
    const row = result.rows[0];
    if (!row) return undefined;
    const inventory = await queryable.query<{
      ordinal: number;
      collection_id: string;
      item_id: string;
      footprint: string;
      asset_key: string;
      stable_metadata_sha256: string;
      estimated_bytes: string;
    }>(`
      SELECT ordinal, collection_id, item_id, ST_AsGeoJSON(footprint,17)::text AS footprint,
             asset_key, stable_metadata_sha256, estimated_bytes
      FROM rockdev.dgt_acquisition_inventory WHERE preview_id = $1 ORDER BY ordinal
    `, [previewId]);
    const policy = await queryable.query<{ attribution: string[]; license_sha256: string[] }>(`
      SELECT array_agg(DISTINCT policy.attribution ORDER BY policy.attribution) AS attribution,
             array_agg(DISTINCT policy.license_sha256 ORDER BY policy.license_sha256) AS license_sha256
      FROM rockdev.dgt_acquisition_previews preview
      JOIN rockdev.dgt_collection_snapshots collection
        ON collection.catalog_snapshot_id = preview.catalog_snapshot_id
      JOIN rockdev.dgt_collection_policies policy ON policy.id = collection.matched_policy_id
      WHERE preview.id = $1
        AND preview.collection_keys ? policy.collection_key
    `, [previewId]);
    return RockdevDgtPreviewSchema.parse({
      previewId: row.id,
      state: "READY",
      geometry: JSON.parse(row.geometry),
      polygonAreaSquareMetres: row.polygon_area_square_metres,
      envelopeAreaSquareMetres: row.envelope_area_square_metres,
      collections: row.collection_keys,
      inventory: inventory.rows.map((item) => ({
        ordinal: item.ordinal,
        collectionId: item.collection_id,
        itemId: item.item_id,
        footprint: JSON.parse(item.footprint),
        assetKey: item.asset_key,
        stableMetadataSha256: item.stable_metadata_sha256,
        estimatedBytes: Number(item.estimated_bytes),
      })),
      inventorySha256: row.inventory_sha256,
      estimatedBytes: Number(row.estimated_bytes),
      catalogSha256: row.catalog_sha256,
      policySetSha256: row.policy_set_sha256,
      attribution: policy.rows[0]?.attribution ?? [],
      licenseSha256: policy.rows[0]?.license_sha256 ?? [],
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
    });
  }

  private jobQuery(): string {
    return `SELECT job.id, job.preview_id, job.inventory_sha256, job.queued_at,
      latest.state, inventory.item_count, progress.completed_item_count,
      progress.actual_bytes,
      progress.started_at, progress.completed_at, latest.failure_code
      FROM rockdev.dgt_acquisition_jobs job
      JOIN LATERAL (
        SELECT event.state, event.failure_code FROM rockdev.dgt_acquisition_job_events event
        WHERE event.job_id = job.id ORDER BY event.occurred_at DESC, event.recorded_at DESC, event.id DESC LIMIT 1
      ) latest ON true
      JOIN LATERAL (
        SELECT count(*)::text AS item_count FROM rockdev.dgt_acquisition_inventory item
        WHERE item.preview_id = job.preview_id
      ) inventory ON true
      JOIN LATERAL (
        SELECT
          (SELECT count(*)::text
           FROM rockdev.dgt_acquisition_publication_intents publication
           WHERE publication.job_id = job.id) AS completed_item_count,
          (SELECT coalesce(sum(validation.byte_size),0)::text
           FROM rockdev.dgt_acquisition_item_validation_evidence validation
           WHERE validation.job_id = job.id) AS actual_bytes,
          (SELECT min(event.occurred_at)
           FROM rockdev.dgt_acquisition_job_events event
           WHERE event.job_id = job.id AND event.state = 'DOWNLOADING') AS started_at,
          (SELECT max(event.occurred_at)
           FROM rockdev.dgt_acquisition_job_events event
           WHERE event.job_id = job.id AND event.state = 'COMPLETED') AS completed_at
      ) progress ON true`;
  }

  private jobRecord(row: JobDbRow): RockdevDgtAcquisitionJob {
    return RockdevDgtAcquisitionJobSchema.parse({
      jobId: row.id,
      previewId: row.preview_id,
      inventorySha256: row.inventory_sha256,
      state: row.state,
      itemCount: Number(row.item_count),
      completedItemCount: Number(row.completed_item_count),
      actualBytes: Number(row.actual_bytes),
      queuedAt: row.queued_at.toISOString(),
      ...(row.started_at ? { startedAt: row.started_at.toISOString() } : {}),
      ...(row.completed_at ? { completedAt: row.completed_at.toISOString() } : {}),
      ...(row.failure_code ? { failureCode: row.failure_code } : {}),
    });
  }

  private async enqueue(client: PoolClient, aggregateId: string, eventKind: string, payload: unknown) {
    const eventId = randomUUID();
    await client.query(`
      INSERT INTO rockdev.dgt_acquisition_outbox (
        event_id, aggregate_id, event_kind, payload, payload_sha256
      ) VALUES ($1,$2,$3,$4::jsonb,$5)
      ON CONFLICT (event_id) DO NOTHING
    `, [eventId, aggregateId, eventKind, JSON.stringify(payload), this.digest(payload)]);
  }

  private policyRecord(policy: PolicyDbRow) {
    return {
      policyId: policy.id,
      collectionKey: policy.collection_key,
      collectionId: policy.provider_collection_id,
      providerCatalogSha256: policy.provider_catalog_sha256,
      allowedAssetKeys: policy.allowed_asset_keys,
      allowedOrigins: policy.allowed_origins,
      allowedPathPrefixes: policy.allowed_path_prefixes,
      gdalProfile: policy.gdal_profile,
      licenseSha256: policy.license_sha256,
      attribution: policy.attribution,
      agentImageDigest: policy.agent_image_digest,
      policySha256: policy.policy_sha256,
      approvedAt: policy.approved_at.toISOString(),
      approvedBy: policy.approved_by,
      ...(policy.approval_evidence ? { approvalEvidence: policy.approval_evidence } : {}),
    };
  }

  private digest(value: unknown): string {
    return createHash("sha256").update(canonicalJson(value)).digest("hex");
  }
}
