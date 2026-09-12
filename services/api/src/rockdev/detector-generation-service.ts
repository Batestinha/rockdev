import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  RockdevActorSchema,
  RockdevCompactCnnModelSchema,
  rockdevDetectorScores,
  RockdevDetectorAutoCreationRequestSchema,
  RockdevDetectorAutoCreationBatchSchema,
  type RockdevDetectorAutoCreationRequest,
  type RockdevDetectorAutoCreationBatch,
  RockdevCliffToeApronConfigurationSchema,
  RockdevDetectorGenerationActivationRequestSchema,
  RockdevDetectorGenerationActivationSchema,
  RockdevDetectorGenerationJobEventSchema,
  RockdevDetectorGenerationJobResponseSchema,
  RockdevDetectorGenerationWorkSchema,
  RockdevDetectorGenerationProfileCreateRequestSchema,
  RockdevDetectorGenerationProfileCreateResponseSchema,
  RockdevDetectorGenerationProfileListResponseSchema,
  RockdevDetectorGenerationProfileSchema,
  RockdevDetectorTrainingSnapshotV2CreateRequestSchema,
  RockdevDetectorTrainingSnapshotV2CreateResponseSchema,
  RockdevDetectorTrainingSnapshotV2Schema,
  RockdevDetectorTrainingSnapshotPageV2Schema,
  RockdevDetectorTrainingReceiptSchema,
  RockdevManualBoulderExtractionWorkSchema,
  RockdevManualBoulderFeatureEvidenceSchema,
  RockdevDetectorRunCreateRequestSchema,
  RockdevDetectorRunV4Schema,
  RockdevDetectorSourceV2RegistrationRequestSchema,
  RockdevDetectorSourceV2RegistrationResponseSchema,
  RockdevDetectorShadowComparisonSchema,
  RockdevTerrainDetectorJobV4Schema,
  type RockdevDetectorGenerationActivation,
  type RockdevDetectorGenerationActivationRequest,
  type RockdevDetectorGenerationJobEvent,
  type RockdevDetectorGenerationJobResponse,
  type RockdevDetectorGenerationWork,
  type RockdevDetectorGenerationProfile,
  type RockdevDetectorGenerationProfileCreateRequest,
  type RockdevDetectorGenerationProfileCreateResponse,
  type RockdevDetectorGenerationProfileListResponse,
  type RockdevDetectorTrainingSnapshotV2CreateRequest,
  type RockdevDetectorTrainingSnapshotV2CreateResponse,
  type RockdevDetectorTrainingSnapshotV2,
  type RockdevDetectorTrainingSnapshotPageV2,
  type RockdevManualBoulderExtractionWork,
  type RockdevManualBoulderFeatureEvidence,
  type RockdevDetectorRunCreateRequest,
  type RockdevDetectorRunV4,
  type RockdevDetectorSourceV2RegistrationRequest,
  type RockdevDetectorSourceV2RegistrationResponse,
  type RockdevDetectorShadowComparison,
  type RockdevTerrainDetectorJobV4,
  type RockdevActor,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";

type Queryable = DatabasePool | PoolClient;

interface ProfileRow {
  id: string;
  base_profile_id: string | null;
  area_place_id: string;
  area_geometry_revision: string;
  source_release_id: string;
  source_manifest_sha256: string;
  name: string;
  configuration: unknown;
  configuration_sha256: string;
  change_reason: string;
  created_by: string | null;
  created_by_service: string | null;
  created_at: Date;
}

interface JobRow {
  id: string;
  mutation_id: string;
  request_sha256: string;
  mode: "SHADOW" | "AUTO_CREATE";
  job: unknown;
  job_sha256: string;
  queued_by: string | null;
  queued_by_service: string | null;
  queued_at: Date;
  state: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
}

export type RockdevDetectorGenerationErrorCode =
  | "profile_not_found"
  | "profile_conflict"
  | "source_binding_not_found"
  | "source_binding_unapproved"
  | "base_profile_conflict"
  | "activation_conflict"
  | "shadow_comparison_required"
  | "automatic_profile_required"
  | "eligible_model_required"
  | "job_not_found"
  | "job_conflict"
  | "job_terminal"
  | "run_integrity_mismatch"
  | "run_conflict"
  | "manual_feature_conflict"
  | "manual_feature_work_not_found"
  | "manual_feature_work_incomplete"
  | "snapshot_conflict";

export class RockdevDetectorGenerationError extends Error {
  constructor(readonly code: RockdevDetectorGenerationErrorCode, message: string) {
    super(message);
  }
}

function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function detectorActor(user: string | null, service: string | null) {
  if ((user === null) === (service === null)) throw new Error("detector_actor_attribution_invalid");
  return RockdevActorSchema.parse(user === null ? { kind: "SERVICE", name: service } : { kind: "PLATFORM_USER", subject: user });
}

function deterministicUuid(seed: string, purpose: string): string {
  const bytes = createHash("sha256").update(`${purpose}\0${seed}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function detectorSpatialPartition(block: string): "TRAIN" | "HOLDOUT" {
  const digest = createHash("sha256").update(block).digest("hex");
  return Number.parseInt(digest.slice(0, 8), 16) % 3 === 2 ? "HOLDOUT" : "TRAIN";
}

function withoutReceiptDigest(run: RockdevDetectorRunV4): Omit<RockdevDetectorRunV4, "receiptSha256"> {
  const { receiptSha256: _receiptSha256, ...receipt } = run;
  return receipt;
}

export class RockdevDetectorGenerationService {
  constructor(private readonly pool: DatabasePool) {}

  async list(areaPlaceId?: string): Promise<RockdevDetectorGenerationProfileListResponse> {
    const profiles = await this.pool.query<ProfileRow>(
      `${this.profileSelect()}
       ${areaPlaceId ? "WHERE binding.area_place_id = $1" : ""}
       ORDER BY profile.created_at DESC, profile.id DESC
       LIMIT 1000`,
      areaPlaceId ? [areaPlaceId] : [],
    );
    const active = areaPlaceId ? await this.activeForArea(this.pool, areaPlaceId) : undefined;
    return RockdevDetectorGenerationProfileListResponseSchema.parse({
      profiles: profiles.rows.map((row) => this.presentProfile(row)),
      activeProfileId: active?.profile_id ?? null,
      activationRevision: Number(active?.activation_revision ?? 0),
    });
  }

  async read(profileId: string): Promise<RockdevDetectorGenerationProfile> {
    const row = await this.profileRow(this.pool, profileId);
    if (!row) {
      throw new RockdevDetectorGenerationError("profile_not_found", "detector generation profile was not found");
    }
    return this.presentProfile(row);
  }

  async registerSourceV2(
    actorUserId: string,
    input: RockdevDetectorSourceV2RegistrationRequest,
  ): Promise<RockdevDetectorSourceV2RegistrationResponse> {
    const request = RockdevDetectorSourceV2RegistrationRequestSchema.parse(input);
    const bindingDigest = sha256Canonical({
      areaPlaceId: request.source.areaPlaceId,
      areaGeometryRevision: request.source.areaGeometryRevision,
      sourceReleaseId: request.source.sourceReleaseId,
    });
    const approvalDigest = sha256Canonical(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:detector-source-v2:${request.source.sourceReleaseId}:${request.source.areaPlaceId}`,
      ]);
      const existing = await client.query<{
        binding_sha256: string; source_manifest_sha256: string; approved_at: Date;
        approval_evidence_sha256: string; source_registration_id: string;
      }>(`
        SELECT binding.binding_sha256, registration.source_manifest_sha256,
               registration.approved_at, registration.approval_evidence_sha256,
               registration.id AS source_registration_id
        FROM rockdev.detector_area_bindings AS binding
        JOIN rockdev.detector_source_registrations_v2 AS registration
          ON registration.area_binding_id = binding.id
        WHERE binding.area_place_id = $1 AND binding.area_geometry_revision = $2
          AND binding.source_release_id = $3
      `, [request.source.areaPlaceId, request.source.areaGeometryRevision,
        request.source.sourceReleaseId]);
      if (existing.rows[0]) {
        const row = existing.rows[0];
        const artifacts = await client.query<{
          kind: string; file_name: string; sha256: string; byte_size: string; object_key: string;
        }>(`SELECT kind::text, file_name, sha256, byte_size::text, object_key
            FROM rockdev.detector_source_artifacts_v2
            WHERE source_registration_id = $1 ORDER BY kind`, [row.source_registration_id]);
        const expectedArtifacts = [...request.source.artifacts].sort((left, right) =>
          left.kind.localeCompare(right.kind));
        const retainedMatches = row.binding_sha256 === bindingDigest &&
          row.source_manifest_sha256 === request.source.sourceManifestSha256 &&
          row.approval_evidence_sha256 === approvalDigest &&
          row.approved_at.getTime() === Date.parse(request.source.approvedAt) &&
          artifacts.rows.length === 4 && artifacts.rows.every((artifact, index) => {
            const expected = expectedArtifacts[index];
            return expected !== undefined && artifact.kind === expected.kind &&
              artifact.file_name === expected.fileName && artifact.sha256 === expected.sha256 &&
              Number(artifact.byte_size) === expected.byteSize &&
              artifact.object_key === `inputs/${expected.fileName}`;
          });
        if (!retainedMatches) {
          throw new RockdevDetectorGenerationError(
            "source_binding_unapproved",
            "detector source identity is already bound to different immutable evidence",
          );
        }
        await client.query("COMMIT");
        return RockdevDetectorSourceV2RegistrationResponseSchema.parse({
          source: request.source,
          replayed: true,
        });
      }
      const bindingId = randomUUID();
      const registrationId = randomUUID();
      await client.query(`
        INSERT INTO rockdev.detector_area_bindings (
          id, area_place_id, area_geometry_revision, source_release_id,
          binding_sha256, bound_by
        ) VALUES ($1,$2,$3,$4,$5,$6)
      `, [bindingId, request.source.areaPlaceId, request.source.areaGeometryRevision,
        request.source.sourceReleaseId, bindingDigest, actorUserId]);
      await client.query(`
        INSERT INTO rockdev.detector_source_registrations_v2 (
          id, area_binding_id, source_manifest_sha256, registered_by,
          registered_at, approved_at, approval_evidence_sha256
        ) VALUES ($1,$2,$3,$4,$5,$5,$6)
      `, [registrationId, bindingId, request.source.sourceManifestSha256, actorUserId,
        request.source.approvedAt, approvalDigest]);
      for (const artifact of request.source.artifacts) {
        await client.query(`
          INSERT INTO rockdev.detector_source_artifacts_v2 (
            source_registration_id, kind, file_name, sha256, byte_size, object_key, metadata
          ) VALUES ($1,$2::rockdev.detector_source_artifact_kind_v2,$3,$4,$5,$6,$7::jsonb)
        `, [registrationId, artifact.kind, artifact.fileName, artifact.sha256, artifact.byteSize,
          `inputs/${artifact.fileName}`, JSON.stringify({ schemaVersion: 2, reviewed: true })]);
      }
      const accessArtifact = request.source.artifacts.find((artifact) => artifact.kind === "ACCESS_WAYS")!;
      const accessEvidenceDigest = sha256Canonical({
        artifactSha256: accessArtifact.sha256,
        ...request.accessEvidence,
      });
      await client.query(`
        INSERT INTO rockdev.detector_access_way_evidence (
          source_registration_id, artifact_sha256, osm_snapshot_at,
          coordinate_reference_system, included_highway_classes,
          excluded_highway_classes, way_count, evidence_sha256
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      `, [registrationId, accessArtifact.sha256, request.accessEvidence.osmSnapshotAt,
        request.accessEvidence.coordinateReferenceSystem,
        request.accessEvidence.includedHighwayClasses,
        request.accessEvidence.excludedHighwayClasses,
        request.accessEvidence.wayCount, accessEvidenceDigest]);
      const superseded = await client.query<{
        snapshot_id: string;
        area_geometry_revision: string;
        source_release_id: string;
      }>(`
        SELECT snapshot.id AS snapshot_id, prior.area_geometry_revision,
               prior.source_release_id
        FROM rockdev.detector_training_snapshots_v2 AS snapshot
        JOIN rockdev.detector_area_bindings AS prior ON prior.id = snapshot.area_binding_id
        WHERE prior.area_place_id = $1 AND prior.id <> $2
      `, [request.source.areaPlaceId, bindingId]);
      for (const prior of superseded.rows) {
        const areaChanged = Number(prior.area_geometry_revision) !== request.source.areaGeometryRevision;
        const reason = areaChanged ? "AREA_REVISION_CHANGED" : "SOURCE_REVISION_CHANGED";
        if (!areaChanged && prior.source_release_id === request.source.sourceReleaseId) continue;
        const targetId = areaChanged ? request.source.areaPlaceId : request.source.sourceReleaseId;
        const evidence = {
          contract: "topomare.rockdev.detector-training-staleness.v2",
          snapshotId: prior.snapshot_id,
          reason,
          targetId,
        };
        const evidenceSha256 = sha256Canonical(evidence);
        await client.query(`
          INSERT INTO rockdev.detector_training_staleness_events_v2 (
            id, snapshot_id, reason, target_id, evidence_sha256
          ) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (evidence_sha256) DO NOTHING
        `, [deterministicUuid(evidenceSha256, "training-snapshot-staleness"),
          prior.snapshot_id, reason, targetId, evidenceSha256]);
      }
      await this.audit(client, {
        actorUserId,
        action: "detector.generation.source_v2_registered",
        targetId: request.source.sourceReleaseId,
        detail: { bindingDigest, approvalDigest, sourceRegistrationId: registrationId },
      });
      await client.query("COMMIT");
      return RockdevDetectorSourceV2RegistrationResponseSchema.parse({
        source: request.source,
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async create(
    actorUserId: string,
    input: RockdevDetectorGenerationProfileCreateRequest,
  ): Promise<RockdevDetectorGenerationProfileCreateResponse> {
    const request = RockdevDetectorGenerationProfileCreateRequestSchema.parse(input);
    const configurationSha256 = sha256Canonical(request.configuration);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:detector-generation-profile:${actorUserId}:${request.mutationId}`,
      ]);
      const replay = await client.query<ProfileRow>(
        `${this.profileSelect()} WHERE profile.created_by = $1 AND profile.mutation_id = $2`,
        [actorUserId, request.mutationId],
      );
      if (replay.rows[0]) {
        const profile = this.presentProfile(replay.rows[0]);
        if (
          profile.baseProfileId !== request.baseProfileId ||
          profile.areaPlaceId !== request.areaPlaceId ||
          profile.areaGeometryRevision !== request.areaGeometryRevision ||
          profile.sourceReleaseId !== request.sourceReleaseId ||
          profile.name !== request.name ||
          profile.changeReason !== request.changeReason ||
          profile.configurationSha256 !== configurationSha256
        ) {
          throw new RockdevDetectorGenerationError(
            "profile_conflict",
            "profile mutation UUID is already bound to different immutable input",
          );
        }
        await client.query("COMMIT");
        return RockdevDetectorGenerationProfileCreateResponseSchema.parse({ profile, replayed: true });
      }

      const source = await client.query<{
        area_binding_id: string;
        source_registration_id: string;
        approved_at: Date | null;
        source_manifest_sha256: string;
      }>(
        `SELECT binding.id AS area_binding_id, registration.id AS source_registration_id,
                registration.approved_at, registration.source_manifest_sha256
         FROM rockdev.detector_area_bindings AS binding
         JOIN rockdev.detector_source_registrations_v2 AS registration
           ON registration.area_binding_id = binding.id
         JOIN rockdev.development_place_containers AS area
           ON area.id = binding.area_place_id
          AND area.kind = 'AREA'
          AND area.geometry_revision = binding.area_geometry_revision
          AND area.lifecycle NOT IN ('BUSTED','ARCHIVED')
          AND area.tombstoned_at IS NULL
         WHERE binding.area_place_id = $1
           AND binding.area_geometry_revision = $2
           AND binding.source_release_id = $3`,
        [request.areaPlaceId, request.areaGeometryRevision, request.sourceReleaseId],
      );
      const sourceRow = source.rows[0];
      if (!sourceRow) {
        throw new RockdevDetectorGenerationError(
          "source_binding_not_found",
          "profile requires an exact detector Area/source binding",
        );
      }
      if (!sourceRow.approved_at) {
        throw new RockdevDetectorGenerationError(
          "source_binding_unapproved",
          "profile requires an approved detector source v2 release",
        );
      }
      const artifactCount = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM rockdev.detector_source_artifacts_v2
         WHERE source_registration_id = $1`,
        [sourceRow.source_registration_id],
      );
      if (Number(artifactCount.rows[0]?.count ?? 0) !== 4) {
        throw new RockdevDetectorGenerationError(
          "source_binding_unapproved",
          "approved detector source v2 must retain all four immutable artifacts",
        );
      }
      if (request.baseProfileId) {
        const base = await this.profileRow(client, request.baseProfileId);
        if (!base || base.area_place_id !== request.areaPlaceId ||
            Number(base.area_geometry_revision) !== request.areaGeometryRevision ||
            base.source_release_id !== request.sourceReleaseId) {
          throw new RockdevDetectorGenerationError(
            "base_profile_conflict",
            "base profile must belong to the exact Area revision and source release",
          );
        }
      }

      const profileId = randomUUID();
      await client.query(
        `INSERT INTO rockdev.detector_generation_profiles (
           id, mutation_id, base_profile_id, area_binding_id, source_registration_id,
           name, algorithm, configuration, configuration_sha256, change_reason, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, 'CLIFF_TOE_APRON_V1', $7::jsonb, $8, $9, $10)`,
        [profileId, request.mutationId, request.baseProfileId, sourceRow.area_binding_id,
          sourceRow.source_registration_id, request.name, JSON.stringify(request.configuration),
          configurationSha256, request.changeReason, actorUserId],
      );
      await this.audit(client, {
        actorUserId,
        action: "detector.generation.profile_created",
        targetId: profileId,
        detail: { mutationId: request.mutationId, configurationSha256 },
      });
      const inserted = await this.profileRow(client, profileId);
      await client.query("COMMIT");
      return RockdevDetectorGenerationProfileCreateResponseSchema.parse({
        profile: this.presentProfile(inserted!),
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if ((error as { code?: string }).code === "23505") {
        throw new RockdevDetectorGenerationError("profile_conflict", "profile name or immutable binding conflicts");
      }
      throw error;
    } finally { client.release(); }
  }

  async activate(
    actorUserId: string,
    profileId: string,
    input: RockdevDetectorGenerationActivationRequest,
  ): Promise<RockdevDetectorGenerationActivation> {
    const request = RockdevDetectorGenerationActivationRequestSchema.parse(input);
    const requestSha256 = sha256Canonical({ profileId, request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('rockdev:detector-tuning-basis',0))");
      const profile = await this.profileRow(client, profileId);
      if (!profile) throw new RockdevDetectorGenerationError("profile_not_found", "profile was not found");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:detector-generation-activation:${profile.area_place_id}`,
      ]);
      const currentArea = await client.query<{ current: boolean }>(`
        SELECT true AS current
        FROM rockdev.development_place_containers
        WHERE id = $1 AND kind = 'AREA' AND geometry_revision = $2
          AND lifecycle NOT IN ('BUSTED','ARCHIVED') AND tombstoned_at IS NULL
      `, [profile.area_place_id, profile.area_geometry_revision]);
      if (!currentArea.rows[0]?.current) {
        throw new RockdevDetectorGenerationError(
          "activation_conflict",
          "generation profile no longer binds the current active Area geometry revision",
        );
      }
      const replay = await client.query<{
        id: string; profile_id: string; profile_digest: string; previous_profile_id: string | null;
        activation_revision: string; shadow_comparison_id: string | null; reason: string;
        request_sha256: string; acknowledged_no_shadow_comparison: boolean;
        activated_by: string; activated_at: Date;
      }>(
        `SELECT id, profile_id, profile_digest, previous_profile_id, activation_revision,
                shadow_comparison_id, request_sha256, acknowledged_no_shadow_comparison,
                reason, activated_by, activated_at
         FROM rockdev.detector_generation_activations
         WHERE activated_by = $1 AND mutation_id = $2`,
        [actorUserId, request.mutationId],
      );
      if (replay.rows[0]) {
        if (replay.rows[0].request_sha256 !== requestSha256 ||
            replay.rows[0].profile_id !== profileId || replay.rows[0].reason !== request.reason ||
            Number(replay.rows[0].activation_revision) - 1 !== request.expectedActivationRevision ||
            (replay.rows[0].shadow_comparison_id === null &&
              !request.acknowledgeNoShadowComparison)) {
          throw new RockdevDetectorGenerationError(
            "activation_conflict",
            "activation mutation UUID is already bound to different input",
          );
        }
        await client.query("COMMIT");
        return this.presentActivation(replay.rows[0], true);
      }
      const current = await this.activeForArea(client, profile.area_place_id);
      if (Number(current?.activation_revision ?? 0) !== request.expectedActivationRevision) {
        throw new RockdevDetectorGenerationError(
          "activation_conflict",
          "generation-profile activation revision changed",
        );
      }
      const comparison = await client.query<{ id: string }>(
        `SELECT id FROM rockdev.detector_generation_shadow_comparisons
         WHERE profile_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [profileId],
      );
      const comparisonId = comparison.rows[0]?.id ?? null;
      if (!comparisonId && !request.acknowledgeNoShadowComparison) {
        throw new RockdevDetectorGenerationError(
          "shadow_comparison_required",
          "activation without a shadow comparison requires explicit acknowledgement",
        );
      }
      const activationId = randomUUID();
      const revision = Number(current?.activation_revision ?? 0) + 1;
      const inserted = await client.query<{
        id: string; profile_id: string; profile_digest: string; previous_profile_id: string | null;
        activation_revision: string; shadow_comparison_id: string | null; reason: string;
        activated_by: string; activated_at: Date;
      }>(
        `INSERT INTO rockdev.detector_generation_activations (
           id, mutation_id, request_sha256, area_binding_id, profile_id, profile_digest,
           previous_profile_id, activation_revision, shadow_comparison_id,
           acknowledged_no_shadow_comparison, reason, activated_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, profile_id, profile_digest, previous_profile_id,
                   activation_revision, shadow_comparison_id, reason, activated_by, activated_at`,
        [activationId, request.mutationId, requestSha256,
          await this.areaBindingId(client, profileId), profileId,
          profile.configuration_sha256, current?.profile_id ?? null, revision, comparisonId,
          comparisonId === null, request.reason, actorUserId],
      );
      await this.audit(client, {
        actorUserId,
        action: "detector.generation.profile_activated",
        targetId: profileId,
        detail: { activationId, activationRevision: revision, comparisonId },
      });
      await client.query("COMMIT");
      return this.presentActivation(inserted.rows[0]!, false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  /** Called only by the API's locked paired-validation transaction. SQL also
   * requires the current policy, frozen basis, passed receipt and activation CAS. */
  async activateTuningProfile(client: PoolClient, decisionId: string, activationId: string): Promise<void> {
    const row = (await client.query<{ profile_id: string; activation_revision: string; shadow_comparison_id: string }>(`
      INSERT INTO rockdev.detector_generation_activations(id,mutation_id,request_sha256,area_binding_id,profile_id,
        profile_digest,previous_profile_id,activation_revision,shadow_comparison_id,acknowledged_no_shadow_comparison,reason,
        activated_by_service,tuning_decision_id)
      SELECT $2,d.job_id,rockdev.canonical_json_sha256(jsonb_build_object('decisionId',d.id,'validationSha256',v.validation_sha256)),
        s.area_binding_id,p.id,p.configuration_sha256,s.incumbent_profile_id,(s.basis->>'activationRevision')::bigint+1,
        v.comparison_id,false,'Paired spatial holdout gates passed','rockdev.detector-tuning',d.id
      FROM rockdev.detector_tuning_decisions d JOIN rockdev.detector_tuning_jobs j ON j.id=d.job_id
      JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
      JOIN rockdev.detector_tuning_profile_associations a ON a.job_id=j.id
      JOIN rockdev.detector_generation_profiles p ON p.id=a.profile_id
      JOIN rockdev.detector_tuning_validation_receipts v ON v.paired_validation_id=d.paired_validation_id
      WHERE d.id=$1 AND d.activation_id=$2 AND d.outcome='ACTIVATED'
      RETURNING profile_id,activation_revision,shadow_comparison_id`, [decisionId, activationId])).rows[0];
    if (!row) throw new RockdevDetectorGenerationError("activation_conflict", "a passed tuning decision is required");
    await this.audit(client, { actorService: "rockdev.detector-tuning", action: "detector.generation.profile_activated",
      targetId: row.profile_id, detail: { activationId, activationRevision: Number(row.activation_revision),
        comparisonId: row.shadow_comparison_id, tuningDecisionId: decisionId } });
  }

  async createJob(
    actorUserId: string,
    input: RockdevDetectorRunCreateRequest,
    context: { reason?: string } = {},
  ): Promise<RockdevDetectorGenerationJobResponse> {
    const request = RockdevDetectorRunCreateRequestSchema.parse(input);
    const requestSha256 = sha256Canonical({ request, reason: context.reason ?? null });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-basis',0))");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:detector-generation-job:${actorUserId}:${request.mutationId}`,
      ]);
      const replay = await this.jobByMutation(client, actorUserId, request.mutationId);
      if (replay) {
        const job = RockdevTerrainDetectorJobV4Schema.parse(replay.job);
        if (replay.request_sha256 !== requestSha256 ||
            job.mode !== request.mode || job.binding.areaPlaceId !== request.areaPlaceId ||
            (request.profileId && job.binding.profileId !== request.profileId)) {
          throw new RockdevDetectorGenerationError(
            "job_conflict",
            "detector-run mutation UUID is already bound to different input",
          );
        }
        await client.query("COMMIT");
        return this.presentJob(replay, true);
      }

      const active = await this.activeForArea(client, request.areaPlaceId);
      let profileId = request.profileId ?? active?.profile_id;
      if (request.mode === "AUTO_CREATE") {
        if (!active || (request.profileId && request.profileId !== active.profile_id)) {
          throw new RockdevDetectorGenerationError(
            "automatic_profile_required",
            "automatic jobs require the current active generation profile",
          );
        }
        profileId = active.profile_id;
      }
      if (!profileId) {
        throw new RockdevDetectorGenerationError(
          "profile_not_found",
          "a generation profile is required for this detector run",
        );
      }
      const profile = await this.profileRow(client, profileId);
      if (!profile || profile.area_place_id !== request.areaPlaceId) {
        throw new RockdevDetectorGenerationError("profile_not_found", "profile is not bound to the requested Area");
      }
      const binding = await client.query<{
        area_binding_id: string; source_registration_id: string; approved_at: Date | null;
      }>(
        `SELECT binding.id AS area_binding_id, registration.id AS source_registration_id,
                registration.approved_at
         FROM rockdev.detector_area_bindings AS binding
         JOIN rockdev.detector_source_registrations_v2 AS registration
           ON registration.area_binding_id = binding.id
         JOIN rockdev.development_place_containers AS area
           ON area.id = binding.area_place_id
          AND area.kind = 'AREA'
          AND area.geometry_revision = binding.area_geometry_revision
          AND area.lifecycle NOT IN ('BUSTED','ARCHIVED')
          AND area.tombstoned_at IS NULL
         WHERE binding.area_place_id = $1 AND binding.area_geometry_revision = $2
           AND binding.source_release_id = $3
           AND registration.source_manifest_sha256 = $4`,
        [profile.area_place_id, profile.area_geometry_revision, profile.source_release_id,
          profile.source_manifest_sha256],
      );
      if (!binding.rows[0]?.approved_at) {
        throw new RockdevDetectorGenerationError(
          "source_binding_unapproved",
          "job source binding is absent or no longer approved",
        );
      }
      const artifacts = await client.query<{ kind: string; sha256: string }>(
        `SELECT kind::text, sha256 FROM rockdev.detector_source_artifacts_v2
         WHERE source_registration_id = $1 ORDER BY kind`,
        [binding.rows[0].source_registration_id],
      );
      if (artifacts.rows.length !== 4) {
        throw new RockdevDetectorGenerationError("source_binding_unapproved", "source v2 artifact set is incomplete");
      }
      const sourceArtifactDigests = Object.fromEntries(
        artifacts.rows.map((artifact) => [artifact.kind, artifact.sha256]),
      );
      const model = await this.currentModel(client, binding.rows[0].area_binding_id, request.mode === "AUTO_CREATE");
      if (request.mode === "AUTO_CREATE" && !model) {
        throw new RockdevDetectorGenerationError(
          "eligible_model_required",
          "automatic jobs require an independently eligible active compact-CNN model",
        );
      }
      const jobId = await this.insertJob(client, { actor: { kind: "PLATFORM_USER", subject: actorUserId },
        mutationId: request.mutationId, requestSha256, mode: request.mode, profile,
        areaBindingId: binding.rows[0].area_binding_id, sourceRegistrationId: binding.rows[0].source_registration_id,
        sourceArtifactDigests, model, queuedAt: new Date().toISOString(), reason: context.reason ?? null });
      const row = await this.jobById(client, jobId);
      await client.query("COMMIT");
      return this.presentJob(row!, false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  /** Caller owns the tuning Area lock and transaction. The pair captures one
   * model lookup, so a concurrent model activation cannot split its binding. */
  async queueTuningShadows(client: PoolClient, tuningJobId: string): Promise<{
    profileId: string; reused: boolean; incumbentJobId: string; challengerJobId: string;
  }> {
    const selected = (await client.query<{ area_binding_id: string; source_registration_id: string;
      incumbent_profile_id: string; configuration: unknown; configuration_sha256: string; source_artifact_digests: Record<string, string> }>(`
      SELECT s.area_binding_id,s.source_registration_id,s.incumbent_profile_id,
        trial.trial->'configuration' AS configuration,selection.configuration_sha256,
        s.basis->'sourceArtifactDigests' AS source_artifact_digests
      FROM rockdev.detector_tuning_jobs j JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
      JOIN rockdev.detector_tuning_search_receipts receipt ON receipt.job_id=j.id AND receipt.outcome='CHALLENGER'
      JOIN rockdev.detector_tuning_selected_configurations selection ON selection.job_id=j.id
      JOIN rockdev.detector_tuning_trial_receipts trial ON trial.job_id=j.id AND trial.trial_index=selection.trial_index
      WHERE j.id=$1`, [tuningJobId])).rows[0];
    if (!selected) throw new RockdevDetectorGenerationError("job_conflict", "tuning challenger selection is missing");
    const configuration = RockdevCliffToeApronConfigurationSchema.parse(selected.configuration);
    if (sha256Canonical(configuration) !== selected.configuration_sha256) throw new RockdevDetectorGenerationError("job_conflict", "tuning configuration digest differs");
    const existing = (await client.query<{ id: string }>(`SELECT id FROM rockdev.detector_generation_profiles
      WHERE area_binding_id=$1 AND source_registration_id=$2 AND configuration_sha256=$3 AND configuration=$4::jsonb
      ORDER BY created_at,id LIMIT 1`, [selected.area_binding_id, selected.source_registration_id,
      selected.configuration_sha256, canonicalJson(configuration)])).rows[0];
    const profileId = existing?.id ?? randomUUID();
    if (!existing) {
      await client.query(`INSERT INTO rockdev.detector_generation_profiles(id,mutation_id,base_profile_id,area_binding_id,
        source_registration_id,name,algorithm,configuration,configuration_sha256,change_reason,created_by_service)
        VALUES($1,$2,$3,$4,$5,$6,'CLIFF_TOE_APRON_V1',$7::jsonb,$8,$9,'rockdev.detector-tuning')`,
      [profileId, tuningJobId, selected.incumbent_profile_id, selected.area_binding_id, selected.source_registration_id,
        `Tuning ${tuningJobId}`, canonicalJson(configuration), selected.configuration_sha256, "Selected by the frozen Area tuning search"]);
      await this.audit(client, { actorService: "rockdev.detector-tuning", action: "detector.generation.profile_created",
        targetId: profileId, detail: { tuningJobId, configurationSha256: selected.configuration_sha256 } });
    }
    const incumbent = await this.profileRow(client, selected.incumbent_profile_id), challenger = await this.profileRow(client, profileId);
    if (!incumbent || !challenger) throw new RockdevDetectorGenerationError("profile_not_found", "tuning profiles are missing");
    const model = await this.currentModel(client, selected.area_binding_id, true), queuedAt = new Date().toISOString();
    const jobs: string[] = [];
    for (const profile of [incumbent, challenger]) {
      const mutationId = randomUUID(), reason = `Paired shadow for tuning cycle ${tuningJobId}`;
      jobs.push(await this.insertJob(client, { actor: { kind: "SERVICE", name: "rockdev.detector-tuning" },
        mutationId, requestSha256: sha256Canonical({ tuningJobId, profileId: profile.id, mode: "SHADOW" }),
        mode: "SHADOW", profile, areaBindingId: selected.area_binding_id, sourceRegistrationId: selected.source_registration_id,
        sourceArtifactDigests: selected.source_artifact_digests, model, queuedAt, reason }));
    }
    return { profileId, reused: Boolean(existing), incumbentJobId: jobs[0]!, challengerJobId: jobs[1]! };
  }

  private async insertJob(client: PoolClient, input: { actor: RockdevActor; mutationId: string; requestSha256: string;
    mode: "SHADOW" | "AUTO_CREATE"; profile: ProfileRow; areaBindingId: string; sourceRegistrationId: string;
    sourceArtifactDigests: Record<string, string>; model: { version: string; model_sha256: string } | undefined;
    queuedAt: string; reason: string | null }): Promise<string> {
      const { profile, model, queuedAt, sourceArtifactDigests, actor } = input, jobId = randomUUID();
      const job = RockdevTerrainDetectorJobV4Schema.parse({
        schemaVersion: 4,
        contract: "topomare.rockdev.terrain-detector-job.v4",
        jobId,
        mode: input.mode,
        queuedAt,
        binding: {
          areaPlaceId: profile.area_place_id,
          areaGeometryRevision: Number(profile.area_geometry_revision),
          sourceReleaseId: profile.source_release_id,
          sourceArtifactDigests,
          profileId: profile.id,
          profileDigest: profile.configuration_sha256,
          algorithm: "CLIFF_TOE_APRON_V1",
          modelVersion: model?.version ?? null,
          modelSha256: model?.model_sha256 ?? null,
        },
      });
      const jobSha256 = sha256Canonical(job);
      await client.query(
        `INSERT INTO rockdev.detector_jobs_v4 (
           id, mutation_id, request_sha256, mode, area_binding_id, source_registration_id,
           profile_id, profile_digest, source_artifact_digests, algorithm,
           model_version, model_sha256, job, job_sha256, queued_by, queued_by_service, queued_at
         ) VALUES ($1, $2, $3, $4::rockdev.detector_run_mode, $5, $6, $7, $8,
           $9::jsonb, 'CLIFF_TOE_APRON_V1', $10, $11, $12::jsonb, $13, $14, $15, $16)`,
        [jobId, input.mutationId, input.requestSha256, input.mode, input.areaBindingId,
          input.sourceRegistrationId, profile.id, profile.configuration_sha256,
          JSON.stringify(sourceArtifactDigests), model?.version ?? null, model?.model_sha256 ?? null,
          JSON.stringify(job), jobSha256, actor.kind === "PLATFORM_USER" ? actor.subject : null,
          actor.kind === "SERVICE" ? actor.name : null, queuedAt],
      );
      await client.query(
        `INSERT INTO rockdev.detector_job_status_events_v4
           (event_id, job_id, state, detail, occurred_at)
         VALUES ($1, $2, 'QUEUED', '{}'::jsonb, $3)`,
        [randomUUID(), jobId, queuedAt],
      );
      await this.audit(client, {
        ...(actor.kind === "PLATFORM_USER" ? { actorUserId: actor.subject } : { actorService: actor.name }),
        action: "detector.generation.job_queued",
        targetId: jobId,
        detail: { mode: input.mode, profileId: profile.id, jobSha256, reason: input.reason },
      });
      return jobId;
  }

  async nextJob(): Promise<RockdevDetectorGenerationWork | undefined> {
    const row = await this.pool.query<JobRow>(`${this.jobSelect()}
      WHERE latest.state IN ('QUEUED', 'RUNNING')
      ORDER BY job.queued_at, job.id LIMIT 1`);
    if (!row.rows[0]) return undefined;
    const publication = this.presentJob(row.rows[0], false);
    const profile = await this.read(publication.job.binding.profileId);
    const artifacts = await this.pool.query<{
      kind: "SOURCE_MANIFEST" | "LIDAR_COG" | "LAND_AOI" | "ACCESS_WAYS";
      file_name: string; object_key: string; sha256: string; byte_size: string;
    }>(`
      SELECT artifact.kind::text, artifact.file_name, artifact.object_key,
             artifact.sha256, artifact.byte_size::text
      FROM rockdev.detector_source_artifacts_v2 AS artifact
      JOIN rockdev.detector_jobs_v4 AS job
        ON job.source_registration_id = artifact.source_registration_id
      WHERE job.id = $1 ORDER BY artifact.kind
    `, [publication.jobId]);
    return RockdevDetectorGenerationWorkSchema.parse({
      publication,
      profile,
      artifacts: artifacts.rows.map((artifact) => ({
        kind: artifact.kind,
        fileName: artifact.file_name,
        objectKey: artifact.object_key,
        sha256: artifact.sha256,
        byteSize: Number(artifact.byte_size),
      })),
    });
  }

  async nextManualBoulderWork(): Promise<RockdevManualBoulderExtractionWork | undefined> {
    const result = await this.pool.query<{
      boulder_id: string;
      geometry_revision: string;
      creation_origin: "DIRECT" | "MERGIN" | "DETECTOR";
      location: string | null;
      ancestor_valid: boolean;
      area_binding_id: string;
      area_place_id: string;
      area_geometry_revision: string;
      source_release_id: string;
      analysis_file_name: string;
      analysis_object_key: string;
      analysis_sha256: string;
      analysis_byte_size: string;
      aoi_file_name: string;
      aoi_object_key: string;
      aoi_sha256: string;
      aoi_byte_size: string;
    }>(this.manualBoulderWorkQuery(), []);
    const row = result.rows[0];
    if (!row) return undefined;
    return this.presentManualBoulderWork(row);
  }

  async importManualBoulderEvidence(
    input: RockdevManualBoulderFeatureEvidence,
  ): Promise<{ evidenceId: string; eligibility: string; replayed: boolean }> {
    const evidence = RockdevManualBoulderFeatureEvidenceSchema.parse(input);
    const { evidenceSha256: _evidenceSha256, ...evidenceWithoutDigest } = evidence;
    if (sha256Canonical(evidenceWithoutDigest) !== evidence.evidenceSha256 ||
        (evidence.eligibility === "INCLUDED" &&
          sha256Canonical(evidence.channels) !== evidence.featureSha256)) {
      throw new RockdevDetectorGenerationError(
        "manual_feature_conflict",
        "manual Boulder feature evidence differs from its canonical digest",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:manual-boulder-feature:${evidence.boulderId}:${evidence.areaBindingId}`,
      ]);
      const replay = await client.query<{ id: string; evidence_sha256: string; eligibility: string }>(
        `SELECT id, evidence_sha256, eligibility::text
         FROM rockdev.manual_boulder_feature_evidence
         WHERE boulder_id = $1 AND geometry_revision = $2
           AND area_binding_id = $3 AND source_release_id = $4`,
        [evidence.boulderId, evidence.geometryRevision, evidence.areaBindingId,
          evidence.sourceReleaseId],
      );
      if (replay.rows[0]) {
        if (replay.rows[0].id !== evidence.evidenceId ||
            replay.rows[0].evidence_sha256 !== evidence.evidenceSha256 ||
            replay.rows[0].eligibility !== evidence.eligibility) {
          throw new RockdevDetectorGenerationError(
            "manual_feature_conflict",
            "manual Boulder extraction identity already retains different evidence",
          );
        }
        await client.query("COMMIT");
        return { evidenceId: evidence.evidenceId, eligibility: evidence.eligibility, replayed: true };
      }
      const workResult = await client.query<{
        boulder_id: string;
        geometry_revision: string;
        creation_origin: "DIRECT" | "MERGIN" | "DETECTOR";
        location: string | null;
        ancestor_valid: boolean;
        area_binding_id: string;
        area_place_id: string;
        area_geometry_revision: string;
        source_release_id: string;
        analysis_file_name: string;
        analysis_object_key: string;
        analysis_sha256: string;
        analysis_byte_size: string;
        aoi_file_name: string;
        aoi_object_key: string;
        aoi_sha256: string;
        aoi_byte_size: string;
      }>(`${this.manualBoulderWorkQuery(false)}
          AND boulder.id = $1 AND boulder.geometry_revision = $2
          AND binding.id = $3 AND binding.source_release_id = $4
          LIMIT 1`, [evidence.boulderId, evidence.geometryRevision,
        evidence.areaBindingId, evidence.sourceReleaseId]);
      const row = workResult.rows[0];
      if (!row) {
        throw new RockdevDetectorGenerationError(
          "manual_feature_work_not_found",
          "manual Boulder extraction work is stale or no longer belongs to this Area/source binding",
        );
      }
      const work = this.presentManualBoulderWork(row);
      if (work.workId !== evidence.workId) {
        throw new RockdevDetectorGenerationError(
          "manual_feature_conflict",
          "manual Boulder evidence differs from its immutable work identity",
        );
      }
      const authoritativeEligibility = row.creation_origin === "DETECTOR"
        ? "DETECTOR_ORIGIN_DEDUPLICATED"
        : row.location === null
          ? "UNLOCATED"
          : !row.ancestor_valid ? "INVALID_ANCESTOR" : undefined;
      if (authoritativeEligibility) {
        if (evidence.eligibility !== authoritativeEligibility) {
          throw new RockdevDetectorGenerationError(
            "manual_feature_conflict",
            `manual Boulder must retain ${authoritativeEligibility} exclusion evidence`,
          );
        }
      } else if (evidence.eligibility !== "INCLUDED" && evidence.eligibility !== "OUTSIDE_COVERAGE") {
        throw new RockdevDetectorGenerationError(
          "manual_feature_conflict",
          "a located human-created Boulder is either included or outside immutable source coverage",
        );
      }
      if (evidence.eligibility === "INCLUDED") {
        const block = await client.query<{ spatial_block: string }>(
          `SELECT floor(ST_X(ST_Transform(location,3763))/2000)::integer::text || ':' ||
                  floor(ST_Y(ST_Transform(location,3763))/2000)::integer::text AS spatial_block
           FROM rockdev.boulders WHERE id = $1`,
          [evidence.boulderId],
        );
        if (block.rows[0]?.spatial_block !== evidence.spatialBlock) {
          throw new RockdevDetectorGenerationError(
            "manual_feature_conflict",
            "manual Boulder spatial partition differs from its retained point",
          );
        }
      }
      await client.query(
        `INSERT INTO rockdev.manual_boulder_feature_evidence (
           id, boulder_id, geometry_revision, area_binding_id, source_release_id,
           eligibility, extractor_image_digest, width, height, slope, roughness,
           local_relief, curvature, feature_sha256, spatial_block,
           exclusion_evidence, evidence_sha256, extracted_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6::rockdev.manual_boulder_eligibility,$7,$8,$9,
           $10::double precision[],$11::double precision[],$12::double precision[],
           $13::double precision[],$14,$15,$16::jsonb,$17,$18
         )`,
        [evidence.evidenceId, evidence.boulderId, evidence.geometryRevision,
          evidence.areaBindingId, evidence.sourceReleaseId, evidence.eligibility,
          evidence.extractorImageDigest,
          evidence.eligibility === "INCLUDED" ? 16 : null,
          evidence.eligibility === "INCLUDED" ? 16 : null,
          evidence.eligibility === "INCLUDED" ? evidence.channels.slope : null,
          evidence.eligibility === "INCLUDED" ? evidence.channels.roughness : null,
          evidence.eligibility === "INCLUDED" ? evidence.channels.localRelief : null,
          evidence.eligibility === "INCLUDED" ? evidence.channels.curvature : null,
          evidence.eligibility === "INCLUDED" ? evidence.featureSha256 : null,
          evidence.eligibility === "INCLUDED" ? evidence.spatialBlock : null,
          evidence.eligibility === "INCLUDED" ? null : JSON.stringify(evidence.exclusionEvidence),
          evidence.evidenceSha256, evidence.extractedAt],
      );
      await this.audit(client, {
        actorService: "rockdev.terrain-detector-worker",
        action: "detector.generation.manual_feature_imported",
        targetId: evidence.evidenceId,
        detail: { boulderId: evidence.boulderId, eligibility: evidence.eligibility,
          evidenceSha256: evidence.evidenceSha256 },
      });
      await client.query("COMMIT");
      return { evidenceId: evidence.evidenceId, eligibility: evidence.eligibility, replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async freezeTrainingSnapshotV2(
    actorUserId: string,
    input: RockdevDetectorTrainingSnapshotV2CreateRequest,
  ): Promise<RockdevDetectorTrainingSnapshotV2CreateResponse> {
    const request = RockdevDetectorTrainingSnapshotV2CreateRequestSchema.parse(input);
    const cutoffAt = new Date(request.cutoffAt);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:detector-training-snapshot-v2:${request.areaPlaceId}`,
      ]);
      const bindingResult = await client.query<{
        id: string; registration_id: string; area_geometry_revision: string;
      }>(
        `SELECT binding.id, registration.id AS registration_id,
                binding.area_geometry_revision
         FROM rockdev.detector_area_bindings AS binding
         JOIN rockdev.detector_source_registrations_v2 AS registration
           ON registration.area_binding_id = binding.id AND registration.approved_at IS NOT NULL
         JOIN rockdev.development_place_containers AS area
           ON area.id = binding.area_place_id AND area.tombstoned_at IS NULL
          AND area.lifecycle NOT IN ('BUSTED','ARCHIVED')
         WHERE binding.area_place_id = $1 AND binding.area_geometry_revision = $2
           AND binding.source_release_id = $3
           AND area.geometry_revision = binding.area_geometry_revision`,
        [request.areaPlaceId, request.areaGeometryRevision, request.sourceReleaseId],
      );
      const binding = bindingResult.rows[0];
      if (!binding) {
        throw new RockdevDetectorGenerationError(
          "source_binding_not_found",
          "training snapshot requires the current approved Area/source binding",
        );
      }
      const v4Labels = await client.query<{
        candidate_id: string; resolved_label_id: string; effective_label: "POSITIVE" | "NEGATIVE";
        feature_sha256: string; spatial_block: string;
      }>(
        `SELECT candidate.id AS candidate_id, resolved.id AS resolved_label_id,
                resolved.label::text AS effective_label, feature.feature_sha256,
                floor(ST_X(ST_Transform(candidate.location,3763))/2000)::integer::text || ':' ||
                floor(ST_Y(ST_Transform(candidate.location,3763))/2000)::integer::text AS spatial_block
         FROM rockdev.detector_resolved_labels_v4 AS resolved
         JOIN rockdev.detector_candidates_v4 AS candidate ON candidate.id = resolved.candidate_id
         JOIN rockdev.detector_runs_v4 AS run ON run.id = candidate.run_id
         JOIN rockdev.detector_jobs_v4 AS job ON job.id = run.job_id
         JOIN rockdev.detector_candidate_features_v4 AS feature ON feature.candidate_id = candidate.id
         WHERE job.area_binding_id = $1 AND resolved.resolved_at <= $2 AND resolved.review_policy_version = 2
         ORDER BY candidate.id`,
        [binding.id, cutoffAt],
      );
      const manualRows = await client.query<{
        boulder_id: string; geometry_revision: string; eligibility: string;
        extractor_image_digest: string; feature_sha256: string | null;
        spatial_block: string | null; exclusion_evidence: unknown; evidence_sha256: string;
      }>(
        `WITH RECURSIVE descendants AS (
           SELECT id FROM rockdev.development_place_containers WHERE id = $1
           UNION ALL
           SELECT child.id FROM rockdev.development_place_containers AS child
           JOIN descendants AS parent ON child.parent_id = parent.id
         ), eligible_boulders AS (
           SELECT boulder.id, boulder.geometry_revision
           FROM rockdev.boulders AS boulder
           WHERE boulder.place_epoch = 2 AND boulder.parent_place_id IN (SELECT id FROM descendants)
             AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
             AND boulder.created_at <= $3
         )
         SELECT boulder.id AS boulder_id, boulder.geometry_revision,
                evidence.eligibility::text, evidence.extractor_image_digest,
                evidence.feature_sha256, evidence.spatial_block,
                evidence.exclusion_evidence, evidence.evidence_sha256
         FROM eligible_boulders AS boulder
         LEFT JOIN rockdev.manual_boulder_feature_evidence AS evidence
           ON evidence.boulder_id = boulder.id
          AND evidence.geometry_revision = boulder.geometry_revision
          AND evidence.area_binding_id = $2
          AND evidence.source_release_id = $4
          AND evidence.extracted_at <= $3
         ORDER BY boulder.id`,
        [request.areaPlaceId, binding.id, cutoffAt, request.sourceReleaseId],
      );
      if (manualRows.rows.some((row) => row.eligibility === null || !row.extractor_image_digest)) {
        throw new RockdevDetectorGenerationError(
          "manual_feature_work_incomplete",
          "every current v2 Boulder requires included or exclusion extraction evidence before snapshot freeze",
        );
      }
      const candidateLabels = v4Labels.rows.map((row) => ({
          candidateEpoch: 4 as const,
          candidateId: row.candidate_id,
          resolvedLabelId: row.resolved_label_id,
          effectiveLabel: row.effective_label,
          featureSha256: row.feature_sha256,
          spatialBlock: row.spatial_block,
          partition: detectorSpatialPartition(row.spatial_block),
        }));
      const manualBoulders = manualRows.rows.map((row) => row.eligibility === "INCLUDED" ? {
        placeId: row.boulder_id,
        geometryRevision: Number(row.geometry_revision),
        sourceReleaseId: request.sourceReleaseId,
        extractorImageDigest: row.extractor_image_digest,
        eligibility: "INCLUDED" as const,
        featureSha256: row.feature_sha256!,
        spatialBlock: row.spatial_block!,
        partition: detectorSpatialPartition(row.spatial_block!),
      } : {
        placeId: row.boulder_id,
        geometryRevision: Number(row.geometry_revision),
        sourceReleaseId: request.sourceReleaseId,
        extractorImageDigest: row.extractor_image_digest,
        eligibility: row.eligibility as "UNLOCATED" | "OUTSIDE_COVERAGE" |
          "INVALID_ANCESTOR" | "DETECTOR_ORIGIN_DEDUPLICATED",
        exclusionEvidenceSha256: sha256Canonical(row.exclusion_evidence),
      });
      const includedManual = manualBoulders.filter((item) => item.eligibility === "INCLUDED");
      if (candidateLabels.length + includedManual.length === 0) {
        throw new RockdevDetectorGenerationError(
          "manual_feature_work_incomplete",
          "training snapshot has no eligible candidate labels or manual positives",
        );
      }
      const snapshotId = deterministicUuid(
        `${request.areaPlaceId}:${request.sourceReleaseId}:${cutoffAt.toISOString()}`,
        "detector-training-snapshot-v2",
      );
      const manifestWithoutDigest = {
        schemaVersion: 2 as const,
        contract: "topomare.rockdev.detector-training-snapshot.v2" as const,
        snapshotId,
        areaPlaceId: request.areaPlaceId,
        areaGeometryRevision: request.areaGeometryRevision,
        sourceReleaseId: request.sourceReleaseId,
        cutoffAt: cutoffAt.toISOString(),
        candidateLabels,
        manualBoulders,
        split: { algorithm: "sha256-block-mod3-v1" as const, blockSizeMetres: 2_000 as const },
      };
      const snapshot = RockdevDetectorTrainingSnapshotV2Schema.parse({
        ...manifestWithoutDigest,
        snapshotSha256: sha256Canonical(manifestWithoutDigest),
      });
      const existing = await client.query<{ id: string; snapshot_sha256: string }>(
        `SELECT id, snapshot_sha256 FROM rockdev.detector_training_snapshots_v2
         WHERE created_by = $1 AND mutation_id = $2`,
        [actorUserId, request.mutationId],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].id !== snapshot.snapshotId ||
            existing.rows[0].snapshot_sha256 !== snapshot.snapshotSha256) {
          throw new RockdevDetectorGenerationError(
            "snapshot_conflict",
            "training snapshot mutation UUID is already bound to different immutable inputs",
          );
        }
        await client.query("COMMIT");
        return RockdevDetectorTrainingSnapshotV2CreateResponseSchema.parse({ snapshot, replayed: true });
      }
      const positiveCandidateCount = candidateLabels.filter((item) => item.effectiveLabel === "POSITIVE").length;
      const negativeCount = candidateLabels.length - positiveCandidateCount;
      await client.query(
        `INSERT INTO rockdev.detector_training_snapshots_v2 (
           id, mutation_id, area_binding_id, source_registration_id, cutoff_at,
           candidate_label_count, included_manual_boulder_count,
           excluded_manual_boulder_count, positive_count, negative_count,
           spatial_block_size_metres, split_algorithm, snapshot_sha256, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,2000,'sha256-block-mod3-v1',$11,$12)`,
        [snapshot.snapshotId, request.mutationId, binding.id, binding.registration_id,
          cutoffAt, candidateLabels.length, includedManual.length,
          manualBoulders.length - includedManual.length,
          positiveCandidateCount + includedManual.length, negativeCount,
          snapshot.snapshotSha256, actorUserId],
      );
      let ordinal = 0;
      for (const item of candidateLabels) {
        await client.query(
          `INSERT INTO rockdev.detector_training_snapshot_items_v2 (
             snapshot_id, ordinal, source_kind, candidate_id, resolved_label_id,
             candidate_v4_id, resolved_label_v4_id, effective_label,
             spatial_block, partition, feature_sha256
           ) VALUES ($1,$2,'CANDIDATE_LABEL',$3,$4,$5,$6,
             $7::rockdev.detector_label_value,$8,$9::rockdev.detector_snapshot_partition,$10)`,
          [snapshot.snapshotId, ordinal++, null, null, item.candidateId, item.resolvedLabelId,
            item.effectiveLabel, item.spatialBlock, item.partition, item.featureSha256],
        );
      }
      for (const item of includedManual) {
        const evidence = manualRows.rows.find((row) => row.boulder_id === item.placeId)!;
        const evidenceId = await client.query<{ id: string }>(
          `SELECT id FROM rockdev.manual_boulder_feature_evidence
           WHERE boulder_id = $1 AND geometry_revision = $2 AND area_binding_id = $3
             AND source_release_id = $4`,
          [item.placeId, item.geometryRevision, binding.id, request.sourceReleaseId],
        );
        await client.query(
          `INSERT INTO rockdev.detector_training_snapshot_items_v2 (
             snapshot_id, ordinal, source_kind, manual_boulder_evidence_id,
             effective_label, spatial_block, partition, feature_sha256
           ) VALUES ($1,$2,'MANUAL_BOULDER',$3,'POSITIVE',$4,
             $5::rockdev.detector_snapshot_partition,$6)`,
          [snapshot.snapshotId, ordinal++, evidenceId.rows[0]!.id, item.spatialBlock,
            item.partition, evidence.feature_sha256],
        );
      }
      await this.audit(client, {
        actorUserId,
        action: "detector.generation.training_snapshot_v2_frozen",
        targetId: snapshot.snapshotId,
        detail: { snapshotSha256: snapshot.snapshotSha256,
          candidateLabelCount: candidateLabels.length, includedManualCount: includedManual.length,
          excludedManualCount: manualBoulders.length - includedManual.length },
      });
      await client.query("COMMIT");
      return RockdevDetectorTrainingSnapshotV2CreateResponseSchema.parse({ snapshot, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async latestTrainingSnapshotV2(): Promise<{
    snapshotId: string;
    snapshotSha256: string;
    labelCount: number;
  } | undefined> {
    const result = await this.pool.query<{
      id: string; snapshot_sha256: string; positive_count: number; negative_count: number;
    }>(
      `SELECT snapshot.id, snapshot.snapshot_sha256,
              snapshot.positive_count, snapshot.negative_count
       FROM rockdev.detector_training_snapshots_v2 AS snapshot
       LEFT JOIN rockdev.detector_training_receipts_v2 AS receipt
         ON receipt.snapshot_id = snapshot.id
       WHERE receipt.id IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM rockdev.detector_training_staleness_events_v2 AS stale
           WHERE stale.snapshot_id = snapshot.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM rockdev.detector_training_snapshot_items_v2 AS item
           LEFT JOIN rockdev.detector_resolved_labels_v4 AS label ON label.id = item.resolved_label_v4_id
           WHERE item.snapshot_id = snapshot.id
             AND (item.candidate_id IS NOT NULL OR label.review_policy_version <> 2)
         )
         AND snapshot.positive_count >= 60 AND snapshot.negative_count >= 60
         AND snapshot.positive_count + snapshot.negative_count >= 300
       ORDER BY snapshot.created_at, snapshot.id LIMIT 1`,
    );
    const row = result.rows[0];
    return row ? {
      snapshotId: row.id,
      snapshotSha256: row.snapshot_sha256,
      labelCount: row.positive_count + row.negative_count,
    } : undefined;
  }

  async trainingSnapshotV2(
    snapshotId: string,
    cursor: number,
  ): Promise<RockdevDetectorTrainingSnapshotPageV2> {
    if (!Number.isSafeInteger(cursor) || cursor < 0) {
      throw new RockdevDetectorGenerationError("snapshot_conflict", "snapshot cursor is invalid");
    }
    const snapshotResult = await this.pool.query<{
      snapshot_sha256: string; cutoff_at: Date; candidate_label_count: number;
      included_manual_boulder_count: number; positive_count: number; negative_count: number;
      area_place_id: string; area_geometry_revision: string; source_release_id: string;
    }>(
      `SELECT snapshot.snapshot_sha256, snapshot.cutoff_at,
              snapshot.candidate_label_count, snapshot.included_manual_boulder_count,
              snapshot.positive_count, snapshot.negative_count,
              binding.area_place_id, binding.area_geometry_revision,
              binding.source_release_id
       FROM rockdev.detector_training_snapshots_v2 AS snapshot
       JOIN rockdev.detector_area_bindings AS binding ON binding.id = snapshot.area_binding_id
       WHERE snapshot.id = $1
         AND NOT EXISTS (
           SELECT 1 FROM rockdev.detector_training_staleness_events_v2 AS stale
           WHERE stale.snapshot_id = snapshot.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM rockdev.detector_training_snapshot_items_v2 AS item
           LEFT JOIN rockdev.detector_resolved_labels_v4 AS label ON label.id = item.resolved_label_v4_id
           WHERE item.snapshot_id = snapshot.id
             AND (item.candidate_id IS NOT NULL OR label.review_policy_version <> 2)
         )`,
      [snapshotId],
    );
    const snapshot = snapshotResult.rows[0];
    const labelCount = snapshot
      ? snapshot.candidate_label_count + snapshot.included_manual_boulder_count : 0;
    if (!snapshot || cursor > labelCount) {
      throw new RockdevDetectorGenerationError("snapshot_conflict", "training snapshot was not found");
    }
    const items = await this.pool.query<{
      ordinal: number; source_kind: "CANDIDATE_LABEL" | "MANUAL_BOULDER";
      example_id: string; candidate_epoch: 4 | null;
      effective_label: "POSITIVE" | "NEGATIVE"; spatial_block: string;
      partition: "TRAIN" | "HOLDOUT"; feature_sha256: string;
      slope: number[]; roughness: number[]; local_relief: number[]; curvature: number[];
    }>(
      `SELECT item.ordinal, item.source_kind,
              COALESCE(item.candidate_v4_id,manual.boulder_id) AS example_id,
              CASE WHEN item.candidate_v4_id IS NOT NULL THEN 4 ELSE NULL END AS candidate_epoch,
              item.effective_label::text, item.spatial_block, item.partition::text,
              item.feature_sha256,
              COALESCE(v4.slope,manual.slope) AS slope,
              COALESCE(v4.roughness,manual.roughness) AS roughness,
              COALESCE(v4.local_relief,manual.local_relief) AS local_relief,
              COALESCE(v4.curvature,manual.curvature) AS curvature
       FROM rockdev.detector_training_snapshot_items_v2 AS item
       LEFT JOIN rockdev.detector_candidate_features_v4 AS v4
         ON v4.candidate_id = item.candidate_v4_id
       LEFT JOIN rockdev.manual_boulder_feature_evidence AS manual
         ON manual.id = item.manual_boulder_evidence_id
       WHERE item.snapshot_id = $1 AND item.ordinal >= $2
       ORDER BY item.ordinal LIMIT 100`,
      [snapshotId, cursor],
    );
    const next = cursor + items.rows.length;
    return RockdevDetectorTrainingSnapshotPageV2Schema.parse({
      snapshotId,
      snapshotSha256: snapshot.snapshot_sha256,
      areaPlaceId: snapshot.area_place_id,
      areaGeometryRevision: Number(snapshot.area_geometry_revision),
      sourceReleaseId: snapshot.source_release_id,
      cutoffAt: snapshot.cutoff_at.toISOString(),
      labelCount,
      positiveCount: snapshot.positive_count,
      negativeCount: snapshot.negative_count,
      items: items.rows.map((item) => ({
        ordinal: item.ordinal,
        sourceKind: item.source_kind,
        exampleId: item.example_id,
        ...(item.candidate_epoch === null ? {} : { candidateEpoch: item.candidate_epoch }),
        truth: item.effective_label === "POSITIVE",
        spatialBlock: item.spatial_block,
        partition: item.partition,
        featureSha256: item.feature_sha256,
        channels: {
          slope: item.slope,
          roughness: item.roughness,
          localRelief: item.local_relief,
          curvature: item.curvature,
        },
      })),
      ...(next < labelCount ? { nextCursor: next } : {}),
    });
  }

  private manualBoulderWorkQuery(excludeProcessed = true): string {
    return `SELECT boulder.id AS boulder_id, boulder.geometry_revision,
                   boulder.creation_origin,
                   CASE WHEN boulder.location IS NULL THEN NULL
                     ELSE ST_AsGeoJSON(boulder.location) END AS location,
                   hierarchy.ancestor_valid,
                   binding.id AS area_binding_id, binding.area_place_id,
                   binding.area_geometry_revision, binding.source_release_id,
                   analysis.file_name AS analysis_file_name,
                   analysis.object_key AS analysis_object_key,
                   analysis.sha256 AS analysis_sha256,
                   analysis.byte_size::text AS analysis_byte_size,
                   aoi.file_name AS aoi_file_name, aoi.object_key AS aoi_object_key,
                   aoi.sha256 AS aoi_sha256, aoi.byte_size::text AS aoi_byte_size
            FROM rockdev.detector_area_bindings AS binding
            JOIN rockdev.detector_source_registrations_v2 AS registration
              ON registration.area_binding_id = binding.id AND registration.approved_at IS NOT NULL
            JOIN rockdev.development_place_containers AS area
              ON area.id = binding.area_place_id
             AND area.geometry_revision = binding.area_geometry_revision
             AND area.tombstoned_at IS NULL AND area.lifecycle NOT IN ('BUSTED','ARCHIVED')
            JOIN rockdev.detector_source_artifacts_v2 AS analysis
              ON analysis.source_registration_id = registration.id AND analysis.kind = 'LIDAR_COG'
            JOIN rockdev.detector_source_artifacts_v2 AS aoi
              ON aoi.source_registration_id = registration.id AND aoi.kind = 'LAND_AOI'
            JOIN rockdev.boulders AS boulder ON boulder.place_epoch = 2
              AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
            JOIN LATERAL (
              WITH RECURSIVE ancestors AS (
                SELECT parent.id, parent.parent_id, parent.lifecycle, parent.tombstoned_at
                FROM rockdev.development_place_containers AS parent
                WHERE parent.id = boulder.parent_place_id
                UNION ALL
                SELECT parent.id, parent.parent_id, parent.lifecycle, parent.tombstoned_at
                FROM rockdev.development_place_containers AS parent
                JOIN ancestors AS child ON parent.id = child.parent_id
              )
              SELECT bool_or(id = binding.area_place_id) AS inside_area,
                     bool_and(tombstoned_at IS NULL AND lifecycle NOT IN ('BUSTED','ARCHIVED'))
                       AS ancestor_valid
              FROM ancestors
            ) AS hierarchy ON hierarchy.inside_area
            LEFT JOIN rockdev.manual_boulder_feature_evidence AS evidence
              ON evidence.boulder_id = boulder.id
             AND evidence.geometry_revision = boulder.geometry_revision
             AND evidence.area_binding_id = binding.id
             AND evidence.source_release_id = binding.source_release_id
            WHERE true ${excludeProcessed ? "AND evidence.id IS NULL ORDER BY binding.bound_at, boulder.created_at, boulder.id LIMIT 1" : ""}`;
  }

  private presentManualBoulderWork(row: {
    boulder_id: string; geometry_revision: string;
    creation_origin: "DIRECT" | "MERGIN" | "DETECTOR"; location: string | null;
    ancestor_valid: boolean; area_binding_id: string; area_place_id: string;
    area_geometry_revision: string; source_release_id: string;
    analysis_file_name: string; analysis_object_key: string; analysis_sha256: string;
    analysis_byte_size: string; aoi_file_name: string; aoi_object_key: string;
    aoi_sha256: string; aoi_byte_size: string;
  }): RockdevManualBoulderExtractionWork {
    const workId = deterministicUuid(
      `${row.boulder_id}:${row.geometry_revision}:${row.area_binding_id}:${row.source_release_id}`,
      "manual-boulder-extraction-work",
    );
    const value = {
      schemaVersion: 1 as const,
      contract: "topomare.rockdev.manual-boulder-extraction-work.v1" as const,
      workId,
      boulderId: row.boulder_id,
      geometryRevision: Number(row.geometry_revision),
      creationOrigin: row.creation_origin,
      location: row.location === null ? null : JSON.parse(row.location),
      ancestorValid: row.ancestor_valid,
      areaBindingId: row.area_binding_id,
      areaPlaceId: row.area_place_id,
      areaGeometryRevision: Number(row.area_geometry_revision),
      sourceReleaseId: row.source_release_id,
      analysisCog: {
        kind: "LIDAR_COG" as const, fileName: row.analysis_file_name,
        objectKey: row.analysis_object_key, sha256: row.analysis_sha256,
        byteSize: Number(row.analysis_byte_size),
      },
      landAoi: {
        kind: "LAND_AOI" as const, fileName: row.aoi_file_name,
        objectKey: row.aoi_object_key, sha256: row.aoi_sha256,
        byteSize: Number(row.aoi_byte_size),
      },
    };
    return RockdevManualBoulderExtractionWorkSchema.parse({
      ...value,
      workSha256: sha256Canonical(value),
    });
  }

  async recordJobEvent(input: RockdevDetectorGenerationJobEvent): Promise<{ replayed: boolean }> {
    const event = RockdevDetectorGenerationJobEventSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('rockdev:detector-tuning-basis',0))");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:detector-generation-job:${event.jobId}`,
      ]);
      const job = await this.jobById(client, event.jobId);
      if (!job) throw new RockdevDetectorGenerationError("job_not_found", "detector job was not found");
      const existing = await client.query<{ job_id: string; state: string; detail: unknown; occurred_at: Date }>(
        `SELECT job_id, state::text, detail, occurred_at
         FROM rockdev.detector_job_status_events_v4 WHERE event_id = $1`,
        [event.eventId],
      );
      if (existing.rows[0]) {
        const retained = existing.rows[0];
        if (retained.job_id !== event.jobId || retained.state !== event.state ||
            canonicalJson(retained.detail) !== canonicalJson(event.detail) ||
            retained.occurred_at.getTime() !== Date.parse(event.occurredAt)) {
          throw new RockdevDetectorGenerationError("job_conflict", "job event UUID conflicts");
        }
        await client.query("COMMIT");
        return { replayed: true };
      }
      if (["COMPLETED", "FAILED", "CANCELLED"].includes(job.state)) {
        throw new RockdevDetectorGenerationError("job_terminal", "detector job is already terminal");
      }
      const transitionAllowed =
        (job.state === "QUEUED" && ["RUNNING", "FAILED", "CANCELLED"].includes(event.state)) ||
        (job.state === "RUNNING" && ["FAILED", "CANCELLED"].includes(event.state));
      if (!transitionAllowed) {
        throw new RockdevDetectorGenerationError(
          "job_conflict",
          `detector job cannot transition from ${job.state} to ${event.state}`,
        );
      }
      await client.query(
        `INSERT INTO rockdev.detector_job_status_events_v4
           (event_id, job_id, state, detail, occurred_at)
         VALUES ($1, $2, $3::rockdev.detector_v4_job_state, $4::jsonb, $5)`,
        [event.eventId, event.jobId, event.state, JSON.stringify(event.detail), event.occurredAt],
      );
      await client.query("COMMIT");
      return { replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async importRun(input: RockdevDetectorRunV4): Promise<{
    runId: string;
    candidateCount: number;
    receiptSha256: string;
    comparison?: RockdevDetectorShadowComparison;
    automaticBatch?: RockdevDetectorAutoCreationBatch;
    replayed: boolean;
  }> {
    const run = RockdevDetectorRunV4Schema.parse(input);
    if (sha256Canonical(run.candidates) !== run.candidatesSha256 ||
        sha256Canonical(withoutReceiptDigest(run)) !== run.receiptSha256) {
      throw new RockdevDetectorGenerationError(
        "run_integrity_mismatch",
        "v4 detector run candidates or receipt differ from their canonical digest",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-basis',0))");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:detector-generation-job:${run.jobId}`,
      ]);
      const existing = await client.query<{ receipt_sha256: string; candidate_count: number }>(
        `SELECT receipt_sha256, candidate_count FROM rockdev.detector_runs_v4 WHERE id = $1`,
        [run.runId],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].receipt_sha256 !== run.receiptSha256) {
          throw new RockdevDetectorGenerationError("run_conflict", "run UUID is bound to another receipt");
        }
        const comparison = await this.comparisonForRun(client, run.runId);
        const batch = (await client.query<{ response: unknown }>(`SELECT response FROM rockdev.detector_auto_creation_batches_v4
          WHERE run_id=$1 AND actor_service='rockdev.terrain-detector-worker'`,[run.runId])).rows[0];
        const automaticBatch = batch ? RockdevDetectorAutoCreationBatchSchema.parse({ ...(batch.response as object), replayed: true }) : undefined;
        await client.query("COMMIT");
        return {
          runId: run.runId,
          candidateCount: existing.rows[0].candidate_count,
          receiptSha256: run.receiptSha256,
          ...(comparison ? { comparison } : {}),
          ...(automaticBatch ? { automaticBatch } : {}),
          replayed: true,
        };
      }
      const job = await this.jobById(client, run.jobId);
      if (!job) throw new RockdevDetectorGenerationError("job_not_found", "detector job was not found");
      const retainedJob = RockdevTerrainDetectorJobV4Schema.parse(job.job);
      if (run.jobId !== retainedJob.jobId || run.mode !== retainedJob.mode ||
          canonicalJson(run.binding) !== canonicalJson(retainedJob.binding)) {
        throw new RockdevDetectorGenerationError("run_conflict", "run differs from its immutable queued job");
      }
      if (job.state !== "RUNNING") {
        throw new RockdevDetectorGenerationError("job_conflict", "v4 detector run requires a running job");
      }
      const areaBinding = (await client.query<{ area_binding_id: string }>(
        "SELECT area_binding_id FROM rockdev.detector_jobs_v4 WHERE id=$1", [run.jobId])).rows[0]!;
      const model = run.binding.modelVersion ? await this.currentModel(client, areaBinding.area_binding_id,
        run.mode === "AUTO_CREATE", run.binding.modelVersion) : undefined;
      if (run.mode === "AUTO_CREATE" && (!model || model.model_sha256 !== run.binding.modelSha256)) {
        throw new RockdevDetectorGenerationError("eligible_model_required", "automatic run's frozen CNN release is no longer eligible");
      }
      const separation = await this.profileSeparation(client, run.binding.profileId);
      for (const [index, candidate] of run.candidates.entries()) {
        const expectedNms = sha256Canonical({
          rank: index + 1,
          candidateId: candidate.candidateId,
          minimumSeparationMetres: separation,
        });
        if (candidate.nms.rank !== index + 1 || candidate.nms.evidenceSha256 !== expectedNms) {
          throw new RockdevDetectorGenerationError("run_integrity_mismatch", "candidate NMS evidence is invalid");
        }
      }
      await client.query(
        `INSERT INTO rockdev.detector_runs_v4 (
           id, job_id, profile_id, profile_digest, algorithm, candidate_count,
           candidates_sha256, receipt, receipt_sha256, generated_at
         ) VALUES ($1, $2, $3, $4, 'CLIFF_TOE_APRON_V1', $5, $6, $7::jsonb, $8, $9)`,
        [run.runId, run.jobId, run.binding.profileId, run.binding.profileDigest,
          run.candidates.length, run.candidatesSha256, JSON.stringify(run), run.receiptSha256,
          run.generatedAt],
      );
      for (const [index, candidate] of run.candidates.entries()) {
        const evidenceSha256 = sha256Canonical(candidate);
        await client.query(
          `INSERT INTO rockdev.detector_candidates_v4 (
             id, run_id, candidate_kind, location, footprint, profile_id, profile_digest,
             component_scores, weighted_score, source_cliff_evidence,
             descent_trace_summary, descent_trace_sha256, landing_evidence,
             nearest_way_id, nearest_way_class, nearest_way_access,
             nearest_way_distance_metres, reason_codes, candidate_evidence_sha256
           ) VALUES (
             $1, $2, 'CLIFF_TOE', ST_SetSRID(ST_GeomFromGeoJSON($3), 4326),
             ST_SetSRID(ST_GeomFromGeoJSON($4), 4326), $5, $6, $7::jsonb, $8,
             $9::jsonb, $10::jsonb, $11, $12::jsonb, $13, $14, $15, $16, $17, $18
           )`,
          [candidate.candidateId, run.runId, JSON.stringify(candidate.location),
            JSON.stringify(candidate.footprint), candidate.profileId, candidate.profileDigest,
            JSON.stringify(candidate.componentScores), candidate.weightedScore,
            JSON.stringify(candidate.sourceCliff), JSON.stringify(candidate.descent),
            candidate.descent.traceSha256, JSON.stringify(candidate.landing),
            candidate.nearestWay?.wayId ?? null, candidate.nearestWay?.highwayClass ?? null,
            candidate.nearestWay?.access ?? null, candidate.nearestWay?.distanceMetres ?? null,
            candidate.reasonCodes, evidenceSha256],
        );
        await client.query(
          `INSERT INTO rockdev.detector_candidate_generation_evidence (
             candidate_id, source_component_cells_sha256, d8_trace_cells_sha256,
             landing_patch_cells_sha256, nms_rank, nms_evidence_sha256
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [candidate.candidateId, candidate.sourceCliff.cellsSha256,
            candidate.descent.traceSha256, candidate.landing.patchCellsSha256,
            candidate.nms.rank, candidate.nms.evidenceSha256],
        );
        await client.query(
          `INSERT INTO rockdev.detector_candidate_features_v4 (
             candidate_id, slope, roughness, local_relief, curvature, feature_sha256
           ) VALUES ($1, $2::double precision[], $3::double precision[],
                     $4::double precision[], $5::double precision[], $6)`,
          [candidate.candidateId, candidate.terrainChannels.slope,
            candidate.terrainChannels.roughness, candidate.terrainChannels.localRelief,
            candidate.terrainChannels.curvature, sha256Canonical(candidate.terrainChannels)],
        );
      }
      if (model && model.model_sha256 === run.binding.modelSha256) {
        for (const candidate of run.candidates) {
          const scores = rockdevDetectorScores(model.model, candidate.terrainChannels);
          await client.query(`INSERT INTO rockdev.detector_candidate_model_scores_v4
            (candidate_id,training_receipt_id,heuristic_score,model_score,ensemble_score) VALUES($1,$2,$3,$4,$5)`,
          [candidate.candidateId,model.training_receipt_id,scores.heuristicScore,scores.modelScore,scores.ensembleScore]);
        }
      }
      const automaticBatch = run.mode === "AUTO_CREATE" ? await this.createAutomaticBatch(client, run,
        { kind: "SERVICE", name: "rockdev.terrain-detector-worker" },
        { mutationId: deterministicUuid(run.runId, "automatic-initial-batch"), reason: "Initial automatic run batch" }) : undefined;
      await client.query(
        `INSERT INTO rockdev.detector_job_status_events_v4
           (event_id, job_id, state, detail, occurred_at)
         VALUES ($1, $2, 'COMPLETED', $3::jsonb, $4)`,
        [randomUUID(), run.jobId, JSON.stringify({ runId: run.runId, candidateCount: run.candidates.length }),
          run.generatedAt],
      );
      const tuningPair = (await client.query(`SELECT 1 FROM rockdev.detector_tuning_paired_validations
        WHERE incumbent_job_id=$1 OR challenger_job_id=$1 LIMIT 1`, [run.jobId])).rowCount;
      if (!tuningPair) await this.activateRunModel(client, run);
      // Paired comparisons are recorded only after both exact runs are checked.
      const comparison = run.mode === "SHADOW" && !tuningPair ? await this.createComparison(client,
        { runId: run.runId, binding: run.binding, candidateCount: run.candidates.length }) : undefined;
      await this.audit(client, {
        actorService: "rockdev.terrain-detector-worker",
        action: "detector.generation.run_imported",
        targetId: run.runId,
        detail: { jobId: run.jobId, receiptSha256: run.receiptSha256,
          candidateCount: run.candidates.length },
      });
      await client.query("COMMIT");
      return {
        runId: run.runId,
        candidateCount: run.candidates.length,
        receiptSha256: run.receiptSha256,
        ...(comparison ? { comparison } : {}),
        ...(automaticBatch ? { automaticBatch } : {}),
        replayed: false,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async continueAutomaticRun(actorUserId: string, runId: string, input: RockdevDetectorAutoCreationRequest): Promise<RockdevDetectorAutoCreationBatch> {
    const request = RockdevDetectorAutoCreationRequestSchema.parse(input);
    const actor = RockdevActorSchema.parse({ kind: "PLATFORM_USER", subject: actorUserId });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-basis',0))");
      const row = (await client.query<{ header: object }>(`SELECT receipt-'candidates' AS header
        FROM rockdev.detector_runs_v4 WHERE id=$1`,[runId])).rows[0];
      if (!row) throw new RockdevDetectorGenerationError("job_not_found", "current automatic run was not found");
      const run = RockdevDetectorRunV4Schema.parse({ ...row.header, candidates: [] });
      if (run.mode !== "AUTO_CREATE") throw new RockdevDetectorGenerationError("job_conflict", "only automatic runs can be continued");
      const result = await this.createAutomaticBatch(client,run,actor,request);
      await client.query("COMMIT");
      return result;
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  private async createAutomaticBatch(client: PoolClient, run: RockdevDetectorRunV4, actor: RockdevActor,
    request: RockdevDetectorAutoCreationRequest): Promise<RockdevDetectorAutoCreationBatch> {
    const requestSha256 = sha256Canonical({ runId: run.runId, request });
    const user = actor.kind === "PLATFORM_USER" ? actor.subject : null;
    const service = actor.kind === "SERVICE" ? actor.name : null;
    const replay = (await client.query<{ request_sha256: string; response: object }>(`
      SELECT request_sha256,response FROM rockdev.detector_auto_creation_batches_v4
      WHERE mutation_id=$1 AND (actor_user_id=$2 OR actor_service=$3)`,[request.mutationId,user,service])).rows[0];
    if (replay) {
      if (replay.request_sha256 !== requestSha256) throw new RockdevDetectorGenerationError("run_conflict", "automatic batch mutation is bound to different input");
      return RockdevDetectorAutoCreationBatchSchema.parse({ ...replay.response, replayed: true });
    }
    const area = (await client.query<{ id: string; depth: number; area_binding_id: string; projection_actor_user_id: string | null }>(`
      WITH RECURSIVE ancestors AS (
        SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=$1
        UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at
        FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id)
      SELECT area.id,area.depth,job.area_binding_id,coalesce(job.queued_by,shadow.queued_by) AS projection_actor_user_id
      FROM rockdev.detector_jobs_v4 job
      JOIN rockdev.detector_training_receipts_v2 receipt ON receipt.model_version=job.model_version
      JOIN rockdev.detector_model_activations_v4 activation ON activation.area_binding_id=job.area_binding_id AND activation.training_receipt_id=receipt.id
      JOIN rockdev.detector_runs_v4 shadow_run ON shadow_run.id=activation.shadow_run_id
      JOIN rockdev.detector_jobs_v4 shadow ON shadow.id=shadow_run.job_id
      JOIN rockdev.detector_area_bindings binding ON binding.id=job.area_binding_id
      JOIN rockdev.detector_source_registrations_v2 source ON source.id=job.source_registration_id
      JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
      WHERE job.id=$2 AND source.approved_at IS NOT NULL AND area.geometry_revision=binding.area_geometry_revision
        AND area.depth<31 AND NOT EXISTS(SELECT 1 FROM ancestors WHERE lifecycle IN ('BUSTED','ARCHIVED') OR tombstoned_at IS NOT NULL)`,
    [run.binding.areaPlaceId,run.jobId])).rows[0];
    if (!area || !area.projection_actor_user_id) throw new RockdevDetectorGenerationError("source_binding_unapproved", "automatic run's Area, ancestry or authenticated publication requester is no longer available");
    const model = run.binding.modelVersion ? await this.currentModel(client,area.area_binding_id,true,run.binding.modelVersion) : undefined;
    if (!model || model.model_sha256 !== run.binding.modelSha256) {
      throw new RockdevDetectorGenerationError("eligible_model_required", "automatic run's frozen CNN release is no longer eligible");
    }
    const batchId = randomUUID(), createdSectorIds: string[] = [];
    let suppressedCount = 0;
    const pending = (await client.query<{ id: string; longitude: number; latitude: number }>(`
      SELECT candidate.id,ST_X(candidate.location) AS longitude,ST_Y(candidate.location) AS latitude
      FROM rockdev.detector_candidates_v4 candidate
      JOIN rockdev.detector_candidate_model_scores_v4 score ON score.candidate_id=candidate.id AND score.passes_gate
      WHERE candidate.run_id=$1 AND NOT EXISTS (SELECT 1 FROM rockdev.detector_candidate_decisions_v4 decision WHERE decision.candidate_id=candidate.id)
      ORDER BY score.ensemble_score DESC,candidate.id LIMIT 10000`,[run.runId])).rows;
    for (const candidate of pending) {
      if (createdSectorIds.length >= 100) break;
      const blocked = (await client.query<{ decision: string; target_id: string }>(`
        WITH point AS (SELECT ST_SetSRID(ST_Point($1,$2),4326) AS geometry), reasons AS (
          SELECT 0 AS priority,'OUTSIDE_AREA' AS decision,area.id AS target_id FROM rockdev.development_place_containers area,point
            WHERE area.id=$3 AND NOT ST_Covers(area.footprint,point.geometry)
          UNION ALL SELECT 1,'SUPPRESSED_FIELD_NEGATIVE',label.candidate_id FROM rockdev.detector_resolved_labels_v4 label
            JOIN rockdev.detector_candidates_v4 candidate ON candidate.id=label.candidate_id CROSS JOIN point
            WHERE label.label='NEGATIVE' AND label.review_policy_version=2 AND ST_DWithin(candidate.location::geography,point.geometry::geography,250)
          UNION ALL SELECT 2,'SUPPRESSED_BUSTED',place.id FROM rockdev.development_place_containers place,point
            WHERE (place.lifecycle='BUSTED' OR EXISTS (SELECT 1 FROM rockdev.place_actions action WHERE action.target_place_id=place.id
              AND action.action_kind='LIFECYCLE_TRANSITION' AND (action.response_snapshot->>'lifecycle'='BUSTED' OR action.response_snapshot->>'to'='BUSTED')))
              AND ST_DWithin(place.footprint::geography,point.geometry::geography,250)
          UNION ALL SELECT 3,'SUPPRESSED_EXISTING',place.id FROM rockdev.development_place_containers place,point
            WHERE place.kind='SECTOR' AND place.tombstoned_at IS NULL AND place.lifecycle<>'ARCHIVED'
              AND ST_DWithin(place.footprint::geography,point.geometry::geography,250)
          UNION ALL SELECT 3,'SUPPRESSED_EXISTING',boulder.id FROM rockdev.boulders boulder,point
            WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND ST_DWithin(boulder.location::geography,point.geometry::geography,250)
          UNION ALL SELECT 4,'SUPPRESSED_PROMOTED',decision.candidate_id FROM rockdev.detector_candidate_decisions_v4 decision
            JOIN rockdev.detector_candidates_v4 candidate ON candidate.id=decision.candidate_id CROSS JOIN point
            WHERE decision.decision='CREATED' AND ST_DWithin(candidate.location::geography,point.geometry::geography,250))
        SELECT decision,target_id FROM reasons ORDER BY priority,target_id LIMIT 1`,[candidate.longitude,candidate.latitude,area.id])).rows[0];
      let sectorId: string | null = null;
      if (blocked) suppressedCount++;
      else {
        sectorId = await this.createAutomaticSector(client,run,{...area,projection_actor_user_id:area.projection_actor_user_id},candidate);
        createdSectorIds.push(sectorId);
      }
      await client.query(`INSERT INTO rockdev.detector_candidate_decisions_v4(candidate_id,batch_id,decision,sector_id,detail)
        VALUES($1,$2,$3,$4,$5::jsonb)`,[candidate.id,batchId,blocked?.decision ?? "CREATED",sectorId,
        JSON.stringify({ radiusMetres: 250, ...(blocked ? { targetId: blocked.target_id } : {}) })]);
    }
    const response = RockdevDetectorAutoCreationBatchSchema.parse({ batchId,runId:run.runId,actor,createdSectorIds,
      suppressedCount,remainingCount:pending.length-createdSectorIds.length-suppressedCount,replayed:false });
    await client.query(`INSERT INTO rockdev.detector_auto_creation_batches_v4
      (id,run_id,mutation_id,actor_user_id,actor_service,request_sha256,response,promoted_count) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
    [batchId,run.runId,request.mutationId,user,service,requestSha256,JSON.stringify(response),createdSectorIds.length]);
    await this.audit(client,{ ...(user ? { actorUserId:user } : { actorService:service! }), action:"detector.generation.automatic_batch_created",
      targetId:batchId,detail:{ ...response, reason:request.reason, promotionLimit:100 } });
    return response;
  }

  private async createAutomaticSector(client: PoolClient, run: RockdevDetectorRunV4, area: { id: string; depth: number; projection_actor_user_id: string },
    candidate: { id: string; longitude: number; latitude: number }): Promise<string> {
    const sectorId = deterministicUuid(candidate.id,"automatic-sector-v4"), name = `Potential cliff-toe ${candidate.id.slice(0,8)}`;
    const basis = { origin:"DETECTOR",candidateId:candidate.id,runId:run.runId,modelVersion:run.binding.modelVersion,
      profileId:run.binding.profileId,profileDigest:run.binding.profileDigest,radiusMetres:25,projectionActor:{kind:"PLATFORM_USER",subject:area.projection_actor_user_id} };
    const createdAt = (await client.query<{ created_at: Date }>(`INSERT INTO rockdev.development_place_containers
      (id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by_service,projection_actor_user_id)
      VALUES($1,'SECTOR',$2,$3,$4,'POTENTIAL_UNVISITED',ST_SetSRID(ST_Point($5,$6),4326),
        ST_Buffer(ST_SetSRID(ST_Point($5,$6),4326)::geography,25)::geometry,'PROVISIONAL','DIRECT','rockdev.terrain-detector-worker',$7) RETURNING created_at`,
    [sectorId,area.id,area.depth+1,name,candidate.longitude,candidate.latitude,area.projection_actor_user_id])).rows[0]!.created_at;
    await client.query(`INSERT INTO rockdev.place_geometry_revisions
      (id,place_id,geometry_revision,label_point,footprint,footprint_mode,basis,basis_sha256,actor_service,recorded_at)
      SELECT $1,id,1,label_point,footprint,footprint_mode,$2::jsonb,$3,'rockdev.terrain-detector-worker',$4
      FROM rockdev.development_place_containers WHERE id=$5`,
    [deterministicUuid(sectorId,"automatic-sector-geometry"),JSON.stringify(basis),sha256Canonical(basis),createdAt,sectorId]);
    const snapshot = { placeId:sectorId,kind:"SECTOR",parentId:area.id,name,lifecycle:"POTENTIAL_UNVISITED",
      aggregateRevision:1,geometryRevision:1,source:"DIRECT",candidateId:candidate.id };
    await client.query(`INSERT INTO rockdev.place_actions(id,mutation_id,action_kind,target_place_id,actor_service,
      request_sha256,response_snapshot,aggregate_revision,occurred_at)
      VALUES($1,$2,'CONTAINER_CREATED',$3,'rockdev.terrain-detector-worker',$4,$5::jsonb,1,$6)`,
    [deterministicUuid(sectorId,"automatic-create-action"),deterministicUuid(sectorId,"automatic-create-mutation"),
      sectorId,sha256Canonical(basis),JSON.stringify(snapshot),createdAt]);
    const revision = Number((await client.query<{ aggregate_revision: string }>(`UPDATE rockdev.development_place_containers
      SET aggregate_revision=aggregate_revision+1 WHERE id=$1 RETURNING aggregate_revision`,[area.id])).rows[0]!.aggregate_revision);
    await client.query(`INSERT INTO rockdev.place_actions(id,mutation_id,action_kind,target_place_id,actor_service,
      request_sha256,response_snapshot,previous_aggregate_revision,aggregate_revision,occurred_at)
      VALUES($1,$2,'CHILD_SET_CHANGED',$3,'rockdev.terrain-detector-worker',$4,$5::jsonb,$6,$7,$8)`,
    [deterministicUuid(sectorId,"automatic-child-action"),deterministicUuid(sectorId,"automatic-child-mutation"),area.id,
      sha256Canonical({sectorId,areaPlaceId:area.id}),JSON.stringify({placeId:area.id,childId:sectorId,aggregateRevision:revision}),revision-1,revision,createdAt]);
    await this.audit(client,{actorService:"rockdev.terrain-detector-worker",action:"detector.generation.sector_created",
      targetId:sectorId,detail:{...basis,parentId:area.id,lifecycle:"POTENTIAL_UNVISITED"}});
    return sectorId;
  }

  private profileSelect(): string {
    return `SELECT profile.id, profile.base_profile_id, binding.area_place_id,
                   binding.area_geometry_revision, binding.source_release_id,
                   registration.source_manifest_sha256, profile.name, profile.configuration,
                   profile.configuration_sha256, profile.change_reason,
                   profile.created_by, profile.created_by_service, profile.created_at
            FROM rockdev.detector_generation_profiles AS profile
            JOIN rockdev.detector_area_bindings AS binding ON binding.id = profile.area_binding_id
            JOIN rockdev.detector_source_registrations_v2 AS registration
              ON registration.id = profile.source_registration_id`;
  }

  private async profileRow(client: Queryable, profileId: string): Promise<ProfileRow | undefined> {
    return (await client.query<ProfileRow>(`${this.profileSelect()} WHERE profile.id = $1`, [profileId])).rows[0];
  }

  private presentProfile(row: ProfileRow): RockdevDetectorGenerationProfile {
    return RockdevDetectorGenerationProfileSchema.parse({
      schemaVersion: 2,
      contract: "topomare.rockdev.detector-generation-profile.v2",
      profileId: row.id,
      name: row.name,
      baseProfileId: row.base_profile_id,
      areaPlaceId: row.area_place_id,
      areaGeometryRevision: Number(row.area_geometry_revision),
      sourceReleaseId: row.source_release_id,
      sourceManifestSha256: row.source_manifest_sha256,
      configuration: row.configuration,
      configurationSha256: row.configuration_sha256,
      changeReason: row.change_reason,
      createdBy: detectorActor(row.created_by, row.created_by_service),
      createdAt: row.created_at.toISOString(),
    });
  }

  private async activeForArea(client: Queryable, areaPlaceId: string): Promise<{
    profile_id: string; activation_revision: string;
  } | undefined> {
    return (await client.query<{ profile_id: string; activation_revision: string }>(
      `SELECT activation.profile_id, activation.activation_revision
       FROM rockdev.detector_generation_activations AS activation
       JOIN rockdev.detector_area_bindings AS binding ON binding.id = activation.area_binding_id
       WHERE binding.area_place_id = $1
       ORDER BY activation.activation_revision DESC, activation.activated_at DESC LIMIT 1`,
      [areaPlaceId],
    )).rows[0];
  }

  private async areaBindingId(client: Queryable, profileId: string): Promise<string> {
    const result = await client.query<{ area_binding_id: string }>(
      "SELECT area_binding_id FROM rockdev.detector_generation_profiles WHERE id = $1",
      [profileId],
    );
    return result.rows[0]!.area_binding_id;
  }

  private presentActivation(row: {
    id: string; profile_id: string; profile_digest: string; previous_profile_id: string | null;
    activation_revision: string; shadow_comparison_id: string | null; reason: string;
    activated_by: string | null; activated_by_service?: string | null; activated_at: Date;
  }, replayed: boolean): RockdevDetectorGenerationActivation {
    return RockdevDetectorGenerationActivationSchema.parse({
      activationId: row.id,
      profileId: row.profile_id,
      profileDigest: row.profile_digest,
      previousProfileId: row.previous_profile_id,
      activationRevision: Number(row.activation_revision),
      shadowComparisonId: row.shadow_comparison_id,
      reason: row.reason,
      activatedBy: detectorActor(row.activated_by, row.activated_by_service ?? null),
      activatedAt: row.activated_at.toISOString(),
      replayed,
    });
  }

  private jobSelect(): string {
    return `SELECT job.id, job.mutation_id, job.request_sha256,
                   job.mode::text, job.job, job.job_sha256,
                   job.queued_by, job.queued_by_service, job.queued_at,
                   latest.state::text
            FROM rockdev.detector_jobs_v4 AS job
            JOIN LATERAL (
              SELECT state FROM rockdev.detector_job_status_events_v4
              WHERE job_id = job.id ORDER BY occurred_at DESC, id DESC LIMIT 1
            ) AS latest ON true`;
  }

  private async jobById(client: Queryable, jobId: string): Promise<JobRow | undefined> {
    return (await client.query<JobRow>(`${this.jobSelect()} WHERE job.id = $1`, [jobId])).rows[0];
  }

  private async jobByMutation(client: Queryable, actor: string, mutation: string): Promise<JobRow | undefined> {
    return (await client.query<JobRow>(
      `${this.jobSelect()} WHERE job.queued_by = $1 AND job.mutation_id = $2`,
      [actor, mutation],
    )).rows[0];
  }

  private presentJob(row: JobRow, replayed: boolean): RockdevDetectorGenerationJobResponse {
    return RockdevDetectorGenerationJobResponseSchema.parse({
      jobId: row.id,
      mode: row.mode,
      state: row.state,
      jobSha256: row.job_sha256,
      job: row.job,
      queuedBy: detectorActor(row.queued_by, row.queued_by_service),
      replayed,
    });
  }

  private async currentModel(client: Queryable, areaBindingId: string, activeOnly: boolean, version?: string) {
    const row = (await client.query<{ version: string; model_sha256: string; training_receipt_id: string;
      receipt_sha256: string; model: unknown; receipt: unknown }>(`
      SELECT model.* FROM rockdev.current_detector_cnn_releases model
      WHERE model.area_binding_id=$1 AND ($2::text IS NULL OR model.version=$2)
        AND (NOT $3::boolean OR EXISTS (SELECT 1 FROM rockdev.detector_model_activations_v4 activation
          WHERE activation.area_binding_id=model.area_binding_id AND activation.training_receipt_id=model.training_receipt_id))
      ORDER BY model.published_at DESC,model.training_receipt_id DESC LIMIT 1`, [areaBindingId, version ?? null, activeOnly])).rows[0];
    if (!row) return undefined;
    const model = RockdevCompactCnnModelSchema.parse(row.model), receipt = RockdevDetectorTrainingReceiptSchema.parse(row.receipt);
    if (sha256Canonical(model) !== row.model_sha256 || sha256Canonical(receipt) !== row.receipt_sha256 ||
        receipt.modelSha256 !== row.model_sha256 || receipt.modelVersion !== row.version || model.modelVersion !== row.version) {
      throw new RockdevDetectorGenerationError("run_integrity_mismatch", "retained CNN release evidence differs from its digest");
    }
    return { ...row, model, receipt };
  }

  private async activateRunModel(client: PoolClient, run: RockdevDetectorRunV4): Promise<void> {
    if (run.mode !== "SHADOW" || !run.binding.modelVersion) return;
    const profile = await this.profileRow(client, run.binding.profileId);
    const bound = (await client.query<{ area_binding_id: string; source_registration_id: string }>(`
      SELECT job.area_binding_id,job.source_registration_id FROM rockdev.detector_jobs_v4 job
      JOIN rockdev.detector_area_bindings binding ON binding.id=job.area_binding_id
      JOIN rockdev.detector_source_registrations_v2 source ON source.id=job.source_registration_id
      JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
      WHERE job.id=$1 AND source.approved_at IS NOT NULL AND area.geometry_revision=binding.area_geometry_revision
        AND area.lifecycle NOT IN ('BUSTED','ARCHIVED') AND area.tombstoned_at IS NULL`, [run.jobId])).rows[0];
    if (!profile || !bound) return; // Retain a late shadow as evidence, without authorizing new work.
    const model = await this.currentModel(client, bound.area_binding_id, false, run.binding.modelVersion);
    if (!model || model.model_sha256 !== run.binding.modelSha256 ||
        model.receipt.holdout.predictedPositives < 100 || model.receipt.holdout.precision < 0.75) return;
    const activationId = deterministicUuid(`${bound.area_binding_id}:${model.training_receipt_id}`, "cnn-activation-v4");
    const inserted = await client.query(`INSERT INTO rockdev.detector_model_activations_v4
      (id,area_binding_id,training_receipt_id,shadow_run_id,actor_service)
      VALUES($1,$2,$3,$4,'rockdev.terrain-detector-worker') ON CONFLICT(area_binding_id,training_receipt_id) DO NOTHING`,
    [activationId,bound.area_binding_id,model.training_receipt_id,run.runId]);
    if (!inserted.rowCount) return;
    const active = await this.activeForArea(client, run.binding.areaPlaceId);
    const activeProfile = active ? await this.profileRow(client, active.profile_id) : undefined;
    let automaticJobId: string | null = null;
    if (activeProfile && activeProfile.area_geometry_revision === profile.area_geometry_revision &&
        activeProfile.source_release_id === profile.source_release_id && activeProfile.source_manifest_sha256 === profile.source_manifest_sha256) {
      automaticJobId = await this.insertJob(client, { actor: { kind: "SERVICE", name: "rockdev.terrain-detector-worker" },
        mutationId: activationId, requestSha256: sha256Canonical({ activationId, profileId: activeProfile.id }), mode: "AUTO_CREATE",
        profile: activeProfile, areaBindingId: bound.area_binding_id, sourceRegistrationId: bound.source_registration_id,
        sourceArtifactDigests: run.binding.sourceArtifactDigests, model, queuedAt: new Date().toISOString(),
        reason: "Independent CNN shadow passed the retained holdout gate" });
    }
    await this.audit(client, { actorService: "rockdev.terrain-detector-worker", action: "detector.generation.model_activated",
      targetId: activationId, detail: { runId: run.runId, modelVersion: model.version, trainingReceiptId: model.training_receipt_id,
        predictedPositives: model.receipt.holdout.predictedPositives, precision: model.receipt.holdout.precision, automaticJobId } });
  }

  private async profileSeparation(client: Queryable, profileId: string): Promise<number> {
    const result = await client.query<{ separation: number }>(
      `SELECT (configuration->>'minimumCandidateSeparationMetres')::double precision AS separation
       FROM rockdev.detector_generation_profiles WHERE id = $1`,
      [profileId],
    );
    return result.rows[0]!.separation;
  }

  async createPairedTuningComparison(client: PoolClient, pairId: string, holdout: { precision: number; recall: number; sampleSize: number }): Promise<RockdevDetectorShadowComparison> {
    const pair = (await client.query<{ active_run_id: string; active_profile_id: string; header: Record<string, unknown>; candidate_count: number }>(`
      SELECT incumbent.id AS active_run_id,incumbent.profile_id AS active_profile_id,
        challenger.receipt-'candidates' AS header,challenger.candidate_count
      FROM rockdev.detector_tuning_paired_validations pair
      JOIN rockdev.detector_runs_v4 incumbent ON incumbent.job_id=pair.incumbent_job_id
      JOIN rockdev.detector_runs_v4 challenger ON challenger.job_id=pair.challenger_job_id WHERE pair.id=$1`, [pairId])).rows[0];
    if (!pair) throw new RockdevDetectorGenerationError("run_conflict", "paired shadow results are missing");
    const header = RockdevDetectorRunV4Schema.parse({ ...pair.header, candidates: [] });
    return this.createComparison(client, { runId: header.runId, binding: header.binding, candidateCount: pair.candidate_count },
      { pairId, activeRunId: pair.active_run_id, activeProfileId: pair.active_profile_id, holdout });
  }

  private async createComparison(
    client: PoolClient,
    run: Pick<RockdevDetectorRunV4, "runId" | "binding"> & { candidateCount: number },
    paired?: { pairId: string; activeRunId: string; activeProfileId: string; holdout: { precision: number; recall: number; sampleSize: number } },
  ): Promise<RockdevDetectorShadowComparison> {
    const active = paired ? { profile_id: paired.activeProfileId } : await this.activeForArea(client, run.binding.areaPlaceId);
    const activeRun = paired ? { id: paired.activeRunId } : active ? (await client.query<{ id: string }>(
      `SELECT incumbent.id
       FROM rockdev.detector_runs_v4 AS incumbent
       JOIN rockdev.detector_jobs_v4 AS job ON job.id = incumbent.job_id
       JOIN rockdev.detector_generation_profiles AS profile
         ON profile.id = incumbent.profile_id
       WHERE incumbent.profile_id = $1
         AND job.area_binding_id = profile.area_binding_id
         AND incumbent.id <> $2
       ORDER BY incumbent.generated_at DESC, incumbent.id DESC
       LIMIT 1`,
      [active.profile_id, run.runId],
    )).rows[0] : undefined;
    const currentCandidates = (await client.query<{ id: string; component_scores: RockdevDetectorRunV4["candidates"][number]["componentScores"] }>(`
      SELECT candidate.id,candidate.component_scores FROM rockdev.detector_candidates_v4 candidate
      JOIN rockdev.detector_candidate_generation_evidence evidence ON evidence.candidate_id=candidate.id
      WHERE candidate.run_id=$1 ORDER BY evidence.nms_rank,candidate.id LIMIT 10001`, [run.runId])).rows;
    if (currentCandidates.length !== run.candidateCount) throw new RockdevDetectorGenerationError("run_integrity_mismatch", "shadow candidate evidence is incomplete");
    const activeCandidates = activeRun ? await client.query<{ id: string }>(
      `SELECT candidate.id
       FROM rockdev.detector_candidates_v4 AS candidate
       WHERE candidate.run_id = $1
       ORDER BY candidate.weighted_score DESC, candidate.id
       LIMIT 10000`,
      [activeRun.id],
    ) : { rows: [] as Array<{ id: string }> };
    const differences = activeRun ? await client.query<{
      added_candidate_ids: string[];
      removed_candidate_ids: string[];
      shadow_overlap_count: string;
      active_overlap_count: string;
    }>(`
      SELECT
        ARRAY(
          SELECT shadow.id::text
          FROM rockdev.detector_candidates_v4 AS shadow
          WHERE shadow.run_id = $1 AND NOT EXISTS (
            SELECT 1 FROM rockdev.detector_candidates_v4 AS incumbent
            WHERE incumbent.run_id = $2
              AND ST_DWithin(ST_Transform(shadow.location,3763),
                             ST_Transform(incumbent.location,3763),12)
          ) ORDER BY shadow.id
        ) AS added_candidate_ids,
        ARRAY(
          SELECT incumbent.id::text
          FROM rockdev.detector_candidates_v4 AS incumbent
          WHERE incumbent.run_id = $2 AND NOT EXISTS (
            SELECT 1 FROM rockdev.detector_candidates_v4 AS shadow
            WHERE shadow.run_id = $1
              AND ST_DWithin(ST_Transform(shadow.location,3763),
                             ST_Transform(incumbent.location,3763),12)
          ) ORDER BY incumbent.id
        ) AS removed_candidate_ids,
        (SELECT count(*)::text FROM rockdev.detector_candidates_v4 AS shadow
         WHERE shadow.run_id = $1 AND EXISTS (
           SELECT 1 FROM rockdev.detector_candidates_v4 AS incumbent
           WHERE incumbent.run_id = $2
             AND ST_DWithin(ST_Transform(shadow.location,3763),
                            ST_Transform(incumbent.location,3763),12)
         )) AS shadow_overlap_count,
        (SELECT count(*)::text FROM rockdev.detector_candidates_v4 AS incumbent
         WHERE incumbent.run_id = $2 AND EXISTS (
           SELECT 1 FROM rockdev.detector_candidates_v4 AS shadow
           WHERE shadow.run_id = $1
             AND ST_DWithin(ST_Transform(shadow.location,3763),
                            ST_Transform(incumbent.location,3763),12)
         )) AS active_overlap_count
    `, [run.runId, activeRun.id]) : { rows: [{
      added_candidate_ids: currentCandidates.map(candidate => candidate.id),
      removed_candidate_ids: [],
      shadow_overlap_count: "0",
      active_overlap_count: "0",
    }] };
    const difference = differences.rows[0]!;
    const componentDistributions: Record<string, { minimum: number; maximum: number; mean: number }> = {};
    for (const key of ["sourceSlope", "sourceCurvature", "verticalDrop", "landingGentleness",
      "landingRoughness", "landingRelief", "access"] as const) {
      const values = currentCandidates.map(candidate => candidate.component_scores[key]);
      componentDistributions[key] = values.length === 0
        ? { minimum: 0, maximum: 0, mean: 0 }
        : { minimum: Math.min(...values), maximum: Math.max(...values),
            mean: values.reduce((sum, value) => sum + value, 0) / values.length };
    }
    const manual = await client.query<{ total: string; covered: string }>(
      `SELECT count(*)::text AS total,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM rockdev.detector_candidates_v4 AS candidate
                WHERE candidate.run_id = $1
                  AND ST_DWithin(ST_Transform(candidate.location, 3763),
                    ST_Transform(boulder.location, 3763), 25)
              ))::text AS covered
       FROM rockdev.manual_boulder_feature_evidence AS evidence
       JOIN rockdev.boulders AS boulder ON boulder.id = evidence.boulder_id
       WHERE evidence.eligibility = 'INCLUDED' AND evidence.source_release_id = $2
         AND evidence.area_binding_id = (
           SELECT area_binding_id FROM rockdev.detector_generation_profiles WHERE id = $3
         )`,
      [run.runId, run.binding.sourceReleaseId, run.binding.profileId],
    );
    const totalManual = Number(manual.rows[0]?.total ?? 0);
    const receiptResult = paired || run.binding.modelVersion === null ? { rows: [] as Array<{ receipt: unknown }> }
      : await client.query<{ receipt: unknown }>(`
          SELECT receipt FROM rockdev.detector_training_receipts_v2 WHERE model_version = $1
          LIMIT 1
        `, [run.binding.modelVersion]);
    const trainingReceipt = receiptResult.rows[0]
      ? RockdevDetectorTrainingReceiptSchema.parse(receiptResult.rows[0].receipt)
      : undefined;
    const receiptHoldout = trainingReceipt?.holdout;
    const holdoutPositiveCount = receiptHoldout
      ? receiptHoldout.truePositive + receiptHoldout.falseNegative
      : 0;
    const holdoutSampleSize = receiptHoldout
      ? holdoutPositiveCount + receiptHoldout.trueNegative + receiptHoldout.falsePositive
      : 0;
    const overlapCount = Math.min(
      Number(difference.shadow_overlap_count),
      Number(difference.active_overlap_count),
    );
    const comparisonId = randomUUID();
    const comparisonBase = {
      comparisonId,
      profileId: run.binding.profileId,
      activeProfileId: active?.profile_id ?? null,
      candidateCount: run.candidateCount,
      activeCandidateCount: activeCandidates.rows.length,
      overlapCount,
      componentDistributions,
      manualPositiveCoverage: totalManual === 0 ? 0 : Number(manual.rows[0]!.covered) / totalManual,
      holdout: paired?.holdout ?? {
        precision: receiptHoldout?.precision ?? 0,
        recall: receiptHoldout && holdoutPositiveCount > 0
          ? receiptHoldout.truePositive / holdoutPositiveCount
          : 0,
        sampleSize: holdoutSampleSize,
      },
      addedCandidateIds: difference.added_candidate_ids,
      removedCandidateIds: difference.removed_candidate_ids,
      createdAt: new Date().toISOString(),
    };
    const comparison = RockdevDetectorShadowComparisonSchema.parse(comparisonBase);
    await client.query(
      `INSERT INTO rockdev.detector_generation_shadow_comparisons (
         id, profile_id, active_profile_id, shadow_run_id, candidate_count,
         active_candidate_count, overlap_count, component_distributions,
         manual_positive_coverage, holdout_metrics, map_differences,
         comparison_sha256, created_at, active_run_id, tuning_paired_validation_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb,
         $11::jsonb, $12, $13, $14, $15)`,
      [comparisonId, run.binding.profileId, active?.profile_id ?? null, run.runId,
        comparison.candidateCount, comparison.activeCandidateCount, comparison.overlapCount,
        JSON.stringify(comparison.componentDistributions), comparison.manualPositiveCoverage,
        JSON.stringify(comparison.holdout), JSON.stringify({
          addedCandidateIds: comparison.addedCandidateIds,
          removedCandidateIds: comparison.removedCandidateIds,
        }), sha256Canonical(comparison), comparison.createdAt, activeRun?.id ?? null, paired?.pairId ?? null],
    );
    return comparison;
  }

  private async comparisonForRun(client: Queryable, runId: string): Promise<RockdevDetectorShadowComparison | undefined> {
    const result = await client.query<{
      id: string; profile_id: string; active_profile_id: string | null; candidate_count: number;
      active_candidate_count: number; overlap_count: number; component_distributions: unknown;
      manual_positive_coverage: number; holdout_metrics: unknown; map_differences: {
        addedCandidateIds?: string[]; removedCandidateIds?: string[];
      }; created_at: Date;
    }>(
      `SELECT id, profile_id, active_profile_id, candidate_count, active_candidate_count,
              overlap_count, component_distributions, manual_positive_coverage,
              holdout_metrics, map_differences, created_at
       FROM rockdev.detector_generation_shadow_comparisons WHERE shadow_run_id = $1`,
      [runId],
    );
    const row = result.rows[0];
    return row ? RockdevDetectorShadowComparisonSchema.parse({
      comparisonId: row.id,
      profileId: row.profile_id,
      activeProfileId: row.active_profile_id,
      candidateCount: row.candidate_count,
      activeCandidateCount: row.active_candidate_count,
      overlapCount: row.overlap_count,
      componentDistributions: row.component_distributions,
      manualPositiveCoverage: row.manual_positive_coverage,
      holdout: row.holdout_metrics,
      addedCandidateIds: row.map_differences.addedCandidateIds ?? [],
      removedCandidateIds: row.map_differences.removedCandidateIds ?? [],
      createdAt: row.created_at.toISOString(),
    }) : undefined;
  }

  private async audit(client: PoolClient, input: {
    actorUserId?: string;
    actorService?: string;
    action: string;
    targetId: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    const detailSha256 = sha256Canonical(input.detail);
    await client.query(
      `INSERT INTO rockdev.detector_generation_audit (
         id, actor_user_id, actor_service, action, target_id, detail, detail_sha256
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [randomUUID(), input.actorUserId ?? null, input.actorService ?? null, input.action,
        input.targetId, JSON.stringify(input.detail), detailSha256],
    );
    const payload = { targetId: input.targetId, detailSha256 };
    await client.query(
      `INSERT INTO rockdev.detector_generation_outbox (
         event_id, aggregate_id, event_kind, payload, payload_sha256
       ) VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [randomUUID(), input.targetId, input.action, JSON.stringify(payload), sha256Canonical(payload)],
    );
  }
}
