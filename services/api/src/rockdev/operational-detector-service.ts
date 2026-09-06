import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  ROCKDEV_ARRABIDA_DETECTOR_SOURCE,
  RockdevCompactCnnModelSchema,
  RockdevDetectorCandidateReviewV2RequestSchema,
  RockdevDetectorCandidateReviewV2ResponseSchema,
  RockdevDetectorCandidatesResponseSchema,
  RockdevDetectorCorrectionRequestSchema,
  RockdevDetectorCorrectionResponseSchema,
  RockdevDetectorEvidenceCompletionRequestSchema,
  RockdevDetectorEvidenceCompletionResponseSchema,
  RockdevDetectorEvidenceIntentRequestSchema,
  RockdevDetectorEvidenceIntentResponseSchema,
  RockdevDetectorFeatureBatchSchema,
  RockdevDetectorJobEventSchema,
  RockdevDetectorModelPublicationSchema,
  RockdevDetectorPublishedJobSchema,
  RockdevDetectorRolloutEvidenceSchema,
  RockdevDetectorSourceApprovalResponseSchema,
  RockdevDetectorSourceApprovalV2RequestSchema,
  RockdevDetectorSourceRegistrationSchema,
  RockdevDetectorSourcesResponseSchema,
  RockdevDetectorStatusResponseSchema,
  RockdevDetectorTrainingSnapshotPageSchema,
  TerrainDetectorJobV3Schema,
  UuidSchema,
  rockdevCompactCnnProbability,
  type RockdevDetectorCandidateKind,
  type RockdevDetectorMapCandidateKind,
  type RockdevDetectorCandidateReviewV2Request,
  type RockdevDetectorCandidateReviewV2Response,
  type RockdevDetectorCandidatesResponse,
  type RockdevDetectorCorrectionRequest,
  type RockdevDetectorCorrectionResponse,
  type RockdevDetectorEvidenceCompletionResponse,
  type RockdevDetectorEvidenceIntentRequest,
  type RockdevDetectorEvidenceIntentResponse,
  type RockdevDetectorFeatureBatch,
  type RockdevDetectorJobEvent,
  type RockdevDetectorModelPublication,
  type RockdevDetectorPublishedJob,
  type RockdevDetectorRolloutEvidence,
  type RockdevDetectorSourceApprovalV2Request,
  type RockdevDetectorSourceRegistration,
  type RockdevDetectorSourcesResponse,
  type RockdevDetectorStatusResponse,
  type RockdevDetectorTrainingSnapshotPage,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import {
  RockdevMediaGatewayRejection,
  type RockdevMediaGateway,
} from "./photo-service.js";

const FIELD_DISTANCE_METRES = 50;
const MAXIMUM_GPS_AGE_MS = 10 * 60 * 1_000;
const MAXIMUM_CAPTURE_DISTANCE_MS = 30 * 60 * 1_000;
const UPLOAD_TTL_MS = 15 * 60 * 1_000;
const TRAINING_PAGE_SIZE = 100;

export type OperationalDetectorErrorCode =
  | "source_not_found"
  | "source_registration_conflict"
  | "source_approval_conflict"
  | "run_not_found"
  | "feature_batch_conflict"
  | "feature_integrity_mismatch"
  | "job_event_conflict"
  | "candidate_not_found"
  | "candidate_not_reviewable"
  | "candidate_features_missing"
  | "candidate_resolved"
  | "review_conflict"
  | "evidence_not_found"
  | "evidence_not_owned"
  | "evidence_conflict"
  | "evidence_expired"
  | "evidence_terminal"
  | "evidence_verification_failed"
  | "evidence_gateway_unavailable"
  | "gps_observation_stale"
  | "gps_observation_future"
  | "gps_too_far"
  | "photo_time_mismatch"
  | "correction_not_found"
  | "correction_conflict"
  | "snapshot_not_found"
  | "model_publication_conflict"
  | "model_integrity_mismatch";

export class RockdevOperationalDetectorError extends Error {
  constructor(readonly code: OperationalDetectorErrorCode, message: string) {
    super(message);
  }
}

export interface DetectorCandidateQuery {
  west: number;
  south: number;
  east: number;
  north: number;
  kind?: RockdevDetectorMapCandidateKind;
  minimumScore?: number;
  status?: "UNREVIEWED" | "CONFIRMED" | "NEGATIVE" | "MODEL_PREDICTED" |
    "CLIFF_CONTEXT" | "TALUS_CONTEXT";
  limit: number;
  offset: number;
}

interface EvidenceIntentRow {
  id: string;
  candidate_id: string | null;
  candidate_v4_id: string | null;
  actor_user_id: string;
  mutation_id: string;
  request_sha256: string;
  original_file_name: string;
  staged_object_key: string;
  expected_sha256: string;
  expected_byte_size: string;
  expected_mime_type: string;
  expected_width: number;
  expected_height: number;
  captured_at: Date;
  expires_at: Date;
}

interface EvidencePhotoRow {
  id: string;
  upload_intent_id: string;
  candidate_id: string | null;
  candidate_v4_id: string | null;
  blob_id: string;
  uploader_user_id: string;
  captured_at: Date;
  canonical_pixel_sha256: string;
  pixel_decoder_sha256: string;
  verified_at: Date;
}

interface ReviewCandidateRow {
  id: string;
  run_id: string;
  region_id: string;
  candidate_kind: RockdevDetectorCandidateKind;
  longitude: number;
  latitude: number;
  feature_sha256: string | null;
}

interface ReviewCandidateV4Row {
  id: string;
  run_id: string;
  area_place_id: string;
  area_geometry_revision: string;
  longitude: number;
  latitude: number;
  feature_sha256: string | null;
}

export class RockdevOperationalDetectorService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly detectorSubjectUserId: string,
    private readonly mediaGateway?: RockdevMediaGateway,
    private readonly now: () => Date = () => new Date(),
    private readonly lnegExperimentEnabled = false,
    private readonly detectorGenerationEnabled = false,
  ) {}

  async registerSource(input: RockdevDetectorSourceRegistration): Promise<{
    sourceReleaseId: string;
    replayed: boolean;
    approved: boolean;
    registeredAt: string;
  }> {
    const source = RockdevDetectorSourceRegistrationSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-source:${source.sourceReleaseId}`],
      );
      const existing = await client.query<{
        region_id: string;
        provider: string;
        dataset: string;
        manifest_sha256: string;
        first_observed_at: Date;
        recorded_at: Date;
      }>(
        `SELECT region_id, provider, dataset, manifest_sha256,
                first_observed_at, recorded_at
         FROM rockdev.geospatial_source_releases WHERE id = $1`,
        [source.sourceReleaseId],
      );
      if (!existing.rows[0]) {
        await client.query(
          `INSERT INTO rockdev.geospatial_source_releases (
             id, region_id, provider, dataset, manifest_sha256, first_observed_at
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            source.sourceReleaseId,
            source.regionId,
            source.provider,
            source.dataset,
            source.sourceManifest.sha256,
            source.firstObservedAt,
          ],
        );
      } else if (
        existing.rows[0].region_id !== source.regionId ||
        existing.rows[0].provider !== source.provider ||
        existing.rows[0].dataset !== source.dataset ||
        existing.rows[0].manifest_sha256 !== source.sourceManifest.sha256 ||
        existing.rows[0].first_observed_at.getTime() !== new Date(source.firstObservedAt).getTime()
      ) {
        throw new RockdevOperationalDetectorError(
          "source_registration_conflict",
          "source release is already bound to different immutable provenance",
        );
      }

      const existingRegistration = await client.query<{
        map_catalog_version: string;
        source_manifest_sha256: string;
        registered_at: Date;
      }>(
        `SELECT map_catalog_version, source_manifest_sha256, registered_at
         FROM rockdev.detector_source_registrations
         WHERE source_release_id = $1`,
        [source.sourceReleaseId],
      );
      const replayed = existingRegistration.rows[0] !== undefined;
      if (!existingRegistration.rows[0]) {
        await client.query(
          `INSERT INTO rockdev.detector_source_registrations (
             source_release_id, map_catalog_version, source_manifest_sha256
           ) VALUES ($1, $2, $3)`,
          [source.sourceReleaseId, source.mapCatalogVersion, source.sourceManifest.sha256],
        );
      } else if (
        existingRegistration.rows[0].map_catalog_version !== source.mapCatalogVersion ||
        existingRegistration.rows[0].source_manifest_sha256 !== source.sourceManifest.sha256
      ) {
        throw new RockdevOperationalDetectorError(
          "source_registration_conflict",
          "detector source is already bound to another map catalog or manifest",
        );
      }

      const bindings = [
        { kind: "SOURCE_MANIFEST", value: source.sourceManifest },
        { kind: "LIDAR_COG", value: source.lidarCog },
        { kind: "LAND_AOI", value: source.landAoi },
      ] as const;
      for (const binding of bindings) {
        await client.query(
          `INSERT INTO rockdev.detector_source_artifacts (
             source_release_id, artifact_kind, file_name, sha256, byte_size
           ) VALUES ($1, $2::rockdev.detector_source_artifact_kind, $3, $4, $5)
           ON CONFLICT (source_release_id, artifact_kind) DO NOTHING`,
          [
            source.sourceReleaseId,
            binding.kind,
            binding.value.fileName,
            binding.value.sha256,
            binding.value.byteSize,
          ],
        );
      }
      const stored = await client.query<{
        artifact_kind: string;
        file_name: string;
        sha256: string;
        byte_size: string;
        registered_at: Date;
      }>(
        `SELECT artifact_kind, file_name, sha256, byte_size, registered_at
         FROM rockdev.detector_source_artifacts
         WHERE source_release_id = $1 ORDER BY artifact_kind`,
        [source.sourceReleaseId],
      );
      if (stored.rows.length !== 3 || bindings.some((binding) => {
        const row = stored.rows.find((candidate) => candidate.artifact_kind === binding.kind);
        return !row || row.file_name !== binding.value.fileName ||
          row.sha256 !== binding.value.sha256 || Number(row.byte_size) !== binding.value.byteSize;
      })) {
        throw new RockdevOperationalDetectorError(
          "source_registration_conflict",
          "source artifact binding conflicts with retained evidence",
        );
      }
      if (!replayed) {
        await this.audit(client, "rockdev.detector.source_registered", source.sourceReleaseId, {
          manifestSha256: source.sourceManifest.sha256,
          lidarCogSha256: source.lidarCog.sha256,
          landAoiSha256: source.landAoi.sha256,
          mapCatalogVersion: source.mapCatalogVersion,
        });
      }
      const approval = await client.query<{ approved: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM rockdev.geospatial_source_approvals
           WHERE source_release_id = $1
         ) AS approved`,
        [source.sourceReleaseId],
      );
      await client.query("COMMIT");
      return {
        sourceReleaseId: source.sourceReleaseId,
        replayed,
        approved: approval.rows[0]?.approved === true,
        registeredAt: (
          existingRegistration.rows[0]?.registered_at ??
          stored.rows[0]?.registered_at ??
          this.now()
        ).toISOString(),
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async approveRegisteredSource(
    actorUserId: string,
    input: RockdevDetectorSourceApprovalV2Request,
    authorizationEvidence?: {
      credentialKind: "BEARER" | "BROWSER_SESSION" | "MACHINE_DELEGATION";
      providerDecisionId: string;
      providerDecisionSha256: string;
    },
  ) {
    const request = RockdevDetectorSourceApprovalV2RequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-source-approval:${request.sourceReleaseId}`],
      );
      const source = await client.query<{ manifest_sha256: string }>(
        "SELECT manifest_sha256 FROM rockdev.geospatial_source_releases WHERE id = $1",
        [request.sourceReleaseId],
      );
      if (!source.rows[0]) {
        throw new RockdevOperationalDetectorError(
          "source_not_found",
          "registered detector source was not found",
        );
      }
      if (source.rows[0].manifest_sha256 !== request.manifestSha256) {
        throw new RockdevOperationalDetectorError(
          "source_approval_conflict",
          "approval digest differs from the registered source manifest",
        );
      }
      const existing = await client.query<{ id: string; approved_at: Date }>(
        `SELECT id, approved_at FROM rockdev.geospatial_source_approvals
         WHERE source_release_id = $1`,
        [request.sourceReleaseId],
      );
      let approval = existing.rows[0];
      const replayed = approval !== undefined;
      if (!approval) {
        const inserted = await client.query<{ id: string; approved_at: Date }>(
          `INSERT INTO rockdev.geospatial_source_approvals (
             source_release_id, approved_by, reason
           ) VALUES ($1, $2, $3) RETURNING id, approved_at`,
          [request.sourceReleaseId, actorUserId, request.reason],
        );
        approval = inserted.rows[0]!;
        await client.query(
          `INSERT INTO rockdev.audit_events (
             actor_user_id, action, target_type, target_id, detail
           ) VALUES ($1, 'rockdev.detector.source_approved',
                     'rockdev.geospatial_source_release', $2, $3::jsonb)`,
          [actorUserId, request.sourceReleaseId, JSON.stringify({
            reason: request.reason,
            manifestSha256: request.manifestSha256,
            ...(authorizationEvidence ? {
              authorizationCredentialKind: authorizationEvidence.credentialKind,
              providerDecisionId: authorizationEvidence.providerDecisionId,
              providerDecisionSha256: authorizationEvidence.providerDecisionSha256,
            } : {}),
          })],
        );
      }
      await client.query("COMMIT");
      return RockdevDetectorSourceApprovalResponseSchema.parse({
        approvalId: approval.id,
        sourceReleaseId: request.sourceReleaseId,
        approvedAt: approval.approved_at.toISOString(),
        replayed,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async importFeatureBatch(input: RockdevDetectorFeatureBatch): Promise<{
    batchId: string;
    imported: number;
    replayed: boolean;
  }> {
    const batch = RockdevDetectorFeatureBatchSchema.parse(input);
    const { payloadSha256: _declared, ...payload } = batch;
    const actualPayloadSha256 = sha256Canonical(payload);
    if (actualPayloadSha256 !== batch.payloadSha256) {
      throw new RockdevOperationalDetectorError(
        "feature_integrity_mismatch",
        "feature batch digest differs from its canonical payload",
      );
    }
    for (const item of batch.items) {
      if (sha256Canonical(item.channels) !== item.featureSha256) {
        throw new RockdevOperationalDetectorError(
          "feature_integrity_mismatch",
          `feature digest differs for candidate ${item.candidateId}`,
        );
      }
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-feature-batch:${batch.runId}:${batch.batchIndex}`],
      );
      const run = await client.query<{ id: string }>(
        "SELECT id FROM rockdev.detector_runs WHERE id = $1",
        [batch.runId],
      );
      if (!run.rows[0]) {
        throw new RockdevOperationalDetectorError("run_not_found", "detector run was not found");
      }
      const existing = await client.query<{
        id: string;
        item_count: number;
        payload_sha256: string;
      }>(
        `SELECT id, item_count, payload_sha256 FROM rockdev.detector_feature_batches
         WHERE run_id = $1 AND batch_index = $2`,
        [batch.runId, batch.batchIndex],
      );
      if (existing.rows[0]) {
        if (
          existing.rows[0].id !== batch.batchId ||
          existing.rows[0].payload_sha256 !== batch.payloadSha256 ||
          existing.rows[0].item_count !== batch.items.length
        ) {
          throw new RockdevOperationalDetectorError(
            "feature_batch_conflict",
            "feature batch index is already bound to another payload",
          );
        }
        await client.query("COMMIT");
        return { batchId: batch.batchId, imported: batch.items.length, replayed: true };
      }
      const candidates = await client.query<{ id: string }>(
        `SELECT id FROM rockdev.detector_candidates
         WHERE run_id = $1 AND id = ANY($2::uuid[])`,
        [batch.runId, batch.items.map((item) => item.candidateId)],
      );
      if (candidates.rows.length !== batch.items.length) {
        throw new RockdevOperationalDetectorError(
          "feature_integrity_mismatch",
          "feature batch contains a candidate outside the bound run",
        );
      }
      await client.query(
        `INSERT INTO rockdev.detector_feature_batches (
           id, run_id, batch_index, item_count, payload_sha256
         ) VALUES ($1, $2, $3, $4, $5)`,
        [batch.batchId, batch.runId, batch.batchIndex, batch.items.length, batch.payloadSha256],
      );
      for (const [position, item] of batch.items.entries()) {
        await client.query(
          `INSERT INTO rockdev.detector_candidate_features (
             candidate_id, batch_id, batch_position, slope, roughness,
             local_relief, curvature, feature_sha256
           ) VALUES (
             $1, $2, $3, $4::double precision[], $5::double precision[],
             $6::double precision[], $7::double precision[], $8
           )`,
          [
            item.candidateId,
            batch.batchId,
            position,
            item.channels.slope,
            item.channels.roughness,
            item.channels.localRelief,
            item.channels.curvature,
            item.featureSha256,
          ],
        );
      }
      await client.query("COMMIT");
      return { batchId: batch.batchId, imported: batch.items.length, replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async recordJobEvent(input: RockdevDetectorJobEvent): Promise<{ replayed: boolean }> {
    const event = RockdevDetectorJobEventSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-job-events:${event.jobId}`],
      );
      const existing = await client.query<{
        job_id: string;
        job_sha256: string;
        state: string;
        occurred_at: Date;
        detail: unknown;
      }>(
        `SELECT job_id, job_sha256, state, occurred_at, detail
         FROM rockdev.detector_job_status_events WHERE event_id = $1`,
        [event.eventId],
      );
      if (existing.rows[0]) {
        const row = existing.rows[0];
        if (
          row.job_id !== event.jobId || row.job_sha256 !== event.jobSha256 ||
          row.state !== event.state || row.occurred_at.toISOString() !== event.occurredAt ||
          canonicalJson(row.detail) !== canonicalJson(event.detail)
        ) {
          throw new RockdevOperationalDetectorError(
            "job_event_conflict",
            "job event identifier is bound to different immutable evidence",
          );
        }
        await client.query("COMMIT");
        return { replayed: true };
      }
      const jobBinding = await client.query<{ job_sha256: string }>(
        `SELECT job_sha256 FROM rockdev.detector_job_status_events
         WHERE job_id = $1 ORDER BY id LIMIT 1`,
        [event.jobId],
      );
      if (jobBinding.rows[0] && jobBinding.rows[0].job_sha256 !== event.jobSha256) {
        throw new RockdevOperationalDetectorError(
          "job_event_conflict",
          "job identifier is already bound to another immutable job digest",
        );
      }
      await client.query(
        `INSERT INTO rockdev.detector_job_status_events (
           event_id, job_id, job_sha256, state, detail, occurred_at
         ) VALUES ($1, $2, $3, $4::rockdev.detector_job_state, $5::jsonb, $6)`,
        [
          event.eventId,
          event.jobId,
          event.jobSha256,
          event.state,
          JSON.stringify(event.detail),
          event.occurredAt,
        ],
      );
      await client.query("COMMIT");
      return { replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createEvidenceIntent(
    actorUserIdInput: string,
    candidateIdInput: string,
    input: RockdevDetectorEvidenceIntentRequest,
  ): Promise<RockdevDetectorEvidenceIntentResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const candidateId = UuidSchema.parse(candidateIdInput);
    const request = RockdevDetectorEvidenceIntentRequestSchema.parse(input);
    const gateway = this.requireGateway();
    const requestSha256 = sha256Canonical({ candidateId, ...request });
    const client = await this.pool.connect();
    let intent: EvidenceIntentRow;
    let replayed = false;
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-evidence-intent:${actorUserId}:${request.mutationId}`],
      );
      const candidate = await client.query<{
        candidate_kind: RockdevDetectorMapCandidateKind;
        candidate_epoch: 1 | 4;
      }>(
        this.detectorGenerationEnabled
          ? `SELECT candidate_kind::text, 1::smallint AS candidate_epoch
             FROM rockdev.detector_candidates WHERE id = $1
             UNION ALL
             SELECT candidate_kind::text, 4::smallint AS candidate_epoch
             FROM rockdev.detector_candidates_v4 WHERE id = $1`
          : `SELECT candidate_kind::text, 1::smallint AS candidate_epoch
             FROM rockdev.detector_candidates WHERE id = $1`,
        [candidateId],
      );
      const candidateBinding = candidate.rows[0];
      if (!candidateBinding) {
        throw new RockdevOperationalDetectorError(
          "candidate_not_found",
          "detector candidate was not found",
        );
      }
      if (!(["BOULDER_CLUSTER", "CLIFF_TOE"] as const).includes(
        candidateBinding.candidate_kind as "BOULDER_CLUSTER" | "CLIFF_TOE",
      )) {
        throw new RockdevOperationalDetectorError(
          "candidate_not_reviewable",
          "cliff-face and talus context records cannot receive field labels",
        );
      }
      const resolved = await client.query<{ ok: boolean }>(
        candidateBinding.candidate_epoch === 4
          ? "SELECT true AS ok FROM rockdev.detector_resolved_labels_v4 WHERE candidate_id = $1"
          : "SELECT true AS ok FROM rockdev.detector_resolved_labels WHERE candidate_id = $1",
        [candidateId],
      );
      if (resolved.rows[0]) {
        throw new RockdevOperationalDetectorError(
          "candidate_resolved",
          "candidate already has its first decisive field label",
        );
      }
      const existing = await client.query<EvidenceIntentRow>(
        `SELECT id, candidate_id,
                ${this.detectorGenerationEnabled
                  ? "candidate_v4_id"
                  : "NULL::uuid AS candidate_v4_id"},
                actor_user_id, mutation_id, request_sha256,
                original_file_name, staged_object_key, expected_sha256,
                expected_byte_size, expected_mime_type, expected_width,
                expected_height, captured_at, expires_at
         FROM rockdev.detector_evidence_upload_intents
         WHERE actor_user_id = $1 AND mutation_id = $2`,
        [actorUserId, request.mutationId],
      );
      if (existing.rows[0]) {
        intent = existing.rows[0];
        replayed = true;
        if (intent.request_sha256 !== requestSha256 ||
            (intent.candidate_id ?? intent.candidate_v4_id) !== candidateId) {
          throw new RockdevOperationalDetectorError(
            "evidence_conflict",
            "evidence mutation ID is bound to another immutable request",
          );
        }
        const terminal = await client.query<{ event_kind: string }>(
          `SELECT event_kind FROM rockdev.detector_evidence_upload_events
           WHERE upload_intent_id = $1`,
          [intent.id],
        );
        if (terminal.rows[0]) {
          throw new RockdevOperationalDetectorError(
            "evidence_terminal",
            "evidence upload intent is already terminal",
          );
        }
      } else {
        const intentId = randomUUID();
        const expiresAt = new Date(this.now().getTime() + UPLOAD_TTL_MS);
        const inserted = this.detectorGenerationEnabled
          ? await client.query<EvidenceIntentRow>(
              `INSERT INTO rockdev.detector_evidence_upload_intents (
                 id, candidate_id, candidate_v4_id, actor_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, expires_at
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
               RETURNING id, candidate_id, candidate_v4_id, actor_user_id, mutation_id,
                         request_sha256, original_file_name, staged_object_key, expected_sha256,
                         expected_byte_size, expected_mime_type, expected_width,
                         expected_height, captured_at, expires_at`,
              [
                intentId,
                candidateBinding.candidate_epoch === 1 ? candidateId : null,
                candidateBinding.candidate_epoch === 4 ? candidateId : null,
                actorUserId,
                request.mutationId,
                requestSha256,
                request.fileName,
                `staged/rockdev/${intentId}`,
                request.sha256,
                request.byteSize,
                request.mimeType,
                request.width,
                request.height,
                request.capturedAt,
                expiresAt,
              ],
            )
          : await client.query<EvidenceIntentRow>(
              `INSERT INTO rockdev.detector_evidence_upload_intents (
                 id, candidate_id, actor_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, expires_at
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
               RETURNING id, candidate_id, NULL::uuid AS candidate_v4_id, actor_user_id,
                         mutation_id, request_sha256, original_file_name, staged_object_key,
                         expected_sha256, expected_byte_size, expected_mime_type, expected_width,
                         expected_height, captured_at, expires_at`,
              [
                intentId,
                candidateId,
                actorUserId,
                request.mutationId,
                requestSha256,
                request.fileName,
                `staged/rockdev/${intentId}`,
                request.sha256,
                request.byteSize,
                request.mimeType,
                request.width,
                request.height,
                request.capturedAt,
                expiresAt,
              ],
            );
        intent = inserted.rows[0]!;
        await this.audit(client, "rockdev.detector.evidence_intent.created", intentId, {
          candidateId,
          mutationId: request.mutationId,
          expectedSha256: request.sha256,
          expectedByteSize: request.byteSize,
        }, actorUserId);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    if (intent.expires_at.getTime() <= this.now().getTime()) {
      await this.recordUploadTerminal(intent.id, "EXPIRED", { reason: "intent-expired" });
      throw new RockdevOperationalDetectorError(
        "evidence_expired",
        "evidence upload intent has expired",
      );
    }
    let authorization: Awaited<ReturnType<RockdevMediaGateway["authorizeUpload"]>>;
    try {
      authorization = await gateway.authorizeUpload({
        uploadId: intent.id,
        stagedObjectKey: intent.staged_object_key,
        expectedSha256: intent.expected_sha256,
        expectedByteSize: safeInteger(intent.expected_byte_size, "evidence byte size"),
        expectedMimeType: intent.expected_mime_type,
        expectedWidth: intent.expected_width,
        expectedHeight: intent.expected_height,
        expiresAt: intent.expires_at.toISOString(),
      });
    } catch {
      throw new RockdevOperationalDetectorError(
        "evidence_gateway_unavailable",
        "protected-media gateway is unavailable",
      );
    }
    return RockdevDetectorEvidenceIntentResponseSchema.parse({
      evidenceUploadId: intent.id,
      stagedObjectKey: intent.staged_object_key,
      ...authorization,
      expiresAt: intent.expires_at.toISOString(),
      replayed,
    });
  }

  async completeEvidence(
    actorUserIdInput: string,
    uploadIdInput: string,
    input: unknown,
  ): Promise<RockdevDetectorEvidenceCompletionResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const uploadId = UuidSchema.parse(uploadIdInput);
    RockdevDetectorEvidenceCompletionRequestSchema.parse(input);
    const gateway = this.requireGateway();
    const initial = await this.readEvidenceIntent(uploadId);
    if (!initial) {
      throw new RockdevOperationalDetectorError("evidence_not_found", "evidence upload was not found");
    }
    if (initial.actor_user_id !== actorUserId) {
      throw new RockdevOperationalDetectorError(
        "evidence_not_owned",
        "only the evidence uploader may complete this upload",
      );
    }
    const completed = await this.readCompletedEvidence(uploadId);
    if (completed) return completed;
    const terminal = await this.readUploadTerminal(uploadId);
    if (terminal) {
      throw new RockdevOperationalDetectorError(
        terminal === "EXPIRED" ? "evidence_expired" : "evidence_terminal",
        "evidence upload is already terminal",
      );
    }
    if (initial.expires_at.getTime() <= this.now().getTime()) {
      await this.recordUploadTerminal(uploadId, "EXPIRED", { reason: "intent-expired" });
      throw new RockdevOperationalDetectorError(
        "evidence_expired",
        "evidence upload intent has expired",
      );
    }
    let verified: Awaited<ReturnType<RockdevMediaGateway["finalizeUpload"]>>;
    try {
      verified = await gateway.finalizeUpload({
        uploadId,
        stagedObjectKey: initial.staged_object_key,
      });
    } catch (error) {
      if (error instanceof RockdevMediaGatewayRejection) {
        await this.recordUploadTerminal(uploadId, "REJECTED", {
          gatewayCode: error.gatewayCode,
          ...(error.rejectionReceipt
            ? { rejectionReceipt: error.rejectionReceipt } : {}),
          ...(error.rejectionReceiptSha256
            ? { rejectionReceiptSha256: error.rejectionReceiptSha256 } : {}),
        });
        throw new RockdevOperationalDetectorError(
          "evidence_verification_failed",
          "protected-media gateway rejected the field photo",
        );
      }
      throw new RockdevOperationalDetectorError(
        "evidence_gateway_unavailable",
        "protected-media gateway is unavailable",
      );
    }
    try {
      this.assertVerifiedEvidence(initial, verified);
    } catch (error) {
      await this.recordUploadTerminal(uploadId, "REJECTED", {
        reason: "verified-binding-mismatch",
      });
      throw error;
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-evidence-complete:${uploadId}`],
      );
      const replay = await this.readCompletedEvidence(uploadId, client);
      if (replay) {
        await client.query("COMMIT");
        return replay;
      }
      const terminalInside = await this.readUploadTerminal(uploadId, client);
      if (terminalInside) {
        throw new RockdevOperationalDetectorError(
          "evidence_terminal",
          "evidence upload became terminal before verified completion",
        );
      }
      const existingBlob = await client.query<{
        id: string;
        object_key: string;
        byte_size: string;
        mime_type: string;
        width: number;
        height: number;
      }>(
        `SELECT id, object_key, byte_size, mime_type, width, height
         FROM rockdev.media_blobs WHERE sha256 = $1`,
        [verified.sha256],
      );
      let blobId: string;
      if (existingBlob.rows[0]) {
        const blob = existingBlob.rows[0];
        if (
          blob.object_key !== verified.objectKey ||
          safeInteger(blob.byte_size, "stored evidence byte size") !== verified.byteSize ||
          blob.mime_type !== verified.mimeType || blob.width !== verified.width ||
          blob.height !== verified.height
        ) {
          throw new RockdevOperationalDetectorError(
            "evidence_conflict",
            "verified photo conflicts with retained content-addressed media",
          );
        }
        blobId = blob.id;
      } else {
        blobId = randomUUID();
        await client.query(
          `INSERT INTO rockdev.media_blobs (
             id, object_key, sha256, byte_size, mime_type, width, height, verified_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            blobId,
            verified.objectKey,
            verified.sha256,
            verified.byteSize,
            verified.mimeType,
            verified.width,
            verified.height,
            verified.verifiedAt,
          ],
        );
      }
      const evidenceId = deterministicUuid(uploadId, "detector-evidence-photo");
      const inserted = this.detectorGenerationEnabled
        ? await client.query<{ created_at: Date }>(
            `INSERT INTO rockdev.detector_evidence_photos (
               id, upload_intent_id, candidate_id, candidate_v4_id, blob_id, uploader_user_id,
               captured_at, canonical_pixel_sha256, pixel_decoder_sha256, verified_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING created_at`,
            [
              evidenceId,
              uploadId,
              initial.candidate_id,
              initial.candidate_v4_id,
              blobId,
              actorUserId,
              initial.captured_at,
              verified.canonicalPixelSha256,
              verified.pixelDecoderSha256,
              verified.verifiedAt,
            ],
          )
        : await client.query<{ created_at: Date }>(
            `INSERT INTO rockdev.detector_evidence_photos (
               id, upload_intent_id, candidate_id, blob_id, uploader_user_id,
               captured_at, canonical_pixel_sha256, pixel_decoder_sha256, verified_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING created_at`,
            [
              evidenceId,
              uploadId,
              initial.candidate_id,
              blobId,
              actorUserId,
              initial.captured_at,
              verified.canonicalPixelSha256,
              verified.pixelDecoderSha256,
              verified.verifiedAt,
            ],
          );
      const completedAt = inserted.rows[0]!.created_at;
      await client.query(
        `INSERT INTO rockdev.detector_evidence_upload_events (
           upload_intent_id, event_kind, detail, recorded_at
         ) VALUES ($1, 'COMPLETED', $2::jsonb, $3)`,
        [uploadId, JSON.stringify({ evidenceId, blobId, blobSha256: verified.sha256 }), completedAt],
      );
      await this.audit(client, "rockdev.detector.evidence.accepted", evidenceId, {
        candidateId: initial.candidate_id ?? initial.candidate_v4_id,
        uploadId,
        blobId,
        blobSha256: verified.sha256,
        canonicalPixelSha256: verified.canonicalPixelSha256,
        pixelDecoderSha256: verified.pixelDecoderSha256,
      }, actorUserId);
      await client.query(
        `INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
         VALUES ('rockdev.detector.evidence.accepted', $1, $2::jsonb)`,
        [evidenceId, JSON.stringify({
          evidenceId,
          candidateId: initial.candidate_id ?? initial.candidate_v4_id,
          uploadId,
        })],
      );
      await client.query("COMMIT");
      return RockdevDetectorEvidenceCompletionResponseSchema.parse({
        evidenceUploadId: uploadId,
        evidenceId,
        blobSha256: verified.sha256,
        completedAt: completedAt.toISOString(),
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private requireGateway(): RockdevMediaGateway {
    if (!this.mediaGateway) {
      throw new RockdevOperationalDetectorError(
        "evidence_gateway_unavailable",
        "protected-media gateway is not configured",
      );
    }
    return this.mediaGateway;
  }

  private async readEvidenceIntent(uploadId: string): Promise<EvidenceIntentRow | undefined> {
    const result = await this.pool.query<EvidenceIntentRow>(
      `SELECT id, candidate_id,
              ${this.detectorGenerationEnabled
                ? "candidate_v4_id"
                : "NULL::uuid AS candidate_v4_id"},
              actor_user_id, mutation_id, request_sha256,
              original_file_name, staged_object_key, expected_sha256,
              expected_byte_size, expected_mime_type, expected_width,
              expected_height, captured_at, expires_at
       FROM rockdev.detector_evidence_upload_intents WHERE id = $1`,
      [uploadId],
    );
    return result.rows[0];
  }

  private async readUploadTerminal(
    uploadId: string,
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query"> = this.pool,
  ): Promise<"COMPLETED" | "REJECTED" | "EXPIRED" | undefined> {
    const result = await database.query<{ event_kind: "COMPLETED" | "REJECTED" | "EXPIRED" }>(
      `SELECT event_kind FROM rockdev.detector_evidence_upload_events
       WHERE upload_intent_id = $1`,
      [uploadId],
    );
    return result.rows[0]?.event_kind;
  }

  private async readCompletedEvidence(
    uploadId: string,
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query"> = this.pool,
  ): Promise<RockdevDetectorEvidenceCompletionResponse | undefined> {
    const result = await database.query<{
      evidence_id: string;
      sha256: string;
      completed_at: Date;
    }>(
      `SELECT photo.id AS evidence_id, blob.sha256, event.recorded_at AS completed_at
       FROM rockdev.detector_evidence_photos AS photo
       JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
       JOIN rockdev.detector_evidence_upload_events AS event
         ON event.upload_intent_id = photo.upload_intent_id
        AND event.event_kind = 'COMPLETED'
       WHERE photo.upload_intent_id = $1`,
      [uploadId],
    );
    const row = result.rows[0];
    return row ? RockdevDetectorEvidenceCompletionResponseSchema.parse({
      evidenceUploadId: uploadId,
      evidenceId: row.evidence_id,
      blobSha256: row.sha256,
      completedAt: row.completed_at.toISOString(),
      replayed: true,
    }) : undefined;
  }

  private async recordUploadTerminal(
    uploadId: string,
    eventKind: "REJECTED" | "EXPIRED",
    detail: object,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-evidence-terminal:${uploadId}`],
      );
      const intent = await client.query<{
        staged_object_key: string;
        expected_sha256: string;
        expected_byte_size: string;
        expected_mime_type: string;
        expected_width: number;
        expected_height: number;
        expires_at: Date;
        actor_user_id: string;
      }>(
        `SELECT staged_object_key, expected_sha256, expected_byte_size,
                expected_mime_type, expected_width, expected_height, expires_at,
                actor_user_id
         FROM rockdev.detector_evidence_upload_intents WHERE id = $1`,
        [uploadId],
      );
      if (!intent.rows[0]) {
        throw new RockdevOperationalDetectorError(
          "evidence_not_found",
          "evidence upload was not found while recording retention",
        );
      }
      const terminal = await client.query<{ event_kind: string }>(
        `SELECT event_kind FROM rockdev.detector_evidence_upload_events
         WHERE upload_intent_id = $1`,
        [uploadId],
      );
      if (terminal.rows[0]) {
        await client.query("COMMIT");
        return;
      }
      const inserted = await client.query<{ recorded_at: Date }>(
        `INSERT INTO rockdev.detector_evidence_upload_events (
           upload_intent_id, event_kind, detail
         ) VALUES ($1, $2::rockdev.detector_upload_event_kind, $3::jsonb)
         RETURNING recorded_at`,
        [uploadId, eventKind, JSON.stringify(detail)],
      );
      const recordedAt = inserted.rows[0]!.recorded_at;
      const detailRecord = detail as Record<string, unknown>;
      const explicitReason = typeof detailRecord.reason === "string"
        ? detailRecord.reason.trim() : "";
      const gatewayCode = typeof detailRecord.gatewayCode === "string"
        ? detailRecord.gatewayCode.trim() : "";
      const rejectionReceipt = detailRecord.rejectionReceipt !== null &&
          typeof detailRecord.rejectionReceipt === "object"
        ? detailRecord.rejectionReceipt : null;
      const rejectionReceiptSha256 = typeof detailRecord.rejectionReceiptSha256 === "string"
        ? detailRecord.rejectionReceiptSha256 : null;
      const reason = explicitReason || (gatewayCode
        ? `protected-media-rejection:${gatewayCode}`
        : eventKind === "EXPIRED" ? "intent-expired" : "protected-media-rejected");
      await client.query(
        `INSERT INTO rockdev.detector_evidence_retention_ledger (
           id, upload_intent_id, staged_object_key, expected_sha256,
           expected_byte_size, expected_mime_type, expected_width,
           expected_height, upload_expires_at, terminal_kind,
           gateway_rejection_code, gateway_rejection_receipt,
           gateway_rejection_receipt_sha256, requested_by, reason,
           requested_at, not_before
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9,
           $10::rockdev.detector_upload_event_kind,
           $11::rockdev.upload_gateway_rejection_code, $12::jsonb, $13,
           $14, $15, $16::timestamptz, $16::timestamptz + interval '7 days'
         )`,
        [
          deterministicUuid(uploadId, "detector-evidence-retention"),
          uploadId,
          intent.rows[0].staged_object_key,
          intent.rows[0].expected_sha256,
          intent.rows[0].expected_byte_size,
          intent.rows[0].expected_mime_type,
          intent.rows[0].expected_width,
          intent.rows[0].expected_height,
          intent.rows[0].expires_at,
          eventKind,
          gatewayCode || null,
          rejectionReceipt === null ? null : JSON.stringify(rejectionReceipt),
          rejectionReceiptSha256,
          intent.rows[0].actor_user_id,
          reason.slice(0, 2_000),
          recordedAt,
        ],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private assertVerifiedEvidence(
    intent: EvidenceIntentRow,
    verified: Awaited<ReturnType<RockdevMediaGateway["finalizeUpload"]>>,
  ): void {
    if (
      verified.sha256 !== intent.expected_sha256 ||
      verified.byteSize !== safeInteger(intent.expected_byte_size, "evidence byte size") ||
      verified.mimeType !== intent.expected_mime_type ||
      verified.width !== intent.expected_width || verified.height !== intent.expected_height ||
      !/^[a-f0-9]{64}$/u.test(verified.canonicalPixelSha256) ||
      !/^[a-f0-9]{64}$/u.test(verified.pixelDecoderSha256) ||
      Number.isNaN(Date.parse(verified.verifiedAt))
    ) {
      throw new RockdevOperationalDetectorError(
        "evidence_verification_failed",
        "verified field photo differs from its bounded upload intent",
      );
    }
  }

  async reviewCandidate(
    actorUserIdInput: string,
    input: RockdevDetectorCandidateReviewV2Request,
  ): Promise<RockdevDetectorCandidateReviewV2Response> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const request = RockdevDetectorCandidateReviewV2RequestSchema.parse(input);
    if (this.detectorGenerationEnabled) {
      const v4Candidate = await this.pool.query<{ present: boolean }>(
        "SELECT true AS present FROM rockdev.detector_candidates_v4 WHERE id = $1",
        [request.candidateId],
      );
      if (v4Candidate.rows[0]) return this.reviewCandidateV4(actorUserId, request);
    }
    if (request.visibleExperimentId) {
      throw new RockdevOperationalDetectorError(
        "review_conflict",
        "geology experiments can be exposed only with a v4 detector review",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-decisive-review:${request.candidateId}`],
      );
      const candidateResult = await client.query<ReviewCandidateRow>(
        `SELECT candidate.id, candidate.run_id, run.region_id,
                candidate.candidate_kind,
                ST_X(candidate.location)::double precision AS longitude,
                ST_Y(candidate.location)::double precision AS latitude,
                feature.feature_sha256
         FROM rockdev.detector_candidates AS candidate
         JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
         LEFT JOIN rockdev.detector_candidate_features AS feature
           ON feature.candidate_id = candidate.id
         WHERE candidate.id = $1`,
        [request.candidateId],
      );
      const candidate = candidateResult.rows[0];
      if (!candidate) {
        throw new RockdevOperationalDetectorError(
          "candidate_not_found",
          "detector candidate was not found",
        );
      }
      if (candidate.candidate_kind !== "BOULDER_CLUSTER") {
        throw new RockdevOperationalDetectorError(
          "candidate_not_reviewable",
          "cliff and talus records are context only and never enter training",
        );
      }
      const existingReview = await client.query<{
        id: string;
        label: "POSITIVE" | "NEGATIVE" | "UNSURE";
        note: string | null;
        evidence_photo_id: string | null;
        longitude: number | null;
        latitude: number | null;
        observation_accuracy_metres: number | null;
        observed_at: Date | null;
        potential: number | null;
        reviewed_at: Date;
      }>(
        `SELECT review.id::text, review.label, review.note, review.evidence_photo_id,
                ST_X(review.observation_location)::double precision AS longitude,
                ST_Y(review.observation_location)::double precision AS latitude,
                review.observation_accuracy_metres, review.observed_at,
                review.potential, review.reviewed_at
         FROM rockdev.detector_candidate_reviews AS review
         WHERE candidate_id = $1 AND actor_user_id = $2`,
        [request.candidateId, actorUserId],
      );
      const existingResolution = await client.query<{
        label: "POSITIVE" | "NEGATIVE";
        site_id: string | null;
        review_id: string;
      }>(
        `SELECT label, site_id, review_id::text
         FROM rockdev.detector_resolved_labels WHERE candidate_id = $1`,
        [request.candidateId],
      );
      if (existingReview.rows[0]) {
        this.requireReviewReplay(existingReview.rows[0], request);
        const resolution = existingResolution.rows[0];
        await client.query("COMMIT");
        return RockdevDetectorCandidateReviewV2ResponseSchema.parse({
          candidateId: request.candidateId,
          actorUserId,
          label: existingReview.rows[0].label,
          resolved: resolution?.review_id === existingReview.rows[0].id,
          ...(resolution?.site_id ? { siteId: resolution.site_id } : {}),
          reviewedAt: existingReview.rows[0].reviewed_at.toISOString(),
          replayed: true,
        });
      }
      if (existingResolution.rows[0]) {
        throw new RockdevOperationalDetectorError(
          "candidate_resolved",
          "another viewer already supplied the candidate's first decisive label",
        );
      }

      if (request.label === "UNSURE") {
        const inserted = await client.query<{ reviewed_at: Date }>(
          `INSERT INTO rockdev.detector_candidate_reviews (
             candidate_id, actor_user_id, label, review_version
           ) VALUES ($1, $2, 'UNSURE', 2) RETURNING reviewed_at`,
          [request.candidateId, actorUserId],
        );
        await this.audit(client, "rockdev.detector.review.unsure", request.candidateId, {}, actorUserId);
        await client.query("COMMIT");
        return RockdevDetectorCandidateReviewV2ResponseSchema.parse({
          candidateId: request.candidateId,
          actorUserId,
          label: "UNSURE",
          resolved: false,
          reviewedAt: inserted.rows[0]!.reviewed_at.toISOString(),
          replayed: false,
        });
      }
      if (!candidate.feature_sha256) {
        throw new RockdevOperationalDetectorError(
          "candidate_features_missing",
          "decisive review requires the retained 16×16 terrain feature channels",
        );
      }
      const evidenceResult = await client.query<EvidencePhotoRow>(
        `SELECT id, upload_intent_id, candidate_id,
                ${this.detectorGenerationEnabled
                  ? "candidate_v4_id"
                  : "NULL::uuid AS candidate_v4_id"},
                blob_id, uploader_user_id,
                captured_at, canonical_pixel_sha256, pixel_decoder_sha256, verified_at
         FROM rockdev.detector_evidence_photos WHERE id = $1`,
        [request.evidenceId],
      );
      const evidence = evidenceResult.rows[0];
      if (!evidence) {
        throw new RockdevOperationalDetectorError(
          "evidence_not_found",
          "pixel-verified candidate evidence was not found",
        );
      }
      if (evidence.candidate_id !== request.candidateId || evidence.uploader_user_id !== actorUserId) {
        throw new RockdevOperationalDetectorError(
          "evidence_not_owned",
          "field evidence must belong to this candidate and reviewer",
        );
      }
      await this.validateFieldObservation(client, candidate, evidence, request.observation);
      const insertedReview = await client.query<{ id: string; reviewed_at: Date }>(
        `INSERT INTO rockdev.detector_candidate_reviews (
           candidate_id, actor_user_id, label, note, review_version,
           evidence_photo_id, observation_location,
           observation_accuracy_metres, observed_at, potential
         ) VALUES (
           $1, $2, $3::rockdev.detector_label_value, $4, 2, $5,
           ST_SetSRID(ST_Point($6, $7), 4326), $8, $9, $10
         ) RETURNING id::text, reviewed_at`,
        [
          request.candidateId,
          actorUserId,
          request.label,
          request.note ?? null,
          request.evidenceId,
          request.observation.location.coordinates[0],
          request.observation.location.coordinates[1],
          request.observation.accuracyMetres,
          request.observation.observedAt,
          request.label === "POSITIVE" ? request.potential : null,
        ],
      );
      const review = insertedReview.rows[0]!;
      const resolvedLabelId = deterministicUuid(request.candidateId, "resolved-field-label");
      let siteId: string | undefined;
      if (request.label === "POSITIVE") {
        const confirmation = await this.createConfirmedSite(
          client,
          actorUserId,
          candidate,
          evidence,
          request.potential,
          request.note,
          request.observation.observedAt,
        );
        siteId = confirmation.siteId;
        await client.query(
          `INSERT INTO rockdev.detector_resolved_labels (
             id, candidate_id, review_id, label, evidence_photo_id, potential,
             note, observation_location, observation_accuracy_metres,
             observed_at, site_id, resolved_at
           ) VALUES (
             $1, $2, $3::bigint, 'POSITIVE', $4, $5, $6,
             ST_SetSRID(ST_Point($7, $8), 4326), $9, $10, $11, $12
           )`,
          [
            resolvedLabelId,
            request.candidateId,
            review.id,
            request.evidenceId,
            request.potential,
            request.note ?? null,
            request.observation.location.coordinates[0],
            request.observation.location.coordinates[1],
            request.observation.accuracyMetres,
            request.observation.observedAt,
            siteId,
            review.reviewed_at,
          ],
        );
        await client.query(
          `INSERT INTO rockdev.detector_field_confirmations (
             id, resolved_label_id, candidate_id, site_id, boulder_id,
             protected_photo_id, scouting_visit_id, recorded_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            deterministicUuid(request.candidateId, "field-confirmation"),
            resolvedLabelId,
            request.candidateId,
            confirmation.siteId,
            confirmation.boulderId,
            confirmation.protectedPhotoId,
            confirmation.visitId,
            review.reviewed_at,
          ],
        );
      } else {
        await client.query(
          `INSERT INTO rockdev.detector_resolved_labels (
             id, candidate_id, review_id, label, evidence_photo_id, potential,
             note, observation_location, observation_accuracy_metres,
             observed_at, site_id, resolved_at
           ) VALUES (
             $1, $2, $3::bigint, 'NEGATIVE', $4, NULL, $5,
             ST_SetSRID(ST_Point($6, $7), 4326), $8, $9, NULL, $10
           )`,
          [
            resolvedLabelId,
            request.candidateId,
            review.id,
            request.evidenceId,
            request.note,
            request.observation.location.coordinates[0],
            request.observation.location.coordinates[1],
            request.observation.accuracyMetres,
            request.observation.observedAt,
            review.reviewed_at,
          ],
        );
        await client.query(
          `INSERT INTO rockdev.detector_field_negative_suppressions (
             id, resolved_label_id, candidate_id, location, recorded_at
           ) VALUES ($1, $2, $3, ST_SetSRID(ST_Point($4, $5), 4326), $6)`,
          [
            deterministicUuid(request.candidateId, "field-negative-suppression"),
            resolvedLabelId,
            request.candidateId,
            candidate.longitude,
            candidate.latitude,
            review.reviewed_at,
          ],
        );
      }
      await this.audit(client, "rockdev.detector.label.resolved", request.candidateId, {
        resolvedLabelId,
        label: request.label,
        evidenceId: request.evidenceId,
        ...(siteId ? { siteId } : {}),
      }, actorUserId);
      await client.query(
        `INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
         VALUES ('rockdev.detector.label.resolved', $1, $2::jsonb)`,
        [resolvedLabelId, JSON.stringify({
          resolvedLabelId,
          candidateId: request.candidateId,
          label: request.label,
          ...(siteId ? { siteId } : {}),
        })],
      );
      await this.freezeEligibleSnapshot(client, candidate.region_id, review.reviewed_at);
      await client.query("COMMIT");
      return RockdevDetectorCandidateReviewV2ResponseSchema.parse({
        candidateId: request.candidateId,
        actorUserId,
        label: request.label,
        resolved: true,
        ...(siteId ? { siteId } : {}),
        reviewedAt: review.reviewed_at.toISOString(),
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async reviewCandidateV4(
    actorUserId: string,
    request: RockdevDetectorCandidateReviewV2Request,
  ): Promise<RockdevDetectorCandidateReviewV2Response> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-decisive-review-v4:${request.candidateId}`],
      );
      const candidateResult = await client.query<ReviewCandidateV4Row>(
        `SELECT candidate.id, candidate.run_id, binding.area_place_id,
                binding.area_geometry_revision,
                ST_X(candidate.location)::double precision AS longitude,
                ST_Y(candidate.location)::double precision AS latitude,
                feature.feature_sha256
         FROM rockdev.detector_candidates_v4 AS candidate
         JOIN rockdev.detector_runs_v4 AS run ON run.id = candidate.run_id
         JOIN rockdev.detector_jobs_v4 AS job ON job.id = run.job_id
         JOIN rockdev.detector_area_bindings AS binding ON binding.id = job.area_binding_id
         LEFT JOIN rockdev.detector_candidate_features_v4 AS feature
           ON feature.candidate_id = candidate.id
         WHERE candidate.id = $1`,
        [request.candidateId],
      );
      const candidate = candidateResult.rows[0];
      if (!candidate) {
        throw new RockdevOperationalDetectorError("candidate_not_found", "detector candidate was not found");
      }
      const existingReview = await client.query<{
        id: string;
        label: "POSITIVE" | "NEGATIVE" | "UNSURE";
        note: string | null;
        evidence_photo_id: string | null;
        longitude: number | null;
        latitude: number | null;
        observation_accuracy_metres: number | null;
        observed_at: Date | null;
        potential: number | null;
        reviewed_at: Date;
      }>(
        `SELECT review.id, review.label, review.note, review.evidence_photo_id,
                ST_X(review.observation_location)::double precision AS longitude,
                ST_Y(review.observation_location)::double precision AS latitude,
                review.observation_accuracy_metres, review.observed_at,
                review.potential, review.reviewed_at
         FROM rockdev.detector_candidate_reviews_v4 AS review
         WHERE candidate_id = $1 AND actor_user_id = $2`,
        [request.candidateId, actorUserId],
      );
      const existingResolution = await client.query<{
        label: "POSITIVE" | "NEGATIVE";
        sector_id: string | null;
        boulder_id: string | null;
        review_id: string;
      }>(
        `SELECT label, sector_id, boulder_id, review_id
         FROM rockdev.detector_resolved_labels_v4 WHERE candidate_id = $1`,
        [request.candidateId],
      );
      if (existingReview.rows[0]) {
        this.requireReviewReplay(existingReview.rows[0], request);
        await this.requireLnegExposureReplay(
          client,
          existingReview.rows[0].id,
          request.visibleExperimentId,
        );
        const resolution = existingResolution.rows[0];
        await client.query("COMMIT");
        return RockdevDetectorCandidateReviewV2ResponseSchema.parse({
          candidateId: request.candidateId,
          actorUserId,
          label: existingReview.rows[0].label,
          resolved: resolution?.review_id === existingReview.rows[0].id,
          ...(resolution?.sector_id ? { placeId: resolution.sector_id } : {}),
          ...(resolution?.boulder_id ? { boulderId: resolution.boulder_id } : {}),
          reviewedAt: existingReview.rows[0].reviewed_at.toISOString(),
          replayed: true,
        });
      }
      if (existingResolution.rows[0]) {
        throw new RockdevOperationalDetectorError(
          "candidate_resolved",
          "another viewer already supplied the candidate's first decisive label",
        );
      }
      const reviewId = deterministicUuid(`${request.candidateId}:${actorUserId}`, "detector-review-v4");
      if (request.label === "UNSURE") {
        const inserted = await client.query<{ reviewed_at: Date }>(
          `INSERT INTO rockdev.detector_candidate_reviews_v4 (
             id, candidate_id, actor_user_id, label
           ) VALUES ($1, $2, $3, 'UNSURE') RETURNING reviewed_at`,
          [reviewId, request.candidateId, actorUserId],
        );
        await this.recordLnegExposure(
          client,
          candidate.id,
          actorUserId,
          reviewId,
          request.visibleExperimentId,
        );
        await this.audit(client, "rockdev.detector.review.unsure", request.candidateId,
          { candidateEpoch: 4 }, actorUserId);
        await client.query("COMMIT");
        return RockdevDetectorCandidateReviewV2ResponseSchema.parse({
          candidateId: request.candidateId,
          actorUserId,
          label: "UNSURE",
          resolved: false,
          reviewedAt: inserted.rows[0]!.reviewed_at.toISOString(),
          replayed: false,
        });
      }
      if (!candidate.feature_sha256) {
        throw new RockdevOperationalDetectorError(
          "candidate_features_missing",
          "decisive review requires the retained 16×16 terrain feature channels",
        );
      }
      const evidenceResult = await client.query<EvidencePhotoRow>(
        `SELECT id, upload_intent_id, candidate_id, candidate_v4_id, blob_id,
                uploader_user_id, captured_at, canonical_pixel_sha256,
                pixel_decoder_sha256, verified_at
         FROM rockdev.detector_evidence_photos WHERE id = $1`,
        [request.evidenceId],
      );
      const evidence = evidenceResult.rows[0];
      if (!evidence) {
        throw new RockdevOperationalDetectorError("evidence_not_found", "pixel-verified candidate evidence was not found");
      }
      if (evidence.candidate_v4_id !== request.candidateId ||
          evidence.uploader_user_id !== actorUserId) {
        throw new RockdevOperationalDetectorError(
          "evidence_not_owned",
          "field evidence must belong to this candidate and reviewer",
        );
      }
      await this.validateFieldObservation(client, candidate, evidence, request.observation);
      const insertedReview = await client.query<{ reviewed_at: Date }>(
        `INSERT INTO rockdev.detector_candidate_reviews_v4 (
           id, candidate_id, actor_user_id, label, note, evidence_photo_id,
           observation_location, observation_accuracy_metres, observed_at, potential
         ) VALUES (
           $1, $2, $3, $4::rockdev.detector_label_value, $5, $6,
           ST_SetSRID(ST_Point($7, $8), 4326), $9, $10, $11
         ) RETURNING reviewed_at`,
        [reviewId, request.candidateId, actorUserId, request.label, request.note ?? null,
          request.evidenceId, request.observation.location.coordinates[0],
          request.observation.location.coordinates[1], request.observation.accuracyMetres,
          request.observation.observedAt,
          request.label === "POSITIVE" ? request.potential : null],
      );
      const reviewedAt = insertedReview.rows[0]!.reviewed_at;
      const resolvedLabelId = deterministicUuid(request.candidateId, "resolved-field-label-v4");
      let placeId: string | undefined;
      let boulderId: string | undefined;
      if (request.label === "POSITIVE") {
        const confirmation = await this.createConfirmedV4Place(
          client,
          actorUserId,
          candidate,
          evidence,
          request.potential,
          request.note,
          request.observation.observedAt,
        );
        placeId = confirmation.sectorId;
        boulderId = confirmation.boulderId;
        await client.query(
          `INSERT INTO rockdev.detector_resolved_labels_v4 (
             id, candidate_id, review_id, label, evidence_photo_id, potential,
             note, observation_location, observation_accuracy_metres, observed_at,
             sector_id, boulder_id, resolved_at
           ) VALUES (
             $1, $2, $3, 'POSITIVE', $4, $5, $6,
             ST_SetSRID(ST_Point($7, $8),4326), $9, $10, $11, $12, $13
           )`,
          [resolvedLabelId, request.candidateId, reviewId, request.evidenceId,
            request.potential, request.note ?? null,
            request.observation.location.coordinates[0], request.observation.location.coordinates[1],
            request.observation.accuracyMetres, request.observation.observedAt,
            confirmation.sectorId, confirmation.boulderId, reviewedAt],
        );
        await client.query(
          `INSERT INTO rockdev.detector_field_confirmations_v4 (
             id, resolved_label_id, candidate_id, sector_id, boulder_id,
             protected_photo_id, recorded_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [deterministicUuid(request.candidateId, "field-confirmation-v4"), resolvedLabelId,
            request.candidateId, confirmation.sectorId, confirmation.boulderId,
            confirmation.protectedPhotoId, reviewedAt],
        );
      } else {
        await client.query(
          `INSERT INTO rockdev.detector_resolved_labels_v4 (
             id, candidate_id, review_id, label, evidence_photo_id, note,
             observation_location, observation_accuracy_metres, observed_at, resolved_at
           ) VALUES (
             $1,$2,$3,'NEGATIVE',$4,$5,ST_SetSRID(ST_Point($6,$7),4326),$8,$9,$10
           )`,
          [resolvedLabelId, request.candidateId, reviewId, request.evidenceId, request.note,
            request.observation.location.coordinates[0], request.observation.location.coordinates[1],
            request.observation.accuracyMetres, request.observation.observedAt, reviewedAt],
        );
        await client.query(
          `INSERT INTO rockdev.detector_field_negative_suppressions_v4 (
             id, resolved_label_id, candidate_id, location, recorded_at
           ) VALUES ($1,$2,$3,ST_SetSRID(ST_Point($4,$5),4326),$6)`,
          [deterministicUuid(request.candidateId, "field-negative-suppression-v4"),
            resolvedLabelId, request.candidateId, candidate.longitude, candidate.latitude, reviewedAt],
        );
      }
      await this.recordLnegExposure(
        client,
        candidate.id,
        actorUserId,
        reviewId,
        request.visibleExperimentId,
      );
      await this.audit(client, "rockdev.detector.label.resolved", request.candidateId, {
        candidateEpoch: 4,
        resolvedLabelId,
        label: request.label,
        evidenceId: request.evidenceId,
        ...(placeId ? { placeId, boulderId } : {}),
      }, actorUserId);
      await client.query(
        `INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
         VALUES ('rockdev.detector.label.resolved', $1, $2::jsonb)`,
        [resolvedLabelId, JSON.stringify({
          resolvedLabelId,
          candidateId: request.candidateId,
          candidateEpoch: 4,
          label: request.label,
          ...(placeId ? { placeId, boulderId } : {}),
        })],
      );
      await client.query("COMMIT");
      return RockdevDetectorCandidateReviewV2ResponseSchema.parse({
        candidateId: request.candidateId,
        actorUserId,
        label: request.label,
        resolved: true,
        ...(placeId ? { placeId, boulderId } : {}),
        reviewedAt: reviewedAt.toISOString(),
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  private async recordLnegExposure(
    client: PoolClient,
    candidateId: string,
    actorUserId: string,
    reviewId: string,
    visibleExperimentId: string | undefined,
  ): Promise<void> {
    if (!this.lnegExperimentEnabled) {
      if (visibleExperimentId) {
        throw new RockdevOperationalDetectorError(
          "review_conflict",
          "the declared geology experiment is not enabled",
        );
      }
      return;
    }
    const experiment = await client.query<{ experiment_id: string }>(
      `SELECT score.experiment_id
       FROM rockdev.lneg_experimental_candidate_scores AS score
       JOIN rockdev.lneg_shadow_experiments AS experiment ON experiment.id = score.experiment_id
       WHERE score.candidate_id = $1
         AND ($2::uuid IS NULL OR score.experiment_id = $2)
       ORDER BY experiment.published_at DESC, experiment.id DESC LIMIT 1`,
      [candidateId, visibleExperimentId ?? null],
    );
    if (!visibleExperimentId) {
      if (experiment.rows[0]) {
        throw new RockdevOperationalDetectorError(
          "review_conflict",
          "the review must bind the geology experiment visible to the reviewer",
        );
      }
      return;
    }
    if (!experiment.rows[0] || experiment.rows[0].experiment_id !== visibleExperimentId) {
      throw new RockdevOperationalDetectorError(
        "review_conflict",
        "the declared geology experiment is not published for this candidate",
      );
    }
    const exposureId = deterministicUuid(
      `${experiment.rows[0].experiment_id}:${candidateId}:${actorUserId}:${reviewId}`,
      "lneg-experiment-exposure",
    );
    const inserted = await client.query<{ exposed_at: Date }>(
      `INSERT INTO rockdev.lneg_experiment_exposure_audit (
         id, experiment_id, candidate_id, reviewer_user_id, review_id
       ) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO NOTHING RETURNING exposed_at`,
      [exposureId, experiment.rows[0].experiment_id, candidateId, actorUserId, reviewId],
    );
    if (!inserted.rows[0]) return;
    const payload = {
      exposureId,
      experimentId: experiment.rows[0].experiment_id,
      candidateId,
      reviewerUserId: actorUserId,
      reviewId,
      exposedAt: inserted.rows[0].exposed_at.toISOString(),
    };
    await client.query(
      `INSERT INTO rockdev.lneg_experiment_outbox (
         event_id, experiment_id, event_kind, payload, payload_sha256
       ) VALUES ($1,$2,'lneg.experiment.exposed',$3::jsonb,$4)`,
      [deterministicUuid(exposureId, "lneg-exposure-outbox"), experiment.rows[0].experiment_id,
        JSON.stringify(payload), sha256Canonical(payload)],
    );
  }

  private async requireLnegExposureReplay(
    client: PoolClient,
    reviewId: string,
    visibleExperimentId: string | undefined,
  ): Promise<void> {
    if (!this.lnegExperimentEnabled) {
      if (visibleExperimentId) {
        throw new RockdevOperationalDetectorError(
          "review_conflict",
          "the declared geology experiment is not enabled",
        );
      }
      return;
    }
    const retained = await client.query<{ experiment_id: string }>(
      `SELECT experiment_id
       FROM rockdev.lneg_experiment_exposure_audit
       WHERE review_id = $1`,
      [reviewId],
    );
    if ((retained.rows[0]?.experiment_id ?? undefined) !== visibleExperimentId) {
      throw new RockdevOperationalDetectorError(
        "review_conflict",
        "review replay differs from its retained visible geology experiment",
      );
    }
  }

  private async createConfirmedV4Place(
    client: PoolClient,
    actorUserId: string,
    candidate: ReviewCandidateV4Row,
    evidence: EvidencePhotoRow,
    potential: number,
    note: string | undefined,
    observedAt: string,
  ): Promise<{ sectorId: string; boulderId: string; protectedPhotoId: string }> {
    const areaResult = await client.query<{
      id: string;
      depth: number;
      lifecycle: string;
      aggregate_revision: string;
      geometry_revision: string;
    }>(
      `SELECT id, depth, lifecycle, aggregate_revision, geometry_revision
       FROM rockdev.development_place_containers
       WHERE id = $1 AND kind = 'AREA' AND tombstoned_at IS NULL
       FOR UPDATE`,
      [candidate.area_place_id],
    );
    const area = areaResult.rows[0];
    if (!area || Number(area.geometry_revision) !== Number(candidate.area_geometry_revision) ||
        ["BUSTED", "ARCHIVED"].includes(area.lifecycle) || area.depth >= 31) {
      throw new RockdevOperationalDetectorError(
        "candidate_not_reviewable",
        "the candidate's bound Area is no longer a valid parent for a field-confirmed Boulder",
      );
    }
    const existingSector = await client.query<{
      id: string;
      lifecycle: string;
      aggregate_revision: string;
    }>(
      `SELECT id, lifecycle, aggregate_revision
       FROM rockdev.development_place_containers
       WHERE parent_id = $1 AND kind = 'SECTOR' AND tombstoned_at IS NULL
         AND lifecycle NOT IN ('BUSTED','ARCHIVED')
         AND ST_Covers(
           footprint,
           ST_SetSRID(ST_Point($2,$3),4326)
         )
       ORDER BY ST_Area(footprint::geography), id
       LIMIT 1 FOR UPDATE`,
      [area.id, candidate.longitude, candidate.latitude],
    );
    let sectorId: string;
    let sectorRevision: number;
    let sectorLifecycle: string;
    if (existingSector.rows[0]) {
      sectorId = existingSector.rows[0].id;
      sectorRevision = Number(existingSector.rows[0].aggregate_revision);
      sectorLifecycle = existingSector.rows[0].lifecycle;
    } else {
      sectorId = deterministicUuid(candidate.id, "field-confirmed-sector-v4");
      const name = `Potential cliff-toe ${candidate.id.slice(0, 8)}`;
      const inserted = await client.query<{ created_at: Date }>(
        `INSERT INTO rockdev.development_place_containers (
           id, kind, parent_id, depth, name, lifecycle, label_point, footprint,
           footprint_mode, source_kind, created_by
         ) VALUES (
           $1,'SECTOR',$2,$3,$4,'POTENTIAL_UNVISITED',
           ST_SetSRID(ST_Point($5,$6),4326),
           ST_Buffer(ST_SetSRID(ST_Point($5,$6),4326)::geography,25)::geometry,
           'PROVISIONAL','DIRECT',$7
         ) RETURNING created_at`,
        [sectorId, area.id, area.depth + 1, name, candidate.longitude, candidate.latitude,
          actorUserId],
      );
      const basis = {
        origin: "DETECTOR_FIELD_CONFIRMATION",
        candidateId: candidate.id,
        areaPlaceId: area.id,
        radiusMetres: 25,
      };
      await client.query(
        `INSERT INTO rockdev.place_geometry_revisions (
           id, place_id, geometry_revision, label_point, footprint,
           footprint_mode, basis, basis_sha256, actor_user_id, recorded_at
         ) SELECT $1,id,1,label_point,footprint,footprint_mode,$2::jsonb,$3,$4,$5
           FROM rockdev.development_place_containers WHERE id = $6`,
        [deterministicUuid(sectorId, "field-sector-geometry-v4"), JSON.stringify(basis),
          sha256Canonical(basis), actorUserId, inserted.rows[0]!.created_at, sectorId],
      );
      const createdSnapshot = {
        placeId: sectorId,
        kind: "SECTOR",
        parentId: area.id,
        name,
        lifecycle: "POTENTIAL_UNVISITED",
        aggregateRevision: 1,
        geometryRevision: 1,
        source: "DIRECT",
        candidateId: candidate.id,
      };
      await client.query(
        `INSERT INTO rockdev.place_actions (
           id, mutation_id, action_kind, target_place_id, actor_user_id,
           request_sha256, response_snapshot, aggregate_revision, occurred_at
         ) VALUES ($1,$2,'CONTAINER_CREATED',$3,$4,$5,$6::jsonb,1,$7)`,
        [deterministicUuid(sectorId, "field-sector-create-action-v4"),
          deterministicUuid(sectorId, "field-sector-create-mutation-v4"), sectorId,
          actorUserId, sha256Canonical(basis), JSON.stringify(createdSnapshot),
          inserted.rows[0]!.created_at],
      );
      const parentBefore = Number(area.aggregate_revision);
      const parentAfter = parentBefore + 1;
      await client.query(
        `UPDATE rockdev.development_place_containers
         SET aggregate_revision = aggregate_revision + 1 WHERE id = $1`,
        [area.id],
      );
      await client.query(
        `INSERT INTO rockdev.place_actions (
           id, mutation_id, action_kind, target_place_id, actor_user_id,
           request_sha256, response_snapshot, previous_aggregate_revision,
           aggregate_revision, occurred_at
         ) VALUES ($1,$2,'CHILD_SET_CHANGED',$3,$4,$5,$6::jsonb,$7,$8,$9)`,
        [deterministicUuid(sectorId, "field-area-child-action-v4"),
          deterministicUuid(sectorId, "field-area-child-mutation-v4"), area.id,
          actorUserId, sha256Canonical({ candidateId: candidate.id, sectorId }),
          JSON.stringify({ placeId: area.id, childId: sectorId, aggregateRevision: parentAfter }),
          parentBefore, parentAfter, inserted.rows[0]!.created_at],
      );
      sectorRevision = 1;
      sectorLifecycle = "POTENTIAL_UNVISITED";
    }
    if (sectorLifecycle === "POTENTIAL_UNVISITED") {
      const transitioned = await client.query<{ updated_at: Date }>(
        `UPDATE rockdev.development_place_containers
         SET lifecycle = 'SCOUTED', aggregate_revision = aggregate_revision + 1
         WHERE id = $1 RETURNING updated_at`,
        [sectorId],
      );
      const nextRevision = sectorRevision + 1;
      const transition = {
        candidateId: candidate.id,
        from: "POTENTIAL_UNVISITED",
        to: "SCOUTED",
        potential,
        note: note ?? null,
      };
      await client.query(
        `INSERT INTO rockdev.place_actions (
           id, mutation_id, action_kind, target_place_id, actor_user_id,
           request_sha256, response_snapshot, previous_aggregate_revision,
           aggregate_revision, occurred_at
         ) VALUES ($1,$2,'LIFECYCLE_TRANSITION',$3,$4,$5,$6::jsonb,$7,$8,$9)`,
        [deterministicUuid(candidate.id, "field-sector-transition-action-v4"),
          deterministicUuid(candidate.id, "field-sector-transition-mutation-v4"), sectorId,
          actorUserId, sha256Canonical(transition), JSON.stringify(transition), sectorRevision,
          nextRevision, transitioned.rows[0]!.updated_at],
      );
      sectorRevision = nextRevision;
    }
    const boulderId = deterministicUuid(candidate.id, "field-confirmed-boulder-v4");
    const boulderName = `Field boulder ${candidate.id.slice(0, 8)}`;
    await client.query(
      `INSERT INTO rockdev.boulders (
         id, site_id, name, notes, source_project_id, source_feature_id,
         current_source_version, created_by, source_kind, place_epoch,
         parent_place_id, location, position_source, aggregate_revision,
         geometry_revision, creation_origin, originating_candidate_v4_id
       ) VALUES (
         $1,NULL,$2,$3,NULL,NULL,NULL,$4,'DIRECT',2,$5,
         ST_SetSRID(ST_Point($6,$7),4326),'DETECTOR',1,1,'DETECTOR',$8
       )`,
      [boulderId, boulderName, note ?? null, actorUserId, sectorId,
        candidate.longitude, candidate.latitude, candidate.id],
    );
    const boulderSnapshot = {
      placeId: boulderId,
      kind: "BOULDER",
      parentId: sectorId,
      name: boulderName,
      aggregateRevision: 1,
      geometryRevision: 1,
      location: { type: "Point", coordinates: [candidate.longitude, candidate.latitude] },
      source: "DETECTOR",
      originatingCandidateId: candidate.id,
    };
    await client.query(
      `INSERT INTO rockdev.boulder_place_actions (
         id, mutation_id, action_kind, target_boulder_id, parent_place_id,
         actor_user_id, request_sha256, response_snapshot,
         aggregate_revision, geometry_revision, occurred_at
       ) VALUES ($1,$2,'BOULDER_CREATED',$3,$4,$5,$6,$7::jsonb,1,1,$8)`,
      [deterministicUuid(candidate.id, "field-boulder-action-v4"),
        deterministicUuid(candidate.id, "field-boulder-mutation-v4"), boulderId, sectorId,
        actorUserId, sha256Canonical(boulderSnapshot), JSON.stringify(boulderSnapshot),
        observedAt],
    );
    const protectedPhotoId = await this.adoptDetectorEvidence(
      client,
      actorUserId,
      candidate.id,
      boulderId,
      evidence,
      "v4",
    );
    await this.audit(client, "rockdev.place.detector_field_confirmed", sectorId, {
      candidateId: candidate.id,
      runId: candidate.run_id,
      boulderId,
      protectedPhotoId,
      sectorRevision,
    }, actorUserId);
    for (const [topic, aggregateId, payload] of [
      ["rockdev.place.detector_field_confirmed", sectorId,
        { candidateId: candidate.id, sectorId, potential }],
      ["rockdev.boulder.direct.created", boulderId,
        { candidateId: candidate.id, parentPlaceId: sectorId, creationOrigin: "DETECTOR" }],
      ["rockdev.photo.direct.accepted", protectedPhotoId,
        { photoId: protectedPhotoId, boulderId, evidenceId: evidence.id }],
    ] as const) {
      await client.query(
        `INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
         VALUES ($1,$2,$3::jsonb)`,
        [topic, aggregateId, JSON.stringify(payload)],
      );
    }
    return { sectorId, boulderId, protectedPhotoId };
  }

  private async adoptDetectorEvidence(
    client: PoolClient,
    actorUserId: string,
    candidateId: string,
    boulderId: string,
    evidence: EvidencePhotoRow,
    epoch: "v4",
  ): Promise<string> {
    const uploadId = deterministicUuid(evidence.id, `adopted-upload-intent-${epoch}`);
    const submissionId = deterministicUuid(evidence.id, `adopted-photo-submission-${epoch}`);
    const protectedPhotoId = deterministicUuid(evidence.id, `adopted-protected-photo-${epoch}`);
    const intent = await client.query<EvidenceIntentRow>(
      `SELECT id, candidate_id,
              ${this.detectorGenerationEnabled
                ? "candidate_v4_id"
                : "NULL::uuid AS candidate_v4_id"},
              actor_user_id, mutation_id, request_sha256,
              original_file_name, staged_object_key, expected_sha256,
              expected_byte_size, expected_mime_type, expected_width,
              expected_height, captured_at, expires_at
       FROM rockdev.detector_evidence_upload_intents WHERE id = $1`,
      [evidence.upload_intent_id],
    );
    const upload = intent.rows[0];
    if (!upload || (upload.candidate_id ?? upload.candidate_v4_id) !== candidateId) {
      throw new RockdevOperationalDetectorError(
        "evidence_conflict",
        "verified evidence lost its immutable candidate binding",
      );
    }
    await client.query(
      `INSERT INTO rockdev.photo_upload_intents (
         id, boulder_id, uploader_user_id, mutation_id, request_sha256,
         original_file_name, staged_object_key, expected_sha256,
         expected_byte_size, expected_mime_type, expected_width,
         expected_height, captured_at, state, created_at, expires_at, completed_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
         'COMPLETED',$14,$15,$14
       )`,
      [uploadId, boulderId, actorUserId,
        deterministicUuid(evidence.id, `adopted-upload-mutation-${epoch}`),
        sha256Canonical({ candidateId, evidenceId: evidence.id, boulderId, epoch }),
        upload.original_file_name, upload.staged_object_key, upload.expected_sha256,
        safeInteger(upload.expected_byte_size, "adopted evidence byte size"),
        upload.expected_mime_type, upload.expected_width, upload.expected_height,
        upload.captured_at, evidence.verified_at, upload.expires_at],
    );
    await client.query(
      `INSERT INTO rockdev.photo_submissions (
         id, boulder_id, submitted_sha256, uploader_user_id,
         captured_at, source_kind, upload_intent_id
       ) VALUES ($1,$2,$3,$4,$5,'DIRECT',$6)`,
      [submissionId, boulderId, upload.expected_sha256, actorUserId, upload.captured_at, uploadId],
    );
    await client.query(
      `INSERT INTO rockdev.protected_photos (
         id, submission_id, blob_id, uploader_user_id,
         canonical_pixel_sha256, pixel_decoder_sha256
       ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [protectedPhotoId, submissionId, evidence.blob_id, actorUserId,
        evidence.canonical_pixel_sha256, evidence.pixel_decoder_sha256],
    );
    return protectedPhotoId;
  }

  private requireReviewReplay(
    existing: {
      label: "POSITIVE" | "NEGATIVE" | "UNSURE";
      note: string | null;
      evidence_photo_id: string | null;
      longitude: number | null;
      latitude: number | null;
      observation_accuracy_metres: number | null;
      observed_at: Date | null;
      potential: number | null;
    },
    request: RockdevDetectorCandidateReviewV2Request,
  ): void {
    const same = existing.label === request.label && (
      request.label === "UNSURE" || (
        existing.evidence_photo_id === request.evidenceId &&
        existing.note === (request.note ?? null) &&
        existing.longitude === request.observation.location.coordinates[0] &&
        existing.latitude === request.observation.location.coordinates[1] &&
        existing.observation_accuracy_metres === request.observation.accuracyMetres &&
        existing.observed_at?.toISOString() === request.observation.observedAt &&
        existing.potential === (request.label === "POSITIVE" ? request.potential : null)
      )
    );
    if (!same) {
      throw new RockdevOperationalDetectorError(
        "review_conflict",
        "reviewer already submitted different immutable candidate evidence",
      );
    }
  }

  private async validateFieldObservation(
    client: PoolClient,
    candidate: Pick<ReviewCandidateRow, "longitude" | "latitude">,
    evidence: EvidencePhotoRow,
    observation: { location: { coordinates: [number, number] }; accuracyMetres: number; observedAt: string },
  ): Promise<void> {
    const observedAt = new Date(observation.observedAt);
    const now = this.now();
    const timeViolation = detectorFieldTimeViolation(now, evidence.captured_at, observedAt);
    if (timeViolation === "gps_observation_future") {
      throw new RockdevOperationalDetectorError(
        "gps_observation_future",
        "GPS observation timestamp cannot be in the future",
      );
    }
    if (timeViolation === "gps_observation_stale") {
      throw new RockdevOperationalDetectorError(
        "gps_observation_stale",
        "GPS observation is older than ten minutes",
      );
    }
    if (timeViolation === "photo_time_mismatch") {
      throw new RockdevOperationalDetectorError(
        "photo_time_mismatch",
        "field photo capture must be within thirty minutes of the GPS observation",
      );
    }
    const distance = await client.query<{ metres: number }>(
      `SELECT ST_Distance(
         ST_SetSRID(ST_Point($1, $2), 4326)::geography,
         ST_SetSRID(ST_Point($3, $4), 4326)::geography
       )::double precision AS metres`,
      [
        candidate.longitude,
        candidate.latitude,
        observation.location.coordinates[0],
        observation.location.coordinates[1],
      ],
    );
    if ((distance.rows[0]?.metres ?? Number.POSITIVE_INFINITY) > FIELD_DISTANCE_METRES) {
      throw new RockdevOperationalDetectorError(
        "gps_too_far",
        "browser GPS observation is more than 50 metres from the candidate",
      );
    }
  }

  private async createConfirmedSite(
    client: PoolClient,
    actorUserId: string,
    candidate: ReviewCandidateRow,
    evidence: EvidencePhotoRow,
    potential: number,
    note: string | undefined,
    observedAt: string,
  ): Promise<{
    siteId: string;
    boulderId: string;
    protectedPhotoId: string;
    visitId: string;
  }> {
    const siteId = deterministicUuid(candidate.id, "field-confirmed-site");
    const boulderId = deterministicUuid(candidate.id, "field-confirmed-boulder");
    const createActionId = deterministicUuid(candidate.id, "field-site-create-action");
    const transitionActionId = deterministicUuid(candidate.id, "field-site-scouted-action");
    const visitId = deterministicUuid(candidate.id, "field-scouting-visit");
    const boulderActionId = deterministicUuid(candidate.id, "field-boulder-action");
    const uploadId = deterministicUuid(evidence.id, "adopted-upload-intent");
    const submissionId = deterministicUuid(evidence.id, "adopted-photo-submission");
    const protectedPhotoId = deterministicUuid(evidence.id, "adopted-protected-photo");
    const name = `${candidate.region_id} field boulder ${candidate.id.slice(0, 8)}`;
    const created = await client.query<{ created_at: Date; updated_at: Date }>(
      `INSERT INTO rockdev.development_sites (
         id, name, location, current_state, current_state_version,
         current_potential, source_kind, created_by
       ) VALUES (
         $1, $2, ST_SetSRID(ST_Point($3, $4), 4326),
         'POTENTIAL_UNVISITED', 1, NULL, 'DIRECT', $5
       ) RETURNING created_at, updated_at`,
      [siteId, name, candidate.longitude, candidate.latitude, actorUserId],
    );
    const createdAt = created.rows[0]!.created_at;
    const createMutationId = deterministicUuid(candidate.id, "field-site-create-mutation");
    const createdSnapshot = {
      site: {
        id: siteId,
        name,
        location: { type: "Point", coordinates: [candidate.longitude, candidate.latitude] },
        state: "POTENTIAL_UNVISITED",
        stateVersion: 1,
        source: "DIRECT",
      },
      replayed: false,
    };
    await client.query(
      `INSERT INTO rockdev.site_actions (
         id, mutation_id, action_kind, target_site_id, actor_user_id,
         request_sha256, response_snapshot, from_state, to_state,
         potential, transition_reason, occurred_at
       ) VALUES ($1, $2, 'SITE_CREATED', $3, $4, $5, $6::jsonb,
                 NULL, 'POTENTIAL_UNVISITED', NULL, NULL, $7)`,
      [
        createActionId,
        createMutationId,
        siteId,
        actorUserId,
        sha256Canonical({ actionKind: "SITE_CREATED", candidateId: candidate.id }),
        JSON.stringify(createdSnapshot),
        createdAt,
      ],
    );
    await client.query(
      `INSERT INTO rockdev.site_state_events (
         site_id, event_version, from_state, to_state, potential,
         transition_reason, actor_user_id, direct_action_id, occurred_at
       ) VALUES ($1, 1, NULL, 'POTENTIAL_UNVISITED', NULL, NULL, $2, $3, $4)`,
      [siteId, actorUserId, createActionId, createdAt],
    );
    const transitioned = await client.query<{ updated_at: Date; aggregate_revision: string }>(
      `UPDATE rockdev.development_sites
       SET current_state = 'SCOUTED', current_state_version = 2, current_potential = $2
       WHERE id = $1 RETURNING updated_at, aggregate_revision`,
      [siteId, potential],
    );
    const transitionMutationId = deterministicUuid(candidate.id, "field-site-scouted-mutation");
    const scoutedSnapshot = {
      site: {
        ...createdSnapshot.site,
        state: "SCOUTED",
        stateVersion: 2,
        potential,
        aggregateRevision: Number(transitioned.rows[0]!.aggregate_revision),
      },
      replayed: false,
    };
    await client.query(
      `INSERT INTO rockdev.site_actions (
         id, mutation_id, action_kind, target_site_id, actor_user_id,
         request_sha256, response_snapshot, from_state, to_state,
         potential, transition_reason, occurred_at
       ) VALUES ($1, $2, 'STATE_TRANSITION', $3, $4, $5, $6::jsonb,
                 'POTENTIAL_UNVISITED', 'SCOUTED', $7, $8, $9)`,
      [
        transitionActionId,
        transitionMutationId,
        siteId,
        actorUserId,
        sha256Canonical({ actionKind: "STATE_TRANSITION", candidateId: candidate.id, potential }),
        JSON.stringify(scoutedSnapshot),
        potential,
        "Field-confirmed LiDAR boulder candidate",
        observedAt,
      ],
    );
    await client.query(
      `INSERT INTO rockdev.site_state_events (
         site_id, event_version, from_state, to_state, potential,
         transition_reason, actor_user_id, direct_action_id, occurred_at
       ) VALUES ($1, 2, 'POTENTIAL_UNVISITED', 'SCOUTED', $2, $3, $4, $5, $6)`,
      [
        siteId,
        potential,
        "Field-confirmed LiDAR boulder candidate",
        actorUserId,
        transitionActionId,
        observedAt,
      ],
    );
    await client.query(
      `INSERT INTO rockdev.scouting_visits (
         id, site_id, potential, notes, visited_by, visited_at, direct_action_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [visitId, siteId, potential, note ?? null, actorUserId, observedAt, transitionActionId],
    );
    await client.query(
      `INSERT INTO rockdev.boulders (
         id, site_id, name, notes, source_kind, created_by
       ) VALUES ($1, $2, $3, $4, 'DIRECT', $5)`,
      [boulderId, siteId, `${name} boulder`, note ?? null, actorUserId],
    );
    const boulderMutationId = deterministicUuid(candidate.id, "field-boulder-mutation");
    await client.query(
      `INSERT INTO rockdev.boulder_actions (
         id, mutation_id, action_kind, target_boulder_id, target_site_id,
         actor_user_id, request_sha256, response_snapshot, occurred_at
       ) VALUES ($1, $2, 'BOULDER_CREATED', $3, $4, $5, $6, $7::jsonb, $8)`,
      [
        boulderActionId,
        boulderMutationId,
        boulderId,
        siteId,
        actorUserId,
        sha256Canonical({ actionKind: "BOULDER_CREATED", candidateId: candidate.id }),
        JSON.stringify({ boulder: { id: boulderId, siteId, name: `${name} boulder`, source: "DIRECT" }, replayed: false }),
        observedAt,
      ],
    );
    const intent = await client.query<EvidenceIntentRow>(
      `SELECT id, candidate_id,
              ${this.detectorGenerationEnabled
                ? "candidate_v4_id"
                : "NULL::uuid AS candidate_v4_id"},
              actor_user_id, mutation_id, request_sha256,
              original_file_name, staged_object_key, expected_sha256,
              expected_byte_size, expected_mime_type, expected_width,
              expected_height, captured_at, expires_at
       FROM rockdev.detector_evidence_upload_intents WHERE id = $1`,
      [evidence.upload_intent_id],
    );
    const upload = intent.rows[0]!;
    await client.query(
      `INSERT INTO rockdev.photo_upload_intents (
         id, boulder_id, uploader_user_id, mutation_id, request_sha256,
         original_file_name, staged_object_key, expected_sha256,
         expected_byte_size, expected_mime_type, expected_width,
         expected_height, captured_at, state, created_at, expires_at, completed_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
         'COMPLETED', $14, $15, $14
       )`,
      [
        uploadId,
        boulderId,
        actorUserId,
        deterministicUuid(evidence.id, "adopted-upload-mutation"),
        sha256Canonical({ candidateId: candidate.id, evidenceId: evidence.id, boulderId }),
        upload.original_file_name,
        upload.staged_object_key,
        upload.expected_sha256,
        safeInteger(upload.expected_byte_size, "adopted evidence byte size"),
        upload.expected_mime_type,
        upload.expected_width,
        upload.expected_height,
        upload.captured_at,
        evidence.verified_at,
        upload.expires_at,
      ],
    );
    await client.query(
      `INSERT INTO rockdev.photo_submissions (
         id, boulder_id, submitted_sha256, uploader_user_id,
         captured_at, source_kind, upload_intent_id
       ) VALUES ($1, $2, $3, $4, $5, 'DIRECT', $6)`,
      [submissionId, boulderId, upload.expected_sha256, actorUserId, upload.captured_at, uploadId],
    );
    await client.query(
      `INSERT INTO rockdev.protected_photos (
         id, submission_id, blob_id, uploader_user_id,
         canonical_pixel_sha256, pixel_decoder_sha256
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        protectedPhotoId,
        submissionId,
        evidence.blob_id,
        actorUserId,
        evidence.canonical_pixel_sha256,
        evidence.pixel_decoder_sha256,
      ],
    );
    await this.audit(client, "rockdev.site.detector_field_confirmed", siteId, {
      candidateId: candidate.id,
      runId: candidate.run_id,
      boulderId,
      protectedPhotoId,
      visitId,
    }, actorUserId);
    for (const [topic, aggregateId, payload] of [
      ["rockdev.site.direct.created", siteId, { actionId: createActionId, candidateId: candidate.id, site: createdSnapshot.site }],
      ["rockdev.site.direct.state_transitioned", siteId, { actionId: transitionActionId, candidateId: candidate.id, site: scoutedSnapshot.site }],
      ["rockdev.boulder.direct.created", boulderId, { actionId: boulderActionId, siteId, candidateId: candidate.id }],
      ["rockdev.photo.direct.accepted", protectedPhotoId, { photoId: protectedPhotoId, boulderId, evidenceId: evidence.id }],
    ] as const) {
      await client.query(
        `INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
         VALUES ($1, $2, $3::jsonb)`,
        [topic, aggregateId, JSON.stringify(payload)],
      );
    }
    return { siteId, boulderId, protectedPhotoId, visitId };
  }

  async status(): Promise<RockdevDetectorStatusResponse> {
    const sourceResult = await this.pool.query<{
      id: string;
      approved_at: Date | null;
    }>(
      `SELECT source.id, approval.approved_at
       FROM rockdev.geospatial_source_releases AS source
       JOIN rockdev.detector_source_registrations AS registration
         ON registration.source_release_id = source.id
       JOIN rockdev.detector_source_artifacts AS artifact
         ON artifact.source_release_id = source.id
       LEFT JOIN rockdev.geospatial_source_approvals AS approval
         ON approval.source_release_id = source.id
       GROUP BY source.id, source.first_observed_at, approval.approved_at
       HAVING count(DISTINCT artifact.artifact_kind) = 3
       ORDER BY source.first_observed_at DESC, source.id
       LIMIT 1`,
    );
    const source = sourceResult.rows[0];
    if (!source) return emptyDetectorStatus("UNSEEDED");

    const bootstrapResult = await this.pool.query<{ id: string; region_id: string }>(
      `SELECT id, region_id FROM rockdev.detector_runs
       WHERE source_release_id = $1 AND detector_kind = 'HEURISTIC_BOOTSTRAP'
       ORDER BY generated_at DESC, id DESC LIMIT 1`,
      [source.id],
    );
    const bootstrap = bootstrapResult.rows[0];
    const latestJobResult = await this.pool.query<{
      state: string;
      occurred_at: Date;
      detail: Record<string, unknown>;
    }>(
      `SELECT state, occurred_at, detail
       FROM rockdev.detector_job_status_events
       ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    );
    const latestJob = latestJobResult.rows[0];
    const regionId = bootstrap?.region_id;
    const countResult = regionId ? await this.pool.query<{
      candidates: string;
      feature_complete: string;
      resolved: string;
      positive: string;
      negative: string;
    }>(
      `WITH effective AS (
         SELECT resolved.candidate_id,
                COALESCE(correction.corrected_label, resolved.label) AS label
         FROM rockdev.detector_resolved_labels AS resolved
         JOIN rockdev.detector_candidates AS candidate ON candidate.id = resolved.candidate_id
         JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
         LEFT JOIN LATERAL (
           SELECT corrected_label
           FROM rockdev.detector_label_corrections
           WHERE candidate_id = resolved.candidate_id
           ORDER BY corrected_at DESC, id DESC LIMIT 1
         ) AS correction ON true
         WHERE run.region_id = $1
       )
       SELECT
         (SELECT count(*) FROM rockdev.detector_candidates AS candidate
          JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
          WHERE run.region_id = $1)::text AS candidates,
         (SELECT count(*) FROM rockdev.detector_candidate_features AS feature
          JOIN rockdev.detector_candidates AS candidate ON candidate.id = feature.candidate_id
          JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
          WHERE run.region_id = $1)::text AS feature_complete,
         count(*)::text AS resolved,
         count(*) FILTER (WHERE label = 'POSITIVE')::text AS positive,
         count(*) FILTER (WHERE label = 'NEGATIVE')::text AS negative
       FROM effective`,
      [regionId],
    ) : { rows: [] };
    const countRow = countResult.rows[0];
    const counts = {
      candidates: Number(countRow?.candidates ?? 0),
      featureComplete: Number(countRow?.feature_complete ?? 0),
      resolved: Number(countRow?.resolved ?? 0),
      positive: Number(countRow?.positive ?? 0),
      negative: Number(countRow?.negative ?? 0),
    };
    const snapshotResult = regionId ? await this.pool.query<{
      id: string;
      label_count: number;
      trained: boolean;
    }>(
      `SELECT snapshot.id, snapshot.label_count,
              receipt.id IS NOT NULL AS trained
       FROM rockdev.detector_training_snapshots AS snapshot
       LEFT JOIN rockdev.detector_training_receipts AS receipt
         ON receipt.snapshot_id = snapshot.id
       WHERE snapshot.region_id = $1
       ORDER BY snapshot.sequence DESC LIMIT 1`,
      [regionId],
    ) : { rows: [] };
    const snapshot = snapshotResult.rows[0];
    const nextSnapshotAt = snapshot ? snapshot.label_count + 100 : 300;
    const untrainedSnapshot = snapshot !== undefined && !snapshot.trained;
    const trainingReady = untrainedSnapshot || (
      counts.resolved >= nextSnapshotAt && counts.positive >= 60 && counts.negative >= 60
    );
    const shadowResult = regionId ? await this.pool.query<{
      model_version: string;
      validation_sample_size: number;
      validation_precision: number;
    }>(
      `SELECT model_version, validation_sample_size, validation_precision
       FROM rockdev.detector_runs
       WHERE region_id = $1 AND detector_kind = 'COMPACT_CNN' AND mode = 'SHADOW'
       ORDER BY generated_at DESC, id DESC LIMIT 1`,
      [regionId],
    ) : { rows: [] };
    const shadow = shadowResult.rows[0];
    const detectorGenerationStaleness = this.detectorGenerationEnabled
      ? `AND NOT EXISTS (
           SELECT 1
           FROM rockdev.detector_training_receipts_v2 AS receipt
           JOIN rockdev.detector_training_staleness_events_v2 AS stale
             ON stale.snapshot_id = receipt.snapshot_id
           WHERE receipt.model_version = activation.model_version
         )`
      : "";
    const activeResult = regionId ? await this.pool.query<{ model_version: string }>(
      `SELECT activation.model_version
       FROM rockdev.detector_activations AS activation
       WHERE activation.region_id = $1
         AND NOT EXISTS (
           SELECT 1 FROM rockdev.detector_model_status_events AS event
           WHERE event.model_version = activation.model_version AND event.state = 'STALE'
         )
         ${detectorGenerationStaleness}
       ORDER BY activation.activated_at DESC, activation.id DESC LIMIT 1`,
      [regionId],
    ) : { rows: [] };
    const activeModelVersion = activeResult.rows[0]?.model_version;
    const publishedModelResult = regionId ? await this.pool.query<{ present: boolean }>(
      this.detectorGenerationEnabled
        ? `SELECT EXISTS (
             SELECT 1 FROM rockdev.detector_training_receipts AS receipt
             JOIN rockdev.detector_training_snapshots AS snapshot
               ON snapshot.id = receipt.snapshot_id
             WHERE snapshot.region_id = $1
             UNION ALL
             SELECT 1 FROM rockdev.detector_training_receipts_v2 AS receipt
             JOIN rockdev.detector_training_snapshots_v2 AS snapshot
               ON snapshot.id = receipt.snapshot_id
             JOIN rockdev.detector_area_bindings AS binding
               ON binding.id = snapshot.area_binding_id
             WHERE binding.source_release_id = $2
           ) AS present`
        : `SELECT EXISTS (
             SELECT 1 FROM rockdev.detector_training_receipts AS receipt
             JOIN rockdev.detector_training_snapshots AS snapshot
               ON snapshot.id = receipt.snapshot_id
             WHERE snapshot.region_id = $1
           ) AS present`,
      this.detectorGenerationEnabled ? [regionId, source.id] : [regionId],
    ) : { rows: [] };
    const activationPredicted = shadow?.validation_sample_size ?? 0;
    const activationPrecision = shadow?.validation_precision ?? 0;
    const activationReady = activationPredicted >= 100 && activationPrecision >= 0.75;
    const running = latestJob && [
      "QUEUED", "STARTED", "SOURCE_VERIFIED", "CANDIDATES_GENERATED",
      "RUN_IMPORTED", "FEATURES_IMPORTED",
    ].includes(latestJob.state);
    let state: RockdevDetectorStatusResponse["state"];
    if (!source.approved_at) state = "AWAITING_SOURCE_APPROVAL";
    else if (latestJob?.state === "FAILED") state = "FAILED";
    else if (activeModelVersion) state = "ACTIVE";
    else if (shadow || publishedModelResult.rows[0]?.present) state = "MODEL_VALIDATING";
    else if (trainingReady) state = "TRAINING_READY";
    else if (!bootstrap || running) state = "SCANNING";
    else state = "FIELD_REVIEW";
    const failureCode = typeof latestJob?.detail.code === "string"
      ? latestJob.detail.code.slice(0, 128) : "detector_job_failed";
    return RockdevDetectorStatusResponseSchema.parse({
      state,
      sourceReleaseId: source.id,
      ...(bootstrap ? { bootstrapRunId: bootstrap.id } : {}),
      ...(activeModelVersion ? { activeModelVersion } : {}),
      counts,
      trainingGate: {
        requiredResolved: 300,
        requiredPositive: 60,
        requiredNegative: 60,
        nextSnapshotAt,
        ready: trainingReady,
      },
      activationGate: {
        requiredPredictedPositives: 100,
        requiredPrecision: 0.75,
        predictedPositives: activationPredicted,
        precision: activationPrecision,
        ready: activationReady,
      },
      ...(state === "FAILED" && latestJob ? {
        failure: { code: failureCode, occurredAt: latestJob.occurred_at.toISOString() },
      } : {}),
    });
  }

  async candidates(query: DetectorCandidateQuery): Promise<RockdevDetectorCandidatesResponse> {
    const experimentalCandidateColumns = this.lnegExperimentEnabled
      ? `experiment.experiment_id,
         experiment.baseline_score AS experimental_baseline_score,
         experiment.experimental_geology_score, experiment.lithology,
         experiment.geological_system, experiment.contact_distance_band,
         experiment.fault_distance_band, experiment.ambiguous AS geology_ambiguous,
         experiment.missing AS geology_missing, experiment.reviewer_label`
      : `NULL::uuid AS experiment_id,
         NULL::double precision AS experimental_baseline_score,
         NULL::double precision AS experimental_geology_score,
         NULL::text AS lithology, NULL::text AS geological_system,
         NULL::text AS contact_distance_band, NULL::text AS fault_distance_band,
         NULL::boolean AS geology_ambiguous, NULL::boolean AS geology_missing,
         NULL::text AS reviewer_label`;
    const experimentalCandidateJoin = this.lnegExperimentEnabled
      ? `LEFT JOIN LATERAL (
           SELECT score.experiment_id, score.baseline_score,
                  score.experimental_geology_score, context.lithology,
                  context.geological_system, context.contact_distance_band,
                  context.fault_distance_band, context.ambiguous, context.missing,
                  shadow.reviewer_label
           FROM rockdev.lneg_experimental_candidate_scores AS score
           JOIN rockdev.lneg_shadow_experiments AS shadow ON shadow.id = score.experiment_id
           JOIN rockdev.lneg_candidate_context AS context
             ON context.candidate_id = score.candidate_id
            AND context.context_source_id = shadow.context_source_id
            AND context.feature_batch_id = shadow.context_feature_batch_id
           WHERE score.candidate_id = candidate.id
           ORDER BY shadow.published_at DESC, shadow.id DESC
           LIMIT 1
         ) AS experiment ON true`
      : "";
    const detectorGenerationCandidateCte = this.detectorGenerationEnabled
      ? `, v4 AS (
         SELECT candidate.id, candidate.run_id,
                'CLIFF_TOE_APRON'::text AS detector_kind,
                run.generated_at, resolved.label AS resolved_label,
                NULL::rockdev.detector_label_value AS corrected_label,
                feature.candidate_id IS NOT NULL AS feature_complete,
                1::bigint AS freshness,
                candidate.location, candidate.footprint,
                candidate.candidate_kind::text AS candidate_kind,
                candidate.weighted_score AS heuristic_score,
                NULL::double precision AS model_score,
                candidate.weighted_score AS ensemble_score,
                candidate.reason_codes,
                CASE
                  WHEN resolved.label = 'POSITIVE' THEN 'CONFIRMED'
                  WHEN resolved.label = 'NEGATIVE' THEN 'NEGATIVE'
                  WHEN job.mode = 'AUTO_CREATE' THEN 'MODEL_PREDICTED'
                  ELSE 'UNREVIEWED'
                END AS status,
                candidate.profile_id, candidate.profile_digest,
                candidate.component_scores,
                candidate.source_cliff_evidence AS source_cliff,
                candidate.descent_trace_summary AS descent,
                candidate.landing_evidence AS landing,
                candidate.nearest_way_id, candidate.nearest_way_class,
                candidate.nearest_way_access, candidate.nearest_way_distance_metres,
                ${experimentalCandidateColumns}
         FROM rockdev.detector_candidates_v4 AS candidate
         JOIN rockdev.detector_runs_v4 AS run ON run.id = candidate.run_id
         JOIN rockdev.detector_jobs_v4 AS job ON job.id = run.job_id
         LEFT JOIN rockdev.detector_resolved_labels_v4 AS resolved
           ON resolved.candidate_id = candidate.id
         LEFT JOIN rockdev.detector_candidate_features_v4 AS feature
           ON feature.candidate_id = candidate.id
         ${experimentalCandidateJoin}
       )`
      : "";
    const detectorGenerationCandidateUnion = this.detectorGenerationEnabled
      ? `UNION ALL
         SELECT id, run_id, detector_kind, location, footprint,
                candidate_kind, status, heuristic_score, model_score,
                ensemble_score, reason_codes, feature_complete, generated_at,
                profile_id, profile_digest, component_scores, source_cliff,
                descent, landing, nearest_way_id, nearest_way_class,
                nearest_way_access, nearest_way_distance_metres, experiment_id,
                experimental_baseline_score, experimental_geology_score,
                lithology, geological_system, contact_distance_band,
                fault_distance_band, geology_ambiguous, geology_missing, reviewer_label
         FROM v4`
      : "";
    const result = await this.pool.query<{
      id: string;
      run_id: string;
      detector_kind: "HEURISTIC_BOOTSTRAP" | "COMPACT_CNN" | "CLIFF_TOE_APRON";
      location: string;
      footprint: string;
      candidate_kind: RockdevDetectorMapCandidateKind;
      status: DetectorCandidateQuery["status"];
      heuristic_score: number;
      model_score: number | null;
      ensemble_score: number;
      reason_codes: string[];
      feature_complete: boolean;
      generated_at: Date;
      profile_id: string | null;
      profile_digest: string | null;
      component_scores: Record<string, number> | null;
      source_cliff: Record<string, unknown> | null;
      descent: Record<string, unknown> | null;
      landing: Record<string, unknown> | null;
      nearest_way_id: string | null;
      nearest_way_class: string | null;
      nearest_way_access: "ALLOWED" | "DESIGNATED" | "PERMISSIVE" | "UNKNOWN" | "PRIVATE" | "PROHIBITED" | null;
      nearest_way_distance_metres: number | null;
      experiment_id: string | null;
      experimental_baseline_score: number | null;
      experimental_geology_score: number | null;
      lithology: string | null;
      geological_system: string | null;
      contact_distance_band: "ON" | "LT_25M" | "LT_100M" | "LT_500M" | "GE_500M" | "MISSING" | null;
      fault_distance_band: "ON" | "LT_25M" | "LT_100M" | "LT_500M" | "GE_500M" | "MISSING" | null;
      geology_ambiguous: boolean | null;
      geology_missing: boolean | null;
      reviewer_label: string | null;
    }>(
      `WITH corrected AS (
         SELECT DISTINCT ON (candidate_id) candidate_id, corrected_label
         FROM rockdev.detector_label_corrections
         ORDER BY candidate_id, corrected_at DESC, id DESC
       ), ranked AS (
         SELECT candidate.*, run.detector_kind, run.generated_at,
                resolved.label AS resolved_label, corrected.corrected_label,
                feature.candidate_id IS NOT NULL AS feature_complete,
                row_number() OVER (
                  PARTITION BY COALESCE(candidate.stable_key, candidate.id::text)
                  ORDER BY run.generated_at DESC, candidate.id DESC
                ) AS freshness
         FROM rockdev.detector_candidates AS candidate
         JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
         LEFT JOIN rockdev.detector_resolved_labels AS resolved
           ON resolved.candidate_id = candidate.id
         LEFT JOIN corrected ON corrected.candidate_id = candidate.id
         LEFT JOIN rockdev.detector_candidate_features AS feature
           ON feature.candidate_id = candidate.id
         WHERE NOT EXISTS (
           SELECT 1 FROM rockdev.audit_events AS retirement
           WHERE retirement.action = 'rockdev.detector.legacy_epoch.retired'
             AND retirement.target_type = 'rockdev.detector_candidate_epoch'
             AND retirement.target_id = '1'
         )
       ), legacy AS (
         SELECT ranked.*,
                CASE
                  WHEN candidate_kind = 'CLIFF_OUTCROP' THEN 'CLIFF_CONTEXT'
                  WHEN candidate_kind = 'TALUS' THEN 'TALUS_CONTEXT'
                  WHEN COALESCE(corrected_label, resolved_label) = 'POSITIVE' THEN 'CONFIRMED'
                  WHEN COALESCE(corrected_label, resolved_label) = 'NEGATIVE' THEN 'NEGATIVE'
                  WHEN detector_kind = 'COMPACT_CNN' THEN 'MODEL_PREDICTED'
                  ELSE 'UNREVIEWED'
                END AS status,
                NULL::uuid AS profile_id, NULL::text AS profile_digest,
                NULL::jsonb AS component_scores, NULL::jsonb AS source_cliff,
                NULL::jsonb AS descent, NULL::jsonb AS landing,
                NULL::bigint AS nearest_way_id, NULL::text AS nearest_way_class,
                NULL::text AS nearest_way_access,
                NULL::double precision AS nearest_way_distance_metres,
                NULL::uuid AS experiment_id,
                NULL::double precision AS experimental_baseline_score,
                NULL::double precision AS experimental_geology_score,
                NULL::text AS lithology, NULL::text AS geological_system,
                NULL::text AS contact_distance_band, NULL::text AS fault_distance_band,
                NULL::boolean AS geology_ambiguous, NULL::boolean AS geology_missing,
                NULL::text AS reviewer_label
         FROM ranked
         WHERE freshness = 1
       )${detectorGenerationCandidateCte}, classified AS (
         SELECT id, run_id, detector_kind::text, location, footprint,
                candidate_kind::text, status::text, heuristic_score, model_score,
                ensemble_score, reason_codes, feature_complete, generated_at,
                profile_id, profile_digest, component_scores, source_cliff,
                descent, landing, nearest_way_id, nearest_way_class,
                nearest_way_access, nearest_way_distance_metres, experiment_id,
                experimental_baseline_score, experimental_geology_score,
                lithology, geological_system, contact_distance_band,
                fault_distance_band, geology_ambiguous, geology_missing, reviewer_label
         FROM legacy
         ${detectorGenerationCandidateUnion}
       )
       SELECT id, run_id, detector_kind,
              ST_AsGeoJSON(location) AS location,
              ST_AsGeoJSON(footprint) AS footprint,
              candidate_kind, status, heuristic_score, model_score,
              ensemble_score, reason_codes, feature_complete, generated_at,
              profile_id, profile_digest, component_scores, source_cliff,
              descent, landing, nearest_way_id, nearest_way_class,
              nearest_way_access, nearest_way_distance_metres, experiment_id,
              experimental_baseline_score, experimental_geology_score,
              lithology, geological_system, contact_distance_band,
              fault_distance_band, geology_ambiguous, geology_missing, reviewer_label
       FROM classified
       WHERE location && ST_MakeEnvelope($1, $2, $3, $4, 4326)
         AND ($5::text IS NULL OR candidate_kind = $5)
         AND ensemble_score >= $6
         AND ($7::text IS NULL OR status = $7)
       ORDER BY ensemble_score DESC, id
       LIMIT $8 OFFSET $9`,
      [
        query.west,
        query.south,
        query.east,
        query.north,
        query.kind ?? null,
        query.minimumScore ?? 0,
        query.status ?? null,
        query.limit + 1,
        query.offset,
      ],
    );
    const hasNext = result.rows.length > query.limit;
    return RockdevDetectorCandidatesResponseSchema.parse({
      candidates: result.rows.slice(0, query.limit).map((row) => ({
        candidateId: row.id,
        runId: row.run_id,
        detectorKind: row.detector_kind,
        location: JSON.parse(row.location),
        footprint: JSON.parse(row.footprint),
        candidateKind: row.candidate_kind,
        status: row.status,
        heuristicScore: row.heuristic_score,
        ...(row.model_score === null ? {} : { modelScore: row.model_score }),
        ensembleScore: row.ensemble_score,
        reasonCodes: row.reason_codes,
        featureComplete: row.feature_complete,
        generatedAt: row.generated_at.toISOString(),
        ...(row.profile_id ? {
          profileId: row.profile_id,
          profileDigest: row.profile_digest,
          componentScores: row.component_scores,
          sourceCliff: row.source_cliff,
          descent: row.descent,
          landing: row.landing,
          nearestWay: row.nearest_way_id === null ? null : {
            wayId: row.nearest_way_id,
            highwayClass: row.nearest_way_class,
            access: row.nearest_way_access,
            distanceMetres: row.nearest_way_distance_metres,
          },
        } : {}),
        ...(row.experiment_id ? {
          experimentalGeology: {
            experimentId: row.experiment_id,
            baselineScore: row.experimental_baseline_score,
            score: row.experimental_geology_score,
            lithology: row.lithology,
            geologicalSystem: row.geological_system,
            contactDistanceBand: row.contact_distance_band,
            faultDistanceBand: row.fault_distance_band,
            ambiguous: row.geology_ambiguous,
            missing: row.geology_missing,
            label: row.reviewer_label,
          },
        } : {}),
      })),
      ...(hasNext ? { nextCursor: String(query.offset + query.limit) } : {}),
    });
  }

  async correctLabel(
    actorUserIdInput: string,
    input: RockdevDetectorCorrectionRequest,
  ): Promise<RockdevDetectorCorrectionResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const request = RockdevDetectorCorrectionRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-correction:${request.candidateId}`],
      );
      const resolvedResult = await client.query<{
        id: string;
        label: "POSITIVE" | "NEGATIVE";
        region_id: string;
      }>(
        `SELECT resolved.id, resolved.label, run.region_id
         FROM rockdev.detector_resolved_labels AS resolved
         JOIN rockdev.detector_candidates AS candidate ON candidate.id = resolved.candidate_id
         JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
         WHERE resolved.candidate_id = $1`,
        [request.candidateId],
      );
      const resolved = resolvedResult.rows[0];
      if (!resolved) {
        throw new RockdevOperationalDetectorError(
          "correction_not_found",
          "resolved candidate label was not found",
        );
      }
      const latestResult = await client.query<{
        id: string;
        previous_label: "POSITIVE" | "NEGATIVE";
        corrected_label: "POSITIVE" | "NEGATIVE";
        actor_user_id: string;
        reason: string;
        corrected_at: Date;
      }>(
        `SELECT id, previous_label, corrected_label, actor_user_id, reason, corrected_at
         FROM rockdev.detector_label_corrections
         WHERE candidate_id = $1
         ORDER BY corrected_at DESC, id DESC LIMIT 1`,
        [request.candidateId],
      );
      const latest = latestResult.rows[0];
      if (
        latest && latest.corrected_label === request.correctedLabel &&
        latest.actor_user_id === actorUserId && latest.reason === request.reason
      ) {
        const stale = await this.staleModelsForCorrection(client, latest.id);
        await client.query("COMMIT");
        return RockdevDetectorCorrectionResponseSchema.parse({
          correctionId: latest.id,
          candidateId: request.candidateId,
          previousLabel: latest.previous_label,
          correctedLabel: latest.corrected_label,
          staleModelVersions: stale,
          correctedAt: latest.corrected_at.toISOString(),
          replayed: true,
        });
      }
      const effective = latest?.corrected_label ?? resolved.label;
      if (effective === request.correctedLabel) {
        throw new RockdevOperationalDetectorError(
          "correction_conflict",
          "corrected label must differ from the current effective label",
        );
      }
      const correctionId = randomUUID();
      const inserted = await client.query<{ corrected_at: Date }>(
        `INSERT INTO rockdev.detector_label_corrections (
           id, candidate_id, resolved_label_id, previous_label,
           corrected_label, actor_user_id, reason
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING corrected_at`,
        [
          correctionId,
          request.candidateId,
          resolved.id,
          effective,
          request.correctedLabel,
          actorUserId,
          request.reason,
        ],
      );
      const correctedAt = inserted.rows[0]!.corrected_at;
      const affected = await client.query<{ model_version: string }>(
        this.detectorGenerationEnabled
          ? `SELECT DISTINCT affected.model_version
             FROM (
               SELECT receipt.model_version
               FROM rockdev.detector_training_snapshot_items AS item
               JOIN rockdev.detector_training_receipts AS receipt
                 ON receipt.snapshot_id = item.snapshot_id
               WHERE item.candidate_id = $1
               UNION ALL
               SELECT receipt.model_version
               FROM rockdev.detector_training_snapshot_items_v2 AS item
               JOIN rockdev.detector_training_receipts_v2 AS receipt
                 ON receipt.snapshot_id = item.snapshot_id
               WHERE item.candidate_id = $1
             ) AS affected
             ORDER BY affected.model_version`
          : `SELECT DISTINCT receipt.model_version
             FROM rockdev.detector_training_snapshot_items AS item
             JOIN rockdev.detector_training_receipts AS receipt
               ON receipt.snapshot_id = item.snapshot_id
             WHERE item.candidate_id = $1
             ORDER BY receipt.model_version`,
        [request.candidateId],
      );
      for (const row of affected.rows) {
        await client.query(
          `INSERT INTO rockdev.detector_model_status_events (
             event_id, model_version, state, correction_id, detail, occurred_at
           ) VALUES ($1, $2, 'STALE', $3, $4::jsonb, $5)
           ON CONFLICT (event_id) DO NOTHING`,
          [
            deterministicUuid(correctionId, `model-stale:${row.model_version}`),
            row.model_version,
            correctionId,
            JSON.stringify({ candidateId: request.candidateId, reason: request.reason }),
            correctedAt,
          ],
        );
      }
      await this.audit(client, "rockdev.detector.label.corrected", correctionId, {
        candidateId: request.candidateId,
        previousLabel: effective,
        correctedLabel: request.correctedLabel,
        staleModelVersions: affected.rows.map((row) => row.model_version),
        reason: request.reason,
      }, actorUserId);
      await client.query(
        `INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
         VALUES ('rockdev.detector.label.corrected', $1, $2::jsonb)`,
        [correctionId, JSON.stringify({
          correctionId,
          candidateId: request.candidateId,
          previousLabel: effective,
          correctedLabel: request.correctedLabel,
          staleModelVersions: affected.rows.map((row) => row.model_version),
        })],
      );
      await this.freezeEligibleSnapshot(client, resolved.region_id, correctedAt);
      await client.query("COMMIT");
      return RockdevDetectorCorrectionResponseSchema.parse({
        correctionId,
        candidateId: request.candidateId,
        previousLabel: effective,
        correctedLabel: request.correctedLabel,
        staleModelVersions: affected.rows.map((row) => row.model_version),
        correctedAt: correctedAt.toISOString(),
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async staleModelsForCorrection(
    client: PoolClient,
    correctionId: string,
  ): Promise<string[]> {
    const result = await client.query<{ model_version: string }>(
      `SELECT model_version FROM rockdev.detector_model_status_events
       WHERE correction_id = $1 AND state = 'STALE'
       ORDER BY model_version`,
      [correctionId],
    );
    return result.rows.map((row) => row.model_version);
  }

  private async freezeEligibleSnapshot(
    client: PoolClient,
    regionId: string,
    cutoffAt: Date,
  ): Promise<string | undefined> {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
      [`rockdev:detector-training-snapshot:${regionId}`],
    );
    const latestResult = await client.query<{ sequence: number; label_count: number }>(
      `SELECT sequence, label_count FROM rockdev.detector_training_snapshots
       WHERE region_id = $1 ORDER BY sequence DESC LIMIT 1`,
      [regionId],
    );
    const latest = latestResult.rows[0];
    const nextRequired = latest ? latest.label_count + 100 : 300;
    const labels = await client.query<{
      resolved_label_id: string;
      candidate_id: string;
      effective_label: "POSITIVE" | "NEGATIVE";
      feature_sha256: string;
      spatial_block: string;
      source_release_id: string;
    }>(
      `SELECT resolved.id AS resolved_label_id, candidate.id AS candidate_id,
              COALESCE(correction.corrected_label, resolved.label) AS effective_label,
              feature.feature_sha256,
              floor(ST_X(ST_Transform(candidate.location, 3857)) / 2000)::integer::text
                || ':' ||
              floor(ST_Y(ST_Transform(candidate.location, 3857)) / 2000)::integer::text
                AS spatial_block,
              run.source_release_id
       FROM rockdev.detector_resolved_labels AS resolved
       JOIN rockdev.detector_candidates AS candidate ON candidate.id = resolved.candidate_id
       JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
       JOIN rockdev.detector_candidate_features AS feature ON feature.candidate_id = candidate.id
       LEFT JOIN LATERAL (
         SELECT corrected_label
         FROM rockdev.detector_label_corrections
         WHERE candidate_id = resolved.candidate_id AND corrected_at <= $2
         ORDER BY corrected_at DESC, id DESC LIMIT 1
       ) AS correction ON true
       WHERE run.region_id = $1 AND candidate.candidate_kind = 'BOULDER_CLUSTER'
         AND resolved.resolved_at <= $2
       ORDER BY resolved.resolved_at, candidate.id`,
      [regionId, cutoffAt],
    );
    if (labels.rows.length < nextRequired) return undefined;
    const positiveCount = labels.rows.filter((row) => row.effective_label === "POSITIVE").length;
    const negativeCount = labels.rows.length - positiveCount;
    if (positiveCount < 60 || negativeCount < 60) return undefined;
    const sequence = (latest?.sequence ?? 0) + 1;
    const items = labels.rows.map((row, ordinal) => ({
      ordinal,
      candidateId: row.candidate_id,
      resolvedLabelId: row.resolved_label_id,
      effectiveLabel: row.effective_label,
      spatialBlock: row.spatial_block,
      partition: detectorSpatialPartition(row.spatial_block),
      featureSha256: row.feature_sha256,
    }));
    const sourceReleaseIds = [...new Set(labels.rows.map((row) => row.source_release_id))].sort();
    const manifest = {
      schemaVersion: 1,
      contract: "topomare.rockdev.detector-training-snapshot.v1",
      regionId,
      sequence,
      cutoffAt: cutoffAt.toISOString(),
      labelCount: items.length,
      positiveCount,
      negativeCount,
      sourceReleaseIds,
      split: { algorithm: "sha256-block-mod3-v1", blockSizeMetres: 2_000 },
      items,
    };
    const snapshotSha256 = sha256Canonical(manifest);
    const snapshotId = deterministicUuid(snapshotSha256, "training-snapshot");
    await client.query(
      `INSERT INTO rockdev.detector_training_snapshots (
         id, region_id, sequence, cutoff_at, label_count,
         positive_count, negative_count, snapshot_sha256
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        snapshotId,
        regionId,
        sequence,
        cutoffAt,
        items.length,
        positiveCount,
        negativeCount,
        snapshotSha256,
      ],
    );
    for (const item of items) {
      await client.query(
        `INSERT INTO rockdev.detector_training_snapshot_items (
           snapshot_id, ordinal, candidate_id, resolved_label_id,
           effective_label, spatial_block, partition, feature_sha256
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::rockdev.detector_snapshot_partition, $8)`,
        [
          snapshotId,
          item.ordinal,
          item.candidateId,
          item.resolvedLabelId,
          item.effectiveLabel,
          item.spatialBlock,
          item.partition,
          item.featureSha256,
        ],
      );
    }
    await this.audit(client, "rockdev.detector.training_snapshot.frozen", snapshotId, {
      snapshotSha256,
      labelCount: items.length,
      positiveCount,
      negativeCount,
      sourceReleaseIds,
    });
    await client.query(
      `INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
       VALUES ('rockdev.detector.training_snapshot.frozen', $1, $2::jsonb)`,
      [snapshotId, JSON.stringify({ snapshotId, snapshotSha256, labelCount: items.length })],
    );
    return snapshotId;
  }

  async latestTrainingSnapshot(): Promise<{
    snapshotId: string;
    snapshotSha256: string;
    labelCount: number;
  } | undefined> {
    const result = await this.pool.query<{
      id: string;
      snapshot_sha256: string;
      label_count: number;
    }>(
      `SELECT snapshot.id, snapshot.snapshot_sha256, snapshot.label_count
       FROM rockdev.detector_training_snapshots AS snapshot
       LEFT JOIN rockdev.detector_training_receipts AS receipt ON receipt.snapshot_id = snapshot.id
       WHERE receipt.id IS NULL
       ORDER BY snapshot.created_at, snapshot.id LIMIT 1`,
    );
    const row = result.rows[0];
    return row ? {
      snapshotId: row.id,
      snapshotSha256: row.snapshot_sha256,
      labelCount: row.label_count,
    } : undefined;
  }

  async trainingSnapshot(
    snapshotIdInput: string,
    cursorInput = 0,
  ): Promise<RockdevDetectorTrainingSnapshotPage> {
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    const cursor = Number.isSafeInteger(cursorInput) && cursorInput >= 0 ? cursorInput : -1;
    if (cursor < 0) {
      throw new RockdevOperationalDetectorError("snapshot_not_found", "snapshot cursor is invalid");
    }
    const snapshotResult = await this.pool.query<{
      snapshot_sha256: string;
      sequence: number;
      cutoff_at: Date;
      label_count: number;
      positive_count: number;
      negative_count: number;
    }>(
      `SELECT snapshot_sha256, sequence, cutoff_at, label_count,
              positive_count, negative_count
       FROM rockdev.detector_training_snapshots WHERE id = $1`,
      [snapshotId],
    );
    const snapshot = snapshotResult.rows[0];
    if (!snapshot || cursor > snapshot.label_count) {
      throw new RockdevOperationalDetectorError("snapshot_not_found", "training snapshot was not found");
    }
    const [items, sources] = await Promise.all([
      this.pool.query<{
        ordinal: number;
        candidate_id: string;
        effective_label: "POSITIVE" | "NEGATIVE";
        spatial_block: string;
        partition: "TRAIN" | "HOLDOUT";
        feature_sha256: string;
        slope: number[];
        roughness: number[];
        local_relief: number[];
        curvature: number[];
      }>(
        `SELECT item.ordinal, item.candidate_id, item.effective_label,
                item.spatial_block, item.partition, item.feature_sha256,
                feature.slope, feature.roughness, feature.local_relief, feature.curvature
         FROM rockdev.detector_training_snapshot_items AS item
         JOIN rockdev.detector_candidate_features AS feature
           ON feature.candidate_id = item.candidate_id
         WHERE item.snapshot_id = $1 AND item.ordinal >= $2
         ORDER BY item.ordinal LIMIT $3`,
        [snapshotId, cursor, TRAINING_PAGE_SIZE],
      ),
      this.pool.query<{ source_release_id: string }>(
        `SELECT DISTINCT run.source_release_id
         FROM rockdev.detector_training_snapshot_items AS item
         JOIN rockdev.detector_candidates AS candidate ON candidate.id = item.candidate_id
         JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
         WHERE item.snapshot_id = $1 ORDER BY run.source_release_id`,
        [snapshotId],
      ),
    ]);
    const next = cursor + items.rows.length;
    return RockdevDetectorTrainingSnapshotPageSchema.parse({
      snapshotId,
      snapshotSha256: snapshot.snapshot_sha256,
      sequence: snapshot.sequence,
      cutoffAt: snapshot.cutoff_at.toISOString(),
      labelCount: snapshot.label_count,
      positiveCount: snapshot.positive_count,
      negativeCount: snapshot.negative_count,
      sourceReleaseIds: sources.rows.map((row) => row.source_release_id),
      items: items.rows.map((row) => ({
        ordinal: row.ordinal,
        candidateId: row.candidate_id,
        truth: row.effective_label === "POSITIVE",
        spatialBlock: row.spatial_block,
        partition: row.partition,
        featureSha256: row.feature_sha256,
        channels: {
          slope: row.slope,
          roughness: row.roughness,
          localRelief: row.local_relief,
          curvature: row.curvature,
        },
      })),
      ...(next < snapshot.label_count ? { nextCursor: next } : {}),
    });
  }

  async nextPublishedJob(): Promise<RockdevDetectorPublishedJob | undefined> {
    const detectorGenerationStaleness = this.detectorGenerationEnabled
      ? `AND NOT EXISTS (
           SELECT 1
           FROM rockdev.detector_training_receipts_v2 AS receipt
           JOIN rockdev.detector_training_staleness_events_v2 AS stale
             ON stale.snapshot_id = receipt.snapshot_id
           WHERE receipt.model_version = activation.model_version
         )`
      : "";
    const result = await this.pool.query<{ job_sha256: string; job: unknown }>(
      `SELECT publication.job_sha256, publication.job
       FROM rockdev.detector_job_publications AS publication
       JOIN rockdev.detector_activations AS activation
         ON activation.id = publication.activation_id
       WHERE NOT EXISTS (
           SELECT 1 FROM rockdev.detector_job_status_events AS event
           WHERE event.job_id = publication.id AND event.state = 'SUCCEEDED'
         )
         AND NOT EXISTS (
           SELECT 1 FROM rockdev.detector_model_status_events AS event
           WHERE event.model_version = activation.model_version AND event.state = 'STALE'
         )
         ${detectorGenerationStaleness}
       ORDER BY publication.published_at, publication.id
       LIMIT 1`,
    );
    const row = result.rows[0];
    if (!row) return undefined;
    const publication = RockdevDetectorPublishedJobSchema.parse({
      jobSha256: row.job_sha256,
      job: row.job,
    });
    if (sha256Canonical(publication.job) !== publication.jobSha256) {
      throw new RockdevOperationalDetectorError(
        "model_integrity_mismatch",
        "published automatic job differs from its immutable digest",
      );
    }
    return publication;
  }

  async publishModel(input: RockdevDetectorModelPublication): Promise<{
    modelVersion: string;
    modelSha256: string;
    receiptSha256: string;
    replayed: boolean;
  }> {
    const publication = RockdevDetectorModelPublicationSchema.parse(input);
    const modelSha256 = sha256Canonical(publication.model);
    const receiptSha256 = sha256Canonical(publication.receipt);
    if (
      modelSha256 !== publication.receipt.modelSha256 ||
      receiptSha256 !== publication.receiptSha256
    ) {
      throw new RockdevOperationalDetectorError(
        "model_integrity_mismatch",
        "model or training receipt digest differs from its canonical payload",
      );
    }
    const holdout = publication.receipt.holdout;
    const expectedPredicted = holdout.truePositive + holdout.falsePositive;
    const expectedPrecision = expectedPredicted === 0 ? 0 : holdout.truePositive / expectedPredicted;
    if (
      holdout.predictedPositives !== expectedPredicted ||
      Math.abs(holdout.precision - expectedPrecision) > 1e-12
    ) {
      throw new RockdevOperationalDetectorError(
        "model_integrity_mismatch",
        "training receipt holdout counts are internally inconsistent",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-model:${publication.model.modelVersion}`],
      );
      const detectorGenerationSnapshotUnion = this.detectorGenerationEnabled
        ? `UNION ALL
           SELECT 2::smallint AS snapshot_epoch, snapshot.snapshot_sha256, snapshot.cutoff_at,
                  snapshot.candidate_label_count + snapshot.included_manual_boulder_count
                    AS label_count,
                  snapshot.positive_count, snapshot.negative_count,
                  count(*)::text AS item_count,
                  count(*) FILTER (WHERE item.effective_label = 'POSITIVE')::text
                    AS positive_item_count,
                  count(*) FILTER (WHERE item.effective_label = 'NEGATIVE')::text
                    AS negative_item_count,
                  count(*) FILTER (WHERE item.partition = 'HOLDOUT')::text
                    AS holdout_item_count,
                  count(*) FILTER (
                    WHERE item.partition = 'HOLDOUT' AND item.effective_label = 'POSITIVE'
                  )::text AS holdout_positive_count,
                  count(*) FILTER (
                    WHERE item.partition = 'HOLDOUT' AND item.effective_label = 'NEGATIVE'
                  )::text AS holdout_negative_count,
                  COALESCE(array_agg(DISTINCT item.spatial_block ORDER BY item.spatial_block)
                    FILTER (WHERE item.partition = 'TRAIN'), '{}'::text[]) AS training_blocks,
                  COALESCE(array_agg(DISTINCT item.spatial_block ORDER BY item.spatial_block)
                    FILTER (WHERE item.partition = 'HOLDOUT'), '{}'::text[]) AS holdout_blocks,
                  ARRAY[binding.source_release_id::text] AS source_release_ids
           FROM rockdev.detector_training_snapshots_v2 AS snapshot
           JOIN rockdev.detector_training_snapshot_items_v2 AS item
             ON item.snapshot_id = snapshot.id
           JOIN rockdev.detector_area_bindings AS binding ON binding.id = snapshot.area_binding_id
           WHERE snapshot.id = $1
             AND NOT EXISTS (
               SELECT 1 FROM rockdev.detector_training_staleness_events_v2 AS stale
               WHERE stale.snapshot_id = snapshot.id
             )
           GROUP BY snapshot.id, binding.source_release_id`
        : "";
      const snapshot = await client.query<{
        snapshot_epoch: 1 | 2;
        snapshot_sha256: string;
        cutoff_at: Date;
        label_count: number;
        positive_count: number;
        negative_count: number;
        item_count: string;
        positive_item_count: string;
        negative_item_count: string;
        holdout_item_count: string;
        holdout_positive_count: string;
        holdout_negative_count: string;
        training_blocks: string[];
        holdout_blocks: string[];
        source_release_ids: string[];
      }>(
        `SELECT 1::smallint AS snapshot_epoch, snapshot.snapshot_sha256, snapshot.cutoff_at,
                snapshot.label_count, snapshot.positive_count, snapshot.negative_count,
                count(*)::text AS item_count,
                count(*) FILTER (WHERE item.effective_label = 'POSITIVE')::text
                  AS positive_item_count,
                count(*) FILTER (WHERE item.effective_label = 'NEGATIVE')::text
                  AS negative_item_count,
                count(*) FILTER (WHERE item.partition = 'HOLDOUT')::text
                  AS holdout_item_count,
                count(*) FILTER (
                  WHERE item.partition = 'HOLDOUT' AND item.effective_label = 'POSITIVE'
                )::text AS holdout_positive_count,
                count(*) FILTER (
                  WHERE item.partition = 'HOLDOUT' AND item.effective_label = 'NEGATIVE'
                )::text AS holdout_negative_count,
                COALESCE(array_agg(DISTINCT item.spatial_block ORDER BY item.spatial_block)
                  FILTER (WHERE item.partition = 'TRAIN'), '{}'::text[]) AS training_blocks,
                COALESCE(array_agg(DISTINCT item.spatial_block ORDER BY item.spatial_block)
                  FILTER (WHERE item.partition = 'HOLDOUT'), '{}'::text[]) AS holdout_blocks,
                array_agg(DISTINCT run.source_release_id::text ORDER BY run.source_release_id::text)
                  AS source_release_ids
         FROM rockdev.detector_training_snapshots AS snapshot
         JOIN rockdev.detector_training_snapshot_items AS item ON item.snapshot_id = snapshot.id
         JOIN rockdev.detector_candidates AS candidate ON candidate.id = item.candidate_id
         JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
         WHERE snapshot.id = $1
         GROUP BY snapshot.id
         ${detectorGenerationSnapshotUnion}`,
        [publication.receipt.snapshotId],
      );
      const bound = snapshot.rows[0];
      const confusionCount = holdout.truePositive + holdout.falsePositive +
        holdout.trueNegative + holdout.falseNegative;
      if (
        !bound || bound.snapshot_sha256 !== publication.receipt.snapshotSha256 ||
        safeInteger(bound.item_count, "training snapshot item count") !== bound.label_count ||
        safeInteger(bound.positive_item_count, "training snapshot positive count") !==
          bound.positive_count ||
        safeInteger(bound.negative_item_count, "training snapshot negative count") !==
          bound.negative_count ||
        safeInteger(bound.holdout_item_count, "training snapshot holdout count") !==
          confusionCount ||
        safeInteger(bound.holdout_positive_count, "training snapshot holdout positive count") !==
          holdout.truePositive + holdout.falseNegative ||
        safeInteger(bound.holdout_negative_count, "training snapshot holdout negative count") !==
          holdout.trueNegative + holdout.falsePositive ||
        new Date(publication.receipt.trainedAt).getTime() < bound.cutoff_at.getTime() ||
        bound.training_blocks.some((block) => detectorSpatialPartition(block) !== "TRAIN") ||
        bound.holdout_blocks.some((block) => detectorSpatialPartition(block) !== "HOLDOUT") ||
        canonicalJson(bound.training_blocks) !==
          canonicalJson([...publication.receipt.split.trainingBlocks].sort()) ||
        canonicalJson(bound.holdout_blocks) !==
          canonicalJson([...publication.receipt.split.holdoutBlocks].sort()) ||
        canonicalJson(bound.source_release_ids) !==
          canonicalJson([...publication.receipt.sourceReleaseIds].sort())
      ) {
        throw new RockdevOperationalDetectorError(
          "model_integrity_mismatch",
          "training receipt differs from the immutable snapshot and spatial split",
        );
      }
      const existing = await client.query<{
        model_sha256: string;
        training_snapshot_sha256: string | null;
        training_receipt_sha256: string | null;
      }>(
        `SELECT model_sha256, training_snapshot_sha256, training_receipt_sha256
         FROM rockdev.detector_models WHERE version = $1`,
        [publication.model.modelVersion],
      );
      const replayed = existing.rows[0] !== undefined;
      if (existing.rows[0]) {
        if (
          existing.rows[0].model_sha256 !== modelSha256 ||
          existing.rows[0].training_snapshot_sha256 !== publication.receipt.snapshotSha256 ||
          existing.rows[0].training_receipt_sha256 !== receiptSha256
        ) {
          throw new RockdevOperationalDetectorError(
            "model_publication_conflict",
            "model version is bound to different immutable training evidence",
          );
        }
      } else {
        await client.query(
          `INSERT INTO rockdev.detector_models (
             version, model_sha256, label_set_sha256, first_observed_at,
             detector_kind, training_snapshot_sha256, training_receipt_sha256
           ) VALUES ($1, $2, $3, $4, 'COMPACT_CNN', $3, $5)`,
          [
            publication.model.modelVersion,
            modelSha256,
            publication.receipt.snapshotSha256,
            publication.receipt.trainedAt,
            receiptSha256,
          ],
        );
        const receiptTable = bound.snapshot_epoch === 2
          ? "rockdev.detector_training_receipts_v2"
          : "rockdev.detector_training_receipts";
        await client.query(
          `INSERT INTO ${receiptTable} (
             id, snapshot_id, model_version, model, receipt,
             receipt_sha256, model_sha256
           ) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)`,
          [
            deterministicUuid(receiptSha256, `training-receipt-v${bound.snapshot_epoch}`),
            publication.receipt.snapshotId,
            publication.model.modelVersion,
            JSON.stringify(publication.model),
            JSON.stringify(publication.receipt),
            receiptSha256,
            modelSha256,
          ],
        );
        await client.query(
          `INSERT INTO rockdev.detector_model_status_events (
             event_id, model_version, state, detail, occurred_at
           ) VALUES ($1, $2, 'PUBLISHED', $3::jsonb, $4)`,
          [
            deterministicUuid(receiptSha256, "model-published-event"),
            publication.model.modelVersion,
            JSON.stringify({
              snapshotId: publication.receipt.snapshotId,
              snapshotSha256: publication.receipt.snapshotSha256,
              modelSha256,
              receiptSha256,
            }),
            publication.receipt.trainedAt,
          ],
        );
        await this.audit(client, "rockdev.detector.model.published", publication.model.modelVersion, {
          snapshotId: publication.receipt.snapshotId,
          snapshotSha256: publication.receipt.snapshotSha256,
          modelSha256,
          receiptSha256,
        });
      }
      const receipt = await client.query<{ receipt_sha256: string; model_sha256: string }>(
        `SELECT receipt_sha256, model_sha256 FROM rockdev.detector_training_receipts
         WHERE model_version = $1
         ${this.detectorGenerationEnabled
           ? `UNION ALL
              SELECT receipt_sha256, model_sha256 FROM rockdev.detector_training_receipts_v2
              WHERE model_version = $1`
           : ""}`,
        [publication.model.modelVersion],
      );
      if (
        !receipt.rows[0] || receipt.rows[0].receipt_sha256 !== receiptSha256 ||
        receipt.rows[0].model_sha256 !== modelSha256
      ) {
        throw new RockdevOperationalDetectorError(
          "model_publication_conflict",
          "model publication is missing its immutable receipt",
        );
      }
      await client.query("COMMIT");
      return {
        modelVersion: publication.model.modelVersion,
        modelSha256,
        receiptSha256,
        replayed,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async rolloutEvidence(): Promise<RockdevDetectorRolloutEvidence> {
    const reviewed = ROCKDEV_ARRABIDA_DETECTOR_SOURCE;
    const source = await this.pool.query<{
      source_registered: boolean;
      source_artifacts_exact: boolean;
      source_approved: boolean;
    }>(
      `SELECT
         EXISTS (
           SELECT 1
           FROM rockdev.geospatial_source_releases AS source
           JOIN rockdev.detector_source_registrations AS registration
             ON registration.source_release_id = source.id
           WHERE source.id = $1
             AND source.manifest_sha256 = $2
             AND registration.source_manifest_sha256 = $2
         ) AS source_registered,
         (
           SELECT count(*) = 3
             AND count(*) FILTER (WHERE
               (artifact_kind = 'SOURCE_MANIFEST' AND sha256 = $2)
               OR (artifact_kind = 'LIDAR_COG' AND file_name = $3
                   AND sha256 = $4 AND byte_size = $5)
               OR (artifact_kind = 'LAND_AOI' AND file_name = $6
                   AND sha256 = $7 AND byte_size = $8)
             ) = 3
           FROM rockdev.detector_source_artifacts
           WHERE source_release_id = $1
         ) AS source_artifacts_exact,
         EXISTS (
           SELECT 1 FROM rockdev.geospatial_source_approvals
           WHERE source_release_id = $1
         ) AS source_approved`,
      [
        reviewed.sourceReleaseId,
        reviewed.sourceManifest.sha256,
        reviewed.lidarCog.fileName,
        reviewed.lidarCog.sha256,
        reviewed.lidarCog.byteSize,
        reviewed.landAoi.fileName,
        reviewed.landAoi.sha256,
        reviewed.landAoi.byteSize,
      ],
    );
    const bootstrap = await this.pool.query<{
      run_id: string;
      job_id: string;
      job_sha256: string;
      succeeded: boolean;
      candidate_count: string;
      boulder_candidate_count: string;
      feature_count: string;
    }>(
      `SELECT run.id AS run_id, run.job_id, latest_event.job_sha256,
              EXISTS (
                SELECT 1 FROM rockdev.detector_job_status_events AS success
                WHERE success.job_id = run.job_id AND success.state = 'SUCCEEDED'
              ) AS succeeded,
              count(candidate.id)::text AS candidate_count,
              count(candidate.id) FILTER (
                WHERE candidate.candidate_kind = 'BOULDER_CLUSTER'
              )::text AS boulder_candidate_count,
              count(feature.candidate_id)::text AS feature_count
       FROM rockdev.detector_runs AS run
       JOIN LATERAL (
         SELECT event.job_sha256
         FROM rockdev.detector_job_status_events AS event
         WHERE event.job_id = run.job_id
         ORDER BY event.occurred_at DESC, event.id DESC LIMIT 1
       ) AS latest_event ON true
       LEFT JOIN rockdev.detector_candidates AS candidate ON candidate.run_id = run.id
       LEFT JOIN rockdev.detector_candidate_features AS feature
         ON feature.candidate_id = candidate.id
       WHERE run.source_release_id = $1
         AND run.detector_kind = 'HEURISTIC_BOOTSTRAP'
         AND run.mode = 'SHADOW'
         AND run.job_contract_version = 3
       GROUP BY run.id, run.job_id, latest_event.job_sha256, run.generated_at
       ORDER BY run.generated_at DESC, run.id DESC LIMIT 1`,
      [reviewed.sourceReleaseId],
    );
    const detectorGenerationReceiptUnion = this.detectorGenerationEnabled
      ? `UNION ALL
         SELECT 1 FROM rockdev.detector_training_receipts_v2 AS receipt
         WHERE receipt.model_version = activation.model_version`
      : "";
    const detectorGenerationStaleness = this.detectorGenerationEnabled
      ? `AND NOT EXISTS (
           SELECT 1
           FROM rockdev.detector_training_receipts_v2 AS receipt
           JOIN rockdev.detector_training_staleness_events_v2 AS stale
             ON stale.snapshot_id = receipt.snapshot_id
           WHERE receipt.model_version = activation.model_version
         )`
      : "";
    const active = await this.pool.query<{
      model_version: string;
      training_receipt_present: boolean;
      shadow_eligible: boolean;
      shadow_run_id: string;
      shadow_job_id: string;
      shadow_job_sha256: string;
      shadow_succeeded: boolean;
      automatic_run_id: string;
      automatic_job_id: string;
      automatic_job_sha256: string;
      automatic_succeeded: boolean;
    }>(
      `SELECT activation.model_version,
              EXISTS (
                SELECT 1 FROM rockdev.detector_training_receipts AS receipt
                WHERE receipt.model_version = activation.model_version
                ${detectorGenerationReceiptUnion}
              ) AS training_receipt_present,
              shadow.validation_sample_size >= 100
                AND shadow.validation_precision >= 0.75 AS shadow_eligible,
              shadow.id AS shadow_run_id, shadow.job_id AS shadow_job_id,
              shadow_event.job_sha256 AS shadow_job_sha256,
              EXISTS (
                SELECT 1 FROM rockdev.detector_job_status_events AS success
                WHERE success.job_id = shadow.job_id AND success.state = 'SUCCEEDED'
              ) AS shadow_succeeded,
              automatic.id AS automatic_run_id, automatic.job_id AS automatic_job_id,
              automatic_event.job_sha256 AS automatic_job_sha256,
              EXISTS (
                SELECT 1 FROM rockdev.detector_job_status_events AS success
                WHERE success.job_id = automatic.job_id AND success.state = 'SUCCEEDED'
              ) AS automatic_succeeded
       FROM rockdev.detector_activations AS activation
       JOIN rockdev.detector_runs AS shadow ON shadow.id = activation.shadow_run_id
       JOIN LATERAL (
         SELECT event.job_sha256
         FROM rockdev.detector_job_status_events AS event
         WHERE event.job_id = shadow.job_id
         ORDER BY event.occurred_at DESC, event.id DESC LIMIT 1
       ) AS shadow_event ON true
       JOIN LATERAL (
         SELECT run.id, run.job_id, run.generated_at
         FROM rockdev.detector_runs AS run
         WHERE run.mode = 'AUTO_CREATE'
           AND run.detector_kind = 'COMPACT_CNN'
           AND run.model_version = activation.model_version
           AND run.source_release_id = activation.source_release_id
           AND run.map_catalog_version = activation.map_catalog_version
         ORDER BY run.generated_at DESC, run.id DESC LIMIT 1
       ) AS automatic ON true
       JOIN LATERAL (
         SELECT event.job_sha256
         FROM rockdev.detector_job_status_events AS event
         WHERE event.job_id = automatic.job_id
         ORDER BY event.occurred_at DESC, event.id DESC LIMIT 1
       ) AS automatic_event ON true
       WHERE activation.source_release_id = $1
         AND EXISTS (
           SELECT 1 FROM rockdev.detector_model_status_events AS active_event
           WHERE active_event.model_version = activation.model_version
             AND active_event.state = 'ACTIVE'
             AND active_event.shadow_run_id = activation.shadow_run_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM rockdev.detector_model_status_events AS stale_event
           WHERE stale_event.model_version = activation.model_version
             AND stale_event.state = 'STALE'
         )
         ${detectorGenerationStaleness}
       ORDER BY activation.activated_at DESC, activation.id DESC LIMIT 1`,
      [reviewed.sourceReleaseId],
    );
    const sourceRow = source.rows[0]!;
    const bootstrapRow = bootstrap.rows[0];
    const activeRow = active.rows[0];
    return RockdevDetectorRolloutEvidenceSchema.parse({
      sourceReleaseId: reviewed.sourceReleaseId,
      sourceRegistered: sourceRow.source_registered,
      sourceArtifactsExact: sourceRow.source_artifacts_exact,
      sourceApproved: sourceRow.source_approved,
      ...(bootstrapRow ? {
        bootstrap: {
          runId: bootstrapRow.run_id,
          jobId: bootstrapRow.job_id,
          jobSha256: bootstrapRow.job_sha256,
          succeeded: bootstrapRow.succeeded,
          candidateCount: Number(bootstrapRow.candidate_count),
          boulderCandidateCount: Number(bootstrapRow.boulder_candidate_count),
          featureCount: Number(bootstrapRow.feature_count),
          featureComplete: Number(bootstrapRow.candidate_count) > 0 &&
            Number(bootstrapRow.feature_count) === Number(bootstrapRow.candidate_count),
        },
      } : {}),
      ...(activeRow ? {
        active: {
          modelVersion: activeRow.model_version,
          trainingReceiptPresent: activeRow.training_receipt_present,
          shadowEligible: activeRow.shadow_eligible,
          shadow: {
            runId: activeRow.shadow_run_id,
            jobId: activeRow.shadow_job_id,
            jobSha256: activeRow.shadow_job_sha256,
            succeeded: activeRow.shadow_succeeded,
          },
          automatic: {
            runId: activeRow.automatic_run_id,
            jobId: activeRow.automatic_job_id,
            jobSha256: activeRow.automatic_job_sha256,
            succeeded: activeRow.automatic_succeeded,
          },
        },
      } : {}),
    });
  }

  async listSources(): Promise<RockdevDetectorSourcesResponse> {
    const result = await this.pool.query<{
      id: string;
      region_id: string;
      provider: string;
      dataset: string;
      manifest_sha256: string;
      map_catalog_version: string;
      first_observed_at: Date;
      approved_at: Date | null;
      artifacts: unknown;
    }>(
      `
        SELECT source.id, source.region_id, source.provider, source.dataset,
               source.manifest_sha256, source.first_observed_at,
               registration.map_catalog_version,
               approval.approved_at,
               COALESCE(jsonb_agg(jsonb_build_object(
                 'kind', artifact.artifact_kind,
                 'fileName', artifact.file_name,
                 'sha256', artifact.sha256,
                 'byteSize', artifact.byte_size
               ) ORDER BY artifact.artifact_kind)
               FILTER (WHERE artifact.id IS NOT NULL), '[]'::jsonb) AS artifacts
        FROM rockdev.geospatial_source_releases AS source
        JOIN rockdev.detector_source_registrations AS registration
          ON registration.source_release_id = source.id
        LEFT JOIN rockdev.geospatial_source_approvals AS approval
          ON approval.source_release_id = source.id
        LEFT JOIN rockdev.detector_source_artifacts AS artifact
          ON artifact.source_release_id = source.id
        GROUP BY source.id, registration.map_catalog_version, approval.approved_at
        ORDER BY source.first_observed_at DESC, source.id
        LIMIT 100
      `,
    );
    return RockdevDetectorSourcesResponseSchema.parse({
      sources: result.rows.map((row) => ({
        sourceReleaseId: row.id,
        regionId: row.region_id,
        provider: row.provider,
        dataset: row.dataset,
        manifestSha256: row.manifest_sha256,
        mapCatalogVersion: row.map_catalog_version,
        firstObservedAt: row.first_observed_at.toISOString(),
        ...(row.approved_at ? { approvedAt: row.approved_at.toISOString() } : {}),
        artifacts: row.artifacts,
      })),
    });
  }

  private async audit(
    client: PoolClient,
    action: string,
    targetId: string,
    detail: object,
    actorUserId = this.detectorSubjectUserId,
  ): Promise<void> {
    await client.query(
      `INSERT INTO rockdev.audit_events (
         actor_user_id, actor_service, action, target_type, target_id, detail
       ) VALUES ($1, 'terrain-detector', $2, 'rockdev.detector', $3, $4::jsonb)`,
      [actorUserId, action, targetId, JSON.stringify(detail)],
    );
  }
}

function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function safeInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${label} is outside the safe integer range`);
  }
  return parsed;
}

export function detectorSpatialPartition(block: string): "TRAIN" | "HOLDOUT" {
  const digest = createHash("sha256").update(block).digest("hex");
  return Number.parseInt(digest.slice(0, 8), 16) % 3 === 2 ? "HOLDOUT" : "TRAIN";
}

export function detectorFieldTimeViolation(
  now: Date,
  capturedAt: Date,
  observedAt: Date,
): "gps_observation_future" | "gps_observation_stale" | "photo_time_mismatch" | undefined {
  if (observedAt.getTime() > now.getTime()) return "gps_observation_future";
  if (now.getTime() - observedAt.getTime() > MAXIMUM_GPS_AGE_MS) {
    return "gps_observation_stale";
  }
  if (
    capturedAt.getTime() > now.getTime() ||
    Math.abs(capturedAt.getTime() - observedAt.getTime()) > MAXIMUM_CAPTURE_DISTANCE_MS
  ) {
    return "photo_time_mismatch";
  }
  return undefined;
}

function emptyDetectorStatus(
  state: RockdevDetectorStatusResponse["state"],
): RockdevDetectorStatusResponse {
  return RockdevDetectorStatusResponseSchema.parse({
    state,
    counts: { candidates: 0, featureComplete: 0, resolved: 0, positive: 0, negative: 0 },
    trainingGate: {
      requiredResolved: 300,
      requiredPositive: 60,
      requiredNegative: 60,
      nextSnapshotAt: 300,
      ready: false,
    },
    activationGate: {
      requiredPredictedPositives: 100,
      requiredPrecision: 0.75,
      predictedPositives: 0,
      precision: 0,
      ready: false,
    },
  });
}

function deterministicUuid(seed: string, purpose: string): string {
  const bytes = createHash("sha256").update(`${purpose}\0${seed}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
