import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { canonicalJson, RockdevDetectorSourceV2RegistrationRequestSchema, RockdevDetectorRolloutEvidenceV3Schema,
  RockdevDetectorReleaseRunSchema, type RockdevDetectorSourceV2RegistrationRequest,
  type RockdevDetectorReleaseRun } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");

export class RockdevDetectorReleaseService {
  constructor(private readonly pool: DatabasePool) {}

  async evidence(input: RockdevDetectorSourceV2RegistrationRequest) {
    const request = RockdevDetectorSourceV2RegistrationRequestSchema.parse(input);
    const registrationSha256 = hash(request), source = request.source;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const registration = (await client.query<{
        id: string; area_binding_id: string; source_manifest_sha256: string; approved_at: Date | null;
        approval_evidence_sha256: string; current: boolean; manifest_exact: boolean;
      }>(`WITH RECURSIVE ancestors AS (
          SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=$1
          UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at
          FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id)
        SELECT registration.id,registration.area_binding_id,registration.source_manifest_sha256,
          registration.approved_at,registration.approval_evidence_sha256,
          release.manifest_sha256=registration.source_manifest_sha256 AS manifest_exact,
          area.geometry_revision=binding.area_geometry_revision AND area.depth<31
            AND NOT EXISTS(SELECT 1 FROM ancestors WHERE lifecycle IN ('BUSTED','ARCHIVED') OR tombstoned_at IS NOT NULL)
            AND NOT EXISTS(SELECT 1 FROM rockdev.detector_area_bindings newer WHERE newer.area_place_id=binding.area_place_id
              AND newer.area_geometry_revision=binding.area_geometry_revision AND (newer.bound_at,newer.id)>(binding.bound_at,binding.id)) AS current
        FROM rockdev.detector_source_registrations_v2 registration
        JOIN rockdev.detector_area_bindings binding ON binding.id=registration.area_binding_id
        JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
        JOIN rockdev.geospatial_source_releases release ON release.id=binding.source_release_id
        WHERE binding.area_place_id=$1 AND binding.area_geometry_revision=$2 AND binding.source_release_id=$3`,
      [source.areaPlaceId,source.areaGeometryRevision,source.sourceReleaseId])).rows[0];
      const result = { schemaVersion:3, contract:"topomare.rockdev.detector-rollout-evidence.v3", source, registrationSha256,
        sourceRegistrationId:registration?.id ?? null,sourceRegistered:Boolean(registration),sourceArtifactsExact:false,
        sourceApproved:false,sourceCurrent:registration?.current ?? false,scan:null as RockdevDetectorReleaseRun | null,
        active:null as Record<string,unknown> | null };
      if (registration) {
        const artifacts = (await client.query<{kind:string;fileName:string;sha256:string;byteSize:number;objectKey:string}>(`
          SELECT kind::text,"file_name" AS "fileName",sha256,byte_size::double precision AS "byteSize",object_key AS "objectKey"
          FROM rockdev.detector_source_artifacts_v2 WHERE source_registration_id=$1 ORDER BY kind`,[registration.id])).rows;
        const expected = [...source.artifacts].sort((a,b)=>a.kind.localeCompare(b.kind));
        result.sourceArtifactsExact = registration.manifest_exact && registration.source_manifest_sha256===source.sourceManifestSha256 &&
          artifacts.length===4 && artifacts.every((row,index)=>row.objectKey===`inputs/${row.fileName}` &&
            canonicalJson({kind:row.kind,fileName:row.fileName,sha256:row.sha256,byteSize:row.byteSize})===canonicalJson(expected[index]));
        const access = source.artifacts.find(item=>item.kind==="ACCESS_WAYS")!;
        const accessEvidence = (await client.query<{evidence_sha256:string}>(
          "SELECT evidence_sha256 FROM rockdev.detector_access_way_evidence WHERE source_registration_id=$1",[registration.id])).rows[0];
        result.sourceApproved = registration.approval_evidence_sha256===registrationSha256 &&
          registration.approved_at?.getTime()===Date.parse(source.approvedAt) &&
          accessEvidence?.evidence_sha256===hash({artifactSha256:access.sha256,...request.accessEvidence});
        const scanId = (await client.query<{id:string}>(`SELECT run.id FROM rockdev.detector_runs_v4 run
          JOIN rockdev.detector_jobs_v4 job ON job.id=run.job_id WHERE job.source_registration_id=$1 AND job.mode='SHADOW'
          ORDER BY run.generated_at DESC,run.id DESC LIMIT 1`,[registration.id])).rows[0]?.id;
        result.scan = scanId ? await this.run(client,scanId) : null;
        const model = (await client.query<{version:string;model_sha256:string;receipt_sha256:string;snapshot_sha256:string;shadow_run_id:string;shadow_eligible:boolean}>(`
          SELECT model.version,model.model_sha256,model.receipt_sha256,snapshot.snapshot_sha256,activation.shadow_run_id,
            (model.receipt->'holdout'->>'predictedPositives')::int>=100 AND (model.receipt->'holdout'->>'precision')::float>=.75 AS shadow_eligible
          FROM rockdev.current_detector_cnn_releases model
          JOIN rockdev.detector_training_snapshots_v2 snapshot ON snapshot.id=model.snapshot_id
          JOIN rockdev.detector_model_activations_v4 activation ON activation.training_receipt_id=model.training_receipt_id AND activation.area_binding_id=model.area_binding_id
          WHERE model.area_binding_id=$1 ORDER BY model.published_at DESC,model.training_receipt_id DESC LIMIT 1`,[registration.area_binding_id])).rows[0];
        if (model) {
          const automaticId = (await client.query<{id:string}>(`SELECT run.id FROM rockdev.detector_runs_v4 run
            JOIN rockdev.detector_jobs_v4 job ON job.id=run.job_id
            WHERE job.source_registration_id=$1 AND job.mode='AUTO_CREATE' AND job.model_version=$2 AND job.model_sha256=$3
            ORDER BY run.generated_at DESC,run.id DESC LIMIT 1`,[registration.id,model.version,model.model_sha256])).rows[0]?.id;
          const counts = (await client.query<{created:number;remaining:number}>(`SELECT count(*) FILTER(WHERE decision.decision='CREATED')::int AS created,
            count(*) FILTER(WHERE score.passes_gate AND decision.candidate_id IS NULL)::int AS remaining
            FROM rockdev.detector_candidates_v4 candidate LEFT JOIN rockdev.detector_candidate_model_scores_v4 score ON score.candidate_id=candidate.id
            LEFT JOIN rockdev.detector_candidate_decisions_v4 decision ON decision.candidate_id=candidate.id WHERE candidate.run_id=$1`,[automaticId ?? null])).rows[0]!;
          result.active = {modelVersion:model.version,modelSha256:model.model_sha256,trainingReceiptSha256:model.receipt_sha256,
            snapshotSha256:model.snapshot_sha256,shadowEligible:model.shadow_eligible,shadow:await this.run(client,model.shadow_run_id),
            automatic:automaticId ? await this.run(client,automaticId) : null,createdSectorCount:counts.created,remainingCount:counts.remaining};
        }
      }
      const response = RockdevDetectorRolloutEvidenceV3Schema.parse(result);
      await client.query("COMMIT"); return response;
    } catch (error) { await client.query("ROLLBACK");throw error; }
    finally { client.release(); }
  }

  private async run(client: PoolClient, runId: string): Promise<RockdevDetectorReleaseRun> {
    const row = (await client.query<{value:Record<string,unknown>}>(`SELECT jsonb_build_object(
      'runId',run.id,'jobId',job.id,'jobSha256',job.job_sha256,'receiptSha256',run.receipt_sha256,
      'runSha256',rockdev.canonical_json_sha256(run.receipt),
      'candidatesSha256',run.candidates_sha256,'mode',job.mode,
      'succeeded',(SELECT state='COMPLETED' FROM rockdev.detector_job_status_events_v4 WHERE job_id=job.id ORDER BY id DESC LIMIT 1),
      'candidateCount',count(candidate.id),'featureCount',count(feature.candidate_id),
      'featureComplete',count(candidate.id)=count(feature.candidate_id)) AS value
      FROM rockdev.detector_runs_v4 run JOIN rockdev.detector_jobs_v4 job ON job.id=run.job_id
      LEFT JOIN rockdev.detector_candidates_v4 candidate ON candidate.run_id=run.id
      LEFT JOIN rockdev.detector_candidate_features_v4 feature ON feature.candidate_id=candidate.id
      WHERE run.id=$1 GROUP BY run.id,job.id`,[runId])).rows[0]!;
    return RockdevDetectorReleaseRunSchema.parse(row.value);
  }
}
