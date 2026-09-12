import { randomUUID } from "node:crypto";
import {
  RockdevCompactCnnModelSchema, RockdevDetectorTrainingReceiptSchema, RockdevGeologyContextSchema,
  RockdevLnegPrepareRequestSchema, RockdevLnegPreparedInputSchema, RockdevLnegCurrentPublicationSchema,
  RockdevLnegExperimentHistorySchema, RockdevLnegHistoryQuerySchema, RockdevLnegTrainingBasisSchema,
  RockdevLnegInputHistorySchema, RockdevLnegContextHistorySchema,
  UuidSchema, rockdevDetectorScores, type RockdevLnegPreparedInput, type RockdevLnegTrainingInput,
  type RockdevLnegPrepareRequest,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { RockdevLnegContextSourceService, RockdevLnegShadowError } from "./lneg-context-source-service.js";
import { buildCurrentLnegPublication, currentLnegImplementationDigest, lnegCanonicalSha256 as hash } from "./lneg-current-publication.js";
export { RockdevLnegShadowError } from "./lneg-context-source-service.js";

type Point = { type: "Point"; coordinates: [number, number] };
type TerrainRow = { ordinal: number; example_id: string; subject_id: string;
  source_kind: "MANUAL_BOULDER" | "CANDIDATE_LABEL"; geometry_revision: string | null;
  truth: boolean; partition: "TRAIN" | "HOLDOUT"; feature_sha256: string; location: Point;
  slope: number[]; roughness: number[]; local_relief: number[]; curvature: number[] };
const pageSize = 100;
function band(distance: number | null): "MISSING" | "ON" | "LT_25M" | "LT_100M" | "LT_500M" | "GE_500M" {
  return distance === null ? "MISSING" : distance <= 1e-9 ? "ON" : distance < 25 ? "LT_25M" : distance < 100 ? "LT_100M" : distance < 500 ? "LT_500M" : "GE_500M";
}

export class RockdevLnegShadowService extends RockdevLnegContextSourceService {
  private async basis(client: PoolClient, request: RockdevLnegPrepareRequest) {
    const row = (await client.query<{ basis: unknown; model: unknown; receipt: unknown; example_count: number; candidate_count: number }>(`
      SELECT jsonb_build_object('trainingSnapshotId',snapshot.id,'trainingSnapshotSha256',snapshot.snapshot_sha256,
        'trainingReceiptId',model.training_receipt_id,'trainingReceiptSha256',model.receipt_sha256,
        'baselineModelVersion',model.version,'baselineModelSha256',model.model_sha256,
        'areaBindingId',binding.id,'sourceRegistrationId',snapshot.source_registration_id,'sourceReleaseId',binding.source_release_id,
        'generationProfileId',profile.id,'generationProfileDigest',profile.configuration_sha256,'candidateRunId',run.id,
        'contextReleaseId',source.id,'featureBatchId',batch.id,'featureBatchSha256',batch.feature_batch_sha256,'sourceReviewSha256',source.source_review_sha256) AS basis,
        model.model,model.receipt,run.candidate_count,
        (SELECT count(*)::int FROM rockdev.current_lneg_training_examples item WHERE item.snapshot_id=snapshot.id) AS example_count
      FROM rockdev.current_detector_cnn_releases model
      JOIN rockdev.detector_training_snapshots_v2 snapshot ON snapshot.id=model.snapshot_id
      JOIN rockdev.detector_generation_profiles profile ON profile.id=$2 AND profile.area_binding_id=model.area_binding_id
        AND profile.source_registration_id=snapshot.source_registration_id
      JOIN rockdev.detector_runs_v4 run ON run.id=$3 AND run.profile_id=profile.id
      JOIN rockdev.detector_area_bindings binding ON binding.id=model.area_binding_id
      JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
        AND area.geometry_revision=binding.area_geometry_revision AND area.tombstoned_at IS NULL AND area.lifecycle NOT IN ('BUSTED','ARCHIVED')
      JOIN rockdev.lneg_context_feature_batches batch ON batch.id=$5 AND batch.context_source_id=$4
      JOIN rockdev.lneg_detector_context_sources source ON source.id=batch.context_source_id
      WHERE model.training_receipt_id=$1`, [request.trainingReceiptId,request.generationProfileId,request.candidateRunId,request.contextReleaseId,request.featureBatchId])).rows[0];
    if (!row) throw new RockdevLnegShadowError("experiment_binding_mismatch", "LNEG requires a current CNN receipt, matching Area/profile/run and reviewed context batch");
    const basis = RockdevLnegTrainingBasisSchema.parse(row.basis);
    const model = RockdevCompactCnnModelSchema.parse(row.model), receipt = RockdevDetectorTrainingReceiptSchema.parse(row.receipt);
    if (hash(model) !== basis.baselineModelSha256 || hash(receipt) !== basis.trainingReceiptSha256 ||
        model.modelVersion !== basis.baselineModelVersion || receipt.modelSha256 !== basis.baselineModelSha256 ||
        receipt.snapshotSha256 !== basis.trainingSnapshotSha256 || receipt.modelVersion !== model.modelVersion) {
      throw new RockdevLnegShadowError("experiment_binding_mismatch", "Retained baseline model or training receipt failed integrity validation");
    }
    if (row.example_count < 4 || row.example_count > 10_000 || row.candidate_count < 1 || row.candidate_count > 10_000) {
      throw new RockdevLnegShadowError("experiment_binding_mismatch", "LNEG requires 4–10,000 eligible examples and 1–10,000 prediction candidates");
    }
    return { basis, model, exampleCount: row.example_count, candidateCount: row.candidate_count };
  }

  private async contexts(client: PoolClient, basis: RockdevLnegTrainingInput["basis"], points: Point[]) {
    const rows = (await client.query<{ ordinal: number; lithology: string | null; geological_system: string | null;
      provider_feature_id: string | null; overlap_count: number | null; contact_distance: number | null; fault_distance: number | null }>(`
      WITH points AS (SELECT (ordinality-1)::int AS ordinal,ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(value::text),4326),3763) AS location
        FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY)
      SELECT point.ordinal,selected.lithology,selected.geological_system,selected.provider_feature_id,selected.overlap_count,
        contacts.distance AS contact_distance,faults.distance AS fault_distance FROM points point
      LEFT JOIN LATERAL (SELECT feature.lithology,feature.geological_system,feature.provider_feature_id,count(*) OVER ()::int AS overlap_count
        FROM rockdev.lneg_context_features feature WHERE feature.batch_id=$1 AND feature.feature_kind='LITHOLOGY'
          AND ST_Covers(feature.geometry,point.location) ORDER BY ST_Area(feature.geometry),feature.provider_feature_id LIMIT 1) selected ON true
      LEFT JOIN LATERAL (SELECT ST_Distance(ST_Boundary(feature.geometry),point.location) AS distance
        FROM rockdev.lneg_context_features feature WHERE feature.batch_id=$1 AND feature.feature_kind='LITHOLOGY'
        ORDER BY ST_Boundary(feature.geometry) <-> point.location LIMIT 1) contacts ON selected.provider_feature_id IS NOT NULL
      LEFT JOIN LATERAL (SELECT ST_Distance(feature.geometry,point.location) AS distance
        FROM rockdev.lneg_context_features feature WHERE feature.batch_id=$1 AND feature.feature_kind='FAULT'
        ORDER BY feature.geometry <-> point.location LIMIT 1) faults ON true ORDER BY point.ordinal`, [basis.featureBatchId,JSON.stringify(points)])).rows;
    return rows.map((row, ordinal) => {
      const value = { lithology: row.lithology, geologicalSystem: row.geological_system, provenanceFeatureId: row.provider_feature_id,
        ambiguous: (row.overlap_count ?? 0) > 1, missing: row.provider_feature_id === null,
        contactDistanceBand: band(row.contact_distance), faultDistanceBand: band(row.fault_distance) };
      return RockdevGeologyContextSchema.parse({ ...value, contextFeatureSha256: hash({ contextReleaseId: basis.contextReleaseId,
        featureBatchSha256: basis.featureBatchSha256, location: points[ordinal], ...value }) });
    });
  }

  async preparedInput(experimentId: string, client?: PoolClient): Promise<RockdevLnegPreparedInput> {
    UuidSchema.parse(experimentId);
    const db = client ?? this.pool;
    const row = (await db.query<{ input: unknown; input_sha256: string }>(
      "SELECT input,input_sha256 FROM rockdev.lneg_training_inputs_v2 WHERE id=$1", [experimentId])).rows[0];
    if (!row) throw new RockdevLnegShadowError("experiment_not_found", "Prepared LNEG experiment was not found");
    const result = RockdevLnegPreparedInputSchema.parse({ input: row.input, inputSha256: row.input_sha256, replayed: true });
    if (hash(result.input) !== result.inputSha256) throw new RockdevLnegShadowError("experiment_binding_mismatch", "Prepared LNEG input failed integrity validation");
    return result;
  }

  async prepareExperiment(actorUserId: string, raw: unknown): Promise<RockdevLnegPreparedInput> {
    UuidSchema.parse(actorUserId);
    const request = RockdevLnegPrepareRequestSchema.parse(raw), requestSha256 = hash(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await client.query("SET LOCAL statement_timeout='45s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`rockdev:lneg-prepare:${actorUserId}:${request.mutationId}`]);
      const existing = (await client.query<{ id: string; request_sha256: string }>(
        "SELECT id,request_sha256 FROM rockdev.lneg_training_inputs_v2 WHERE prepared_by=$1 AND mutation_id=$2", [actorUserId,request.mutationId])).rows[0];
      if (existing) {
        if (existing.request_sha256 !== requestSha256) throw new RockdevLnegShadowError("experiment_conflict", "Mutation already prepared different LNEG inputs");
        const result = await this.preparedInput(existing.id, client); await client.query("COMMIT"); return result;
      }
      const { basis, model, exampleCount, candidateCount } = await this.basis(client,request);
      const examples: RockdevLnegTrainingInput["examples"] = [], candidates: RockdevLnegTrainingInput["candidates"] = [];
      const score = (row: TerrainRow) => {
        const channels = { slope: row.slope, roughness: row.roughness, localRelief: row.local_relief, curvature: row.curvature };
        if (hash(channels) !== row.feature_sha256) throw new RockdevLnegShadowError("experiment_binding_mismatch", "Terrain channels differ from retained feature evidence");
        return rockdevDetectorScores(model,channels).ensembleScore;
      };
      for (let offset = 0; offset < exampleCount; offset += pageSize) {
        const rows = (await client.query<TerrainRow>(`SELECT *,ST_AsGeoJSON(location,15)::jsonb AS location
          FROM rockdev.current_lneg_training_examples WHERE snapshot_id=$1 ORDER BY ordinal LIMIT $2 OFFSET $3`, [basis.trainingSnapshotId,pageSize,offset])).rows;
        const geology = await this.contexts(client,basis,rows.map(row => row.location));
        rows.forEach((row,index) => examples.push({ ordinal: row.ordinal, exampleId: row.example_id, subjectId: row.subject_id,
          sourceKind: row.source_kind, geometryRevision: row.geometry_revision === null ? null : Number(row.geometry_revision),
          truth: row.truth, partition: row.partition, featureSha256: row.feature_sha256, location: row.location,
          baselineScore: score(row), geology: geology[index]! }));
      }
      for (let offset = 0; offset < candidateCount; offset += pageSize) {
        const rows = (await client.query<TerrainRow>(`SELECT candidate.id AS subject_id,ST_AsGeoJSON(candidate.location,15)::jsonb AS location,
          feature.feature_sha256,feature.slope,feature.roughness,feature.local_relief,feature.curvature
          FROM rockdev.detector_candidates_v4 candidate JOIN rockdev.detector_candidate_features_v4 feature ON feature.candidate_id=candidate.id
          WHERE candidate.run_id=$1 ORDER BY candidate.id LIMIT $2 OFFSET $3`, [basis.candidateRunId,pageSize,offset])).rows;
        const geology = await this.contexts(client,basis,rows.map(row => row.location));
        rows.forEach((row,index) => candidates.push({ candidateId: row.subject_id, featureSha256: row.feature_sha256, location: row.location,
          baselineScore: score(row), geology: geology[index]! }));
      }
      if (examples.length !== exampleCount || candidates.length !== candidateCount) throw new RockdevLnegShadowError("experiment_binding_mismatch", "LNEG input evidence is incomplete");
      const input = { schemaVersion: 2, contract: "topomare.rockdev.lneg-shadow-training-request.v2", experimentId: randomUUID(),
        preparedBy: actorUserId, preparedAt: new Date().toISOString(), basis, regularization: request.regularization, examples, candidates };
      const result = RockdevLnegPreparedInputSchema.parse({ input,inputSha256: hash(input),replayed: false });
      await client.query(`INSERT INTO rockdev.lneg_training_inputs_v2(id,prepared_by,mutation_id,request,request_sha256,
        training_receipt_id,generation_profile_id,candidate_run_id,context_source_id,feature_batch_id,input,input_sha256,prepared_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [input.experimentId,actorUserId,request.mutationId,request,requestSha256,
        request.trainingReceiptId,request.generationProfileId,request.candidateRunId,request.contextReleaseId,request.featureBatchId,input,result.inputSha256,input.preparedAt]);
      await client.query("COMMIT"); return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      // A concurrent exact retry can acquire a repeatable-read snapshot before
      // the first transaction commits. Recover its retained result after rollback.
      if (["23505","40001"].includes((error as { code?: string }).code ?? "")) {
        const retained = (await client.query<{ id: string; request_sha256: string }>(
          "SELECT id,request_sha256 FROM rockdev.lneg_training_inputs_v2 WHERE prepared_by=$1 AND mutation_id=$2",[actorUserId,request.mutationId])).rows[0];
        if (retained) {
          if (retained.request_sha256 !== requestSha256) throw new RockdevLnegShadowError("experiment_conflict", "Mutation already prepared different LNEG inputs");
          return await this.preparedInput(retained.id,client);
        }
      }
      throw error;
    } finally { client.release(); }
  }

  async publishExperiment(actorUserId: string, raw: unknown) {
    UuidSchema.parse(actorUserId);
    const publication = RockdevLnegCurrentPublicationSchema.parse(raw), publicationSha256 = hash(publication);
    const id = publication.experiment.experimentId, client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout='45s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`rockdev:lneg-publish:${id}`]);
      const retained = (await client.query<{ publication_sha256: string; published_by: string; published_at: Date }>(
        "SELECT publication_sha256,published_by,published_at FROM rockdev.lneg_shadow_experiments_v2 WHERE id=$1",[id])).rows[0];
      if (retained) {
        if (retained.publication_sha256 !== publicationSha256) throw new RockdevLnegShadowError("experiment_conflict", "Experiment already published a different result");
        await client.query("COMMIT"); return { experiment: publication.experiment, publishedBy: retained.published_by, publishedAt: retained.published_at.toISOString(), replayed: true };
      }
      const prepared = await this.preparedInput(id,client);
      const request = RockdevLnegPrepareRequestSchema.parse({ mutationId: id, ...Object.fromEntries(
        ["trainingReceiptId","generationProfileId","candidateRunId","contextReleaseId","featureBatchId"].map(key => [key,prepared.input.basis[key as keyof typeof prepared.input.basis]])), regularization: prepared.input.regularization });
      const current = await this.basis(client,request);
      if (hash(current.basis) !== hash(prepared.input.basis) || current.exampleCount !== prepared.input.examples.length) {
        throw new RockdevLnegShadowError("experiment_binding_mismatch", "Prepared LNEG inputs are no longer current");
      }
      if (hash(buildCurrentLnegPublication(prepared,publication.experiment.algorithm.implementationDigest)) !== publicationSha256) {
        throw new RockdevLnegShadowError("experiment_metric_mismatch", "Publication differs from deterministic training and evaluation of the sealed input");
      }
      const row = (await client.query<{ published_at: Date }>(`INSERT INTO rockdev.lneg_shadow_experiments_v2(id,publication,publication_sha256,model_sha256,published_by)
        VALUES($1,$2,$3,$4,$5) RETURNING published_at`, [id,publication,publicationSha256,publication.experiment.modelSha256,actorUserId])).rows[0]!;
      await client.query(`INSERT INTO rockdev.lneg_experimental_scores_v2(experiment_id,candidate_id,baseline_score,experimental_geology_score,score_features_sha256,geology)
        SELECT $1,(score->>'candidateId')::uuid,(score->>'baselineScore')::float8,(score->>'experimentalGeologyScore')::float8,score->>'scoreFeaturesSha256',candidate->'geology'
        FROM jsonb_array_elements($2::jsonb) score JOIN jsonb_array_elements($3::jsonb) candidate ON candidate->>'candidateId'=score->>'candidateId'`, [id,JSON.stringify(publication.scores),JSON.stringify(prepared.input.candidates)]);
      const payload = { experimentId: id, inputSha256: prepared.inputSha256, publicationSha256, publishedBy: actorUserId, publishedAt: row.published_at.toISOString() };
      await client.query(`INSERT INTO rockdev.lneg_experiment_outbox_v2(event_id,experiment_id,event_kind,payload,payload_sha256)
        VALUES($1,$2,'lneg.experiment.published',$3,$4)`, [randomUUID(),id,payload,hash(payload)]);
      await client.query("COMMIT"); return { experiment: publication.experiment, publishedBy: actorUserId, publishedAt: row.published_at.toISOString(), replayed: false };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async runExperiment(actorUserId: string, experimentId: string) {
    UuidSchema.parse(experimentId);
    const retained = (await this.pool.query<{ publication: unknown }>(
      "SELECT publication FROM rockdev.lneg_shadow_experiments_v2 WHERE id=$1",[experimentId])).rows[0];
    if (retained) return this.publishExperiment(actorUserId,retained.publication);
    const prepared = await this.preparedInput(experimentId);
    return this.publishExperiment(actorUserId,buildCurrentLnegPublication(prepared,currentLnegImplementationDigest()));
  }

  async publication(experimentId: string) {
    UuidSchema.parse(experimentId);
    const row = (await this.pool.query<{ publication: unknown; publication_sha256: string }>(
      "SELECT publication,publication_sha256 FROM rockdev.lneg_shadow_experiments_v2 WHERE id=$1",[experimentId])).rows[0];
    if (!row) throw new RockdevLnegShadowError("experiment_not_found", "Published LNEG experiment was not found");
    const publication = RockdevLnegCurrentPublicationSchema.parse(row.publication);
    if (hash(publication)!==row.publication_sha256) throw new RockdevLnegShadowError("experiment_binding_mismatch", "Retained publication failed integrity validation");
    return publication;
  }

  async listInputs(raw: unknown = {}) {
    const query = RockdevLnegHistoryQuerySchema.parse(raw);
    const rows = (await this.pool.query<{ value: unknown }>(`
      SELECT jsonb_build_object('experimentId',input.id,'inputSha256',input.input_sha256,'preparedBy',input.prepared_by,
        'preparedAt',input.input->'preparedAt','basis',input.input->'basis',
        'examples',jsonb_array_length(input.input->'examples'),'candidates',jsonb_array_length(input.input->'candidates'),
        'published',EXISTS(SELECT 1 FROM rockdev.lneg_shadow_experiments_v2 experiment WHERE experiment.id=input.id)) AS value
      FROM rockdev.lneg_training_inputs_v2 input WHERE ($1::uuid IS NULL OR input.id<$1)
      ORDER BY input.id DESC LIMIT $2`,[query.beforeId ?? null,query.limit+1])).rows;
    const inputs = rows.slice(0,query.limit).map(row => row.value);
    return RockdevLnegInputHistorySchema.parse({ inputs,nextBeforeId: rows.length > query.limit ? (inputs.at(-1) as { experimentId: string }).experimentId : null });
  }

  async listContexts(raw: unknown = {}) {
    const query = RockdevLnegHistoryQuerySchema.parse(raw);
    const rows = (await this.pool.query<{ id: string; value: unknown }>(`
      SELECT batch.id,jsonb_build_object('batchId',batch.id,'featureCount',batch.feature_count,'acquiredAt',batch.acquired_at,
        'sourceReviewSha256',source.source_review_sha256,'registeredBy',source.registered_by,
        'lithologyCollectionId',source.lithology_collection_id,'faultCollectionId',source.fault_collection_id,
        'release',jsonb_build_object('schemaVersion',1,'contract','topomare.rockdev.lneg-detector-context.v1','contextReleaseId',source.id,
          'sourceMetadataUrl',source.source_metadata_url,'lithologyCollectionSha256',source.lithology_collection_sha256,
          'faultCollectionSha256',source.fault_collection_sha256,'featureBatchSha256',batch.feature_batch_sha256,
          'coordinateReferenceSystem',source.coordinate_reference_system,'scaleDenominator',source.scale_denominator,
          'usageClass',source.usage_class,'registeredAt',source.registered_at)) AS value
      FROM rockdev.lneg_context_feature_batches batch JOIN rockdev.lneg_detector_context_sources source ON source.id=batch.context_source_id
      WHERE ($1::uuid IS NULL OR batch.id<$1) ORDER BY batch.id DESC LIMIT $2`,[query.beforeId ?? null,query.limit+1])).rows;
    return RockdevLnegContextHistorySchema.parse({ batches: rows.slice(0,query.limit).map(row => row.value),
      nextBeforeId: rows.length > query.limit ? rows[query.limit-1]!.id : null });
  }

  async listExperiments(raw: unknown = {}) {
    const query = RockdevLnegHistoryQuerySchema.parse(raw);
    const rows = (await this.pool.query<{ experiment: unknown; published_by: string; published_at: Date; current: boolean }>(`
      SELECT experiment.publication->'experiment' AS experiment,experiment.published_by,experiment.published_at,
        EXISTS(SELECT 1 FROM rockdev.current_lneg_candidate_scores score WHERE score.experiment_id=experiment.id) AS current
      FROM rockdev.lneg_shadow_experiments_v2 experiment WHERE ($1::uuid IS NULL OR experiment.id<$1)
      ORDER BY experiment.id DESC LIMIT $2`,[query.beforeId ?? null,query.limit+1])).rows;
    const experiments = rows.slice(0,query.limit).map(row => ({ experiment: row.experiment,
      publishedBy: row.published_by, publishedAt: row.published_at.toISOString(), current: row.current }));
    return RockdevLnegExperimentHistorySchema.parse({ experiments, nextBeforeId: rows.length > query.limit
      ? (experiments.at(-1)!.experiment as { experimentId: string }).experimentId : null });
  }
}
