import {
  RockdevDetectorSourcesV3QuerySchema, RockdevDetectorSourcesV3ResponseSchema,
  RockdevDetectorRunsV3QuerySchema, RockdevDetectorRunsV3ResponseSchema,
  RockdevDetectorModelsV3QuerySchema, RockdevDetectorModelsV3ResponseSchema,
  RockdevDetectorStatusV3ResponseSchema, RockdevDetectorSnapshotsV3QuerySchema, RockdevDetectorSnapshotsV3ResponseSchema,
  type RockdevDetectorSnapshotsV3Query,
  type RockdevDetectorSourcesV3Query, type RockdevDetectorRunsV3Query, type RockdevDetectorModelsV3Query,
  type RockdevDetectorStatusV3Response,
} from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import { RockdevDetectorGenerationError } from "./detector-generation-service.js";

// This reader presents only current Area-bound sources, v4 runs and policy-2
// training. Sealed historical evidence is not an operational fallback.
export class RockdevDetectorAdministrationService {
  constructor(private readonly pool: DatabasePool) {}

  async sources(input: RockdevDetectorSourcesV3Query = {}) {
    const query = RockdevDetectorSourcesV3QuerySchema.parse(input);
    await this.requireCursor("source",query.beforeSourceId,query.areaPlaceId);
    const result = await this.pool.query<{ value: Record<string, unknown>; registered_at: Date; approved_at: Date | null }>(`
      SELECT jsonb_build_object('sourceRegistrationId',registration.id,'sourceReleaseId',binding.source_release_id,
        'areaPlaceId',area.id,'areaName',area.name,'areaGeometryRevision',binding.area_geometry_revision,
        'provider',release.provider,'dataset',release.dataset,'manifestSha256',registration.source_manifest_sha256,
        'registeredBy',jsonb_build_object('kind','PLATFORM_USER','subject',registration.registered_by),
        'current',area.tombstoned_at IS NULL AND area.lifecycle NOT IN ('BUSTED','ARCHIVED') AND area.geometry_revision=binding.area_geometry_revision
          AND NOT EXISTS(SELECT 1 FROM rockdev.detector_area_bindings newer WHERE newer.area_place_id=binding.area_place_id
            AND newer.area_geometry_revision=binding.area_geometry_revision AND (newer.bound_at,newer.id)>(binding.bound_at,binding.id)),
        'artifacts',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',artifact.kind,'fileName',artifact.file_name,
          'sha256',artifact.sha256,'byteSize',artifact.byte_size) ORDER BY artifact.kind)
          FROM rockdev.detector_source_artifacts_v2 artifact WHERE artifact.source_registration_id=registration.id),'[]'::jsonb)) AS value,
        binding.bound_at AS registered_at,registration.approved_at
      FROM rockdev.detector_source_registrations_v2 registration
      JOIN rockdev.detector_area_bindings binding ON binding.id=registration.area_binding_id
      JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
      JOIN rockdev.geospatial_source_releases release ON release.id=binding.source_release_id
      WHERE ($1::uuid IS NULL OR area.id=$1) AND ($2::uuid IS NULL OR (binding.bound_at,binding.id)<
        (SELECT b.bound_at,b.id FROM rockdev.detector_source_registrations_v2 r JOIN rockdev.detector_area_bindings b ON b.id=r.area_binding_id WHERE r.id=$2))
      ORDER BY binding.bound_at DESC,binding.id DESC LIMIT 101`,[query.areaPlaceId ?? null,query.beforeSourceId ?? null]);
    const sources = result.rows.slice(0,100).map(row=>({...row.value,registeredAt:row.registered_at.toISOString(),approvedAt:row.approved_at?.toISOString() ?? null}));
    return RockdevDetectorSourcesV3ResponseSchema.parse({sources,nextSourceId:result.rows.length>100?result.rows[99]?.value.sourceRegistrationId:null});
  }

  async runs(input: RockdevDetectorRunsV3Query = {}) {
    const query = RockdevDetectorRunsV3QuerySchema.parse(input);
    await this.requireCursor("job",query.beforeJobId,query.areaPlaceId);
    const result = await this.pool.query<{ value: Record<string, unknown>; queued_at: Date; status_at: Date }>(`
      SELECT jsonb_build_object('jobId',job.id,'runId',run.id,'areaPlaceId',area.id,'areaName',area.name,
        'profileId',profile.id,'profileName',profile.name,'profileDigest',job.profile_digest,'sourceReleaseId',binding.source_release_id,
        'mode',job.mode,'state',latest.state,'queuedBy',CASE WHEN job.queued_by IS NOT NULL
          THEN jsonb_build_object('kind','PLATFORM_USER','subject',job.queued_by) ELSE jsonb_build_object('kind','SERVICE','name',job.queued_by_service) END,
        'modelVersion',job.model_version,'receiptSha256',run.receipt_sha256,'counts',counts.value,
        'canContinue',job.mode='AUTO_CREATE' AND latest.state='COMPLETED' AND run.id IS NOT NULL AND counts.remaining>0
          AND area.tombstoned_at IS NULL AND area.lifecycle NOT IN ('BUSTED','ARCHIVED') AND area.geometry_revision=binding.area_geometry_revision
          AND area.depth<31 AND source.approved_at IS NOT NULL
          AND NOT EXISTS(WITH RECURSIVE ancestors AS (
            SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=area.id
            UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at
            FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id)
            SELECT 1 FROM ancestors WHERE lifecycle IN ('BUSTED','ARCHIVED') OR tombstoned_at IS NOT NULL)
          AND EXISTS(SELECT 1 FROM rockdev.current_detector_cnn_releases model JOIN rockdev.detector_model_activations_v4 activation
            ON activation.training_receipt_id=model.training_receipt_id AND activation.area_binding_id=model.area_binding_id
            WHERE model.version=job.model_version AND model.model_sha256=job.model_sha256 AND model.area_binding_id=job.area_binding_id),
        'failureCode',CASE WHEN latest.state='FAILED' THEN left(coalesce(latest.detail->>'code','detector_job_failed'),128) ELSE NULL END) AS value,
        job.queued_at,latest.occurred_at AS status_at
      FROM rockdev.detector_jobs_v4 job JOIN rockdev.detector_generation_profiles profile ON profile.id=job.profile_id
      JOIN rockdev.detector_source_registrations_v2 source ON source.id=job.source_registration_id
      JOIN rockdev.detector_area_bindings binding ON binding.id=job.area_binding_id
      JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
      JOIN LATERAL(SELECT state,detail,occurred_at FROM rockdev.detector_job_status_events_v4 WHERE job_id=job.id ORDER BY id DESC LIMIT 1) latest ON true
      LEFT JOIN rockdev.detector_runs_v4 run ON run.job_id=job.id
      CROSS JOIN LATERAL(SELECT jsonb_build_object('candidates',count(*),'passing',count(*) FILTER(WHERE score.passes_gate),
        'created',count(*) FILTER(WHERE decision.decision='CREATED'),'suppressed',count(*) FILTER(WHERE decision.decision<>'CREATED'),
        'remaining',count(*) FILTER(WHERE score.passes_gate AND decision.candidate_id IS NULL)) AS value,
        count(*) FILTER(WHERE score.passes_gate AND decision.candidate_id IS NULL) AS remaining
        FROM rockdev.detector_candidates_v4 candidate LEFT JOIN rockdev.detector_candidate_model_scores_v4 score ON score.candidate_id=candidate.id
        LEFT JOIN rockdev.detector_candidate_decisions_v4 decision ON decision.candidate_id=candidate.id WHERE candidate.run_id=run.id) counts
      WHERE ($1::uuid IS NULL OR area.id=$1) AND ($2::uuid IS NULL OR (job.queued_at,job.id)<
        (SELECT queued_at,id FROM rockdev.detector_jobs_v4 WHERE id=$2))
      ORDER BY job.queued_at DESC,job.id DESC LIMIT 26`,[query.areaPlaceId ?? null,query.beforeJobId ?? null]);
    const runs = result.rows.slice(0,25).map(row=>({...row.value,queuedAt:row.queued_at.toISOString(),statusAt:row.status_at.toISOString()}));
    return RockdevDetectorRunsV3ResponseSchema.parse({runs,nextJobId:result.rows.length>25?result.rows[24]?.value.jobId:null});
  }

  async models(input: RockdevDetectorModelsV3Query = {}) {
    const query = RockdevDetectorModelsV3QuerySchema.parse(input);
    await this.requireCursor("receipt",query.beforeReceiptId,query.areaPlaceId);
    const result = await this.pool.query<{ value: Record<string, unknown>; published_at: Date; activated_at: Date | null }>(`
      SELECT jsonb_build_object('receiptId',receipt.id,'modelVersion',receipt.model_version,'modelSha256',receipt.model_sha256,
        'areaPlaceId',area.id,'areaName',area.name,'sourceReleaseId',binding.source_release_id,'snapshotId',snapshot.id,
        'snapshotSha256',snapshot.snapshot_sha256,'state',CASE WHEN fresh.version IS NULL THEN 'STALE' WHEN activation.id IS NULL THEN 'PUBLISHED' ELSE 'ACTIVE' END,
        'examples',snapshot.candidate_label_count+snapshot.included_manual_boulder_count,'positive',snapshot.positive_count,'negative',snapshot.negative_count,
        'predictedPositives',(receipt.receipt->'holdout'->>'predictedPositives')::integer,'precision',(receipt.receipt->'holdout'->>'precision')::double precision,
        'shadowGatePassed',fresh.version IS NOT NULL AND (receipt.receipt->'holdout'->>'predictedPositives')::integer>=100 AND (receipt.receipt->'holdout'->>'precision')::double precision>=0.75,
        'activation',CASE WHEN activation.id IS NULL THEN NULL ELSE jsonb_build_object('id',activation.id,'shadowRunId',activation.shadow_run_id,
          'actor',jsonb_build_object('kind','SERVICE','name',activation.actor_service)) END) AS value,receipt.published_at,activation.activated_at
      FROM rockdev.detector_training_receipts_v2 receipt JOIN rockdev.detector_training_snapshots_v2 snapshot ON snapshot.id=receipt.snapshot_id
      JOIN rockdev.detector_area_bindings binding ON binding.id=snapshot.area_binding_id
      JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
      LEFT JOIN rockdev.current_detector_cnn_releases fresh ON fresh.training_receipt_id=receipt.id
      LEFT JOIN rockdev.detector_model_activations_v4 activation ON activation.training_receipt_id=receipt.id AND activation.area_binding_id=binding.id
      WHERE ($1::uuid IS NULL OR area.id=$1) AND ($2::uuid IS NULL OR (receipt.published_at,receipt.id)<
        (SELECT published_at,id FROM rockdev.detector_training_receipts_v2 WHERE id=$2)) AND ${this.currentSnapshotClause("snapshot")}
      ORDER BY receipt.published_at DESC,receipt.id DESC LIMIT 26`,[query.areaPlaceId ?? null,query.beforeReceiptId ?? null]);
    const models = result.rows.slice(0,25).map(row=>({...row.value,publishedAt:row.published_at.toISOString(),
      activation:row.value.activation ? {...row.value.activation as object,activatedAt:row.activated_at!.toISOString()} : null}));
    return RockdevDetectorModelsV3ResponseSchema.parse({models,nextReceiptId:result.rows.length>25?result.rows[24]?.value.receiptId:null});
  }

  async snapshots(input: RockdevDetectorSnapshotsV3Query = {}) {
    const query=RockdevDetectorSnapshotsV3QuerySchema.parse(input);
    await this.requireCursor("snapshot",query.beforeSnapshotId,query.areaPlaceId);
    const rows=(await this.pool.query<{value:Record<string,unknown>;cutoff_at:Date;created_at:Date}>(`
      SELECT jsonb_build_object('snapshotId',snapshot.id,'areaPlaceId',area.id,'areaName',area.name,'sourceReleaseId',binding.source_release_id,
        'snapshotSha256',snapshot.snapshot_sha256,'examples',snapshot.candidate_label_count+snapshot.included_manual_boulder_count,
        'positive',snapshot.positive_count,'negative',snapshot.negative_count,'manualBoulders',snapshot.included_manual_boulder_count,
        'modelVersion',receipt.model_version,'stale',EXISTS(SELECT 1 FROM rockdev.detector_training_staleness_events_v2 stale WHERE stale.snapshot_id=snapshot.id),
        'createdBy',jsonb_build_object('kind','PLATFORM_USER','subject',snapshot.created_by)) AS value,snapshot.cutoff_at,snapshot.created_at
      FROM rockdev.detector_training_snapshots_v2 snapshot JOIN rockdev.detector_area_bindings binding ON binding.id=snapshot.area_binding_id
      JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
      LEFT JOIN rockdev.detector_training_receipts_v2 receipt ON receipt.snapshot_id=snapshot.id
      WHERE ($1::uuid IS NULL OR area.id=$1) AND ($2::uuid IS NULL OR (snapshot.created_at,snapshot.id)<
        (SELECT created_at,id FROM rockdev.detector_training_snapshots_v2 WHERE id=$2)) AND ${this.currentSnapshotClause("snapshot")}
      ORDER BY snapshot.created_at DESC,snapshot.id DESC LIMIT 26`,[query.areaPlaceId ?? null,query.beforeSnapshotId ?? null])).rows;
    return RockdevDetectorSnapshotsV3ResponseSchema.parse({snapshots:rows.slice(0,25).map(row=>({...row.value,
      ready:!row.value.stale && !row.value.modelVersion && Number(row.value.examples)>=300 && Number(row.value.positive)>=60 && Number(row.value.negative)>=60,
      cutoffAt:row.cutoff_at.toISOString(),createdAt:row.created_at.toISOString()})),nextSnapshotId:rows.length>25?rows[24]!.value.snapshotId:null});
  }

  async status(areaPlaceId?: string): Promise<RockdevDetectorStatusV3Response> {
    const hasCandidates = (await this.pool.query<{ present: boolean }>("SELECT EXISTS(SELECT 1 FROM rockdev.detector_candidates_v4 candidate WHERE NOT EXISTS(SELECT 1 FROM rockdev.detector_resolved_labels_v4 label WHERE label.candidate_id=candidate.id AND label.review_policy_version<>2)) AS present")).rows[0]!.present;
    const source = (await this.sources(areaPlaceId ? {areaPlaceId} : {})).sources[0];
    const empty = {schemaVersion:3,contract:"topomare.rockdev.detector-status.v3",hasCandidates,state:"UNSEEDED",area:null,sourceReleaseId:null,
      latestRunId:null,activeModelVersion:null,counts:{candidates:0,featureComplete:0,resolved:0,positive:0,negative:0},trainingSnapshot:null,
      activationGate:{requiredPredictedPositives:100,requiredPrecision:.75,predictedPositives:0,precision:0,ready:false},failure:null};
    if (!source) return RockdevDetectorStatusV3ResponseSchema.parse(empty);
    const [countResult,snapshots,models,jobs,activeResult] = await Promise.all([
      this.pool.query<{ counts: object }>(`SELECT jsonb_build_object('candidates',count(*),'featureComplete',count(feature.candidate_id),
        'resolved',count(label.id),'positive',count(*) FILTER(WHERE label.label='POSITIVE'),'negative',count(*) FILTER(WHERE label.label='NEGATIVE')) AS counts
        FROM rockdev.detector_candidates_v4 candidate JOIN rockdev.detector_runs_v4 run ON run.id=candidate.run_id
        JOIN rockdev.detector_jobs_v4 job ON job.id=run.job_id
        LEFT JOIN rockdev.detector_candidate_features_v4 feature ON feature.candidate_id=candidate.id
        LEFT JOIN rockdev.detector_resolved_labels_v4 label ON label.candidate_id=candidate.id AND label.review_policy_version=2
        WHERE job.source_registration_id=$1 AND NOT EXISTS(SELECT 1 FROM rockdev.detector_resolved_labels_v4 old_label
          WHERE old_label.candidate_id=candidate.id AND old_label.review_policy_version<>2)`,[source.sourceRegistrationId]),
      this.pool.query<{ value: Record<string, unknown> }>(`SELECT jsonb_build_object('snapshotId',snapshot.id,
        'examples',snapshot.candidate_label_count+snapshot.included_manual_boulder_count,'positive',snapshot.positive_count,'negative',snapshot.negative_count,
        'manualBoulders',snapshot.included_manual_boulder_count,'trained',EXISTS(SELECT 1 FROM rockdev.detector_training_receipts_v2 receipt WHERE receipt.snapshot_id=snapshot.id),
        'stale',EXISTS(SELECT 1 FROM rockdev.detector_training_staleness_events_v2 stale WHERE stale.snapshot_id=snapshot.id)) AS value
        FROM rockdev.detector_training_snapshots_v2 snapshot WHERE snapshot.source_registration_id=$1 AND ${this.currentSnapshotClause("snapshot")}
        ORDER BY snapshot.created_at DESC,snapshot.id DESC LIMIT 1`,[source.sourceRegistrationId]),
      this.models({areaPlaceId:source.areaPlaceId}),this.runs({areaPlaceId:source.areaPlaceId}),
      this.pool.query<{model_version:string;predicted_positives:number;precision:number}>(`
        SELECT model.version AS model_version,(model.receipt->'holdout'->>'predictedPositives')::int AS predicted_positives,
          (model.receipt->'holdout'->>'precision')::double precision AS precision FROM rockdev.current_detector_cnn_releases model
        JOIN rockdev.detector_model_activations_v4 activation ON activation.training_receipt_id=model.training_receipt_id AND activation.area_binding_id=model.area_binding_id
        JOIN rockdev.detector_source_registrations_v2 source ON source.area_binding_id=model.area_binding_id WHERE source.id=$1
        ORDER BY model.published_at DESC,model.training_receipt_id DESC LIMIT 1`,[source.sourceRegistrationId]),
    ]);
    const snapshot = snapshots.rows[0]?.value;
    const training = snapshot ? {...snapshot,ready:source.current && !snapshot.stale && !snapshot.trained && Number(snapshot.examples)>=300 && Number(snapshot.positive)>=60 && Number(snapshot.negative)>=60} : null;
    const model = models.models.find(item=>item.sourceReleaseId===source.sourceReleaseId && item.state!=="STALE");
    const active = activeResult.rows[0];
    const latest = jobs.runs.find(item=>item.sourceReleaseId===source.sourceReleaseId);
    const latestRunId = jobs.runs.find(item=>item.sourceReleaseId===source.sourceReleaseId && item.runId)?.runId ?? null;
    const state = !source.current || !source.approvedAt ? "AWAITING_SOURCE_APPROVAL" : latest?.state==="FAILED" ? "FAILED"
      : latest && ["QUEUED","RUNNING"].includes(latest.state) ? "SCANNING" : active ? "ACTIVE" : model ? "MODEL_VALIDATING"
        : training?.ready ? "TRAINING_READY" : latestRunId ? "FIELD_REVIEW" : "READY_FOR_SCAN";
    return RockdevDetectorStatusV3ResponseSchema.parse({...empty,state,area:{placeId:source.areaPlaceId,name:source.areaName,current:source.current},
      sourceReleaseId:source.sourceReleaseId,latestRunId,activeModelVersion:active?.model_version ?? null,counts:countResult.rows[0]!.counts,
      trainingSnapshot:training,activationGate:{...empty.activationGate,predictedPositives:active?.predicted_positives ?? model?.predictedPositives ?? 0,precision:active?.precision ?? model?.precision ?? 0,ready:Boolean(active) || (model?.shadowGatePassed ?? false)},
      failure:latest?.failureCode ? {code:latest.failureCode,occurredAt:latest.statusAt} : null});
  }

  private currentSnapshotClause(alias: string) {
    return `NOT EXISTS(SELECT 1 FROM rockdev.detector_training_snapshot_items_v2 item
      LEFT JOIN rockdev.detector_resolved_labels_v4 label ON label.id=item.resolved_label_v4_id
      WHERE item.snapshot_id=${alias}.id AND (item.candidate_id IS NOT NULL OR label.review_policy_version<>2))`;
  }

  private async requireCursor(kind: "source" | "job" | "receipt" | "snapshot", id?: string, areaPlaceId?: string) {
    if (!id) return;
    const from = kind==="source" ? "rockdev.detector_source_registrations_v2 row"
      : kind==="job" ? "rockdev.detector_jobs_v4 row" : kind==="snapshot" ? "rockdev.detector_training_snapshots_v2 row"
        : "rockdev.detector_training_receipts_v2 row JOIN rockdev.detector_training_snapshots_v2 snapshot ON snapshot.id=row.snapshot_id";
    const binding = kind==="receipt" ? "snapshot.area_binding_id" : "row.area_binding_id";
    const result = await this.pool.query(`SELECT 1 FROM ${from} JOIN rockdev.detector_area_bindings binding ON binding.id=${binding}
      WHERE row.id=$1 AND ($2::uuid IS NULL OR binding.area_place_id=$2)`,[id,areaPlaceId ?? null]);
    if (!result.rowCount) throw new RockdevDetectorGenerationError("job_not_found","detector page cursor does not belong to this Area");
  }
}
