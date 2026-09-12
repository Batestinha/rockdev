import { createHash } from "node:crypto";
import { canonicalJson, RockdevLnegContextFeatureBatchImportSchema, RockdevLnegContextSourceRegistrationRequestSchema,
  type RockdevLnegContextFeatureBatchImport, type RockdevLnegContextSourceRegistrationRequest } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";

export class RockdevLnegShadowError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
function sha256Canonical(value: unknown): string { return createHash("sha256").update(canonicalJson(value)).digest("hex"); }

export class RockdevLnegContextSourceService {
  constructor(protected readonly pool: DatabasePool) {}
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

}
