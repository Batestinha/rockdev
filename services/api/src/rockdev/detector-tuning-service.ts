import { randomUUID } from "node:crypto";
import {
  canonicalJson, RockdevCliffToeApronConfigurationSchema, RockdevTuningImageDigestSchema,
  RockdevTuningCoverageReceiptSchema, RockdevTuningSourceWorkSchema,
  RockdevTuningPolicyRequestSchema, RockdevTuningPolicySchema, RockdevTuningStatusSchema, UuidSchema,
  type RockdevTuningPolicy, type RockdevTuningPolicyRequest, type RockdevTuningStatus, type RockdevTuningSourceWork,
} from "@topomare/rockdev-contracts";
import { prepareTuningEvidence, tuningDigest, TuningEvidenceSchema, TuningHierarchyNodeSchema } from "@topomare/rockdev-detector-tuning";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";

interface PolicyRow {
  id: string; area_place_id: string; revision: string; enabled: boolean; reason: string;
  actor_user_id: string | null; actor_service: string | null; created_at: Date; manual_activation_id: string | null;
  request_sha256: string;
}
interface SourceRow {
  area_binding_id: string; source_registration_id: string; area_geometry_revision: string;
  source_release_id: string; source_manifest_sha256: string; profile_id: string; profile_digest: string;
  configuration: unknown; activation_id: string; activation_revision: string;
  coverage_receipt_sha256: string | null; coverage_artifacts: unknown; reader_image_digest: string | null;
}
export class RockdevDetectorTuningError extends Error {
  constructor(readonly code: string) { super(code); }
}
export class RockdevDetectorTuningService {
  readonly imageDigest: string;
  constructor(private readonly pool: DatabasePool, options: { imageDigest: string }) {
    this.imageDigest = RockdevTuningImageDigestSchema.parse(options.imageDigest);
  }

  async nextSourceWork(): Promise<RockdevTuningSourceWork | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      let work: RockdevTuningSourceWork | null = null;
      if (await this.cutoffComplete(client)) {
        const candidate = (await client.query<{ id: string }>(`
          SELECT r.id FROM rockdev.current_detector_tuning_policy policy
          JOIN LATERAL (SELECT a.profile_id FROM rockdev.detector_generation_activations a
            JOIN rockdev.detector_area_bindings b ON b.id=a.area_binding_id WHERE b.area_place_id=policy.area_place_id
            ORDER BY a.activation_revision DESC LIMIT 1) active ON true
          JOIN rockdev.detector_generation_profiles profile ON profile.id=active.profile_id
          JOIN rockdev.detector_source_registrations_v2 r ON r.id=profile.source_registration_id AND r.approved_at IS NOT NULL
          JOIN rockdev.detector_area_bindings binding ON binding.id=r.area_binding_id AND binding.id=profile.area_binding_id
          JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
            AND area.geometry_revision=binding.area_geometry_revision AND NOT rockdev.v2_place_has_blocked_ancestor(area.id)
          WHERE policy.enabled AND NOT EXISTS(SELECT 1 FROM rockdev.detector_tuning_source_coverage coverage WHERE coverage.source_registration_id=r.id)
          AND NOT EXISTS(SELECT 1 FROM rockdev.detector_source_registrations_v2 newer
            JOIN rockdev.detector_area_bindings nb ON nb.id=newer.area_binding_id
            WHERE nb.area_place_id=binding.area_place_id AND newer.approved_at IS NOT NULL
              AND (nb.bound_at,nb.id)>(binding.bound_at,binding.id))
          ORDER BY binding.bound_at,binding.id LIMIT 1`)).rows[0];
        if (candidate) work = await this.sourceWork(client, candidate.id);
      }
      await client.query("COMMIT"); return work;
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async importSourceCoverage(canonicalReceipt: string): Promise<{ sourceRegistrationId: string; receiptSha256: string; replayed: boolean }> {
    if (typeof canonicalReceipt !== "string" || Buffer.byteLength(canonicalReceipt) > 12 * 1_048_576) throw new RockdevDetectorTuningError("tuning_coverage_size_invalid");
    let input: unknown;
    try { input = JSON.parse(canonicalReceipt); } catch { throw new RockdevDetectorTuningError("tuning_coverage_json_invalid"); }
    if (canonicalJson(input) !== canonicalReceipt) throw new RockdevDetectorTuningError("tuning_coverage_not_canonical");
    const receipt = RockdevTuningCoverageReceiptSchema.parse(input), receiptSha256 = tuningDigest(receipt);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [`rockdev:detector-tuning-source:${receipt.sourceRegistrationId}`]);
      const existing = (await client.query<{ receipt_sha256: string }>("SELECT receipt_sha256 FROM rockdev.detector_tuning_source_coverage WHERE source_registration_id=$1", [receipt.sourceRegistrationId])).rows[0];
      if (existing) {
        if (existing.receipt_sha256 !== receiptSha256) throw new RockdevDetectorTuningError("tuning_coverage_conflict");
        await client.query("COMMIT"); return { sourceRegistrationId: receipt.sourceRegistrationId, receiptSha256, replayed: true };
      }
      const work = await this.sourceWork(client, receipt.sourceRegistrationId);
      if (work.sourceWorkSha256 !== receipt.sourceWorkSha256 || receipt.readerImageDigest !== this.imageDigest ||
          canonicalJson(receipt.sourceArtifactDigests) !== canonicalJson(Object.fromEntries(work.artifacts.map(artifact => [artifact.kind, artifact.sha256])))) {
        throw new RockdevDetectorTuningError("tuning_coverage_binding_mismatch");
      }
      await client.query(`INSERT INTO rockdev.detector_tuning_source_coverage(source_registration_id,source_artifact_digests,coverage_json,
        coverage,reader_image_digest,receipt,receipt_sha256,actor_service)
        VALUES($1,$2::jsonb,$3::jsonb,ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),3763)),$4,$5::jsonb,$6,'rockdev.detector-tuning')`,
      [receipt.sourceRegistrationId, canonicalJson(receipt.sourceArtifactDigests), canonicalJson(receipt.coverage), this.imageDigest, canonicalReceipt, receiptSha256]);
      const eventId = randomUUID(), detail = { sourceRegistrationId: receipt.sourceRegistrationId, receiptSha256, imageDigest: this.imageDigest };
      await client.query(`INSERT INTO rockdev.detector_tuning_audit(id,actor_service,action,target_id,detail)
        VALUES($1,'rockdev.detector-tuning','detector.tuning.source_indexed',$2,$3::jsonb)`, [eventId, receipt.sourceRegistrationId, canonicalJson(detail)]);
      await client.query(`INSERT INTO rockdev.detector_tuning_outbox(event_id,aggregate_id,event_kind,payload)
        VALUES($1,$2,'detector.tuning.source_indexed',$3::jsonb)`, [eventId, receipt.sourceRegistrationId, canonicalJson(detail)]);
      await client.query("COMMIT"); return { sourceRegistrationId: receipt.sourceRegistrationId, receiptSha256, replayed: false };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  private async sourceWork(client: PoolClient, sourceRegistrationId: string): Promise<RockdevTuningSourceWork> {
    const source = (await client.query<{ source_release_id: string }>(`SELECT b.source_release_id
      FROM rockdev.detector_source_registrations_v2 r JOIN rockdev.detector_area_bindings b ON b.id=r.area_binding_id
      WHERE r.id=$1 AND r.approved_at IS NOT NULL`, [sourceRegistrationId])).rows[0];
    if (!source) throw new RockdevDetectorTuningError("tuning_source_not_found");
    const artifacts = (await client.query<{ kind: string; file_name: string; object_key: string; sha256: string; byte_size: string }>(`
      SELECT kind::text,file_name,object_key,sha256,byte_size::text FROM rockdev.detector_source_artifacts_v2
      WHERE source_registration_id=$1 ORDER BY kind`, [sourceRegistrationId])).rows.map(row => ({
        kind: row.kind, fileName: row.file_name, objectKey: row.object_key, sha256: row.sha256, byteSize: Number(row.byte_size),
      }));
    const work = { sourceRegistrationId, sourceReleaseId: source.source_release_id, imageDigest: this.imageDigest, artifacts };
    return RockdevTuningSourceWorkSchema.parse({ ...work, sourceWorkSha256: tuningDigest(work) });
  }

  async setPolicy(actorUserId: string, areaId: string, input: RockdevTuningPolicyRequest): Promise<{ policy: RockdevTuningPolicy; replayed: boolean }> {
    UuidSchema.parse(actorUserId); UuidSchema.parse(areaId);
    const request = RockdevTuningPolicyRequestSchema.parse(input), requestSha256 = tuningDigest({ areaId, request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN"); await this.lockArea(client, areaId);
      const replay = await client.query<PolicyRow>("SELECT * FROM rockdev.detector_tuning_policies WHERE actor_user_id=$1 AND mutation_id=$2", [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        if (replay.rows[0].request_sha256 !== requestSha256) throw new RockdevDetectorTuningError("tuning_policy_conflict");
        await client.query("COMMIT"); return { policy: this.presentPolicy(replay.rows[0]), replayed: true };
      }
      const current = await this.currentPolicy(client, areaId);
      if (Number(current?.revision ?? 0) !== request.expectedRevision) throw new RockdevDetectorTuningError("tuning_policy_conflict");
      const area = await client.query<{ available: boolean }>(`SELECT NOT rockdev.v2_place_has_blocked_ancestor(id) AS available
        FROM rockdev.development_place_containers WHERE id=$1 AND kind='AREA'`, [areaId]);
      if (!area.rows[0]) throw new RockdevDetectorTuningError("tuning_area_not_found");
      if (request.enabled && !area.rows[0].available) throw new RockdevDetectorTuningError("tuning_area_unavailable");
      if (request.enabled && !(await this.cutoffComplete(client))) throw new RockdevDetectorTuningError("tuning_cutoff_required");
      const row = await client.query<PolicyRow>(`INSERT INTO rockdev.detector_tuning_policies
        (id,area_place_id,revision,enabled,mutation_id,request_sha256,reason,actor_user_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [randomUUID(), areaId, request.expectedRevision + 1, request.enabled, request.mutationId, requestSha256, request.reason, actorUserId]);
      const policy = this.presentPolicy(row.rows[0]!);
      const detail = { policyId: policy.id, revision: policy.revision, enabled: policy.enabled, reason: policy.reason };
      const eventId = randomUUID();
      await client.query(`INSERT INTO rockdev.detector_tuning_audit(id,actor_user_id,action,target_id,detail)
        VALUES($1,$2,'detector.tuning.policy_changed',$3,$4::jsonb)`, [eventId, actorUserId, areaId, canonicalJson(detail)]);
      await client.query(`INSERT INTO rockdev.detector_tuning_outbox(event_id,aggregate_id,event_kind,payload)
        VALUES($1,$2,'detector.tuning.policy_changed',$3::jsonb)`, [eventId, areaId, canonicalJson(detail)]);
      await client.query("COMMIT"); return { policy, replayed: false };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async status(areaId: string): Promise<RockdevTuningStatus> {
    UuidSchema.parse(areaId); const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const policy = await this.currentPolicy(client, areaId);
      const cycle = await client.query<{ job_id: string; snapshot_sha256: string; state: string; created_at: Date; updated_at: Date; image_digest: string }>(`
        SELECT j.id AS job_id,s.snapshot_sha256,state.state,j.created_at,state.recorded_at AS updated_at,s.image_digest
        FROM rockdev.detector_tuning_jobs j JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
        JOIN rockdev.current_detector_tuning_job_state state ON state.job_id=j.id
        WHERE s.area_place_id=$1 ORDER BY j.created_at DESC,j.id DESC LIMIT 1`, [areaId]);
      let readiness: ReturnType<typeof prepareTuningEvidence>["readiness"] | null = null;
      const blockedReasons: string[] = [];
      if (!policy?.enabled) blockedReasons.push("POLICY_PAUSED");
      try { readiness = (await this.assess(client, areaId)).evidence.readiness; }
      catch (error) {
        if (!(error instanceof RockdevDetectorTuningError) || !/^[A-Z][A-Z0-9_]+$/u.test(error.code)) throw error;
        blockedReasons.push(error.code);
      }
      const latest = cycle.rows[0];
      if (latest && ["RUNNING", "VALIDATING"].includes(latest.state)) blockedReasons.push("CYCLE_IN_PROGRESS");
      await client.query("COMMIT");
      return RockdevTuningStatusSchema.parse({ policy: policy ? this.presentPolicy(policy) : null, readiness, blockedReasons,
        currentCycle: latest ? { jobId: latest.job_id, snapshotSha256: latest.snapshot_sha256, state: latest.state,
          createdAt: latest.created_at.toISOString(), updatedAt: latest.updated_at.toISOString(), imageDigest: latest.image_digest } : null });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  /** This read is also used by claim/activation under the shared Area lock.
   * It does not create snapshots, jobs, drafts or cached readiness narratives. */
  private async assess(client: PoolClient, areaId: string, cutoffAt?: string) {
    if (!(await this.cutoffComplete(client))) throw new RockdevDetectorTuningError("CUTOFF_REQUIRED");
    const clock = (await client.query<{ now: Date }>("SELECT transaction_timestamp() AS now")).rows[0]!.now.toISOString();
    const cutoff = cutoffAt ?? clock;
    const source = (await client.query<SourceRow>(`
      SELECT b.id AS area_binding_id,r.id AS source_registration_id,b.area_geometry_revision,b.source_release_id,
        r.source_manifest_sha256,p.id AS profile_id,p.configuration_sha256 AS profile_digest,p.configuration,
        a.id AS activation_id,a.activation_revision,c.receipt_sha256 AS coverage_receipt_sha256,
        c.source_artifact_digests AS coverage_artifacts,c.reader_image_digest
      FROM rockdev.detector_generation_activations a
      JOIN rockdev.detector_area_bindings b ON b.id=a.area_binding_id
      JOIN rockdev.development_place_containers area ON area.id=b.area_place_id AND area.kind='AREA'
        AND area.geometry_revision=b.area_geometry_revision AND NOT rockdev.v2_place_has_blocked_ancestor(area.id)
      JOIN rockdev.detector_generation_profiles p ON p.id=a.profile_id AND p.configuration_sha256=a.profile_digest
        AND p.area_binding_id=b.id
      JOIN rockdev.detector_source_registrations_v2 r ON r.id=p.source_registration_id AND r.area_binding_id=b.id AND r.approved_at IS NOT NULL
      LEFT JOIN rockdev.detector_tuning_source_coverage c ON c.source_registration_id=r.id
      WHERE b.area_place_id=$1 AND a.id=(SELECT current.id FROM rockdev.detector_generation_activations current
        JOIN rockdev.detector_area_bindings cb ON cb.id=current.area_binding_id WHERE cb.area_place_id=$1
        ORDER BY current.activation_revision DESC LIMIT 1)
      AND NOT EXISTS(SELECT 1 FROM rockdev.detector_source_registrations_v2 newer
        JOIN rockdev.detector_area_bindings nb ON nb.id=newer.area_binding_id
        WHERE nb.area_place_id=$1 AND newer.approved_at IS NOT NULL AND (nb.bound_at,nb.id)>(b.bound_at,b.id))
      LIMIT 1`, [areaId])).rows[0];
    if (!source) throw new RockdevDetectorTuningError("CURRENT_PROFILE_SOURCE_REQUIRED");
    if (!source.coverage_receipt_sha256) throw new RockdevDetectorTuningError("SOURCE_COVERAGE_REQUIRED");
    const artifacts = (await client.query<{ kind: string; sha256: string; file_name: string; object_key: string; byte_size: string }>(`
      SELECT kind::text,sha256,file_name,object_key,byte_size::text FROM rockdev.detector_source_artifacts_v2
      WHERE source_registration_id=$1 ORDER BY kind`, [source.source_registration_id])).rows;
    const sourceArtifactDigests = Object.fromEntries(artifacts.map(artifact => [artifact.kind, artifact.sha256]));
    if (artifacts.length !== 4 || canonicalJson(sourceArtifactDigests) !== canonicalJson(source.coverage_artifacts)) throw new RockdevDetectorTuningError("SOURCE_COVERAGE_STALE");
    const configuration = RockdevCliffToeApronConfigurationSchema.parse(source.configuration);
    if (tuningDigest(configuration) !== source.profile_digest) throw new RockdevDetectorTuningError("PROFILE_INTEGRITY_FAILED");
    const hierarchyRows = (await client.query<{ node: unknown }>(`
      WITH RECURSIVE descendants AS (
        SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=$1
        UNION ALL SELECT child.id,child.parent_id FROM rockdev.development_place_containers child JOIN descendants parent ON child.parent_id=parent.id
      ), ancestors AS (
        SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=$1
        UNION ALL SELECT parent.id,parent.parent_id FROM rockdev.development_place_containers parent JOIN ancestors child ON parent.id=child.parent_id
      ) SELECT jsonb_build_object('id',p.id,'parentId',p.parent_id,'kind',p.kind,'depth',p.depth,
        'aggregateRevision',p.aggregate_revision,'geometryRevision',p.geometry_revision,'lifecycle',p.lifecycle,'tombstoned',p.tombstoned_at IS NOT NULL) AS node
      FROM rockdev.development_place_containers p WHERE p.id IN(SELECT id FROM descendants UNION SELECT id FROM ancestors)
      ORDER BY p.id LIMIT 10001`, [areaId])).rows;
    if (hierarchyRows.length > 10_000) throw new RockdevDetectorTuningError("HIERARCHY_CAPACITY");
    const hierarchy = hierarchyRows.map(row => TuningHierarchyNodeSchema.parse(row.node));
    const raw = (await client.query<{ document: Record<string, unknown> }>(`
      WITH RECURSIVE descendants AS (
        SELECT id FROM rockdev.development_place_containers WHERE id=$1
        UNION ALL SELECT child.id FROM rockdev.development_place_containers child JOIN descendants parent ON child.parent_id=parent.id
      ), evidence AS (
        SELECT 'boulder:'||b.id::text AS id,b.location AS point,jsonb_build_object(
          'kind','BOULDER','epoch',b.place_epoch,'creationOrigin',b.creation_origin,'parentId',b.parent_place_id,
          'archived',b.archived_at IS NOT NULL,'tombstoned',b.tombstoned_at IS NOT NULL,
          'recordedAt',b.created_at,'observedAt',b.updated_at,'geometryCurrent',b.updated_at<=$2,
          'sourceCurrent',true,'identity',jsonb_build_object('id',b.id,'geometryRevision',b.geometry_revision,
            'aggregateRevision',b.aggregate_revision,'parentId',b.parent_place_id,'origin',b.creation_origin)) AS detail
        FROM rockdev.boulders b WHERE b.parent_place_id IN(SELECT id FROM descendants) AND b.created_at<=$2
        UNION ALL
        SELECT 'resolved:'||r.id::text,r.observation_location,jsonb_build_object(
          'kind','NEGATIVE_REVIEW','candidateEpoch',4,'human',review.actor_user_id IS NOT NULL,
          'decisive',review.label='NEGATIVE' AND r.label='NEGATIVE' AND review.candidate_id=r.candidate_id,
          'recordedAt',r.resolved_at,'observedAt',r.observed_at,
          'geometryCurrent',binding.area_geometry_revision=$3 AND candidate.profile_id=job.profile_id AND candidate.profile_digest=job.profile_digest,
          'sourceCurrent',job.source_registration_id=$4 AND job.source_artifact_digests=$5::jsonb,
          'identity',jsonb_build_object('id',r.id,'reviewId',review.id,'candidateId',candidate.id,'runId',run.id,'runReceiptSha256',run.receipt_sha256))
        FROM rockdev.detector_resolved_labels_v4 r JOIN rockdev.detector_candidate_reviews_v4 review ON review.id=r.review_id
        JOIN rockdev.detector_candidates_v4 candidate ON candidate.id=r.candidate_id
        JOIN rockdev.detector_runs_v4 run ON run.id=candidate.run_id
        JOIN rockdev.detector_jobs_v4 job ON job.id=run.job_id JOIN rockdev.detector_area_bindings binding ON binding.id=job.area_binding_id
        WHERE binding.area_place_id=$1 AND r.label='NEGATIVE' AND r.resolved_at<=$2
      ) SELECT evidence.detail || jsonb_build_object('id',evidence.id,
        'point',CASE WHEN evidence.point IS NULL THEN NULL ELSE jsonb_build_array(ST_X(ST_Transform(evidence.point,3763)),ST_Y(ST_Transform(evidence.point,3763))) END,
        'coveredBySource',coalesce(ST_Covers(coverage.coverage,ST_Transform(evidence.point,3763)) AND ST_Covers(area.footprint,evidence.point),false),
        'coveringSectorIds',coalesce((SELECT jsonb_agg(sector.id ORDER BY sector.id)
          FROM rockdev.development_place_containers sector WHERE sector.id IN(SELECT id FROM descendants)
            AND sector.kind='SECTOR' AND ST_Covers(sector.footprint,evidence.point)),'[]'::jsonb)) AS document
      FROM evidence CROSS JOIN rockdev.detector_tuning_source_coverage coverage
      JOIN rockdev.development_place_containers area ON area.id=$1
      WHERE coverage.source_registration_id=$4 ORDER BY evidence.id LIMIT 10001`,
    [areaId, cutoff, source.area_geometry_revision, source.source_registration_id, canonicalJson(sourceArtifactDigests)])).rows;
    if (raw.length > 10_000) throw new RockdevDetectorTuningError("EVIDENCE_CAPACITY");
    const records = raw.map(({ document }) => {
      const { identity: _identity, ...item } = document;
      return TuningEvidenceSchema.parse({ ...item, evidenceSha256: tuningDigest(document) });
    });
    const previous = (await client.query<{ decided_at: Date; snapshot: { evidence: { items: { id: string }[]; exclusions: { id: string }[] } } }>(`
      SELECT d.decided_at,s.snapshot FROM rockdev.detector_tuning_decisions d JOIN rockdev.detector_tuning_jobs j ON j.id=d.job_id
      JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id WHERE s.area_place_id=$1
      ORDER BY d.decided_at DESC,d.id DESC LIMIT 1`, [areaId])).rows[0];
    let evidence;
    try {
      evidence = prepareTuningEvidence({ areaId, cutoffAt: cutoff, now: clock, hierarchy, evidence: records,
        previous: previous ? { terminalAt: previous.decided_at.toISOString(), snapshotEvidenceIds: [...previous.snapshot.evidence.items, ...previous.snapshot.evidence.exclusions].map(item => item.id) } : null });
    } catch (error) {
      if (error instanceof Error && ["tuning_area_ancestry_stale", "tuning_conflict_edge_capacity"].includes(error.message)) throw new RockdevDetectorTuningError(error.message.toUpperCase());
      throw error;
    }
    return { source, artifacts, sourceArtifactDigests, configuration, cutoffAt: cutoff, evidence };
  }

  private async cutoffComplete(client: PoolClient): Promise<boolean> {
    return (await client.query<{ complete: boolean }>("SELECT EXISTS(SELECT 1 FROM rockdev.active_client_retirements WHERE client_epoch=2) AS complete")).rows[0]!.complete;
  }
  private async lockArea(client: PoolClient, areaId: string): Promise<void> {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [`rockdev:detector-generation-activation:${areaId}`]);
  }
  private async currentPolicy(client: PoolClient, areaId: string): Promise<PolicyRow | undefined> {
    return (await client.query<PolicyRow>("SELECT * FROM rockdev.current_detector_tuning_policy WHERE area_place_id=$1", [areaId])).rows[0];
  }
  private presentPolicy(row: PolicyRow): RockdevTuningPolicy {
    return RockdevTuningPolicySchema.parse({ id: row.id, areaPlaceId: row.area_place_id, revision: Number(row.revision), enabled: row.enabled,
      reason: row.reason, actor: row.actor_user_id ? { kind: "PLATFORM_USER", subject: row.actor_user_id } : { kind: "SERVICE", name: row.actor_service },
      createdAt: row.created_at.toISOString(), manualActivationId: row.manual_activation_id });
  }
}
