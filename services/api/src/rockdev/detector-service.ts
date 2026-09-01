import { createHash } from "node:crypto";
import {
  canonicalJson,
  RockdevDetectionProvenanceResponseSchema,
  RockdevDetectorActivationRequestSchema,
  RockdevDetectorActivationResponseSchema,
  RockdevDetectorCandidateAdjudicationRequestSchema,
  RockdevDetectorCandidateAdjudicationResponseSchema,
  RockdevDetectorCandidateReviewRequestSchema,
  RockdevDetectorCandidateReviewResponseSchema,
  RockdevDetectorContinuationRequestSchema,
  RockdevDetectorRunImportResponseSchema,
  RockdevDetectorRunImportV1Schema,
  RockdevDetectorReviewQueueResponseSchema,
  RockdevDetectorSourceApprovalRequestSchema,
  RockdevDetectorSourceApprovalResponseSchema,
  type RockdevDetectionProvenanceResponse,
  type RockdevDetectorActivationRequest,
  type RockdevDetectorActivationResponse,
  type RockdevDetectorCandidateAdjudicationRequest,
  type RockdevDetectorCandidateAdjudicationResponse,
  type RockdevDetectorCandidateReviewRequest,
  type RockdevDetectorCandidateReviewResponse,
  type RockdevDetectorCandidateV1,
  type RockdevDetectorContinuationRequest,
  type RockdevDetectorRunImportResponse,
  type RockdevDetectorRunImportV1,
  type RockdevDetectorReviewQueueResponse,
  type RockdevDetectorSourceApprovalRequest,
  type RockdevDetectorSourceApprovalResponse,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";

const SUPPRESSION_RADIUS_METRES = 250;
const AUTO_PROMOTION_LIMIT = 100;

interface ExistingRunRow {
  id: string;
  manifest_sha256: string;
}

interface RunCountRow {
  decision: "SHADOWED" | "SUPPRESSED_BUSTED" | "SUPPRESSED_EXISTING" |
    "SUPPRESSED_NEAR_CANDIDATE" | "PROMOTED";
  count: string;
}

interface ShadowRunRow {
  id: string;
  mode: "SHADOW" | "AUTO_CREATE";
  region_id: string;
  source_release_id: string;
  map_catalog_version: string;
  model_version: string;
  validation_sample_size: number;
  validation_precision: number;
}

interface PromotionCandidate {
  candidateId: string;
  location: { coordinates: [number, number] };
  candidateKind: "BOULDER_CLUSTER" | "CLIFF_OUTCROP" | "TALUS";
}

interface PromotionRun {
  runId: string;
  regionId: string;
}

export class RockdevDetectorError extends Error {
  constructor(
    readonly code:
      | "manifest_integrity_mismatch"
      | "run_id_conflict"
      | "source_release_conflict"
      | "source_approval_required"
      | "model_version_conflict"
      | "activation_required"
      | "shadow_run_not_found"
      | "shadow_run_ineligible"
      | "activation_conflict"
      | "auto_create_run_not_found"
      | "auto_create_run_required"
      | "candidate_not_found"
      | "review_conflict"
      | "adjudication_not_required"
      | "adjudication_conflict",
    message: string,
  ) {
    super(message);
  }
}

export class RockdevDetectorService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly detectorSubjectUserId: string,
  ) {}

  async approveSource(
    actorUserId: string,
    input: RockdevDetectorSourceApprovalRequest,
  ): Promise<RockdevDetectorSourceApprovalResponse> {
    const request = RockdevDetectorSourceApprovalRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-source-approval:${request.sourceReleaseId}`],
      );
      await client.query(
        `
          INSERT INTO rockdev.geospatial_source_releases (
            id, region_id, provider, dataset, manifest_sha256, first_observed_at
          ) VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (id) DO NOTHING
        `,
        [
          request.sourceReleaseId,
          request.regionId,
          request.provider,
          request.dataset,
          request.manifestSha256,
          request.firstObservedAt,
        ],
      );
      const source = await client.query<{
        region_id: string;
        provider: string;
        dataset: string;
        manifest_sha256: string;
      }>(
        `
          SELECT region_id, provider, dataset, manifest_sha256
          FROM rockdev.geospatial_source_releases WHERE id = $1
        `,
        [request.sourceReleaseId],
      );
      const bound = source.rows[0];
      if (
        !bound || bound.region_id !== request.regionId || bound.provider !== request.provider ||
        bound.dataset !== request.dataset || bound.manifest_sha256 !== request.manifestSha256
      ) {
        throw new RockdevDetectorError(
          "source_release_conflict",
          "source release identifier is bound to different provenance",
        );
      }
      const existing = await client.query<{
        id: string;
        approved_at: Date;
      }>(
        "SELECT id, approved_at FROM rockdev.geospatial_source_approvals WHERE source_release_id = $1",
        [request.sourceReleaseId],
      );
      let approval = existing.rows[0];
      const replayed = approval !== undefined;
      if (!approval) {
        const inserted = await client.query<{ id: string; approved_at: Date }>(
          `
            INSERT INTO rockdev.geospatial_source_approvals (
              source_release_id, approved_by, reason
            ) VALUES ($1, $2, $3)
            RETURNING id, approved_at
          `,
          [request.sourceReleaseId, actorUserId, request.reason],
        );
        approval = inserted.rows[0]!;
        await client.query(
          `
            INSERT INTO rockdev.audit_events (
              actor_user_id, action, target_type, target_id, detail
            ) VALUES ($1, 'rockdev.detector.source_approved',
                      'rockdev.geospatial_source_release', $2, $3::jsonb)
          `,
          [actorUserId, request.sourceReleaseId, JSON.stringify({ reason: request.reason })],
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

  async importRun(input: RockdevDetectorRunImportV1): Promise<RockdevDetectorRunImportResponse> {
    const run = RockdevDetectorRunImportV1Schema.parse(input);
    const { manifestSha256: _declaredManifest, ...manifest } = run;
    const calculatedManifest = createHash("sha256")
      .update(canonicalJson(manifest))
      .digest("hex");
    if (calculatedManifest !== run.manifestSha256) {
      throw new RockdevDetectorError(
        "manifest_integrity_mismatch",
        "detector run manifest digest differs from its canonical payload",
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-run:${run.runId}`],
      );
      const existing = await client.query<ExistingRunRow>(
        "SELECT id, manifest_sha256 FROM rockdev.detector_runs WHERE id = $1",
        [run.runId],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].manifest_sha256 !== run.manifestSha256) {
          throw new RockdevDetectorError(
            "run_id_conflict",
            "detector run identifier is already bound to another manifest",
          );
        }
        const replay = await this.countRun(client, run.runId, true);
        await client.query("COMMIT");
        return replay;
      }

      await this.bindSourceRelease(client, run);
      await this.requireSourceApproval(client, run.sourceReleaseId);
      await this.bindModel(client, run);
      if (run.mode === "AUTO_CREATE") await this.requireActivation(client, run);

      await client.query(
        `
          INSERT INTO rockdev.detector_runs (
            id, mode, region_id, source_release_id, map_catalog_version,
            model_version, validation_sample_size, validation_true_positives,
            validation_precision, heuristic_threshold, model_threshold,
            ensemble_threshold, manifest_sha256, generated_at
          ) VALUES (
            $1, $2::rockdev.detector_run_mode, $3, $4, $5, $6,
            $7, $8, $9, $10, $11, $12, $13, $14
          )
        `,
        [
          run.runId,
          run.mode,
          run.regionId,
          run.sourceReleaseId,
          run.mapCatalogVersion,
          run.modelVersion,
          run.validation.sampleSize,
          run.validation.truePositives,
          run.validation.precision,
          run.thresholds.heuristic,
          run.thresholds.model,
          run.thresholds.ensemble,
          run.manifestSha256,
          run.generatedAt,
        ],
      );

      if (run.mode === "AUTO_CREATE") {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('rockdev:site-spatial-mutation', 0))",
        );
      }
      const orderedCandidates = [...run.candidates].sort(
        (left, right) => right.ensembleScore - left.ensembleScore ||
          left.candidateId.localeCompare(right.candidateId),
      );
      let promotedThisBatch = 0;
      for (const candidate of orderedCandidates) {
        await this.insertCandidate(client, run.runId, candidate);
        if (run.mode === "SHADOW") {
          await this.recordDecision(client, candidate.candidateId, "SHADOWED", {
            mode: "SHADOW",
          });
          continue;
        }
        if (promotedThisBatch >= AUTO_PROMOTION_LIMIT) continue;
        const decision = await this.promoteOrSuppress(client, run, candidate);
        if (decision === "PROMOTED") promotedThisBatch += 1;
      }
      if (run.mode === "SHADOW") await this.ensureAutomaticActivation(client, run);
      await client.query("COMMIT");
      return this.countRun(this.pool, run.runId, false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async continueRun(
    actorUserId: string,
    runId: string,
    input: RockdevDetectorContinuationRequest,
  ): Promise<RockdevDetectorRunImportResponse> {
    const request = RockdevDetectorContinuationRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-continuation:${runId}`],
      );
      const result = await client.query<{
        id: string;
        mode: "SHADOW" | "AUTO_CREATE";
        region_id: string;
      }>("SELECT id, mode, region_id FROM rockdev.detector_runs WHERE id = $1", [runId]);
      const run = result.rows[0];
      if (!run) {
        throw new RockdevDetectorError(
          "auto_create_run_not_found",
          "automatic detector run was not found",
        );
      }
      if (run.mode !== "AUTO_CREATE") {
        throw new RockdevDetectorError(
          "auto_create_run_required",
          "only automatic detector runs can be continued",
        );
      }
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('rockdev:site-spatial-mutation', 0))",
      );
      const candidates = await client.query<{
        id: string;
        longitude: number;
        latitude: number;
        candidate_kind: PromotionCandidate["candidateKind"];
      }>(
        `
          SELECT candidate.id,
                 ST_X(candidate.location)::double precision AS longitude,
                 ST_Y(candidate.location)::double precision AS latitude,
                 candidate.candidate_kind
          FROM rockdev.detector_candidates AS candidate
          LEFT JOIN rockdev.detector_candidate_events AS event
            ON event.candidate_id = candidate.id
          WHERE candidate.run_id = $1 AND event.id IS NULL
          ORDER BY candidate.ensemble_score DESC, candidate.id
        `,
        [runId],
      );
      let promotedThisBatch = 0;
      for (const row of candidates.rows) {
        if (promotedThisBatch >= AUTO_PROMOTION_LIMIT) break;
        const decision = await this.promoteOrSuppress(
          client,
          { runId: run.id, regionId: run.region_id },
          {
            candidateId: row.id,
            candidateKind: row.candidate_kind,
            location: { coordinates: [row.longitude, row.latitude] },
          },
        );
        if (decision === "PROMOTED") promotedThisBatch += 1;
      }
      await client.query(
        `
          INSERT INTO rockdev.audit_events (
            actor_user_id, action, target_type, target_id, detail
          ) VALUES ($1, 'rockdev.detector.continued', 'rockdev.detector_run', $2, $3::jsonb)
        `,
        [
          actorUserId,
          runId,
          JSON.stringify({ reason: request.reason, promotionLimit: AUTO_PROMOTION_LIMIT }),
        ],
      );
      await client.query("COMMIT");
      return this.countRun(this.pool, runId, false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async reviewCandidate(
    actorUserId: string,
    input: RockdevDetectorCandidateReviewRequest,
  ): Promise<RockdevDetectorCandidateReviewResponse> {
    const request = RockdevDetectorCandidateReviewRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-review:${request.candidateId}:${actorUserId}`],
      );
      const candidate = await client.query<{ id: string }>(
        "SELECT id FROM rockdev.detector_candidates WHERE id = $1",
        [request.candidateId],
      );
      if (!candidate.rows[0]) {
        throw new RockdevDetectorError("candidate_not_found", "detector candidate was not found");
      }
      const existing = await client.query<{
        label: RockdevDetectorCandidateReviewRequest["label"];
        note: string | null;
        photo_object_id: string | null;
        reviewed_at: Date;
      }>(
        `
          SELECT label, note, photo_object_id, reviewed_at
          FROM rockdev.detector_candidate_reviews
          WHERE candidate_id = $1 AND actor_user_id = $2
        `,
        [request.candidateId, actorUserId],
      );
      let review = existing.rows[0];
      const replayed = review !== undefined;
      if (review) {
        if (
          review.label !== request.label || review.note !== (request.note ?? null) ||
          review.photo_object_id !== (request.photoObjectId ?? null)
        ) {
          throw new RockdevDetectorError(
            "review_conflict",
            "reviewer already submitted a different immutable label for this candidate",
          );
        }
      } else {
        const inserted = await client.query<typeof existing.rows[number]>(
          `
            INSERT INTO rockdev.detector_candidate_reviews (
              candidate_id, actor_user_id, label, note, photo_object_id
            ) VALUES ($1, $2, $3::rockdev.detector_label_value, $4, $5)
            RETURNING label, note, photo_object_id, reviewed_at
          `,
          [request.candidateId, actorUserId, request.label, request.note ?? null, request.photoObjectId ?? null],
        );
        review = inserted.rows[0]!;
      }
      const disagreement = await client.query<{ needs_adjudication: boolean }>(
        `
          SELECT count(DISTINCT label) > 1 AS needs_adjudication
          FROM rockdev.detector_candidate_reviews
          WHERE candidate_id = $1
        `,
        [request.candidateId],
      );
      await client.query("COMMIT");
      return RockdevDetectorCandidateReviewResponseSchema.parse({
        candidateId: request.candidateId,
        actorUserId,
        label: review.label,
        needsAdjudication: disagreement.rows[0]?.needs_adjudication ?? false,
        reviewedAt: review.reviewed_at.toISOString(),
        replayed,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async reviewQueue(actorUserId: string, limit: number): Promise<RockdevDetectorReviewQueueResponse> {
    const boundedLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const result = await this.pool.query<{
      candidate_id: string;
      run_id: string;
      longitude: number;
      latitude: number;
      candidate_kind: "BOULDER_CLUSTER" | "CLIFF_OUTCROP" | "TALUS";
      ensemble_score: number;
      reason_codes: string[];
      review_count: string;
    }>(
      `
        SELECT candidate.id AS candidate_id, candidate.run_id,
               ST_X(candidate.location)::double precision AS longitude,
               ST_Y(candidate.location)::double precision AS latitude,
               candidate.candidate_kind, candidate.ensemble_score,
               candidate.reason_codes, reviews.review_count::text
        FROM rockdev.detector_candidates AS candidate
        JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
        JOIN LATERAL (
          SELECT count(*) AS review_count
          FROM rockdev.detector_candidate_reviews
          WHERE candidate_id = candidate.id
        ) AS reviews ON true
        WHERE run.mode = 'SHADOW'
          AND reviews.review_count < 2
          AND NOT EXISTS (
            SELECT 1 FROM rockdev.detector_candidate_reviews
            WHERE candidate_id = candidate.id AND actor_user_id = $1
          )
        ORDER BY reviews.review_count, candidate.ensemble_score DESC, candidate.id
        LIMIT $2
      `,
      [actorUserId, boundedLimit],
    );
    return RockdevDetectorReviewQueueResponseSchema.parse({
      candidates: result.rows.map((row) => ({
        candidateId: row.candidate_id,
        runId: row.run_id,
        location: { type: "Point", coordinates: [row.longitude, row.latitude] },
        candidateKind: row.candidate_kind,
        ensembleScore: row.ensemble_score,
        reasonCodes: row.reason_codes,
        independentReviewCount: Number(row.review_count),
      })),
    });
  }

  async adjudicateCandidate(
    actorUserId: string,
    input: RockdevDetectorCandidateAdjudicationRequest,
  ): Promise<RockdevDetectorCandidateAdjudicationResponse> {
    const request = RockdevDetectorCandidateAdjudicationRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-adjudication:${request.candidateId}`],
      );
      const labels = await client.query<{ count: string }>(
        `SELECT count(DISTINCT label)::text AS count
         FROM rockdev.detector_candidate_reviews WHERE candidate_id = $1`,
        [request.candidateId],
      );
      if (Number(labels.rows[0]?.count ?? 0) < 2) {
        throw new RockdevDetectorError(
          "adjudication_not_required",
          "candidate does not have conflicting independent labels",
        );
      }
      const existing = await client.query<{
        actor_user_id: string;
        label: RockdevDetectorCandidateAdjudicationRequest["label"];
        reason: string;
        adjudicated_at: Date;
      }>(
        `SELECT actor_user_id, label, reason, adjudicated_at
         FROM rockdev.detector_candidate_adjudications WHERE candidate_id = $1`,
        [request.candidateId],
      );
      let adjudication = existing.rows[0];
      const replayed = adjudication !== undefined;
      if (adjudication) {
        if (adjudication.label !== request.label || adjudication.reason !== request.reason) {
          throw new RockdevDetectorError(
            "adjudication_conflict",
            "candidate already has a different immutable adjudication",
          );
        }
      } else {
        const inserted = await client.query<typeof existing.rows[number]>(
          `
            INSERT INTO rockdev.detector_candidate_adjudications (
              candidate_id, actor_user_id, label, reason
            ) VALUES ($1, $2, $3::rockdev.detector_label_value, $4)
            RETURNING actor_user_id, label, reason, adjudicated_at
          `,
          [request.candidateId, actorUserId, request.label, request.reason],
        );
        adjudication = inserted.rows[0]!;
        await client.query(
          `INSERT INTO rockdev.audit_events (
             actor_user_id, action, target_type, target_id, detail
           ) VALUES ($1, 'rockdev.detector.adjudicated', 'rockdev.detector_candidate', $2, $3::jsonb)`,
          [actorUserId, request.candidateId, JSON.stringify({ label: request.label, reason: request.reason })],
        );
      }
      await client.query("COMMIT");
      return RockdevDetectorCandidateAdjudicationResponseSchema.parse({
        candidateId: request.candidateId,
        actorUserId: adjudication.actor_user_id,
        label: adjudication.label,
        adjudicatedAt: adjudication.adjudicated_at.toISOString(),
        replayed,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async activate(
    actorUserId: string,
    input: RockdevDetectorActivationRequest,
  ): Promise<RockdevDetectorActivationResponse> {
    const request = RockdevDetectorActivationRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-activation:${request.shadowRunId}`],
      );
      const shadow = await client.query<ShadowRunRow>(
        `
          SELECT id, mode, region_id, source_release_id, map_catalog_version,
                 model_version, validation_sample_size, validation_precision
          FROM rockdev.detector_runs
          WHERE id = $1
        `,
        [request.shadowRunId],
      );
      const run = shadow.rows[0];
      if (!run) {
        throw new RockdevDetectorError("shadow_run_not_found", "shadow detector run was not found");
      }
      if (
        run.mode !== "SHADOW" ||
        run.validation_sample_size < 100 ||
        run.validation_precision < 0.75
      ) {
        throw new RockdevDetectorError(
          "shadow_run_ineligible",
          "shadow run does not satisfy the activation quality gate",
        );
      }
      const existing = await client.query<{
        id: string;
        activated_by: string;
        reason: string;
        activated_at: Date;
      }>(
        `
          SELECT id, activated_by, reason, activated_at
          FROM rockdev.detector_activations
          WHERE shadow_run_id = $1
        `,
        [request.shadowRunId],
      );
      let activation = existing.rows[0];
      let replayed = true;
      if (!activation) {
        const inserted = await client.query<{
          id: string;
          activated_by: string;
          reason: string;
          activated_at: Date;
        }>(
          `
            INSERT INTO rockdev.detector_activations (
              shadow_run_id, region_id, source_release_id, map_catalog_version,
              model_version, activated_by, reason
            ) VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id, activated_by, reason, activated_at
          `,
          [
            request.shadowRunId,
            run.region_id,
            run.source_release_id,
            run.map_catalog_version,
            run.model_version,
            actorUserId,
            request.reason,
          ],
        );
        activation = inserted.rows[0]!;
        replayed = false;
        await client.query(
          `
            INSERT INTO rockdev.audit_events (
              actor_user_id, action, target_type, target_id, detail
            ) VALUES ($1, 'rockdev.detector.activated', 'rockdev.detector_run', $2, $3::jsonb)
          `,
          [actorUserId, run.id, JSON.stringify({ activationId: activation.id, reason: request.reason })],
        );
      }
      await client.query("COMMIT");
      return RockdevDetectorActivationResponseSchema.parse({
        activationId: activation.id,
        shadowRunId: run.id,
        regionId: run.region_id,
        sourceReleaseId: run.source_release_id,
        modelVersion: run.model_version,
        activatedAt: activation.activated_at.toISOString(),
        replayed,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async provenance(siteIds: string[]): Promise<RockdevDetectionProvenanceResponse> {
    const result = await this.pool.query<{
      site_id: string;
      candidate_id: string;
      run_id: string;
      region_id: string;
      source_release_id: string;
      model_version: string;
      candidate_kind: "BOULDER_CLUSTER" | "CLIFF_OUTCROP" | "TALUS";
      ensemble_score: number;
      reason_codes: string[];
      generated_at: Date;
    }>(
      `
        SELECT event.site_id, candidate.id AS candidate_id, run.id AS run_id,
               run.region_id, run.source_release_id, run.model_version,
               candidate.candidate_kind, candidate.ensemble_score,
               candidate.reason_codes, run.generated_at
        FROM rockdev.detector_candidate_events AS event
        JOIN rockdev.detector_candidates AS candidate ON candidate.id = event.candidate_id
        JOIN rockdev.detector_runs AS run ON run.id = candidate.run_id
        WHERE event.decision = 'PROMOTED'
          AND event.site_id = ANY($1::uuid[])
        ORDER BY event.site_id
      `,
      [siteIds],
    );
    return RockdevDetectionProvenanceResponseSchema.parse({
      detections: result.rows.map((row) => ({
        siteId: row.site_id,
        candidateId: row.candidate_id,
        runId: row.run_id,
        regionId: row.region_id,
        sourceReleaseId: row.source_release_id,
        modelVersion: row.model_version,
        candidateKind: row.candidate_kind,
        confidence: row.ensemble_score,
        reasonCodes: row.reason_codes,
        generatedAt: row.generated_at.toISOString(),
      })),
    });
  }

  private async bindSourceRelease(client: PoolClient, run: RockdevDetectorRunImportV1) {
    await client.query(
      `
        INSERT INTO rockdev.geospatial_source_releases (
          id, region_id, provider, dataset, manifest_sha256, first_observed_at
        ) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (id) DO NOTHING
      `,
      [
        run.sourceReleaseId,
        run.regionId,
        run.sourceProvider,
        run.sourceDataset,
        run.sourceManifestSha256,
        run.generatedAt,
      ],
    );
    const bound = await client.query<{
      region_id: string;
      provider: string;
      dataset: string;
      manifest_sha256: string;
    }>(
      `
        SELECT region_id, provider, dataset, manifest_sha256
        FROM rockdev.geospatial_source_releases
        WHERE id = $1
      `,
      [run.sourceReleaseId],
    );
    const row = bound.rows[0];
    if (
      !row || row.region_id !== run.regionId || row.provider !== run.sourceProvider ||
      row.dataset !== run.sourceDataset || row.manifest_sha256 !== run.sourceManifestSha256
    ) {
      throw new RockdevDetectorError(
        "source_release_conflict",
        "source release identifier is bound to different provenance",
      );
    }
  }

  private async bindModel(client: PoolClient, run: RockdevDetectorRunImportV1) {
    await client.query(
      `
        INSERT INTO rockdev.detector_models (
          version, model_sha256, label_set_sha256, first_observed_at
        ) VALUES ($1, $2, $3, $4)
        ON CONFLICT (version) DO NOTHING
      `,
      [run.modelVersion, run.modelSha256, run.labelSetSha256, run.generatedAt],
    );
    const bound = await client.query<{ model_sha256: string; label_set_sha256: string }>(
      "SELECT model_sha256, label_set_sha256 FROM rockdev.detector_models WHERE version = $1",
      [run.modelVersion],
    );
    const row = bound.rows[0];
    if (
      !row || row.model_sha256 !== run.modelSha256 || row.label_set_sha256 !== run.labelSetSha256
    ) {
      throw new RockdevDetectorError(
        "model_version_conflict",
        "model version is bound to different model or label evidence",
      );
    }
  }

  private async requireSourceApproval(client: PoolClient, sourceReleaseId: string) {
    const approval = await client.query<{ ok: boolean }>(
      `
        SELECT true AS ok
        FROM rockdev.geospatial_source_approvals
        WHERE source_release_id = $1
      `,
      [sourceReleaseId],
    );
    if (!approval.rows[0]) {
      throw new RockdevDetectorError(
        "source_approval_required",
        "detector runs require an explicitly approved geospatial source release",
      );
    }
  }

  private async ensureAutomaticActivation(client: PoolClient, run: RockdevDetectorRunImportV1) {
    if (
      run.validation.sampleSize < 100 || run.validation.precision < 0.75 ||
      run.mode !== "SHADOW"
    ) return;
    const reason = "Rockdev quality gate: at least 100 holdout predictions and 75% precision";
    const inserted = await client.query<{ id: string }>(
      `
        INSERT INTO rockdev.detector_activations (
          shadow_run_id, region_id, source_release_id, map_catalog_version,
          model_version, activated_by, reason
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (region_id, source_release_id, map_catalog_version, model_version)
          DO NOTHING
        RETURNING id
      `,
      [
        run.runId,
        run.regionId,
        run.sourceReleaseId,
        run.mapCatalogVersion,
        run.modelVersion,
        this.detectorSubjectUserId,
        reason,
      ],
    );
    if (!inserted.rows[0]) return;
    await client.query(
      `
        INSERT INTO rockdev.audit_events (
          actor_user_id, actor_service, action, target_type, target_id, detail
        ) VALUES ($1, 'terrain-detector', 'rockdev.detector.auto_activated',
                  'rockdev.detector_run', $2, $3::jsonb)
      `,
      [
        this.detectorSubjectUserId,
        run.runId,
        JSON.stringify({ activationId: inserted.rows[0].id, reason }),
      ],
    );
  }

  private async requireActivation(client: PoolClient, run: RockdevDetectorRunImportV1) {
    const activation = await client.query<{ ok: boolean }>(
      `
        SELECT true AS ok
        FROM rockdev.detector_activations
        WHERE region_id = $1
          AND source_release_id = $2
          AND map_catalog_version = $3
          AND model_version = $4
      `,
      [run.regionId, run.sourceReleaseId, run.mapCatalogVersion, run.modelVersion],
    );
    if (!activation.rows[0]) {
      throw new RockdevDetectorError(
        "activation_required",
        "automatic detector run has no eligible prior shadow activation",
      );
    }
  }

  private async insertCandidate(
    client: PoolClient,
    runId: string,
    candidate: RockdevDetectorCandidateV1,
  ) {
    await client.query(
      `
        INSERT INTO rockdev.detector_candidates (
          id, run_id, location, footprint, candidate_kind, heuristic_score,
          model_score, ensemble_score, reason_codes
        ) VALUES (
          $1, $2,
          ST_SetSRID(ST_Point($3, $4), 4326),
          ST_SetSRID(ST_GeomFromGeoJSON($5), 4326),
          $6::rockdev.detector_candidate_kind, $7, $8, $9, $10::text[]
        )
      `,
      [
        candidate.candidateId,
        runId,
        candidate.location.coordinates[0],
        candidate.location.coordinates[1],
        JSON.stringify(candidate.footprint),
        candidate.candidateKind,
        candidate.heuristicScore,
        candidate.modelScore,
        candidate.ensembleScore,
        candidate.reasonCodes,
      ],
    );
  }

  private async promoteOrSuppress(
    client: PoolClient,
    run: PromotionRun,
    candidate: PromotionCandidate,
  ): Promise<RunCountRow["decision"]> {
    const coordinates = candidate.location.coordinates;
    const busted = await client.query<{ site_id: string }>(
      `
        SELECT site.id AS site_id
        FROM rockdev.development_sites AS site
        WHERE EXISTS (
          SELECT 1 FROM rockdev.site_state_events AS event
          WHERE event.site_id = site.id AND event.to_state = 'BUSTED'
        )
          AND ST_DWithin(
            site.location::geography,
            ST_SetSRID(ST_Point($1, $2), 4326)::geography,
            $3
          )
        ORDER BY site.id
        LIMIT 1
      `,
      [coordinates[0], coordinates[1], SUPPRESSION_RADIUS_METRES],
    );
    if (busted.rows[0]) {
      return this.recordDecision(client, candidate.candidateId, "SUPPRESSED_BUSTED", {
        siteId: busted.rows[0].site_id,
        radiusMetres: SUPPRESSION_RADIUS_METRES,
      });
    }
    const existing = await client.query<{ site_id: string }>(
      `
        SELECT site.id AS site_id
        FROM rockdev.development_sites AS site
        WHERE site.archived_at IS NULL
          AND ST_DWithin(
            site.location::geography,
            ST_SetSRID(ST_Point($1, $2), 4326)::geography,
            $3
          )
        ORDER BY site.id
        LIMIT 1
      `,
      [coordinates[0], coordinates[1], SUPPRESSION_RADIUS_METRES],
    );
    if (existing.rows[0]) {
      return this.recordDecision(client, candidate.candidateId, "SUPPRESSED_EXISTING", {
        siteId: existing.rows[0].site_id,
        radiusMetres: SUPPRESSION_RADIUS_METRES,
      });
    }
    const nearbyCandidate = await client.query<{ candidate_id: string }>(
      `
        SELECT promoted.id AS candidate_id
        FROM rockdev.detector_candidates AS promoted
        JOIN rockdev.detector_candidate_events AS event
          ON event.candidate_id = promoted.id AND event.decision = 'PROMOTED'
        WHERE promoted.run_id = $1
          AND ST_DWithin(
            promoted.location::geography,
            ST_SetSRID(ST_Point($2, $3), 4326)::geography,
            $4
          )
        ORDER BY promoted.ensemble_score DESC, promoted.id
        LIMIT 1
      `,
      [run.runId, coordinates[0], coordinates[1], SUPPRESSION_RADIUS_METRES],
    );
    if (nearbyCandidate.rows[0]) {
      return this.recordDecision(client, candidate.candidateId, "SUPPRESSED_NEAR_CANDIDATE", {
        candidateId: nearbyCandidate.rows[0].candidate_id,
        radiusMetres: SUPPRESSION_RADIUS_METRES,
      });
    }

    const siteId = deterministicUuid(candidate.candidateId, "site");
    const actionId = deterministicUuid(candidate.candidateId, "site-action");
    const mutationId = deterministicUuid(candidate.candidateId, "site-mutation");
    const name = `${run.regionId} ${candidate.candidateKind.toLowerCase().replaceAll("_", " ")} ${candidate.candidateId.slice(0, 8)}`;
    const site = await client.query<{
      id: string;
      name: string;
      longitude: number;
      latitude: number;
      updated_at: Date;
      aggregate_revision: string;
    }>(
      `
        INSERT INTO rockdev.development_sites (
          id, name, location, current_state, current_state_version,
          current_potential, source_kind, created_by
        ) VALUES (
          $1, $2, ST_SetSRID(ST_Point($3, $4), 4326),
          'POTENTIAL_UNVISITED', 1, NULL, 'DIRECT', $5
        )
        RETURNING id, name,
                  ST_X(location)::double precision AS longitude,
                  ST_Y(location)::double precision AS latitude,
                  updated_at, aggregate_revision
      `,
      [siteId, name, coordinates[0], coordinates[1], this.detectorSubjectUserId],
    );
    const created = site.rows[0]!;
    const responseSnapshot = {
      site: {
        id: created.id,
        name: created.name,
        location: { type: "Point", coordinates: [created.longitude, created.latitude] },
        state: "POTENTIAL_UNVISITED",
        stateVersion: 1,
        aggregateRevision: Number(created.aggregate_revision),
        source: "DIRECT",
        acceptsNewBoulderMedia: true,
        updatedAt: created.updated_at.toISOString(),
      },
      replayed: false,
    };
    const requestSha256 = createHash("sha256")
      .update(canonicalJson({ actionKind: "SITE_CREATED", candidateId: candidate.candidateId }))
      .digest("hex");
    await client.query(
      `
        INSERT INTO rockdev.site_actions (
          id, mutation_id, action_kind, target_site_id, actor_user_id,
          request_sha256, response_snapshot, from_state, to_state,
          potential, transition_reason, occurred_at
        ) VALUES (
          $1, $2, 'SITE_CREATED', $3, $4, $5, $6::jsonb,
          NULL, 'POTENTIAL_UNVISITED', NULL, NULL, $7
        )
      `,
      [
        actionId,
        mutationId,
        siteId,
        this.detectorSubjectUserId,
        requestSha256,
        JSON.stringify(responseSnapshot),
        created.updated_at,
      ],
    );
    await client.query(
      `
        INSERT INTO rockdev.site_state_events (
          site_id, event_version, from_state, to_state, potential,
          transition_reason, actor_user_id, direct_action_id, occurred_at
        ) VALUES ($1, 1, NULL, 'POTENTIAL_UNVISITED', NULL, NULL, $2, $3, $4)
      `,
      [siteId, this.detectorSubjectUserId, actionId, created.updated_at],
    );
    await client.query(
      `
        INSERT INTO rockdev.audit_events (
          actor_user_id, actor_service, action, target_type, target_id, detail
        ) VALUES ($1, 'terrain-detector', 'rockdev.site.detector_created',
                  'rockdev.development_site', $2, $3::jsonb)
      `,
      [
        this.detectorSubjectUserId,
        siteId,
        JSON.stringify({ candidateId: candidate.candidateId, runId: run.runId }),
      ],
    );
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ('rockdev.site.direct.created', $1, $2::jsonb)
      `,
      [
        siteId,
        JSON.stringify({
          actionId,
          mutationId,
          actorUserId: this.detectorSubjectUserId,
          detectorCandidateId: candidate.candidateId,
          site: responseSnapshot.site,
        }),
      ],
    );
    return this.recordDecision(
      client,
      candidate.candidateId,
      "PROMOTED",
      { radiusMetres: SUPPRESSION_RADIUS_METRES },
      siteId,
    );
  }

  private async recordDecision(
    client: PoolClient,
    candidateId: string,
    decision: RunCountRow["decision"],
    detail: object,
    siteId?: string,
  ): Promise<RunCountRow["decision"]> {
    await client.query(
      `
        INSERT INTO rockdev.detector_candidate_events (
          candidate_id, decision, site_id, detail
        ) VALUES ($1, $2::rockdev.detector_candidate_decision, $3, $4::jsonb)
      `,
      [candidateId, decision, siteId ?? null, JSON.stringify(detail)],
    );
    return decision;
  }

  private async countRun(
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query">,
    runId: string,
    replayed: boolean,
  ): Promise<RockdevDetectorRunImportResponse> {
    const counts = await database.query<RunCountRow>(
      `
        SELECT event.decision, count(*)::text AS count
        FROM rockdev.detector_candidate_events AS event
        JOIN rockdev.detector_candidates AS candidate ON candidate.id = event.candidate_id
        WHERE candidate.run_id = $1
        GROUP BY event.decision
      `,
      [runId],
    );
    const byDecision = new Map(counts.rows.map((row) => [row.decision, Number(row.count)]));
    const total = await database.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM rockdev.detector_candidates WHERE run_id = $1",
      [runId],
    );
    const decided = counts.rows.reduce((sum, row) => sum + Number(row.count), 0);
    return RockdevDetectorRunImportResponseSchema.parse({
      runId,
      replayed,
      shadowed: byDecision.get("SHADOWED") ?? 0,
      suppressed: (byDecision.get("SUPPRESSED_BUSTED") ?? 0) +
        (byDecision.get("SUPPRESSED_EXISTING") ?? 0) +
        (byDecision.get("SUPPRESSED_NEAR_CANDIDATE") ?? 0),
      promoted: byDecision.get("PROMOTED") ?? 0,
      held: Math.max(0, Number(total.rows[0]?.count ?? 0) - decided),
    });
  }
}

function deterministicUuid(seed: string, purpose: string): string {
  const bytes = createHash("sha256").update(`${purpose}\0${seed}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
