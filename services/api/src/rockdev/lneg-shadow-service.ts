import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  rockdevLnegLogisticProbability,
  rockdevTrainLnegLogisticModel,
  RockdevCandidateGeologyContextSchema,
  RockdevLnegContextDerivationRequestSchema,
  RockdevLnegContextFeatureBatchImportSchema,
  RockdevLnegContextSourceRegistrationRequestSchema,
  RockdevLnegShadowExperimentSchema,
  RockdevLnegShadowExperimentPublicationSchema,
  type RockdevLnegContextDerivationRequest,
  type RockdevLnegContextFeatureBatchImport,
  type RockdevLnegContextSourceRegistrationRequest,
  type RockdevLnegShadowExperimentPublication,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";

type DistanceBand = "ON" | "LT_25M" | "LT_100M" | "LT_500M" | "GE_500M" | "MISSING";

export type RockdevLnegShadowErrorCode =
  | "context_conflict"
  | "context_not_found"
  | "feature_batch_conflict"
  | "feature_batch_not_found"
  | "derivation_conflict"
  | "candidate_not_found"
  | "experiment_conflict"
  | "experiment_binding_mismatch"
  | "experiment_metric_mismatch";

export class RockdevLnegShadowError extends Error {
  constructor(readonly code: RockdevLnegShadowErrorCode, message: string) {
    super(message);
  }
}

function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function deterministicUuid(seed: string, purpose: string): string {
  const bytes = createHash("sha256").update(`${purpose}\0${seed}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function distanceBand(distance: number | null): DistanceBand {
  if (distance === null || !Number.isFinite(distance)) return "MISSING";
  if (distance <= 1e-9) return "ON";
  if (distance < 25) return "LT_25M";
  if (distance < 100) return "LT_100M";
  if (distance < 500) return "LT_500M";
  return "GE_500M";
}

function almostEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= 1e-12;
}

interface EvaluationItem {
  candidateId: string;
  truth: boolean;
  baseline: number;
  experimental: number;
  covered: boolean;
}

function metrics(items: EvaluationItem[], score: "baseline" | "experimental") {
  const predicted = items.map((item) => ({ ...item, predicted: item[score] >= 0.5 }));
  const truePositive = predicted.filter((item) => item.predicted && item.truth).length;
  const falsePositive = predicted.filter((item) => item.predicted && !item.truth).length;
  const trueNegative = predicted.filter((item) => !item.predicted && !item.truth).length;
  const falseNegative = predicted.filter((item) => !item.predicted && item.truth).length;
  const positives = truePositive + falseNegative;
  const ordered = [...items].sort((left, right) =>
    right[score] - left[score] || left.candidateId.localeCompare(right.candidateId));
  let seenPositive = 0;
  let precisionSum = 0;
  ordered.forEach((item, index) => {
    if (item.truth) {
      seenPositive += 1;
      precisionSum += seenPositive / (index + 1);
    }
  });
  return {
    truePositive,
    falsePositive,
    trueNegative,
    falseNegative,
    precision: truePositive + falsePositive === 0 ? 0 : truePositive / (truePositive + falsePositive),
    recall: positives === 0 ? 0 : truePositive / positives,
    averagePrecision: positives === 0 ? 0 : precisionSum / positives,
    brierScore: items.reduce((sum, item) => sum + (item[score] - (item.truth ? 1 : 0)) ** 2, 0) /
      items.length,
    coverage: items.filter((item) => item.covered).length / items.length,
  };
}

function metricsEqual(left: ReturnType<typeof metrics>, right: ReturnType<typeof metrics>): boolean {
  return left.truePositive === right.truePositive && left.falsePositive === right.falsePositive &&
    left.trueNegative === right.trueNegative && left.falseNegative === right.falseNegative &&
    almostEqual(left.precision, right.precision) && almostEqual(left.recall, right.recall) &&
    almostEqual(left.averagePrecision, right.averagePrecision) &&
    almostEqual(left.brierScore, right.brierScore) && almostEqual(left.coverage, right.coverage);
}

export class RockdevLnegShadowService {
  constructor(private readonly pool: DatabasePool) {}

  async registerContextSource(
    actorUserId: string,
    input: RockdevLnegContextSourceRegistrationRequest,
  ) {
    const request = RockdevLnegContextSourceRegistrationRequestSchema.parse(input);
    const reviewBasis = {
      contract: "topomare.rockdev.lneg-context-source-review.v1",
      release: request.release,
      lithologyCollectionId: request.lithologyCollectionId,
      faultCollectionId: request.faultCollectionId,
    };
    if (sha256Canonical(reviewBasis) !== request.sourceReviewSha256) {
      throw new RockdevLnegShadowError(
        "context_conflict",
        "LNEG source review digest does not bind the strict redacted metadata",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [
        `rockdev:lneg-context:${request.release.contextReleaseId}`,
      ]);
      const existing = await client.query<{
        id: string; mutation_id: string; source_review_sha256: string;
        expected_feature_batch_sha256: string; registered_at: Date;
      }>(`SELECT id, mutation_id, source_review_sha256, expected_feature_batch_sha256, registered_at
          FROM rockdev.lneg_detector_context_sources
          WHERE id = $1 OR (registered_by = $2 AND mutation_id = $3)`,
      [request.release.contextReleaseId, actorUserId, request.mutationId]);
      if (existing.rows[0]) {
        const retained = existing.rows[0];
        if (retained.id !== request.release.contextReleaseId ||
            retained.mutation_id !== request.mutationId ||
            retained.source_review_sha256 !== request.sourceReviewSha256 ||
            retained.expected_feature_batch_sha256 !== request.release.featureBatchSha256 ||
            retained.registered_at.getTime() !== Date.parse(request.release.registeredAt)) {
          throw new RockdevLnegShadowError("context_conflict", "LNEG context identity is already bound differently");
        }
        await client.query("COMMIT");
        return { contextRelease: request.release, replayed: true };
      }
      await client.query(`
        INSERT INTO rockdev.lneg_detector_context_sources (
          id, mutation_id, source_metadata_url, lithology_collection_id,
          lithology_collection_sha256, fault_collection_id, fault_collection_sha256,
          coordinate_reference_system, scale_denominator, usage_class,
          expected_feature_batch_sha256, source_review_sha256, registered_by, registered_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,'EPSG:3763',1000000,'NON_COMMERCIAL',$8,$9,$10,$11)
      `, [request.release.contextReleaseId, request.mutationId, request.release.sourceMetadataUrl,
        request.lithologyCollectionId, request.release.lithologyCollectionSha256,
        request.faultCollectionId, request.release.faultCollectionSha256,
        request.release.featureBatchSha256, request.sourceReviewSha256, actorUserId,
        request.release.registeredAt]);
      await client.query("COMMIT");
      return { contextRelease: request.release, replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async importFeatureBatch(input: RockdevLnegContextFeatureBatchImport) {
    const batch = RockdevLnegContextFeatureBatchImportSchema.parse(input);
    for (const feature of batch.features) {
      const { featureSha256: _digest, ...basis } = feature;
      if (sha256Canonical(basis) !== feature.featureSha256) {
        throw new RockdevLnegShadowError("feature_batch_conflict", "LNEG feature differs from its canonical digest");
      }
    }
    if (sha256Canonical(batch.features) !== batch.featureBatchSha256) {
      throw new RockdevLnegShadowError("feature_batch_conflict", "LNEG feature batch differs from its canonical digest");
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [
        `rockdev:lneg-feature-batch:${batch.batchId}`,
      ]);
      const source = await client.query<{ expected_feature_batch_sha256: string }>(
        `SELECT expected_feature_batch_sha256 FROM rockdev.lneg_detector_context_sources WHERE id = $1`,
        [batch.contextReleaseId],
      );
      if (!source.rows[0]) throw new RockdevLnegShadowError("context_not_found", "LNEG context source was not found");
      if (source.rows[0].expected_feature_batch_sha256 !== batch.featureBatchSha256) {
        throw new RockdevLnegShadowError("feature_batch_conflict", "feature batch differs from reviewed source binding");
      }
      const existing = await client.query<{
        context_source_id: string;
        feature_batch_sha256: string;
        feature_count: number;
        page_count: number;
        response_bytes: string;
        acquired_at: Date;
        tool_image_digest: string;
      }>(
        `SELECT context_source_id, feature_batch_sha256, feature_count, page_count,
                response_bytes::text, acquired_at, tool_image_digest
         FROM rockdev.lneg_context_feature_batches WHERE id = $1`,
        [batch.batchId],
      );
      if (existing.rows[0]) {
        const retained = existing.rows[0];
        if (retained.context_source_id !== batch.contextReleaseId ||
            retained.feature_batch_sha256 !== batch.featureBatchSha256 ||
            retained.feature_count !== batch.features.length ||
            retained.page_count !== batch.pageCount ||
            Number(retained.response_bytes) !== batch.responseBytes ||
            retained.acquired_at.toISOString() !== batch.acquiredAt ||
            retained.tool_image_digest !== batch.toolImageDigest) {
          throw new RockdevLnegShadowError("feature_batch_conflict", "LNEG batch UUID is bound differently");
        }
        await client.query("COMMIT");
        return { batchId: batch.batchId, featureCount: batch.features.length, replayed: true };
      }
      await client.query(`
        INSERT INTO rockdev.lneg_context_feature_batches (
          id, context_source_id, feature_count, page_count, response_bytes,
          feature_batch_sha256, acquired_at, tool_image_digest
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      `, [batch.batchId, batch.contextReleaseId, batch.features.length, batch.pageCount,
        batch.responseBytes, batch.featureBatchSha256, batch.acquiredAt, batch.toolImageDigest]);
      for (const feature of batch.features) {
        await client.query(`
          INSERT INTO rockdev.lneg_context_features (
            batch_id, ordinal, provider_feature_id, feature_kind, geometry,
            lithology, geological_system, source_properties_sha256, feature_sha256
          ) VALUES ($1,$2,$3,$4::rockdev.lneg_context_feature_kind,
            ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON($5),3763)), $6,$7,$8,$9)
        `, [batch.batchId, feature.ordinal, feature.providerFeatureId, feature.featureKind,
          JSON.stringify(feature.geometry), feature.lithology, feature.geologicalSystem,
          feature.sourcePropertiesSha256, feature.featureSha256]);
      }
      await client.query("COMMIT");
      return { batchId: batch.batchId, featureCount: batch.features.length, replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async deriveCandidateContext(actorUserId: string, input: RockdevLnegContextDerivationRequest) {
    const request = RockdevLnegContextDerivationRequestSchema.parse(input);
    const requestSha256 = sha256Canonical(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [
        `rockdev:lneg-context-derivation:${actorUserId}:${request.mutationId}`,
      ]);
      const replay = await client.query<{
        id: string; context_source_id: string; feature_batch_id: string;
        feature_batch_sha256: string; candidate_context_sha256: string;
        candidate_count: number; derived_at: Date; request_sha256: string;
      }>(`SELECT derivation.id, derivation.context_source_id, derivation.feature_batch_id,
                 feature_batch.feature_batch_sha256,
                 derivation.candidate_context_sha256, derivation.candidate_count,
                 derivation.derived_at, derivation.request_sha256
          FROM rockdev.lneg_context_derivation_batches AS derivation
          JOIN rockdev.lneg_context_feature_batches AS feature_batch
            ON feature_batch.id = derivation.feature_batch_id
          WHERE derivation.derived_by = $1 AND derivation.mutation_id = $2`,
      [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        const retainedContexts = await client.query<{
          candidate_id: string; lithology: string | null; geological_system: string | null;
          provenance_feature_id: string | null; ambiguous: boolean; missing: boolean;
          contact_distance_band: DistanceBand; fault_distance_band: DistanceBand;
          context_feature_sha256: string;
        }>(`SELECT candidate_id, lithology, geological_system, provenance_feature_id,
                   ambiguous, missing, contact_distance_band, fault_distance_band,
                   context_feature_sha256
            FROM rockdev.lneg_candidate_context
            WHERE derivation_batch_id = $1 ORDER BY candidate_id`, [replay.rows[0].id]);
        const contexts = retainedContexts.rows.map((row) => RockdevCandidateGeologyContextSchema.parse({
          candidateId: row.candidate_id, lithology: row.lithology,
          geologicalSystem: row.geological_system,
          provenanceFeatureId: row.provenance_feature_id, ambiguous: row.ambiguous,
          missing: row.missing, contactDistanceBand: row.contact_distance_band,
          faultDistanceBand: row.fault_distance_band,
          contextFeatureSha256: row.context_feature_sha256,
        }));
        const retainedDerivation = replay.rows[0];
        const contextDigestsValid = contexts.every((context) => {
          const { contextFeatureSha256: _contextFeatureSha256, ...value } = context;
          return context.contextFeatureSha256 === sha256Canonical({
            contextReleaseId: retainedDerivation.context_source_id,
            contextFeatureBatchSha256: retainedDerivation.feature_batch_sha256,
            ...value,
          });
        });
        if (retainedDerivation.request_sha256 !== requestSha256 ||
            retainedDerivation.context_source_id !== request.contextReleaseId ||
            retainedDerivation.feature_batch_id !== request.featureBatchId ||
            retainedDerivation.derived_at.toISOString() !== request.derivedAt ||
            contexts.length !== retainedDerivation.candidate_count || !contextDigestsValid ||
            sha256Canonical({
              contextReleaseId: retainedDerivation.context_source_id,
              contextFeatureBatchSha256: retainedDerivation.feature_batch_sha256,
              contexts,
            }) !== retainedDerivation.candidate_context_sha256) {
          throw new RockdevLnegShadowError("derivation_conflict", "retained LNEG derivation evidence is inconsistent");
        }
        await client.query("COMMIT");
        return { derivationBatchId: replay.rows[0].id, contexts, replayed: true };
      }
      const batch = await client.query<{
        context_source_id: string; feature_batch_sha256: string;
      }>(
        `SELECT context_source_id, feature_batch_sha256
         FROM rockdev.lneg_context_feature_batches
         WHERE id = $1 AND context_source_id = $2`,
        [request.featureBatchId, request.contextReleaseId],
      );
      if (!batch.rows[0]) throw new RockdevLnegShadowError("feature_batch_not_found", "reviewed LNEG feature batch was not found");
      const candidateFilter = request.candidateIds.length > 0
        ? "candidate.id = ANY($3::uuid[])"
        : `NOT EXISTS (
             SELECT 1 FROM rockdev.lneg_candidate_context AS existing
             WHERE existing.candidate_id = candidate.id AND existing.context_source_id = $2
           )`;
      const derived = await client.query<{
        candidate_id: string; lithology: string | null; geological_system: string | null;
        provenance_feature_id: string | null; overlap_count: string;
        contact_distance: number | null; fault_distance: number | null;
      }>(`
        SELECT candidate.id AS candidate_id, selected.lithology, selected.geological_system,
               selected.provider_feature_id AS provenance_feature_id,
               COALESCE(overlaps.overlap_count,0)::text AS overlap_count,
               contacts.distance AS contact_distance, faults.distance AS fault_distance
        FROM rockdev.detector_candidates_v4 AS candidate
        LEFT JOIN LATERAL (
          SELECT feature.provider_feature_id, feature.lithology, feature.geological_system
          FROM rockdev.lneg_context_features AS feature
          WHERE feature.batch_id = $1 AND feature.feature_kind = 'LITHOLOGY'
            AND ST_Covers(feature.geometry, ST_Transform(candidate.location,3763))
          ORDER BY ST_Area(feature.geometry), feature.provider_feature_id
          LIMIT 1
        ) AS selected ON true
        LEFT JOIN LATERAL (
          SELECT count(*) AS overlap_count
          FROM rockdev.lneg_context_features AS feature
          WHERE feature.batch_id = $1 AND feature.feature_kind = 'LITHOLOGY'
            AND ST_Covers(feature.geometry, ST_Transform(candidate.location,3763))
        ) AS overlaps ON true
        LEFT JOIN LATERAL (
          SELECT min(ST_Distance(ST_Boundary(feature.geometry), ST_Transform(candidate.location,3763))) AS distance
          FROM rockdev.lneg_context_features AS feature
          WHERE feature.batch_id = $1 AND feature.feature_kind = 'LITHOLOGY'
        ) AS contacts ON selected.provider_feature_id IS NOT NULL
        LEFT JOIN LATERAL (
          SELECT min(ST_Distance(feature.geometry, ST_Transform(candidate.location,3763))) AS distance
          FROM rockdev.lneg_context_features AS feature
          WHERE feature.batch_id = $1 AND feature.feature_kind = 'FAULT'
        ) AS faults ON true
        WHERE ${candidateFilter}
        ORDER BY candidate.id
        LIMIT 10000
      `, [request.featureBatchId, request.contextReleaseId,
        ...(request.candidateIds.length > 0 ? [request.candidateIds] : [])]);
      if (request.candidateIds.length > 0 && derived.rows.length !== request.candidateIds.length) {
        throw new RockdevLnegShadowError("candidate_not_found", "one or more v4 detector candidates were not found");
      }
      const contexts = derived.rows.map((row) => {
        const missing = row.provenance_feature_id === null;
        const value = {
          candidateId: row.candidate_id,
          lithology: row.lithology,
          geologicalSystem: row.geological_system,
          provenanceFeatureId: row.provenance_feature_id,
          ambiguous: Number(row.overlap_count) > 1,
          missing,
          contactDistanceBand: missing ? "MISSING" as const : distanceBand(row.contact_distance),
          faultDistanceBand: distanceBand(row.fault_distance),
        };
        return RockdevCandidateGeologyContextSchema.parse({
          ...value,
          contextFeatureSha256: sha256Canonical({
            contextReleaseId: request.contextReleaseId,
            contextFeatureBatchSha256: batch.rows[0]!.feature_batch_sha256,
            ...value,
          }),
        });
      });
      const derivationSha256 = sha256Canonical({
        contextReleaseId: request.contextReleaseId,
        contextFeatureBatchSha256: batch.rows[0].feature_batch_sha256,
        contexts,
      });
      const derivationBatchId = deterministicUuid(
        `${actorUserId}:${request.mutationId}`,
        "lneg-context-derivation",
      );
      await client.query(`
        INSERT INTO rockdev.lneg_context_derivation_batches (
          id, mutation_id, request_sha256, context_source_id, feature_batch_id, candidate_count,
          candidate_context_sha256, derived_by, derived_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      `, [derivationBatchId, request.mutationId, requestSha256, request.contextReleaseId,
        request.featureBatchId, contexts.length, derivationSha256, actorUserId, request.derivedAt]);
      for (const context of contexts) {
        await client.query(`
          INSERT INTO rockdev.lneg_candidate_context (
            id, candidate_id, context_source_id, feature_batch_id, derivation_batch_id,
            lithology, geological_system, provenance_feature_id, ambiguous, missing,
            contact_distance_band, fault_distance_band, overlap_resolution,
            context_feature_sha256, derived_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
            'SMALLEST_POLYGON_AREA_THEN_LEXICAL_FEATURE_ID',$13,$14)
        `, [deterministicUuid(context.contextFeatureSha256, "lneg-candidate-context"),
          context.candidateId, request.contextReleaseId, request.featureBatchId,
          derivationBatchId, context.lithology, context.geologicalSystem,
          context.provenanceFeatureId, context.ambiguous, context.missing,
          context.contactDistanceBand, context.faultDistanceBand,
          context.contextFeatureSha256, request.derivedAt]);
      }
      await client.query("COMMIT");
      return { derivationBatchId, contexts, replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async publishExperiment(input: RockdevLnegShadowExperimentPublication) {
    const publication = RockdevLnegShadowExperimentPublicationSchema.parse(input);
    const { experiment, model } = publication;
    const publicationSha256 = sha256Canonical(publication);
    if (sha256Canonical(model) !== experiment.modelSha256) {
      throw new RockdevLnegShadowError("experiment_binding_mismatch", "LNEG model differs from its canonical digest");
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [
        `rockdev:lneg-experiment:${experiment.experimentId}`,
      ]);
      const frozen = await client.query<{
        snapshot_sha256: string; profile_digest: string;
        snapshot_area_id: string; snapshot_source_id: string; profile_area_id: string;
        profile_source_id: string;
      }>(`
        SELECT snapshot.snapshot_sha256, profile.configuration_sha256 AS profile_digest,
               snapshot_binding.area_place_id AS snapshot_area_id,
               snapshot_binding.source_release_id AS snapshot_source_id,
               profile_binding.area_place_id AS profile_area_id,
               profile_binding.source_release_id AS profile_source_id
        FROM rockdev.detector_training_snapshots_v2 AS snapshot
        JOIN rockdev.detector_area_bindings AS snapshot_binding ON snapshot_binding.id = snapshot.area_binding_id
        JOIN rockdev.detector_generation_profiles AS profile ON profile.id = $2
        JOIN rockdev.detector_area_bindings AS profile_binding ON profile_binding.id = profile.area_binding_id
        WHERE snapshot.id = $1
      `, [experiment.trainingSnapshotId, experiment.generationProfileId]);
      // The feature batch is addressed by immutable digest because the public experiment contract
      // intentionally carries no database-local batch UUID.
      const batch = await client.query<{ id: string; feature_batch_sha256: string }>(
        `SELECT id, feature_batch_sha256 FROM rockdev.lneg_context_feature_batches
         WHERE context_source_id = $1 AND feature_batch_sha256 = $2`,
        [experiment.contextReleaseId, experiment.contextFeatureBatchSha256],
      );
      const binding = frozen.rows[0];
      if (!binding || !batch.rows[0]) {
        throw new RockdevLnegShadowError("experiment_binding_mismatch", "frozen LNEG experiment inputs were not found");
      }
      if (binding.snapshot_sha256 !== experiment.trainingSnapshotSha256 ||
          binding.profile_digest !== experiment.generationProfileDigest ||
          binding.snapshot_area_id !== binding.profile_area_id ||
          binding.snapshot_source_id !== binding.profile_source_id ||
          experiment.algorithm.seed !== Number.parseInt(experiment.trainingSnapshotSha256.slice(0, 12), 16)) {
        throw new RockdevLnegShadowError("experiment_binding_mismatch", "LNEG experiment differs from frozen training/profile inputs");
      }
      const candidateIds = publication.scores.map((score) => score.candidateId);
      const candidates = await client.query<{
        id: string; weighted_score: number; slope: number[]; roughness: number[];
        local_relief: number[]; curvature: number[]; context_feature_sha256: string;
        lithology: string | null; geological_system: string | null;
        provenance_feature_id: string | null; ambiguous: boolean; missing: boolean;
        contact_distance_band: DistanceBand; fault_distance_band: DistanceBand;
      }>(`
        SELECT candidate.id, candidate.weighted_score, feature.slope, feature.roughness,
               feature.local_relief, feature.curvature, context.context_feature_sha256,
               context.lithology, context.geological_system, context.provenance_feature_id,
               context.ambiguous, context.missing, context.contact_distance_band,
               context.fault_distance_band
        FROM rockdev.detector_candidates_v4 AS candidate
        JOIN rockdev.detector_candidate_features_v4 AS feature ON feature.candidate_id = candidate.id
        JOIN rockdev.lneg_candidate_context AS context ON context.candidate_id = candidate.id
          AND context.context_source_id = $2 AND context.feature_batch_id = $3
        WHERE candidate.id = ANY($1::uuid[]) AND candidate.profile_id = $4
        ORDER BY candidate.id
      `, [candidateIds, experiment.contextReleaseId, batch.rows[0].id,
        experiment.generationProfileId]);
      if (candidates.rows.length !== candidateIds.length) {
        throw new RockdevLnegShadowError("experiment_binding_mismatch", "experiment candidates lack exact profile, channel, or context evidence");
      }
      const channelBinding = candidates.rows.map((candidate) => ({
        candidateId: candidate.id,
        baselineScore: candidate.weighted_score,
        channels: { slope: candidate.slope, roughness: candidate.roughness,
          localRelief: candidate.local_relief, curvature: candidate.curvature },
      }));
      if (sha256Canonical(channelBinding) !== experiment.candidateChannelsSha256) {
        throw new RockdevLnegShadowError("experiment_binding_mismatch", "candidate channel digest differs from retained v4 evidence");
      }
      const scoreByCandidate = new Map(publication.scores.map((score) => [score.candidateId, score]));
      const geologyByCandidate = new Map<string, ReturnType<typeof RockdevCandidateGeologyContextSchema.parse>>();
      for (const candidate of candidates.rows) {
        const score = scoreByCandidate.get(candidate.id)!;
        const geology = RockdevCandidateGeologyContextSchema.parse({
          candidateId: candidate.id, lithology: candidate.lithology,
          geologicalSystem: candidate.geological_system,
          provenanceFeatureId: candidate.provenance_feature_id,
          ambiguous: candidate.ambiguous, missing: candidate.missing,
          contactDistanceBand: candidate.contact_distance_band,
          faultDistanceBand: candidate.fault_distance_band,
          contextFeatureSha256: candidate.context_feature_sha256,
        });
        geologyByCandidate.set(candidate.id, geology);
        const scoreBasis = { candidateId: candidate.id, baselineScore: candidate.weighted_score,
          contextFeatureSha256: candidate.context_feature_sha256 };
        const probability = rockdevLnegLogisticProbability(model, candidate.weighted_score, geology);
        if (!almostEqual(score.baselineScore, candidate.weighted_score) ||
            !almostEqual(score.experimentalGeologyScore, probability) ||
            score.scoreFeaturesSha256 !== sha256Canonical(scoreBasis)) {
          throw new RockdevLnegShadowError("experiment_binding_mismatch", "experimental score differs from immutable model inputs");
        }
      }
      const allLabels = await client.query<{
        candidate_id: string; truth: boolean; partition: "TRAIN" | "HOLDOUT";
      }>(`
        SELECT item.candidate_v4_id AS candidate_id,
               item.effective_label = 'POSITIVE' AS truth,
               item.partition::text AS partition
        FROM rockdev.detector_training_snapshot_items_v2 AS item
        JOIN rockdev.detector_candidates_v4 AS candidate
          ON candidate.id = item.candidate_v4_id
        WHERE item.snapshot_id = $1 AND candidate.profile_id = $2
        ORDER BY item.candidate_v4_id
      `, [experiment.trainingSnapshotId, experiment.generationProfileId]);
      const publishedCandidateIds = new Set(candidateIds);
      if (allLabels.rows.length === 0 ||
          allLabels.rows.some((label) => !publishedCandidateIds.has(label.candidate_id))) {
        throw new RockdevLnegShadowError(
          "experiment_binding_mismatch",
          "experiment must include every reviewed v4 label for the frozen profile snapshot",
        );
      }
      const trainingLabels = allLabels.rows.filter((label) => label.partition === "TRAIN");
      const holdoutLabels = allLabels.rows.filter((label) => label.partition === "HOLDOUT");
      if (!trainingLabels.some((label) => label.truth) ||
          !trainingLabels.some((label) => !label.truth) ||
          !holdoutLabels.some((label) => label.truth) ||
          !holdoutLabels.some((label) => !label.truth)) {
        throw new RockdevLnegShadowError(
          "experiment_metric_mismatch",
          "LNEG train and reviewed holdout partitions must both contain positive and negative v4 labels",
        );
      }
      const candidateById = new Map(candidates.rows.map((candidate) => [candidate.id, candidate]));
      const reproducibleModel = rockdevTrainLnegLogisticModel(
        allLabels.rows.map((label) => {
          const candidate = candidateById.get(label.candidate_id)!;
          return {
            candidateId: label.candidate_id,
            truth: label.truth,
            partition: label.partition,
            baselineScore: candidate.weighted_score,
            geology: geologyByCandidate.get(label.candidate_id)!,
          };
        }),
        experiment.algorithm.regularization,
        experiment.algorithm.seed,
      );
      if (canonicalJson(reproducibleModel) !== canonicalJson(model)) {
        throw new RockdevLnegShadowError(
          "experiment_binding_mismatch",
          "LNEG model is not the deterministic reranker for the frozen profile snapshot",
        );
      }
      const evaluation: EvaluationItem[] = holdoutLabels.map((label) => {
        const candidate = candidateById.get(label.candidate_id)!;
        const score = scoreByCandidate.get(label.candidate_id)!;
        return { candidateId: label.candidate_id, truth: label.truth,
          baseline: score.baselineScore, experimental: score.experimentalGeologyScore,
          covered: !candidate.missing };
      });
      if (!metricsEqual(metrics(evaluation, "baseline"), experiment.baseline) ||
          !metricsEqual(metrics(evaluation, "experimental"), experiment.experimental)) {
        throw new RockdevLnegShadowError("experiment_metric_mismatch", "published metrics differ from frozen holdout scores");
      }
      const existing = await client.query<{
        model_sha256: string; publication_sha256: string;
      }>(
        `SELECT model_sha256, publication_sha256
         FROM rockdev.lneg_shadow_experiments WHERE id = $1`,
        [experiment.experimentId],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].model_sha256 !== experiment.modelSha256 ||
            existing.rows[0].publication_sha256 !== publicationSha256) {
          throw new RockdevLnegShadowError(
            "experiment_conflict",
            "experiment UUID is bound to another immutable publication",
          );
        }
        await client.query("COMMIT");
        return { experiment, replayed: true };
      }
      await client.query(`
        INSERT INTO rockdev.lneg_shadow_experiments (
          id, training_snapshot_id, training_snapshot_sha256, generation_profile_id,
          generation_profile_digest, candidate_channels_sha256, context_source_id,
          context_feature_batch_id, context_feature_batch_sha256, algorithm,
          implementation_digest, regularization, deterministic_seed, input_schema,
          model, model_sha256, publication_sha256,
          baseline_metrics, experimental_metrics, metric_deltas,
          warnings, production_influence, reviewer_label, published_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'L2_LOGISTIC_REGRESSION',$10,$11,$12,
          $13::jsonb,$14::jsonb,$15,$16,$17::jsonb,$18::jsonb,$19::jsonb,$20,false,$21,$22)
      `, [experiment.experimentId, experiment.trainingSnapshotId,
        experiment.trainingSnapshotSha256, experiment.generationProfileId,
        experiment.generationProfileDigest, experiment.candidateChannelsSha256,
        experiment.contextReleaseId, batch.rows[0].id, experiment.contextFeatureBatchSha256,
        experiment.algorithm.implementationDigest, experiment.algorithm.regularization,
        experiment.algorithm.seed, JSON.stringify({ featureOrder: model.featureOrder,
          prohibitedInputs: experiment.algorithm.prohibitedInputs }), JSON.stringify(model),
        experiment.modelSha256, publicationSha256, JSON.stringify(experiment.baseline),
        JSON.stringify(experiment.experimental), JSON.stringify(experiment.deltas),
        experiment.warnings, experiment.reviewerLabel, experiment.publishedAt]);
      for (const score of publication.scores) {
        await client.query(`
          INSERT INTO rockdev.lneg_experimental_candidate_scores (
            experiment_id, candidate_id, baseline_score,
            experimental_geology_score, score_features_sha256
          ) VALUES ($1,$2,$3,$4,$5)
        `, [experiment.experimentId, score.candidateId, score.baselineScore,
          score.experimentalGeologyScore, score.scoreFeaturesSha256]);
      }
      const payload = { experimentId: experiment.experimentId, modelSha256: experiment.modelSha256,
        productionInfluence: false, warnings: experiment.warnings, publishedAt: experiment.publishedAt };
      await client.query(`
        INSERT INTO rockdev.lneg_experiment_outbox (
          event_id, experiment_id, event_kind, payload, payload_sha256
        ) VALUES ($1,$2,'lneg.experiment.published',$3::jsonb,$4)
      `, [deterministicUuid(experiment.experimentId, "lneg-experiment-published"),
        experiment.experimentId, JSON.stringify(payload), sha256Canonical(payload)]);
      await client.query("COMMIT");
      return { experiment, replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async listExperiments() {
    const result = await this.pool.query<{ receipt: unknown }>(`
      SELECT jsonb_build_object(
        'schemaVersion',1,'contract','topomare.rockdev.lneg-shadow-experiment.v1',
        'experimentId',experiment.id,'trainingSnapshotId',experiment.training_snapshot_id,
        'trainingSnapshotSha256',experiment.training_snapshot_sha256,
        'generationProfileId',experiment.generation_profile_id,
        'generationProfileDigest',experiment.generation_profile_digest,
        'candidateChannelsSha256',experiment.candidate_channels_sha256,
        'contextReleaseId',experiment.context_source_id,
        'contextFeatureBatchSha256',experiment.context_feature_batch_sha256,
        'algorithm',jsonb_build_object('kind',experiment.algorithm,
          'implementationDigest',experiment.implementation_digest,
          'regularization',experiment.regularization,'seed',experiment.deterministic_seed,
          'prohibitedInputs',jsonb_build_array('UNIT_NAME','FEATURE_ID')),
        'baseline',experiment.baseline_metrics,'experimental',experiment.experimental_metrics,
        'deltas',experiment.metric_deltas,'warnings',to_jsonb(experiment.warnings),
        'modelSha256',experiment.model_sha256,'publishedAt',experiment.published_at,
        'productionInfluence',false,'reviewerLabel',experiment.reviewer_label
      ) AS receipt
      FROM rockdev.lneg_shadow_experiments AS experiment
      ORDER BY experiment.published_at DESC, experiment.id DESC LIMIT 100
    `);
    return { experiments: result.rows.map((row) => publicationExperiment(row.receipt)) };
  }
}

function publicationExperiment(value: unknown) {
  return RockdevLnegShadowExperimentSchema.parse(value);
}
