import {recordPhysicalStage,recordPhysicalPosition} from "./physical-place-stage.js";
import {reconcilePlaceGroups,refreshGroupFootprints} from "./place-grouping.js";
import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  MerginChangesetEnvelopeSchema,
  MerginDevelopmentPlaceUpsertSchema,
  MerginDevelopmentPlaceUpsertV5Schema,
  MerginDevelopmentProblemUpsertV1Schema,
  MerginPhotoUpsertSchema,
  NonEmptyIdentifierSchema,
  RockdevRetainedOfflineSyncBatchSchema,
  type MerginDevelopmentPlaceUpsert,
  type MerginDevelopmentPlaceUpsertV5,
  type MerginDevelopmentProblemUpsertV1,
  type CharacteristicMutationValue,
  type MerginPhotoUpsert,
  type MerginUpsertChange,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import {
  type AddressableMerginChange,
  type MerginCeFinalVersion,
  MERGIN_NATIVE_EMPTY_V0_PROVENANCE,
  MERGIN_NATIVE_GPKG_V1_PROVENANCE,
  MerginCe2025_7_3Adapter,
} from "./mergin-ce-2025-7-3-adapter.js";
import {
  FieldProjectionSnapshotSchema,
  FieldProjectionSnapshotV4Schema,
  merginProjectPublishLock,
  offlineBatchMarkerBytes,
  offlineBatchMarkerPath,
  projectionIntentMarkerBytes,
  projectionIntentMarkerPath,
  type OfflineSyncBatch,
} from "./mergin-offline-publisher.js";
import { MerginPlaceCommandReconciliation,type AdmittedPlaceCommand,type PlaceCommandReconciliationOptions } from "./mergin-place-command-reconciliation.js";
import {ServiceProjectionSnapshotV6Schema,serviceProjectionMarkerBytes,serviceProjectionMarkerPath}
  from "./service-projection-v6.js";

const RECONCILER_SERVICE_ID = "mergin-ce-2025.7.3-reconciler";
const MUTATION_PERMISSION_KEYS = [
  "rockdev.location.create",
  "rockdev.location.transition",
  "rockdev.boulder.add",
  "rockdev.photo.add",
  "rockdev.topo.draw",
] as const;
type MutationPermissionKey = (typeof MUTATION_PERMISSION_KEYS)[number];
type EffectiveMutationPermissions = ReadonlySet<MutationPermissionKey>;

interface ProjectRow {
  id: string;
  provider_namespace: string;
  upstream_project_id: string;
  registrar_user_id: string;
  project_path: string;
  field_schema_version: string;
  enabled: boolean;
  last_reconciled_version: string;
}

interface ReplayBatchRow {
  id: string;
  changeset_sha256: string;
  payload: unknown;
  outcome: "APPLIED" | "APPLIED_WITH_QUARANTINE";
  change_count: number;
  applied_count: number;
  quarantined_count: number;
}

interface MembershipRoleRow {
  role: "writer" | "editor" | "reader";
}

interface QuarantineCandidate {
  change: AddressableMerginChange;
  payload: unknown;
  reasonCode: string;
  reasonDetail: string;
  sourceChangeCount: number;
}

interface ClassifiedChanges {
  applicable: ApplicableMerginUpsert[];
  quarantine: QuarantineCandidate[];
}

type MerginPlaceUpsert=MerginDevelopmentPlaceUpsert|MerginDevelopmentPlaceUpsertV5;
type ApplicableMerginUpsert=MerginUpsertChange|MerginDevelopmentPlaceUpsertV5|MerginDevelopmentProblemUpsertV1;

interface ProjectionEchoEvidence {
  intentId: string;
  sourceFeatureId: string;
  observedSnapshotSha256: string;
  mismatchReason: string;
}

interface OfflinePublicationRow {
  id: string;
  actor_user_id: string;
  project_id: string;
  sync_schema_version: number;
  request_sha256: string;
  payload: unknown;
  stage: "QUEUED" | "PUBLISHING" | "MERGIN_COMMITTED" | "INTAKING" |
    "APPLIED" | "QUARANTINED" | "FAILED";
  submission_state: "LEGACY" | "NEVER_ATTEMPTED" | "SUBMISSION_ATTEMPTED" | "CANCELLED";
  mergin_project_version: string | null;
}

export interface OfflineV3PlaceDelta {
  readonly created: boolean;
  readonly aggregateDelta: number;
  readonly geometryDelta: number;
}

interface V2ContainerSourceRow {
  id: string;
  kind: "REGION" | "AREA" | "SECTOR";
  parent_id: string | null;
  depth: number;
  name: string;
  lifecycle: "POTENTIAL_UNVISITED" | "SCOUTED" | "BUSTED" |
    "DEVELOPMENT_STARTED" | "DEVELOPMENT_ADVANCED" | "ARCHIVED";
  label_point: string;
  footprint: string;
  footprint_mode: "AUTOMATIC" | "CURATED" | "PROVISIONAL";
  aggregate_revision: string;
  geometry_revision: string;
  tombstoned_at: Date | null;
}

interface V2BoulderSourceRow {
  id: string;
  parent_place_id: string | null;
  name: string;
  notes: string | null;
  location: string | null;
  aggregate_revision: string;
  geometry_revision: string;
  current_source_version: string | null;
  archived_at: Date | null;
  tombstoned_at: Date | null;
  standalone_lifecycle: MerginDevelopmentPlaceUpsert["payload"]["lifecycle"];
}

interface V2ProjectionContainerRow {
  id: string;
  kind: "REGION" | "AREA" | "SECTOR";
  parent_id: string | null;
  depth: number;
  name: string;
  lifecycle: "POTENTIAL_UNVISITED" | "SCOUTED" | "BUSTED" |
    "DEVELOPMENT_STARTED" | "DEVELOPMENT_ADVANCED" | "ARCHIVED";
  label_point: string;
  footprint: string;
  footprint_mode: "AUTOMATIC" | "CURATED" | "PROVISIONAL";
  aggregate_revision: string;
  geometry_revision: string;
  source_kind: "DIRECT" | "MERGIN";
  source_project_id: string | null;
  source_feature_id: string | null;
  created_by: string;
  updated_at: Date;
}

interface ResolvedV2Parent {
  id: string;
  kind: "REGION" | "AREA" | "SECTOR";
  depth: number;
}

interface PhotoSubmissionRow {
  id: string;
  boulder_id: string;
  relative_path: string;
  submitted_sha256: string | null;
  submitted_byte_size: string | null;
  submitted_mime_type: "image/jpeg" | "image/png" | "image/webp" | null;
  submitted_width: number | null;
  submitted_height: number | null;
  uploader_user_id: string;
  source_version: string;
  captured_at: Date;
  protected: boolean;
  archived_at: Date | null;
}

export type ReconciliationStatus =
  | "UP_TO_DATE"
  | "REPLAYED"
  | "APPLIED"
  | "APPLIED_WITH_QUARANTINE";

export interface MerginReconciliationResult {
  status: ReconciliationStatus;
  projectId: string;
  projectVersion: number;
  batchId?: string;
  changeCount: number;
  appliedCount: number;
  quarantinedCount: number;
}

export class MerginReconciliationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

class ChangeQuarantineError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly projectionEcho?: ProjectionEchoEvidence,
  ) {
    super(message);
  }
}

export class MerginReconciliationService {
  private readonly commandReconciliation:MerginPlaceCommandReconciliation|undefined;
  constructor(
    private readonly pool: DatabasePool,
    private readonly adapter: MerginCe2025_7_3Adapter,
    placeCommands?:PlaceCommandReconciliationOptions,
  ) {this.commandReconciliation=placeCommands?new MerginPlaceCommandReconciliation(pool,placeCommands):undefined;}

  async reconcileNext(projectIdInput: string): Promise<MerginReconciliationResult> {
    const projectId = NonEmptyIdentifierSchema.parse(projectIdInput);
    const registration = await this.readProject(projectId);
    const requestedNextVersion = this.dbVersion(registration.last_reconciled_version) + 1;
    const finalVersion = await this.adapter.readFinalVersion({
      id: registration.id,
      providerNamespace: registration.provider_namespace,
      upstreamProjectId: registration.upstream_project_id,
      projectPath: registration.project_path,
      fieldSchemaVersion: registration.field_schema_version,
      nextVersion: requestedNextVersion,
    });

    if (finalVersion === null) {
      return {
        status: "UP_TO_DATE",
        projectId,
        projectVersion: requestedNextVersion,
        changeCount: 0,
        appliedCount: 0,
        quarantinedCount: 0,
      };
    }

    const commandMarked=finalVersion.publicationMarkers.some(marker=>marker.kind==="PLACE_COMMAND");
    const commandProof=commandMarked&&this.commandReconciliation
      ?await this.commandReconciliation.prepare(projectId,finalVersion):undefined;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      if(commandMarked) {
        await client.query("SET LOCAL statement_timeout='15s'");
        await client.query("SET LOCAL lock_timeout='5s'");
      }
      // Serialize intake with both outbound writers. In particular, an intake
      // read may observe a just-committed Mergin version before the projection
      // publisher has durably advanced its local work row.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [merginProjectPublishLock(projectId)],
      );
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('rockdev:site-spatial-mutation', 0))",
      );
      if(commandProof)await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('rockdev:field-project-route',0))");
      const lockedProject = await this.lockProject(client, projectId);
      this.assertFinalVersionBelongsToProject(finalVersion, lockedProject);

      const currentVersion = this.dbVersion(lockedProject.last_reconciled_version);
      if (finalVersion.projectVersion <= currentVersion) {
        const replay = await this.readExactReplay(client, projectId, finalVersion);
        await client.query("COMMIT");
        return replay;
      }
      if (finalVersion.projectVersion !== currentVersion + 1) {
        throw new MerginReconciliationError(
          "project_version_gap",
          `expected Mergin project version ${currentVersion + 1}, received ${finalVersion.projectVersion}`,
        );
      }
      if(finalVersion.publicationMarkers.some(marker=>marker.kind==="SERVICE_PROJECTION_V6")){
        const echo=await this.reconcileServiceProjectionEcho(client,lockedProject,finalVersion);
        await client.query("COMMIT");
        return echo;
      }
      const assignmentsRetired=(await client.query<{retired:boolean}>(
        "SELECT to_regclass('rockdev.place_field_assignments_v2') IS NULL AS retired",
      )).rows[0]?.retired===true;
      if(assignmentsRetired&&finalVersion.provenanceKind!==MERGIN_NATIVE_EMPTY_V0_PROVENANCE)
        throw new MerginReconciliationError("legacy_field_author_retired",
          "The field project accepts only verified Rockdev service projections");
      if(finalVersion.fieldSchemaVersion==="rockdev-field-v5")
        throw new MerginReconciliationError("legacy_field_author_retired",
          "The current field project accepts only verified Rockdev service projections");

      const nativeBaseline =
        finalVersion.provenanceKind === MERGIN_NATIVE_EMPTY_V0_PROVENANCE;
      if(commandMarked&&(!commandProof||!this.commandReconciliation)) {
        // No ordinary field-edit fallback when command proof/authority is unavailable.
        throw new MerginReconciliationError("place_command_reconciliation_unavailable",
          "native place commands require their verified reconciliation handler");
      }
      const command=commandProof?await this.commandReconciliation!.admit(client,commandProof):undefined;
      const actorUserId = command?command.input.command.actor.subject:nativeBaseline
        ? lockedProject.registrar_user_id
        : await this.resolveMerginAuthorOrRegistrarBootstrap(
            client,
            lockedProject,
            finalVersion,
          );
      const registrarBootstrap =
        actorUserId === lockedProject.registrar_user_id &&
        this.isRegistrarProjectBootstrap(finalVersion);
      const permissions = nativeBaseline || registrarBootstrap || command
        ? new Set<MutationPermissionKey>()
        : await this.resolveMutationPermissions(client, actorUserId, lockedProject.id);
      const classified:ClassifiedChanges = command?{applicable:[],quarantine:command.failureCode?[{
        change:command.change,payload:command.change,reasonCode:command.failureCode,
        reasonDetail:command.failureDetail!,sourceChangeCount:1,
      }]:[]}:this.classifyChanges(finalVersion);
      if (!nativeBaseline&&!command) {
        this.validateAcceptedContractSubset(projectId, finalVersion, classified.applicable);
        await this.recoverOfflinePublicationCommit(
          client,
          lockedProject,
          finalVersion,
          actorUserId,
        );
      }
      const offlineV3PlaceDeltas = nativeBaseline || command
        ? undefined
        : await this.readOfflineV3PlaceDeltas(
            client,
            projectId,
            finalVersion.projectVersion,
            actorUserId,
            classified.applicable.filter(
              (change): change is MerginPlaceUpsert =>
                change.entityKind === "DEVELOPMENT_PLACE",
            ),
          );

      const batch = await client.query<{ id: string }>(
        `
          INSERT INTO rockdev.intake_batches (
            project_id, project_version, field_schema_version, changeset_sha256,
            version_manifest_sha256, source_geopackage_path,
            source_geopackage_size, source_geopackage_sha1,
            source_geopackage_sha256, source_change_kind,
            native_changeset_sha256, mergin_author, actor_user_id, payload,
            outcome, provenance_kind,
            change_count, applied_count, quarantined_count
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9, $10, $11,
            $12, $13, $14::jsonb, $15, $16, $17, 0, $17
          )
          RETURNING id
        `,
        [
          projectId,
          finalVersion.projectVersion,
          finalVersion.fieldSchemaVersion,
          finalVersion.changesetSha256,
          finalVersion.versionManifestSha256,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceGeoPackagePath
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceGeoPackageSize
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceGeoPackageSha1
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceGeoPackageSha256
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.sourceChangeKind
            : null,
          finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
            ? finalVersion.nativeChangesetSha256
            : null,
          finalVersion.merginAuthor,
          actorUserId,
          finalVersion.canonicalPayload,
          nativeBaseline ? "APPLIED" : "APPLIED_WITH_QUARANTINE",
          finalVersion.provenanceKind,
          finalVersion.changes.length,
        ],
      );
      const batchId = batch.rows[0]?.id;
      if (!batchId) throw new Error("Mergin intake batch insert returned no identifier");

      let quarantinedCount = 0;
      for (const quarantine of classified.quarantine) {
        await this.recordQuarantine(client, batchId, projectId, actorUserId, quarantine);
        quarantinedCount += quarantine.sourceChangeCount;
      }

      let appliedCount = 0;
      if(command&&!command.failureCode) {
        await this.applyVerifiedPlaceCommand(client,batchId,lockedProject,command);
        appliedCount=1;
      }
      const developmentPlaces = classified.applicable.filter(
        (change): change is MerginPlaceUpsert =>
          change.entityKind === "DEVELOPMENT_PLACE",
      );
      const photos = classified.applicable
        .filter((change): change is MerginPhotoUpsert => change.entityKind === "PHOTO_SUBMISSION")
        .sort((left, right) => left.featureId.localeCompare(right.featureId));
      const problems=classified.applicable
        .filter((change):change is MerginDevelopmentProblemUpsertV1=>change.entityKind==="DEVELOPMENT_PROBLEM")
        .sort((left,right)=>left.featureId.localeCompare(right.featureId));

      const developmentPlaceResult = await this.applyDevelopmentPlaces(
        client,
        batchId,
        lockedProject,
        finalVersion,
        actorUserId,
        permissions,
        developmentPlaces,
        offlineV3PlaceDeltas,
      );
      appliedCount += developmentPlaceResult.applied;
      quarantinedCount += developmentPlaceResult.quarantined;

      for(const change of problems) {
        const applied=await this.applyOrQuarantine(client,batchId,lockedProject,finalVersion,
          actorUserId,permissions,change);
        if(applied)appliedCount+=1;else quarantinedCount+=1;
      }

      for (const change of photos) {
        const applied = await this.applyOrQuarantine(
          client,
          batchId,
          lockedProject,
          finalVersion,
          actorUserId,
          permissions,
          change,
        );
        if (applied) appliedCount += 1;
        else quarantinedCount += 1;
      }

      if (appliedCount + quarantinedCount !== finalVersion.changes.length) {
        throw new Error("Mergin reconciliation accounting does not match source change count");
      }

      const outcome = quarantinedCount === 0 ? "APPLIED" : "APPLIED_WITH_QUARANTINE";
      if(command)await this.commandReconciliation!.finish(client,command,batchId);
      await client.query(
        `
          UPDATE rockdev.intake_batches
          SET outcome = $2,
              applied_count = $3,
              quarantined_count = $4,
              finalized_at = clock_timestamp()
          WHERE id = $1
        `,
        [batchId, outcome, appliedCount, quarantinedCount],
      );
      if(!command)await client.query(
        `
          UPDATE rockdev.offline_sync_batches
          SET stage = $3::rockdev.offline_sync_stage,
              intake_batch_id = $4,
              finalized_at = clock_timestamp()
          WHERE project_id = $1
            AND mergin_project_version = $2
            AND sync_schema_version IN (4,5,6,7)
            AND stage IN ('MERGIN_COMMITTED', 'INTAKING')
        `,
        [
          projectId,
          finalVersion.projectVersion,
          quarantinedCount === 0 ? "APPLIED" : "QUARANTINED",
          batchId,
        ],
      );
      await client.query(
        `
          INSERT INTO rockdev.audit_events (
            actor_user_id, actor_service, action, target_type, target_id, detail
          ) VALUES (
            $1, $2, $3,
            'rockdev.mergin_project_version', $4, $5::jsonb
          )
        `,
        [
          actorUserId,
          RECONCILER_SERVICE_ID,
          nativeBaseline
            ? "rockdev.mergin.native_v0_baseline.reconciled"
            : registrarBootstrap
              ? "rockdev.mergin.registrar_v1_bootstrap.reconciled"
            : "rockdev.mergin.version.reconciled",
          `${projectId}:${finalVersion.projectVersion}`,
          JSON.stringify({
            batchId,
            provenanceKind: finalVersion.provenanceKind,
            upstreamProjectId: finalVersion.upstreamProjectId,
            merginAuthor: finalVersion.merginAuthor,
            changesetSha256: finalVersion.changesetSha256,
            versionManifestSha256: finalVersion.versionManifestSha256,
            ...(finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE
              ? {
                  sourceGeoPackagePath: finalVersion.sourceGeoPackagePath,
                  sourceGeoPackageSize: finalVersion.sourceGeoPackageSize,
                  sourceGeoPackageSha1: finalVersion.sourceGeoPackageSha1,
                  sourceGeoPackageSha256: finalVersion.sourceGeoPackageSha256,
                  sourceChangeKind: finalVersion.sourceChangeKind,
                  nativeChangesetSha256: finalVersion.nativeChangesetSha256,
                }
              : {}),
            outcome,
            changeCount: finalVersion.changes.length,
            appliedCount,
            quarantinedCount,
          }),
        ],
      );
      await client.query(
        `
          INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
          VALUES ('rockdev.mergin.version.reconciled', $1, $2::jsonb)
        `,
        [
          batchId,
          JSON.stringify({
            batchId,
            projectId,
            projectVersion: finalVersion.projectVersion,
            provenanceKind: finalVersion.provenanceKind,
            outcome,
            appliedCount,
            quarantinedCount,
          }),
        ],
      );

      await client.query("COMMIT");
      return {
        status: outcome,
        projectId,
        projectVersion: finalVersion.projectVersion,
        batchId,
        changeCount: finalVersion.changes.length,
        appliedCount,
        quarantinedCount,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async reconcileServiceProjectionEcho(client:PoolClient,project:ProjectRow,
    version:MerginCeFinalVersion):Promise<MerginReconciliationResult>{
    const marker=version.publicationMarkers[0];
    if(version.publicationMarkers.length!==1||marker?.kind!=="SERVICE_PROJECTION_V6"||
      version.provenanceKind!==MERGIN_NATIVE_GPKG_V1_PROVENANCE||version.changes.length>1)
      throw new MerginReconciliationError("service_projection_echo_ambiguous","Service projection has unexpected native changes");
    const row=(await client.query<{mutation_id:string;target_project_id:string;actor_user_id:string|null;
      record_kind:"PLACE"|"PROBLEM";record_id:string;aggregate_revision:string;snapshot:unknown;
      snapshot_sha256:string;marker_sha256:string;native_service_author:string|null;
      native_version:string|null;state:string}>(`SELECT mutation_id,target_project_id,actor_user_id,record_kind,record_id,
        aggregate_revision,snapshot,snapshot_sha256,marker_sha256,native_service_author,native_version,state
        FROM rockdev.service_projection_ledger_v6 WHERE mutation_id=$1 FOR UPDATE`,[marker.ledgerId])).rows[0];
    if(!row||row.target_project_id!==project.id||!row.native_service_author||
      row.native_service_author!==version.merginAuthor||!["PUBLISHING","VERIFIED"].includes(row.state)||
      row.native_version!==null&&Number(row.native_version)!==version.projectVersion)
      throw new MerginReconciliationError("service_projection_echo_unverified","Native author or ledger state differs");
    const snapshot=ServiceProjectionSnapshotV6Schema.parse(row.snapshot);
    const digest=this.digest(snapshot),bytes=serviceProjectionMarkerBytes(snapshot);
    if(snapshot.mutationId!==row.mutation_id||snapshot.actorUserId!==row.actor_user_id||
      digest!==row.snapshot_sha256||marker.path!==serviceProjectionMarkerPath(row.mutation_id)||
      marker.size!==bytes.length||marker.sha1!==createHash("sha1").update(bytes).digest("hex")||
      marker.sha256!==row.marker_sha256||marker.sha256!==createHash("sha256").update(bytes).digest("hex"))
      throw new MerginReconciliationError("service_projection_echo_marker_mismatch","Native marker differs from committed Rockdev state");
    const change=version.changes[0];
    const sourceId=snapshot.recordKind==="PLACE"?snapshot.record.source_feature_id??snapshot.record.id:
      snapshot.record.id;
    if((!change&&!snapshot.record.deleted)||(change&&(change.featureId!==sourceId||
      change.entityKind!==(snapshot.recordKind==="PLACE"?
        "DEVELOPMENT_PLACE":"DEVELOPMENT_PROBLEM"))))
      throw new MerginReconciliationError("service_projection_echo_subject_mismatch","Native change targets another subject");
    const batchId=randomUUID();
    await client.query(`INSERT INTO rockdev.intake_batches(id,project_id,project_version,field_schema_version,
      changeset_sha256,version_manifest_sha256,source_geopackage_path,source_geopackage_size,
      source_geopackage_sha1,source_geopackage_sha256,source_change_kind,native_changeset_sha256,
      mergin_author,actor_user_id,payload,outcome,provenance_kind,change_count,applied_count,quarantined_count,
      finalized_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,
      'APPLIED',$16,$17,$17,0,clock_timestamp())`,[batchId,project.id,version.projectVersion,
        version.fieldSchemaVersion,version.changesetSha256,version.versionManifestSha256,
        version.sourceGeoPackagePath,version.sourceGeoPackageSize,version.sourceGeoPackageSha1,
        version.sourceGeoPackageSha256,version.sourceChangeKind,version.nativeChangesetSha256,
        version.merginAuthor,row.actor_user_id,version.canonicalPayload,version.provenanceKind,
        version.changes.length]);
    const receipt={schemaVersion:6,contract:"topomare.rockdev.service-projection-receipt.v6",
      mutationId:row.mutation_id,projectId:project.id,projectVersion:version.projectVersion,
      nativeServiceAuthor:version.merginAuthor,humanActorUserId:row.actor_user_id,
      snapshotSha256:row.snapshot_sha256,markerSha256:row.marker_sha256,
      intakeBatchId:batchId};
    await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='VERIFIED',
      native_version=$2,native_receipt=$3::jsonb,verified_at=coalesce(verified_at,clock_timestamp()),
      lease_owner=NULL,lease_expires_at=NULL,failure_code=NULL WHERE mutation_id=$1`,
    [row.mutation_id,version.projectVersion,JSON.stringify(receipt)]);
    await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,target_type,target_id,detail)
      VALUES($1,$2,'rockdev.service_projection.echo_verified','rockdev.collaboration_mutation',$3,$4::jsonb)`,
    [row.actor_user_id,RECONCILER_SERVICE_ID,row.mutation_id,JSON.stringify(receipt)]);
    return {status:"APPLIED",projectId:project.id,projectVersion:version.projectVersion,batchId,
      changeCount:version.changes.length,appliedCount:version.changes.length,quarantinedCount:0};
  }

  private async applyVerifiedPlaceCommand(client:PoolClient,batchId:string,project:ProjectRow,command:AdmittedPlaceCommand):Promise<void> {
    const {input,change,version}=command,{request,placeId,actor,source}=input.command;
    await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actor.subject]);
    const boulder=input.basis.kind==="BOULDER",table=boulder?"boulders":"development_place_containers";
    const where="WHERE id=$1 AND aggregate_revision=$2 AND geometry_revision=$3 AND source_project_id=$4 AND source_feature_id=$5 AND source_kind='MERGIN'";
    const params:unknown[]=[placeId,input.basis.aggregateRevision,input.basis.geometryRevision,source.projectId,source.featureId];
    let updated;
    if(request.operation==="RENAME") {
      updated=await client.query(`UPDATE rockdev.${table} SET name=$6,aggregate_revision=aggregate_revision+1
        ${boulder?",current_source_version=$7":""} ${where}`,[...params,request.name,...(boulder?[version.projectVersion]:[])]);
    } else if(request.operation==="LIFECYCLE") {
      updated=await client.query(`UPDATE rockdev.${table} SET ${boulder?"standalone_lifecycle":"lifecycle"}=$6::rockdev.place_lifecycle,
        ${boulder?"archived_at=CASE WHEN $6='ARCHIVED' THEN clock_timestamp() ELSE NULL END,":""}
        aggregate_revision=aggregate_revision+1 ${boulder?",current_source_version=$7":""} ${where}`,[...params,request.lifecycle,...(boulder?[version.projectVersion]:[])]);
    } else if(request.operation==="BOULDER_POSITION") {
      updated=await client.query(`UPDATE rockdev.boulders SET location=rockdev.place_command_geometry($6,'Point'),position_source=$7,
        aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1,current_source_version=$8 ${where}`,
        [...params,request.location,request.positionSource,version.projectVersion]);
    } else {
      updated=await client.query(`UPDATE rockdev.development_place_containers SET label_point=rockdev.place_command_geometry($6,'Point'),
        footprint=rockdev.place_command_geometry($7,'Polygon'),footprint_mode='CURATED',grouping_mode='MANUAL',
        aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 ${where}`,[...params,request.labelPoint,request.footprint]);
    }
    if(updated.rowCount!==1)throw new Error("Verified command lost its exact canonical place preconditions");
    if(request.operation==='CONTAINER_GEOMETRY'){
      await client.query("UPDATE rockdev.boulders SET membership_mode='MANUAL',aggregate_revision=aggregate_revision+1 WHERE parent_place_id=$1 AND tombstoned_at IS NULL AND membership_mode<>'MANUAL'",[placeId]);
    }
    if(boulder&&request.operation==='BOULDER_POSITION')await recordPhysicalPosition(client,actor.subject,placeId,input.command.commandId,request.accuracyMetres??null);
    if(boulder && ['LIFECYCLE','BOULDER_POSITION'].includes(request.operation))await recordPhysicalStage(client,this.pool,actor.subject,placeId,input.command.commandId);
    if(boulder && ['LIFECYCLE','BOULDER_POSITION'].includes(request.operation))await reconcilePlaceGroups(client,actor.subject,input.command.commandId);
    const evidence={commandId:input.command.commandId,intakeBatchId:batchId,sourceProjectId:project.id,sourceFeatureId:source.featureId,
      projectVersion:version.projectVersion,sourceGeoPackageSha256:version.sourceGeoPackageSha256,requestSha256:input.command.requestSha256,
      basisSha256:input.basisSha256,action:request.operation};
    if(request.operation==="CONTAINER_GEOMETRY") {
      await this.recordCurrentV2Geometry(client,placeId,actor.subject,evidence);
    }
    await this.recordAcceptedChange(client,batchId,project.id,version,actor.subject,change,boulder?"boulder":"development_place",
      placeId,change.payload.observedAt,boulder?"mergin.development_boulder.updated":"mergin.development_place.updated");
    if(request.operation==="BOULDER_POSITION")await this.refreshV2AncestorFootprints(client,input.basis.parentId!,actor.subject,batchId,source.featureId);
  }

  private async readProject(projectId: string): Promise<ProjectRow> {
    const result = await this.pool.query<ProjectRow>(
      `
        SELECT id, provider_namespace, upstream_project_id, registrar_user_id,
               project_path, field_schema_version,
               enabled, last_reconciled_version
        FROM rockdev.mergin_projects
        WHERE id = $1
      `,
      [projectId],
    );
    return this.requireCurrentProject(result.rows[0]);
  }

  private async lockProject(client: PoolClient, projectId: string): Promise<ProjectRow> {
    const result = await client.query<ProjectRow>(
      `
        SELECT id, provider_namespace, upstream_project_id, registrar_user_id,
               project_path, field_schema_version,
               enabled, last_reconciled_version
        FROM rockdev.mergin_projects
        WHERE id = $1
        FOR UPDATE
      `,
      [projectId],
    );
    return this.requireCurrentProject(result.rows[0]);
  }

  private requireCurrentProject(project: ProjectRow | undefined): ProjectRow {
    if (!project) {
      throw new MerginReconciliationError(
        "project_not_registered",
        "Mergin project is not registered for Rockdev intake",
      );
    }
    if (!project.enabled) {
      throw new MerginReconciliationError(
        "project_disabled",
        "Mergin project is disabled for Rockdev intake",
      );
    }
    if (!["rockdev-field-v3","rockdev-field-v4","rockdev-field-v5"].includes(project.field_schema_version)) {
      throw new MerginReconciliationError(
        "unsupported_field_schema",
        "Rockdev reconciliation requires rockdev-field-v3",
      );
    }
    return project;
  }

  private async resolveMutationPermissions(
    client: PoolClient,
    userId: string,
    projectId: string,
  ): Promise<EffectiveMutationPermissions> {
    const result = await client.query<MembershipRoleRow>(
      `
        SELECT membership.role
        FROM rockdev.mergin_project_memberships AS membership
        JOIN rockdev.mergin_account_projections AS account
          ON account.user_id = membership.user_id
         AND account.mergin_username = membership.mergin_username
        WHERE membership.project_id = $2
          AND membership.user_id = $1
          AND membership.active
          AND account.active
      `,
      [userId, projectId],
    );
    const role = result.rows[0]?.role;
    if (result.rows.length !== 1 || role === undefined) return new Set();
    if (role === "reader") return new Set();
    if (role === "writer") {
      return new Set([
        "rockdev.location.create",
        "rockdev.boulder.add",
        "rockdev.photo.add",
        "rockdev.topo.draw",
      ]);
    }
    return new Set(MUTATION_PERMISSION_KEYS);
  }

  private requirePermission(
    permissions: EffectiveMutationPermissions,
    permission: MutationPermissionKey,
  ): void {
    if (!permissions.has(permission)) {
      throw new ChangeQuarantineError(
        "permission_denied",
        `Mergin author lacks effective ${permission} for this registered project`,
      );
    }
  }

  private assertFinalVersionBelongsToProject(
    finalVersion: MerginCeFinalVersion,
    project: ProjectRow,
  ): void {
    if (
      finalVersion.providerNamespace !== project.provider_namespace ||
      finalVersion.upstreamProjectId !== project.upstream_project_id ||
      finalVersion.projectPath !== project.project_path
    ) {
      throw new MerginReconciliationError(
        "project_identity_changed",
        "registered Mergin project identity changed while a version was being fetched",
      );
    }
    if (
      (finalVersion.provenanceKind === MERGIN_NATIVE_EMPTY_V0_PROVENANCE &&
        (finalVersion.projectVersion !== 0 || finalVersion.changes.length !== 0)) ||
      (finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE &&
        finalVersion.projectVersion === 0)
    ) {
      throw new MerginReconciliationError(
        "project_version_provenance_mismatch",
        "Mergin project version does not match its verified provenance kind",
      );
    }
    if (finalVersion.fieldSchemaVersion !== project.field_schema_version) {
      throw new MerginReconciliationError(
        "field_schema_mismatch",
        `expected field schema ${project.field_schema_version}, received ${finalVersion.fieldSchemaVersion}`,
      );
    }
  }

  private async readExactReplay(
    client: PoolClient,
    projectId: string,
    finalVersion: MerginCeFinalVersion,
  ): Promise<MerginReconciliationResult> {
    const result = await client.query<ReplayBatchRow>(
      `
        SELECT id, changeset_sha256, payload, outcome,
               change_count, applied_count, quarantined_count
        FROM rockdev.intake_batches
        WHERE project_id = $1 AND project_version = $2
      `,
      [projectId, finalVersion.projectVersion],
    );
    const batch = result.rows[0];
    if (!batch) {
      throw new MerginReconciliationError(
        "cursor_history_inconsistent",
        "project cursor has advanced without the corresponding immutable intake batch",
      );
    }
    if (
      batch.changeset_sha256 !== finalVersion.changesetSha256 ||
      canonicalJson(batch.payload) !== finalVersion.canonicalPayload
    ) {
      throw new MerginReconciliationError(
        "project_version_replay_conflict",
        "a reconciled Mergin project version was replayed with different content",
      );
    }
    return {
      status: "REPLAYED",
      projectId,
      projectVersion: finalVersion.projectVersion,
      batchId: batch.id,
      changeCount: batch.change_count,
      appliedCount: batch.applied_count,
      quarantinedCount: batch.quarantined_count,
    };
  }

  private async resolveMerginAuthorOrRegistrarBootstrap(
    client: PoolClient,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
  ): Promise<string> {
    const result = await client.query<{ user_id: string }>(
      `
        SELECT membership.user_id
        FROM rockdev.mergin_project_memberships AS membership
        JOIN rockdev.mergin_account_projections AS account
          ON account.mergin_username = membership.mergin_username
         AND account.user_id = membership.user_id
        WHERE membership.project_id = $1
          AND membership.mergin_username = $2
          AND membership.active
          AND account.active
      `,
      [project.id, finalVersion.merginAuthor],
    );
    const actor = result.rows[0];
    if (actor) return actor.user_id;

    if (this.isRegistrarProjectBootstrap(finalVersion)) {
      const baseline = await client.query<{ exists: boolean }>(
        `
          SELECT EXISTS (
            SELECT 1
            FROM rockdev.intake_batches AS batch
            WHERE batch.project_id = $1
              AND batch.project_version = 0
              AND batch.provenance_kind = 'MERGIN_NATIVE_EMPTY_V0'
              AND batch.outcome = 'APPLIED'
              AND batch.actor_user_id = $2
              AND batch.mergin_author = $3
              AND batch.finalized_at IS NOT NULL
          ) AS exists
        `,
        [project.id, project.registrar_user_id, finalVersion.merginAuthor],
      );
      if (baseline.rows[0]?.exists === true) return project.registrar_user_id;
    }

    throw new MerginReconciliationError(
      "mergin_author_not_linked",
      "Mergin version author has no active project-scoped Topomare account projection",
    );
  }

  private isRegistrarProjectBootstrap(finalVersion: MerginCeFinalVersion): boolean {
    return (
      finalVersion.provenanceKind === MERGIN_NATIVE_GPKG_V1_PROVENANCE &&
      finalVersion.projectVersion === 1 &&
      finalVersion.sourceChangeKind === "ADDED" &&
      finalVersion.changes.length === 0
    );
  }

  private classifyChanges(finalVersion: MerginCeFinalVersion): ClassifiedChanges {
    const byIdentity = new Map<string, AddressableMerginChange[]>();
    for (const rawChange of finalVersion.changes) {
      const key = `${rawChange.entityKind}:${rawChange.featureId}`;
      const changes = byIdentity.get(key) ?? [];
      changes.push(rawChange);
      byIdentity.set(key, changes);
    }

    const applicable: ApplicableMerginUpsert[] = [];
    const quarantine: QuarantineCandidate[] = [];
    for (const changes of byIdentity.values()) {
      const first = changes[0];
      if (!first) continue;
      if (changes.length > 1) {
        const deletion = changes.find((change) => change.operation === "DELETE");
        quarantine.push({
          change: deletion ?? first,
          payload: { duplicateChanges: changes },
          reasonCode: deletion
            ? "source_delete_requires_curator"
            : "duplicate_feature_change",
          reasonDetail: deletion
            ? "A duplicate source change included a deletion; all changes for the feature were retained for curator review"
            : "One project version may contain only one change per entity kind and feature ID",
          sourceChangeCount: changes.length,
        });
        continue;
      }

      if (first.operation === "DELETE") {
        quarantine.push({
          change: first,
          payload: first,
          reasonCode: "source_delete_requires_curator",
          reasonDetail: "Source deletion was retained for curator review; accepted Rockdev data was unchanged",
          sourceChangeCount: 1,
        });
        continue;
      }

      if (first.entityKind !== "DEVELOPMENT_PLACE" && first.entityKind !== "DEVELOPMENT_PROBLEM" &&
          first.entityKind !== "PHOTO_SUBMISSION") {
        quarantine.push({
          change: first,
          payload: first,
          reasonCode: "field_schema_entity_mismatch",
          reasonDetail: "Entity kind is not declared by this field schema",
          sourceChangeCount: 1,
        });
        continue;
      }
      const parsed = first.entityKind === "DEVELOPMENT_PLACE"
        ? (finalVersion.fieldSchemaVersion==="rockdev-field-v5"
          ? MerginDevelopmentPlaceUpsertV5Schema.safeParse(first)
          : MerginDevelopmentPlaceUpsertSchema.safeParse(first))
        : first.entityKind === "DEVELOPMENT_PROBLEM"
          ? finalVersion.fieldSchemaVersion==="rockdev-field-v5"
            ? MerginDevelopmentProblemUpsertV1Schema.safeParse(first)
            : MerginDevelopmentProblemUpsertV1Schema.safeParse(undefined)
          : MerginPhotoUpsertSchema.safeParse(first);
      if (!parsed.success) {
        quarantine.push({
          change: first,
          payload: first,
          reasonCode: "invalid_change",
          reasonDetail: parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "change"}: ${issue.message}`)
            .join("; "),
          sourceChangeCount: 1,
        });
        continue;
      }
      applicable.push(parsed.data);
    }
    return { applicable, quarantine };
  }

  private validateAcceptedContractSubset(
    projectId: string,
    finalVersion: MerginCeFinalVersion,
    changes: ApplicableMerginUpsert[],
  ): void {
    MerginChangesetEnvelopeSchema.parse({
      schemaVersion: finalVersion.fieldSchemaVersion === "rockdev-field-v5" ? 4 : finalVersion.fieldSchemaVersion === "rockdev-field-v4" ? 3 : finalVersion.fieldSchemaVersion === "rockdev-field-v3" ? 2 : 1,
      projectId,
      projectVersion: finalVersion.projectVersion,
      fieldSchemaVersion: finalVersion.fieldSchemaVersion,
      changesetSha256: finalVersion.changesetSha256,
      merginAuthor: finalVersion.merginAuthor,
      changes,
    });
  }

  private async recoverOfflinePublicationCommit(
    client: PoolClient,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
  ): Promise<void> {
    if (finalVersion.publicationMarkers.length > 1) {
      throw new MerginReconciliationError(
        "publication_marker_set_ambiguous",
        "one Mergin version cannot represent multiple retained Rockdev publications",
      );
    }
    const offlineMarkers = finalVersion.publicationMarkers.filter(
      (marker) => marker.kind === "OFFLINE_BATCH",
    );
    if (offlineMarkers.length === 0) return;
    if (offlineMarkers.length !== 1) {
      throw new MerginReconciliationError(
        "publication_marker_set_ambiguous",
        "one Mergin version cannot represent multiple retained Rockdev publications",
      );
    }
    const marker = offlineMarkers[0]!;
    const selected = await client.query<OfflinePublicationRow>(`
      SELECT id, actor_user_id, project_id, sync_schema_version, request_sha256, payload,
             stage, submission_state, mergin_project_version
      FROM rockdev.offline_sync_batches
      WHERE id = $1
      FOR UPDATE
    `, [marker.ledgerId]);
    const row = selected.rows[0];
    if (!row || row.project_id !== project.id) {
      throw new MerginReconciliationError(
        "offline_publication_marker_unknown",
        "offline publication marker is outside this retained project ledger",
      );
    }
    if (row.actor_user_id !== actorUserId) {
      throw new MerginReconciliationError(
        "offline_publication_actor_mismatch",
        "Mergin author does not match the retained offline publication actor",
      );
    }
    const batch = this.parseRetainedOfflineBatch(row);
    const expectedMarker = offlineBatchMarkerBytes(batch);
    if (row.request_sha256 !== this.digest(batch) ||
        marker.path !== offlineBatchMarkerPath(row.id) ||
        marker.size !== expectedMarker.byteLength ||
        marker.sha1 !== createHash("sha1").update(expectedMarker).digest("hex")) {
      throw new MerginReconciliationError(
        "offline_publication_marker_mismatch",
        "offline publication marker does not match its immutable batch payload",
      );
    }

    if (row.stage !== "PUBLISHING") {
      if (!["MERGIN_COMMITTED", "INTAKING", "APPLIED", "QUARANTINED"].includes(row.stage) ||
          Number(row.mergin_project_version) !== finalVersion.projectVersion) {
        throw new MerginReconciliationError(
          "offline_publication_state_mismatch",
          "offline publication marker conflicts with its retained lifecycle state",
        );
      }
      return;
    }
    if (row.submission_state !== "SUBMISSION_ATTEMPTED") {
      throw new MerginReconciliationError(
        "offline_publication_attempt_missing",
        "offline v3 publication has no immutable pre-network attempt evidence",
      );
    }
    const updated = await client.query(`
      UPDATE rockdev.offline_sync_batches
      SET stage = 'MERGIN_COMMITTED', mergin_project_version = $2,
          mergin_committed_at = clock_timestamp()
      WHERE id = $1 AND stage = 'PUBLISHING'
        AND mergin_project_version IS NULL
    `, [row.id, finalVersion.projectVersion]);
    if (updated.rowCount !== 1) {
      throw new MerginReconciliationError(
        "offline_publication_recovery_stale",
        "offline publication lifecycle changed during commit recovery",
      );
    }
    await this.materializeRecoveredOfflineCommit(
      client,
      row,
      batch,
      finalVersion,
    );
  }

  private parseRetainedOfflineBatch(row: OfflinePublicationRow): OfflineSyncBatch {
    const parsed = RockdevRetainedOfflineSyncBatchSchema.safeParse(row.payload);
    if (!parsed.success || parsed.data.batchId !== row.id || parsed.data.projectId !== row.project_id ||
        row.sync_schema_version !== parsed.data.schemaVersion) {
      throw new MerginReconciliationError(
        "offline_publication_identity_mismatch",
        "only current offline sync-v4 payloads may enter publication recovery",
      );
    }
    return parsed.data;
  }

  private async materializeRecoveredOfflineCommit(
    client: PoolClient,
    row: OfflinePublicationRow,
    batch: OfflineSyncBatch,
    finalVersion: MerginCeFinalVersion,
  ): Promise<void> {
    for (const operation of batch.operations) {
      if (operation.kind !== "TOPO_CONTRIBUTION") continue;
      const object = batch.objects.find((candidate) =>
        candidate.objectId === operation.recordingObjectId);
      if (!object) {
        throw new MerginReconciliationError(
          "offline_topo_object_missing",
          "recovered topo contribution has no retained recording object",
        );
      }
      await client.query(`
        INSERT INTO rockdev.topo_line_contributions (
          id, line_id, offline_batch_id, actor_user_id, device_id,
          recording_object_id, base_session_ulid, base_reset_start_id,
          base_history_position, background_pixel_sha256, recording_sha256,
          state
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'LAYER_PENDING')
        ON CONFLICT (id) DO NOTHING
      `, [operation.contributionId, operation.lineId, row.id, row.actor_user_id,
        batch.deviceId, operation.recordingObjectId, operation.baseSessionUlid,
        operation.baseResetStartId, operation.baseHistoryPosition,
        operation.backgroundPixelSha256, object.sha256]);
      await client.query(`
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ('drawpile.topo_contribution.replay', $1, $2::jsonb)
      `, [operation.contributionId, JSON.stringify({
        contributionId: operation.contributionId,
        lineId: operation.lineId,
        drawingDocumentId: operation.drawingDocumentId,
        idempotencyKey: `drawpile-contribution:${operation.contributionId}`,
      })]);
    }
    await this.recordRecoveredOfflineReceipt(client, row, batch, finalVersion);
    await client.query(`
      INSERT INTO rockdev.audit_events (
        actor_user_id, actor_service, action, target_type, target_id, detail
      ) VALUES ($1,$2,'rockdev.offline.batch.mergin_commit_recovered',
        'rockdev.offline_sync_batch',$3,$4::jsonb)
    `, [row.actor_user_id, RECONCILER_SERVICE_ID, row.id, JSON.stringify({
      projectId: row.project_id,
      projectVersion: finalVersion.projectVersion,
      merginAuthor: finalVersion.merginAuthor,
      publicationMarker: finalVersion.publicationMarkers[0],
    })]);
  }

  private async recordRecoveredOfflineReceipt(
    client: PoolClient,
    row: OfflinePublicationRow,
    batch: OfflineSyncBatch,
    finalVersion: MerginCeFinalVersion,
  ): Promise<void> {
    const orderedOperationsSha256 = this.digest(batch.operations);
    const receipt = {
      schemaVersion: batch.schemaVersion,
      contract: `topomare.rockdev.offline-sync-receipt.v${batch.schemaVersion}`,
      batchId: row.id,
      orderedOperationsSha256,
      terminalStage: "MERGIN_COMMITTED",
      merginProjectVersion: finalVersion.projectVersion,
      publicationAuthor: finalVersion.merginAuthor,
      publicationMarker: finalVersion.publicationMarkers[0],
      recoveredByIntake: true,
    };
    await client.query(`
      INSERT INTO rockdev.offline_sync_receipts_v3 (
        id, batch_id, ordered_operations_sha256, terminal_stage,
        mergin_project_version, receipt, receipt_sha256
      ) VALUES ($1,$2,$3,'MERGIN_COMMITTED',$4,$5::jsonb,$6)
      ON CONFLICT (batch_id) DO NOTHING
    `, [randomUUID(), row.id, orderedOperationsSha256, finalVersion.projectVersion,
      JSON.stringify(receipt), this.digest(receipt)]);
  }

  private async readOfflineV3PlaceDeltas(
    client: PoolClient,
    projectId: string,
    projectVersion: number,
    actorUserId: string,
    changes: MerginPlaceUpsert[],
  ): Promise<ReadonlyMap<string, OfflineV3PlaceDelta> | undefined> {
    const result = await client.query<{
      id: string;
      actor_user_id: string;
      payload: unknown;
    }>(`
      SELECT id, actor_user_id, payload
      FROM rockdev.offline_sync_batches
      WHERE project_id = $1 AND mergin_project_version = $2
        AND sync_schema_version IN (4,5,6,7)
      ORDER BY id
      LIMIT 2
      FOR SHARE
    `, [projectId, projectVersion]);
    if (result.rows.length === 0) return undefined;
    if (result.rows.length !== 1) {
      throw new MerginReconciliationError(
        "offline_v3_version_ambiguous",
        "Mergin project version is linked to more than one retained offline v3 batch",
      );
    }
    const row = result.rows[0]!;
    if (row.actor_user_id !== actorUserId) {
      throw new MerginReconciliationError(
        "offline_v3_actor_mismatch",
        "Mergin author does not match the actor retained with its offline v3 batch",
      );
    }
    const batch = RockdevRetainedOfflineSyncBatchSchema.parse(row.payload);
    if (batch.batchId !== row.id || batch.projectId !== projectId) {
      throw new MerginReconciliationError(
        "offline_v3_identity_mismatch",
        "Retained offline v3 payload does not match its immutable database identity",
      );
    }
    const deltas = deriveOfflineV3PlaceDeltas(batch);
    const expectedFeatureIds = [...deltas.keys()].sort();
    const observedFeatureIds = [...new Set(changes.map((change) => change.featureId))].sort();
    if (changes.length !== observedFeatureIds.length ||
        canonicalJson(expectedFeatureIds) !== canonicalJson(observedFeatureIds)) {
      throw new MerginReconciliationError(
        "offline_v3_place_set_mismatch",
        "Field-v2 place changes do not exactly match the retained ordered offline batch",
      );
    }
    return deltas;
  }

  private async applyDevelopmentPlaces(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    changes: MerginPlaceUpsert[],
    offlineV3PlaceDeltas?: ReadonlyMap<string, OfflineV3PlaceDelta>,
  ): Promise<{ applied: number; quarantined: number }> {
    const pending = new Map(changes.map((change) => [change.featureId, change]));
    let applied = 0;
    let quarantined = 0;
    while (pending.size > 0) {
      let progressed = false;
      for (const [featureId, change] of [...pending.entries()].sort(([left], [right]) =>
        left.localeCompare(right))) {
        const parentFeatureId = change.payload.parentFeatureId;
        if (parentFeatureId && pending.has(parentFeatureId)) continue;
        const wasApplied = await this.applyOrQuarantine(
          client,
          batchId,
          project,
          finalVersion,
          actorUserId,
          permissions,
          change,
          offlineV3PlaceDeltas?.get(featureId),
        );
        pending.delete(featureId);
        if (wasApplied) applied += 1;
        else quarantined += 1;
        progressed = true;
      }
      if (progressed) continue;
      for (const [featureId, change] of pending) {
        await this.recordQuarantine(client, batchId, project.id, actorUserId, {
          change,
          payload: change,
          reasonCode: "place_dependency_cycle",
          reasonDetail: "Field-v2 parent references form a cycle in this Mergin version",
          sourceChangeCount: 1,
        });
        pending.delete(featureId);
        quarantined += 1;
      }
    }
    return { applied, quarantined };
  }

  private async applyOrQuarantine(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: ApplicableMerginUpsert,
    offlineV3PlaceDelta?: OfflineV3PlaceDelta,
  ): Promise<boolean> {
    await client.query("SAVEPOINT rockdev_mergin_change");
    try {
      await this.applyChange(
        client,
        batchId,
        project,
        finalVersion,
        actorUserId,
        permissions,
        change,
        offlineV3PlaceDelta,
      );
      await client.query("RELEASE SAVEPOINT rockdev_mergin_change");
      return true;
    } catch (error) {
      if (!(error instanceof ChangeQuarantineError)) throw error;
      await client.query("ROLLBACK TO SAVEPOINT rockdev_mergin_change");
      await client.query("RELEASE SAVEPOINT rockdev_mergin_change");
      if (error.projectionEcho) {
        await this.recordProjectionEcho(
          client,
          batchId,
          finalVersion.projectVersion,
          error.projectionEcho,
          false,
        );
      }
      await this.recordQuarantine(client, batchId, project.id, actorUserId, {
        change,
        payload: change,
        reasonCode: error.code,
        reasonDetail: error.message,
        sourceChangeCount: 1,
      });
      return false;
    }
  }

  private async applyChange(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: ApplicableMerginUpsert,
    offlineV3PlaceDelta?: OfflineV3PlaceDelta,
  ): Promise<void> {
    switch (change.entityKind) {
      case "DEVELOPMENT_PLACE":
        await this.applyDevelopmentPlace(
          client,
          batchId,
          project,
          finalVersion,
          actorUserId,
          permissions,
          change,
          offlineV3PlaceDelta,
        );
        return;
      case "PHOTO_SUBMISSION":
        await this.applyPhoto(
          client,
          batchId,
          project,
          finalVersion,
          actorUserId,
          permissions,
          change,
        );
        return;
      case "DEVELOPMENT_PROBLEM":
        await this.applyDevelopmentProblem(client,batchId,project,finalVersion,actorUserId,permissions,change);
        return;
    }
  }

  private async applyDevelopmentProblem(
    client:PoolClient,
    batchId:string,
    project:ProjectRow,
    finalVersion:MerginCeFinalVersion,
    actorUserId:string,
    permissions:EffectiveMutationPermissions,
    change:MerginDevelopmentProblemUpsertV1,
  ):Promise<void> {
    if(project.field_schema_version!=="rockdev-field-v5")throw new ChangeQuarantineError(
      "field_schema_entity_mismatch","Development problems are accepted only from rockdev-field-v5");
    const observedSnapshot={schemaVersion:5,fieldSchemaVersion:"rockdev-field-v5",
      projectionIntentId:change.payload.projectionIntentId,subjectKind:"PROBLEM",sourceFeatureId:change.featureId,
      boulderFeatureId:change.payload.boulderFeatureId,problemName:change.payload.problemName,
      stableCode:change.payload.stableCode,metadataRevision:change.payload.metadataRevision,
      characteristics:change.payload.characteristics,observedAt:change.payload.observedAt};
    const observedSnapshotSha256=this.digest(observedSnapshot);
    const selected=await client.query<{
      id:string;intent_sha256:string;source_feature_id:string;subject_revision:string;assigned_actor_user_id:string;
      topo_line_id:string;expected_boulder_feature_id:string;status:"PENDING"|"PUBLISHING"|"MERGIN_COMMITTED"|"APPLIED"|"BLOCKED";
      attempt_count:number;latest_attempt_id:string|null;
    }>(`SELECT intent.id,intent.intent_sha256,intent.source_feature_id,intent.subject_revision,
      intent.assigned_actor_user_id,intent.topo_line_id,intent.subject_snapshot->>'boulderFeatureId' expected_boulder_feature_id,
      work.status,work.attempt_count,(SELECT attempt.id FROM rockdev.subject_projection_attempts_v5 attempt
        WHERE attempt.intent_id=intent.id ORDER BY attempt.attempt_number DESC LIMIT 1) latest_attempt_id
      FROM rockdev.subject_projection_intents_v5 intent JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
      WHERE intent.id=$1 AND intent.target_project_id=$2 AND intent.subject_kind='TOPO_LINE'`,
    [change.payload.projectionIntentId,project.id]);
    const expected=selected.rows[0];
    if(!expected)throw new ChangeQuarantineError("projection_intent_unknown",
      "Field-v5 problem declares an intent outside the generic subject ledger");
    const mismatch=expected.source_feature_id!==change.featureId?"projection_identity_mismatch":
      Number(expected.subject_revision)!==change.payload.metadataRevision?"projection_revision_stale":
        expected.intent_sha256!==observedSnapshotSha256?"projection_snapshot_mismatch":undefined;
    const recoveryStatus=expected.status==="PUBLISHING"||(expected.status==="PENDING"&&expected.attempt_count>0);
    if(!mismatch&&expected.assigned_actor_user_id!==actorUserId)throw new ChangeQuarantineError(
      "projection_echo_actor_mismatch","Mergin author does not match the retained problem projection actor");
    if(!mismatch&&recoveryStatus&&!this.hasExactProjectionMarker(finalVersion,expected.id,expected.intent_sha256,
      expected.source_feature_id))throw new ChangeQuarantineError("projection_echo_marker_missing",
        "Uncertain problem projection commit has no exact marker");
    if(!mismatch&&!recoveryStatus&&!(["MERGIN_COMMITTED","APPLIED"] as string[]).includes(expected.status))
      throw new ChangeQuarantineError("projection_echo_uncommitted","Problem projection is not locally committed");
    if(mismatch&&(expected.status!=="APPLIED"||expected.source_feature_id!==change.featureId))
      throw new ChangeQuarantineError(mismatch,"Edited problem differs from an unapplied projection intent");
    if(!mismatch) {
      if(!expected.latest_attempt_id)throw new ChangeQuarantineError("projection_attempt_missing",
        "Problem projection echo has no immutable publication attempt");
      if(recoveryStatus) {
        const receipt={schemaVersion:5,contract:"topomare.rockdev.subject-projection-receipt.v5",
          projectionIntentId:expected.id,outcome:"MERGIN_COMMITTED",merginProjectVersion:finalVersion.projectVersion,
          publicationAuthor:finalVersion.merginAuthor,publicationMarker:finalVersion.publicationMarkers[0],recoveredByIntake:true};
        await client.query(`INSERT INTO rockdev.subject_projection_receipts_v5(id,attempt_id,intent_id,outcome,
          mergin_project_version,receipt,receipt_sha256) VALUES($1,$2,$3,'MERGIN_COMMITTED',$4,$5::jsonb,$6)
          ON CONFLICT(attempt_id,outcome) DO NOTHING`,[randomUUID(),expected.latest_attempt_id,expected.id,
          finalVersion.projectVersion,JSON.stringify(receipt),this.digest(receipt)]);
      }
      await client.query(`UPDATE rockdev.subject_projection_work_v5 SET status='APPLIED',mergin_project_version=$2,
        committed_at=coalesce(committed_at,clock_timestamp()),applied_at=clock_timestamp(),blocked_reason=NULL,
        lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE intent_id=$1 AND status<>'BLOCKED'`,
      [expected.id,finalVersion.projectVersion]);
      const receipt={schemaVersion:5,contract:"topomare.rockdev.subject-projection-receipt.v5",
        projectionIntentId:expected.id,intakeBatchId:batchId,sourceFeatureId:change.featureId,
        observedSnapshotSha256,outcome:"APPLIED",merginProjectVersion:finalVersion.projectVersion};
      await client.query(`INSERT INTO rockdev.subject_projection_receipts_v5(id,attempt_id,intent_id,outcome,
        mergin_project_version,receipt,receipt_sha256) VALUES($1,$2,$3,'APPLIED',$4,$5::jsonb,$6)
        ON CONFLICT(attempt_id,outcome) DO NOTHING`,[randomUUID(),expected.latest_attempt_id,expected.id,
        finalVersion.projectVersion,JSON.stringify(receipt),this.digest(receipt)]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,target_type,target_id,detail)
        VALUES($1,$2,'rockdev.subject_projection.echo_applied','rockdev.subject_projection_intent_v5',$3,$4::jsonb)`,
      [actorUserId,RECONCILER_SERVICE_ID,expected.id,JSON.stringify({intakeBatchId:batchId,
        projectVersion:finalVersion.projectVersion,sourceFeatureId:change.featureId})]);
      return;
    }
    this.requirePermission(permissions,"rockdev.topo.draw");
    const lineResult=await client.query<{line_id:string;problem_name:string|null;stable_code:string;metadata_revision:string;
      boulder_id:string;boulder_aggregate_revision:string}>(`
      SELECT line.id line_id,line.problem_name,line.stable_code,line.metadata_revision,submission.boulder_id,
        boulder.aggregate_revision boulder_aggregate_revision
      FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
      JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
      JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id
      WHERE line.id=$1 AND line.state='ACTIVE' AND document.state='ACTIVE' AND photo.deleted_at IS NULL
        AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
      FOR UPDATE OF line,boulder`,[expected.topo_line_id]);
    const line=lineResult.rows[0];
    if(!line)throw new ChangeQuarantineError("problem_unavailable","Problem or its drawing source is not active");
    if(line.line_id!==change.featureId||line.problem_name!==change.payload.problemName||
      line.stable_code!==change.payload.stableCode||expected.expected_boulder_feature_id!==change.payload.boulderFeatureId)
      throw new ChangeQuarantineError("immutable_problem_identity","Offline problem identity fields are immutable");
    const assignment=await client.query<{allowed:boolean}>(`SELECT EXISTS(SELECT 1
      FROM rockdev.mergin_project_memberships membership WHERE membership.project_id=$2
        AND membership.user_id=$4 AND membership.active AND membership.role IN ('writer','editor')) allowed`,[
      line.boulder_id,project.id,change.payload.boulderFeatureId,actorUserId]);
    if(assignment.rows[0]?.allowed!==true)throw new ChangeQuarantineError("assignment_required",
      "Problem characteristics require an active field-project writer membership");
    const retained=await client.query<{payload:unknown}>(`SELECT payload FROM rockdev.offline_sync_batches
      WHERE project_id=$1 AND mergin_project_version=$2 AND actor_user_id=$3 AND sync_schema_version IN (6,7)
      ORDER BY id LIMIT 2 FOR SHARE`,[project.id,finalVersion.projectVersion,actorUserId]);
    if(retained.rows.length!==1)throw new ChangeQuarantineError("offline_characteristic_evidence_missing",
      "Changed problem characteristics require one retained current sync batch");
    const batch=RockdevRetainedOfflineSyncBatchSchema.parse(retained.rows[0]!.payload);
    if(![6,7].includes(batch.schemaVersion))throw new ChangeQuarantineError("offline_characteristic_evidence_missing",
      "Changed problem characteristics require current sync evidence");
    const rows=await client.query<{key:CharacteristicMutationValue["key"];value_schema_version:number;payload:unknown;
      observer_user_id:string;observed_at:Date}>(`SELECT key::text,value_schema_version,payload,observer_user_id,observed_at
      FROM rockdev.subject_characteristics WHERE topo_line_id=$1 AND status='ACTIVE' ORDER BY key`,[line.line_id]);
    type Stored={value:CharacteristicMutationValue;observer:string;observedAt:string};
    const values=new Map<CharacteristicMutationValue["key"],Stored>(rows.rows.map(row=>[row.key,{
      value:{key:row.key,valueSchemaVersion:row.value_schema_version,value:row.payload} as CharacteristicMutationValue,
      observer:row.observer_user_id,observedAt:row.observed_at.toISOString(),
    }]));
    const sorted=()=>[...values.values()].map(item=>item.value).sort((a,b)=>a.key.localeCompare(b.key));
    let revision=Number(line.metadata_revision),matched=0;
    for(const operation of batch.operations) {
      if(operation.kind!=="PROBLEM_CHARACTERISTICS_PATCH"||operation.problemId!==line.line_id)continue;
      if(operation.expectedRevision!==revision)throw new ChangeQuarantineError("problem_revision_conflict",
        "Retained problem characteristic operations are stale or out of order");
      const before=sorted();
      for(const key of operation.remove)values.delete(key);
      for(const value of operation.upsert)values.set(value.key,{value,observer:actorUserId,observedAt:operation.observedAt});
      const after=sorted();
      if(canonicalJson(before)===canonicalJson(after))throw new ChangeQuarantineError("characteristics_no_change",
        "Retained problem characteristic patch is a no-op against canonical state");
      revision+=1;matched+=1;
      const response={schemaVersion:1,revision,characteristics:after};
      await client.query(`INSERT INTO rockdev.characteristic_mutations(mutation_id,actor_user_id,subject_kind,subject_id,
        request_sha256,expected_revision,resulting_revision,observed_at,before_values,after_values,response_snapshot,
        invalidation_reason) VALUES($1,$2,'TOPO_LINE',$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11)`,[
        operation.operationId,actorUserId,line.line_id,this.digest(operation),operation.expectedRevision,revision,
        operation.observedAt,JSON.stringify(before),JSON.stringify(after),JSON.stringify(response),
        "OFFLINE_FIELD_V5_RECONCILIATION",
      ]);
    }
    if(matched===0||revision!==change.payload.metadataRevision||
      canonicalJson(sorted())!==canonicalJson(change.payload.characteristics))throw new ChangeQuarantineError(
        "offline_characteristic_projection_mismatch","Problem projection does not equal retained ordered patches");
    await this.setFieldProjectionSuppressed(client,true);
    await client.query("DELETE FROM rockdev.subject_characteristics WHERE topo_line_id=$1",[line.line_id]);
    for(const item of values.values())await client.query(`INSERT INTO rockdev.subject_characteristics(topo_line_id,key,
      value_schema_version,payload,observer_user_id,observed_at,source) VALUES($1,$2::rockdev.characteristic_key,$3,$4::jsonb,$5,$6,'FIELD')`,
    [line.line_id,item.value.key,item.value.valueSchemaVersion,JSON.stringify(item.value.value),item.observer,item.observedAt]);
    await client.query("UPDATE rockdev.topo_lines SET metadata_revision=$2 WHERE id=$1",[line.line_id,revision]);
    await client.query(`UPDATE rockdev.boulders SET aggregate_revision=aggregate_revision+$2,updated_at=clock_timestamp()
      WHERE id=$1`,[line.boulder_id,matched]);
    await this.setFieldProjectionSuppressed(client,false);
    await client.query("SELECT rockdev.enqueue_subject_projection_v5('TOPO_LINE',$1,$2)",[line.line_id,actorUserId]);
    await client.query("SELECT rockdev.enqueue_subject_projection_v5('BOULDER',$1,$2)",[line.boulder_id,actorUserId]);
    await this.recordAcceptedChange(client,batchId,project.id,finalVersion,actorUserId,change,"topo_line",
      line.line_id,change.payload.observedAt,"mergin.development_problem.characteristics_updated");
  }

  private async applyDevelopmentPlace(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginPlaceUpsert,
    offlineV3PlaceDelta?: OfflineV3PlaceDelta,
  ): Promise<void> {
    if (!["rockdev-field-v3","rockdev-field-v4","rockdev-field-v5"].includes(project.field_schema_version)) {
      throw new ChangeQuarantineError(
        "field_schema_entity_mismatch",
        "Unified development places are accepted only from rockdev-field-v3",
      );
    }
    const fieldV5Change=project.field_schema_version==="rockdev-field-v5"
      ?MerginDevelopmentPlaceUpsertV5Schema.parse(change):undefined;
    const observedSnapshot = this.fieldProjectionSnapshot(change,project.field_schema_version);
    const observedSnapshotSha256 = this.digest(observedSnapshot);
    let ledgerContinuation = false;
    let directPlaceId: string | undefined;
    if(project.field_schema_version==="rockdev-field-v5"&&change.payload.projectionIntentId) {
      const subject=await this.reconcileSubjectPlaceProjectionV5(client,batchId,project,finalVersion,
        actorUserId,fieldV5Change!,observedSnapshotSha256);
      if(subject.appliedEcho)return;
      ledgerContinuation=true;
      directPlaceId=subject.canonicalPlaceId;
    }
    if (project.field_schema_version!=="rockdev-field-v5"&&change.payload.projectionIntentId) {
      const intent = await client.query<{
        id: string;
        intent_sha256: string;
        source_feature_id: string;
        place_aggregate_revision: string;
        assigned_actor_user_id: string;
        container_place_id: string | null;
        boulder_id: string | null;
        place_kind: "REGION" | "AREA" | "SECTOR" | "BOULDER";
        status: "PENDING" | "PUBLISHING" | "MERGIN_COMMITTED" | "APPLIED" | "BLOCKED";
        attempt_count: number;
        latest_attempt_id: string | null;
        direct_source: boolean;
      }>(`
        SELECT intent.id, intent.intent_sha256, intent.source_feature_id,
               intent.place_kind,
               intent.place_aggregate_revision, intent.assigned_actor_user_id,
               intent.container_place_id, intent.boulder_id, work.status,
               work.attempt_count,
               (SELECT attempt.id FROM rockdev.field_projection_attempts AS attempt
                WHERE attempt.intent_id = intent.id
                ORDER BY attempt.attempt_number DESC LIMIT 1) AS latest_attempt_id,
               coalesce(container.source_kind = 'DIRECT', false)
                 OR coalesce(boulder.creation_origin = 'DIRECT', false) AS direct_source
        FROM rockdev.field_projection_intents AS intent
        JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
        LEFT JOIN rockdev.development_place_containers AS container
          ON container.id = intent.container_place_id
        LEFT JOIN rockdev.boulders AS boulder ON boulder.id = intent.boulder_id
        WHERE intent.id = $1 AND intent.target_project_id = $2
          AND intent.field_schema_version = $3
      `, [change.payload.projectionIntentId, project.id, project.field_schema_version]);
      const expected = intent.rows[0];
      if (!expected) {
        throw new ChangeQuarantineError(
          "projection_intent_unknown",
          "Field row declares a projection intent outside this immutable project ledger",
        );
      }
      if (expected.place_kind !== change.payload.kind) {
        throw new ChangeQuarantineError(
          "immutable_place_kind",
          "Projected field row cannot change the place kind retained by its immutable intent",
        );
      }
      const mismatch = expected.source_feature_id !== change.featureId
        ? "projection_identity_mismatch"
        : Number(expected.place_aggregate_revision) !== change.payload.aggregateRevision
          ? "projection_revision_stale"
          : expected.intent_sha256 !== observedSnapshotSha256
            ? "projection_snapshot_mismatch"
            : undefined;
      const recoveryStatus = expected.status === "PUBLISHING" ||
        (expected.status === "PENDING" && expected.attempt_count > 0);
      if (!mismatch && expected.assigned_actor_user_id !== actorUserId) {
        throw new ChangeQuarantineError(
          "projection_echo_actor_mismatch",
          "Mergin author does not match the actor retained with this projection",
          {
            intentId: expected.id,
            sourceFeatureId: change.featureId,
            observedSnapshotSha256,
            mismatchReason: "projection_echo_actor_mismatch",
          },
        );
      }
      if (!mismatch && recoveryStatus && !this.hasExactProjectionMarker(
        finalVersion,
        expected.id,
        expected.intent_sha256,
        expected.source_feature_id,
      )) {
        throw new ChangeQuarantineError(
          "projection_echo_marker_missing",
          "Uncertain projection commit has no exact immutable publication marker",
          {
            intentId: expected.id,
            sourceFeatureId: change.featureId,
            observedSnapshotSha256,
            mismatchReason: "projection_echo_marker_missing",
          },
        );
      }
      if (!mismatch && !recoveryStatus && expected.status !== "MERGIN_COMMITTED" &&
          expected.status !== "APPLIED") {
        throw new ChangeQuarantineError(
          "projection_echo_uncommitted",
          "Field row declares an exact projection that is not locally committed",
          {
            intentId: expected.id,
            sourceFeatureId: change.featureId,
            observedSnapshotSha256,
            mismatchReason: "projection_echo_uncommitted",
          },
        );
      }
      if (mismatch && (expected.status !== "APPLIED" ||
          expected.source_feature_id !== change.featureId)) {
        throw new ChangeQuarantineError(
          mismatch,
          "Projected field row differs from its retained Rockdev intent",
          {
            intentId: expected.id,
            sourceFeatureId: change.featureId,
            observedSnapshotSha256,
            mismatchReason: mismatch,
          },
        );
      }
      if (!mismatch) {
        await this.recordProjectionEcho(
          client,
          batchId,
          finalVersion.projectVersion,
          {
            intentId: expected.id,
            sourceFeatureId: change.featureId,
            observedSnapshotSha256,
            mismatchReason: "projection_snapshot_mismatch",
          },
          true,
        );
        if (recoveryStatus) {
          if (!expected.latest_attempt_id) {
            throw new ChangeQuarantineError(
              "projection_attempt_missing",
              "Recoverable projection has no immutable publication attempt",
            );
          }
          const recoveredReceipt = {
            schemaVersion: 1,
            contract: "topomare.rockdev.field-projection-receipt.v1",
            projectionIntentId: expected.id,
            attemptNumber: expected.attempt_count,
            outcome: "MERGIN_COMMITTED",
            merginProjectVersion: finalVersion.projectVersion,
            publicationAuthor: finalVersion.merginAuthor,
            publicationMarker: finalVersion.publicationMarkers[0],
            recoveredByIntake: true,
          };
          await client.query(`
            INSERT INTO rockdev.field_projection_receipts (
              id, attempt_id, intent_id, outcome, mergin_project_version,
              receipt, receipt_sha256
            ) VALUES ($1,$2,$3,'MERGIN_COMMITTED',$4,$5::jsonb,$6)
            ON CONFLICT (attempt_id, outcome) DO NOTHING
          `, [randomUUID(), expected.latest_attempt_id, expected.id,
            finalVersion.projectVersion, JSON.stringify(recoveredReceipt),
            this.digest(recoveredReceipt)]);
        }
        await client.query(`
          UPDATE rockdev.field_projection_work
          SET status = 'APPLIED', mergin_project_version = $2,
              committed_at = coalesce(committed_at, clock_timestamp()),
              applied_at = clock_timestamp(), blocked_reason = NULL,
              lease_owner = NULL, lease_expires_at = NULL,
              updated_at = clock_timestamp()
          WHERE intent_id = $1 AND status <> 'BLOCKED'
        `, [expected.id, finalVersion.projectVersion]);
        const attempt = await client.query<{ id: string }>(`
          SELECT id FROM rockdev.field_projection_attempts
          WHERE intent_id = $1 ORDER BY attempt_number DESC LIMIT 1
        `, [expected.id]);
        if (attempt.rows[0]) {
          const receipt = {
            schemaVersion: 1,
            contract: "topomare.rockdev.field-projection-receipt.v1",
            projectionIntentId: expected.id,
            intakeBatchId: batchId,
            sourceFeatureId: change.featureId,
            observedSnapshotSha256,
            outcome: "APPLIED",
            merginProjectVersion: finalVersion.projectVersion,
          };
          await client.query(`
            INSERT INTO rockdev.field_projection_receipts (
              id, attempt_id, intent_id, outcome, mergin_project_version,
              receipt, receipt_sha256
            ) VALUES ($1,$2,$3,'APPLIED',$4,$5::jsonb,$6)
            ON CONFLICT (attempt_id, outcome) DO NOTHING
          `, [randomUUID(), attempt.rows[0].id, expected.id, finalVersion.projectVersion,
            JSON.stringify(receipt), this.digest(receipt)]);
        }
        await client.query(`
          INSERT INTO rockdev.place_field_assignments_v2 (
            id, container_place_id, boulder_id, project_id, source_feature_id,
            actor_user_id, assigned_by, projection_intent_id
          ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7)
          ON CONFLICT DO NOTHING
        `, [randomUUID(), expected.container_place_id, expected.boulder_id, project.id,
          change.featureId, expected.assigned_actor_user_id, expected.id]);
        await client.query(`
          UPDATE rockdev.place_field_assignments_v2
          SET projection_intent_id = $5
          WHERE project_id = $1 AND source_feature_id = $2
            AND actor_user_id = $3 AND revoked_at IS NULL
            AND coalesce(container_place_id, boulder_id) = $4
            AND projection_intent_id IS NULL
        `, [project.id, change.featureId, expected.assigned_actor_user_id,
          expected.container_place_id ?? expected.boulder_id, expected.id]);
        await client.query(`
          INSERT INTO rockdev.audit_events (
            actor_user_id, actor_service, action, target_type, target_id, detail
          ) VALUES ($1,$2,'rockdev.field_projection.echo_applied',
            'rockdev.field_projection_intent',$3,$4::jsonb)
        `, [actorUserId, RECONCILER_SERVICE_ID, expected.id, JSON.stringify({
          intakeBatchId: batchId,
          projectVersion: finalVersion.projectVersion,
          sourceFeatureId: change.featureId,
        })]);
        return;
      }
      // Once the exact projection echo is retained as APPLIED, the same
      // projection ID is the immutable bridge for later field edits. Normal
      // canonical revision checks below still reject stale or skipped work.
      const canonicalPlaceId = expected.container_place_id ?? expected.boulder_id;
      if (!canonicalPlaceId) throw new Error("projection intent has no canonical place identity");
      await this.requireActiveV2Assignment(
        client,
        canonicalPlaceId,
        project.id,
        change.featureId,
        actorUserId,
      );
      ledgerContinuation = true;
      if (expected.direct_source) {
        directPlaceId = canonicalPlaceId;
      }
    }

    const collision = ledgerContinuation ? { rows: [{ present: false }] }
      : await client.query<{ present: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM rockdev.development_place_containers WHERE id = $1
        UNION ALL
        SELECT 1 FROM rockdev.boulders WHERE id = $1
      ) AS present
      `, [change.featureId]);
    if (collision.rows[0]?.present) {
      throw new ChangeQuarantineError(
        "unledgered_direct_identity",
        "A field feature collides with a canonical place but has no projection intent",
      );
    }
    if (["REGION", "AREA", "SECTOR"].includes(change.payload.kind)) {
      throw new ChangeQuarantineError(
        "manual_grouping_retired",
        "Region, Area, and Sector edits are derived from Boulder locations",
      );
    }
    const parent = change.payload.parentFeatureId === null
      ? null
      : await this.resolveV2Parent(client, project.id, change.payload.parentFeatureId,
        project.field_schema_version);
    this.assertV2ParentKind(change.payload.kind, parent);
    if (change.payload.kind === "BOULDER") {
      if(project.field_schema_version==="rockdev-field-v5")await this.setFieldProjectionSuppressed(client,true);
      await this.applyDevelopmentBoulder(
        client,
        batchId,
        project,
        finalVersion,
        actorUserId,
        permissions,
        change,
        parent,
        directPlaceId,
        offlineV3PlaceDelta,
      );
      if(project.field_schema_version==="rockdev-field-v5") {
        const subject=await this.applyFieldV5PlaceCharacteristics(client,batchId,project,finalVersion,
          actorUserId,fieldV5Change!,directPlaceId);
        await this.setFieldProjectionSuppressed(client,false);
        await client.query("SELECT rockdev.enqueue_subject_projection_v5($1,$2,$3)",[
          subject.subjectKind,subject.id,actorUserId]);
      }
      return;
    }
    if(project.field_schema_version==="rockdev-field-v5")await this.setFieldProjectionSuppressed(client,true);
    await this.applyDevelopmentContainer(
      client,
      batchId,
      project,
      finalVersion,
      actorUserId,
      permissions,
      change,
      parent,
      directPlaceId,
      offlineV3PlaceDelta,
    );
    if(project.field_schema_version==="rockdev-field-v5") {
      const subject=await this.applyFieldV5PlaceCharacteristics(client,batchId,project,finalVersion,
        actorUserId,fieldV5Change!,directPlaceId);
      await this.setFieldProjectionSuppressed(client,false);
      await client.query("SELECT rockdev.enqueue_subject_projection_v5($1,$2,$3)",[
        subject.subjectKind,subject.id,actorUserId]);
    }
  }

  private async reconcileSubjectPlaceProjectionV5(
    client:PoolClient,
    batchId:string,
    project:ProjectRow,
    finalVersion:MerginCeFinalVersion,
    actorUserId:string,
    change:MerginDevelopmentPlaceUpsertV5,
    observedSnapshotSha256:string,
  ):Promise<{appliedEcho:boolean;canonicalPlaceId:string}> {
    const intent=await client.query<{
      id:string;intent_sha256:string;source_feature_id:string;subject_revision:string;
      assigned_actor_user_id:string;container_place_id:string|null;boulder_id:string|null;
      place_kind:string;status:"PENDING"|"PUBLISHING"|"MERGIN_COMMITTED"|"APPLIED"|"BLOCKED";
      attempt_count:number;latest_attempt_id:string|null;
    }>(`
      SELECT intent.id,intent.intent_sha256,intent.source_feature_id,intent.subject_revision,
        intent.assigned_actor_user_id,intent.container_place_id,intent.boulder_id,
        intent.subject_snapshot->>'kind' place_kind,work.status,work.attempt_count,
        (SELECT attempt.id FROM rockdev.subject_projection_attempts_v5 attempt
          WHERE attempt.intent_id=intent.id ORDER BY attempt.attempt_number DESC LIMIT 1) latest_attempt_id
      FROM rockdev.subject_projection_intents_v5 intent
      JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
      WHERE intent.id=$1 AND intent.target_project_id=$2 AND intent.field_schema_version='rockdev-field-v5'
        AND intent.subject_kind IN ('CONTAINER_PLACE','BOULDER')
    `,[change.payload.projectionIntentId,project.id]);
    const expected=intent.rows[0];
    if(!expected)throw new ChangeQuarantineError("projection_intent_unknown",
      "Field-v5 place row declares an intent outside the generic subject ledger");
    const canonicalPlaceId=expected.container_place_id??expected.boulder_id;
    if(!canonicalPlaceId)throw new Error("field-v5 place intent has no canonical subject");
    if(expected.place_kind!==change.payload.kind)throw new ChangeQuarantineError("immutable_place_kind",
      "Projected field-v5 row cannot change its retained place kind");
    const mismatch=expected.source_feature_id!==change.featureId?"projection_identity_mismatch":
      Number(expected.subject_revision)!==change.payload.aggregateRevision?"projection_revision_stale":
        expected.intent_sha256!==observedSnapshotSha256?"projection_snapshot_mismatch":undefined;
    const recoveryStatus=expected.status==="PUBLISHING"||(expected.status==="PENDING"&&expected.attempt_count>0);
    if(!mismatch&&expected.assigned_actor_user_id!==actorUserId)throw new ChangeQuarantineError(
      "projection_echo_actor_mismatch","Mergin author does not match the retained field-v5 projection actor");
    if(!mismatch&&recoveryStatus&&!this.hasExactProjectionMarker(finalVersion,expected.id,
      expected.intent_sha256,expected.source_feature_id))throw new ChangeQuarantineError(
        "projection_echo_marker_missing","Uncertain field-v5 projection commit has no exact marker");
    if(!mismatch&&!recoveryStatus&&!(["MERGIN_COMMITTED","APPLIED"] as string[]).includes(expected.status))
      throw new ChangeQuarantineError("projection_echo_uncommitted","Field-v5 projection is not locally committed");
    if(mismatch&&(expected.status!=="APPLIED"||expected.source_feature_id!==change.featureId))
      throw new ChangeQuarantineError(mismatch,"Edited field-v5 place differs from an unapplied projection intent");
    if(mismatch) {
      await this.requireActiveV2Assignment(client,canonicalPlaceId,project.id,change.featureId,actorUserId);
      return {appliedEcho:false,canonicalPlaceId};
    }
    if(!expected.latest_attempt_id)throw new ChangeQuarantineError("projection_attempt_missing",
      "Field-v5 projection echo has no immutable publication attempt");
    if(recoveryStatus) {
      const receipt={schemaVersion:5,contract:"topomare.rockdev.subject-projection-receipt.v5",
        projectionIntentId:expected.id,outcome:"MERGIN_COMMITTED",merginProjectVersion:finalVersion.projectVersion,
        publicationAuthor:finalVersion.merginAuthor,publicationMarker:finalVersion.publicationMarkers[0],recoveredByIntake:true};
      await client.query(`INSERT INTO rockdev.subject_projection_receipts_v5(id,attempt_id,intent_id,outcome,
        mergin_project_version,receipt,receipt_sha256) VALUES($1,$2,$3,'MERGIN_COMMITTED',$4,$5::jsonb,$6)
        ON CONFLICT(attempt_id,outcome) DO NOTHING`,[randomUUID(),expected.latest_attempt_id,expected.id,
        finalVersion.projectVersion,JSON.stringify(receipt),this.digest(receipt)]);
    }
    await client.query(`UPDATE rockdev.subject_projection_work_v5 SET status='APPLIED',mergin_project_version=$2,
      committed_at=coalesce(committed_at,clock_timestamp()),applied_at=clock_timestamp(),blocked_reason=NULL,
      lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE intent_id=$1 AND status<>'BLOCKED'`,
    [expected.id,finalVersion.projectVersion]);
    const appliedReceipt={schemaVersion:5,contract:"topomare.rockdev.subject-projection-receipt.v5",
      projectionIntentId:expected.id,intakeBatchId:batchId,sourceFeatureId:change.featureId,
      observedSnapshotSha256,outcome:"APPLIED",merginProjectVersion:finalVersion.projectVersion};
    await client.query(`INSERT INTO rockdev.subject_projection_receipts_v5(id,attempt_id,intent_id,outcome,
      mergin_project_version,receipt,receipt_sha256) VALUES($1,$2,$3,'APPLIED',$4,$5::jsonb,$6)
      ON CONFLICT(attempt_id,outcome) DO NOTHING`,[randomUUID(),expected.latest_attempt_id,expected.id,
      finalVersion.projectVersion,JSON.stringify(appliedReceipt),this.digest(appliedReceipt)]);
    await client.query(`INSERT INTO rockdev.place_field_assignments_v2(id,container_place_id,boulder_id,project_id,
      source_feature_id,actor_user_id,assigned_by,subject_projection_intent_id_v5)
      VALUES($1,$2,$3,$4,$5,$6,$6,$7) ON CONFLICT DO NOTHING`,[randomUUID(),expected.container_place_id,
      expected.boulder_id,project.id,change.featureId,expected.assigned_actor_user_id,expected.id]);
    await client.query(`UPDATE rockdev.place_field_assignments_v2 SET subject_projection_intent_id_v5=$5
      WHERE project_id=$1 AND source_feature_id=$2 AND actor_user_id=$3 AND revoked_at IS NULL
        AND coalesce(container_place_id,boulder_id)=$4 AND projection_intent_id IS NULL
        AND subject_projection_intent_id_v5 IS NULL`,[project.id,change.featureId,expected.assigned_actor_user_id,
      canonicalPlaceId,expected.id]);
    await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,target_type,target_id,detail)
      VALUES($1,$2,'rockdev.subject_projection.echo_applied','rockdev.subject_projection_intent_v5',$3,$4::jsonb)`,
    [actorUserId,RECONCILER_SERVICE_ID,expected.id,JSON.stringify({intakeBatchId:batchId,
      projectVersion:finalVersion.projectVersion,sourceFeatureId:change.featureId})]);
    return {appliedEcho:true,canonicalPlaceId};
  }

  private async applyFieldV5PlaceCharacteristics(
    client:PoolClient,
    batchId:string,
    project:ProjectRow,
    finalVersion:MerginCeFinalVersion,
    actorUserId:string,
    change:MerginDevelopmentPlaceUpsertV5,
    directPlaceId?:string,
  ):Promise<{id:string;subjectKind:"CONTAINER_PLACE"|"BOULDER"}> {
    const subject=await client.query<{id:string;subject_kind:"CONTAINER_PLACE"|"BOULDER"}>(`
      SELECT id,'CONTAINER_PLACE'::text subject_kind FROM rockdev.development_place_containers
      WHERE ($3::uuid IS NOT NULL AND id=$3) OR (source_project_id=$1 AND source_feature_id=$2)
      UNION ALL
      SELECT id,'BOULDER'::text subject_kind FROM rockdev.boulders
      WHERE place_epoch=2 AND (($3::uuid IS NOT NULL AND id=$3) OR (source_project_id=$1 AND source_feature_id=$2))
    `,[project.id,change.featureId,directPlaceId??null]);
    if(subject.rows.length!==1)throw new ChangeQuarantineError("projection_identity_mismatch",
      "Field-v5 place characteristic subject is not one canonical place");
    const canonical=subject.rows[0]!;
    const existing=await client.query<{key:CharacteristicMutationValue["key"];value_schema_version:number;payload:unknown;
      observer_user_id:string;observed_at:Date}>(`SELECT key::text,value_schema_version,payload,observer_user_id,observed_at
      FROM rockdev.subject_characteristics WHERE subject_kind=$1 AND subject_id=$2 AND status='ACTIVE' ORDER BY key`,
    [canonical.subject_kind,canonical.id]);
    type Stored={value:CharacteristicMutationValue;observer:string;observedAt:string};
    const values=new Map<CharacteristicMutationValue["key"],Stored>(existing.rows.map(row=>[row.key,{
      value:{key:row.key,valueSchemaVersion:row.value_schema_version,value:row.payload} as CharacteristicMutationValue,
      observer:row.observer_user_id,observedAt:row.observed_at.toISOString(),
    }]));
    const sorted=()=>[...values.values()].map(item=>item.value).sort((a,b)=>a.key.localeCompare(b.key));
    const original=sorted();
    if(canonicalJson(original)===canonicalJson(change.payload.characteristics))return {
      id:canonical.id,subjectKind:canonical.subject_kind,
    };
    const retained=await client.query<{payload:unknown}>(`SELECT payload FROM rockdev.offline_sync_batches
      WHERE project_id=$1 AND mergin_project_version=$2 AND actor_user_id=$3 AND sync_schema_version IN (6,7)
      ORDER BY id LIMIT 2 FOR SHARE`,[project.id,finalVersion.projectVersion,actorUserId]);
    if(retained.rows.length!==1)throw new ChangeQuarantineError("offline_characteristic_evidence_missing",
      "Changed field-v5 place characteristics require one retained current sync batch");
    const parsed=RockdevRetainedOfflineSyncBatchSchema.parse(retained.rows[0]!.payload);
    if(![6,7].includes(parsed.schemaVersion))throw new ChangeQuarantineError("offline_characteristic_evidence_missing",
      "Changed field-v5 place characteristics require current sync evidence");
    const creationFeatures=new Map<string,string>();
    let matched=0;
    for(const operation of parsed.operations) {
      if(operation.kind==="PLACE_CREATE") {
        creationFeatures.set(operation.operationId,operation.featureId);
        continue;
      }
      if(operation.kind!=="PLACE_CHARACTERISTICS_PATCH")continue;
      const featureId=operation.target.referenceKind==="ASSIGNED_PLACE"?operation.target.sourceFeatureId:
        creationFeatures.get(operation.target.creationOperationId);
      if(featureId!==change.featureId)continue;
      if(operation.target.referenceKind==="ASSIGNED_PLACE"&&operation.target.placeId!==canonical.id)
        throw new ChangeQuarantineError("offline_characteristic_subject_mismatch",
          "Retained place characteristic patch names another canonical place");
      const before=sorted();
      for(const key of operation.remove)values.delete(key);
      for(const value of operation.upsert)values.set(value.key,{value,observer:actorUserId,observedAt:operation.observedAt});
      const after=sorted();
      if(canonicalJson(before)===canonicalJson(after))throw new ChangeQuarantineError("characteristics_no_change",
        "Retained place characteristic patch is a no-op against canonical state");
      const response={schemaVersion:1,revision:operation.expectedRevision+1,characteristics:after};
      await client.query(`INSERT INTO rockdev.characteristic_mutations(mutation_id,actor_user_id,subject_kind,subject_id,
        request_sha256,expected_revision,resulting_revision,observed_at,before_values,after_values,response_snapshot,
        invalidation_reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12)`,[
        operation.operationId,actorUserId,canonical.subject_kind,canonical.id,this.digest(operation),operation.expectedRevision,
        operation.expectedRevision+1,operation.observedAt,JSON.stringify(before),JSON.stringify(after),JSON.stringify(response),
        "OFFLINE_FIELD_V5_RECONCILIATION",
      ]);
      matched+=1;
    }
    if(matched===0||canonicalJson(sorted())!==canonicalJson(change.payload.characteristics))
      throw new ChangeQuarantineError("offline_characteristic_projection_mismatch",
        "Field-v5 place characteristics do not equal the retained ordered patches");
    await client.query(`DELETE FROM rockdev.subject_characteristics WHERE subject_kind=$1 AND subject_id=$2`,
      [canonical.subject_kind,canonical.id]);
    for(const item of values.values())await client.query(`INSERT INTO rockdev.subject_characteristics(
      container_place_id,boulder_id,key,value_schema_version,payload,observer_user_id,observed_at,source)
      VALUES($1,$2,$3::rockdev.characteristic_key,$4,$5::jsonb,$6,$7,'FIELD')`,[
      canonical.subject_kind==="CONTAINER_PLACE"?canonical.id:null,canonical.subject_kind==="BOULDER"?canonical.id:null,
      item.value.key,item.value.valueSchemaVersion,JSON.stringify(item.value.value),item.observer,item.observedAt,
    ]);
    await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,target_type,target_id,detail)
      VALUES($1,$2,'rockdev.characteristics.offline_reconciled','rockdev.characteristic_subject',$3,$4::jsonb)`,[
      actorUserId,RECONCILER_SERVICE_ID,canonical.id,JSON.stringify({intakeBatchId:batchId,mutationCount:matched,
        subjectKind:canonical.subject_kind,sourceFeatureId:change.featureId}),
    ]);
    return {id:canonical.id,subjectKind:canonical.subject_kind};
  }

  private async applyDevelopmentContainer(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginPlaceUpsert,
    parent: ResolvedV2Parent | null,
    directPlaceId?: string,
    offlineV3PlaceDelta?: OfflineV3PlaceDelta,
  ): Promise<void> {
    await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actorUserId]);
    this.requirePermission(permissions, "rockdev.location.create");
    if (change.payload.kind === "BOULDER" || change.payload.location === null) {
      throw new ChangeQuarantineError("invalid_feature_payload", "Container label point is required");
    }
    const existing = await client.query<V2ContainerSourceRow>(`
      SELECT id, kind, parent_id, depth, name, lifecycle,
             ST_AsGeoJSON(label_point, 9, 0)::text AS label_point,
             ST_AsGeoJSON(footprint, 9, 0)::text AS footprint,
             footprint_mode, aggregate_revision, geometry_revision, tombstoned_at
      FROM rockdev.development_place_containers
      WHERE (source_project_id = $1 AND source_feature_id = $2)
         OR ($3::uuid IS NOT NULL AND id = $3
           AND (source_kind = 'DIRECT' OR $4::boolean))
      FOR UPDATE
    `, [project.id, change.featureId, directPlaceId ?? null,
      project.field_schema_version==="rockdev-field-v5"]);
    const place = existing.rows[0];
    if (place?.tombstoned_at) {
      throw new ChangeQuarantineError("archived_source_record", "Source cannot mutate a deleted place");
    }
    if (place && place.kind !== change.payload.kind) {
      throw new ChangeQuarantineError("immutable_place_kind", "Field source cannot change place kind");
    }
    this.assertOfflineV3PlaceExistence(place !== undefined, offlineV3PlaceDelta);
    if (place && place.lifecycle !== change.payload.lifecycle) {
      this.requirePermission(permissions, "rockdev.location.transition");
    }
    const newPoint = JSON.stringify(change.payload.location);
    if (!place) {
      const expectedAggregateRevision = 1 + (offlineV3PlaceDelta?.aggregateDelta ?? 0);
      const expectedGeometryRevision = 1 + (offlineV3PlaceDelta?.geometryDelta ?? 0);
      if (change.payload.aggregateRevision !== expectedAggregateRevision ||
          change.payload.geometryRevision !== expectedGeometryRevision) {
        throw new ChangeQuarantineError(
          "invalid_initial_revision",
          "New field-v2 place revisions do not match its retained ordered creation batch",
        );
      }
      const placeId = randomUUID();
      await client.query(`
        INSERT INTO rockdev.development_place_containers (
          id, kind, parent_id, depth, name, lifecycle, label_point, footprint,
          footprint_mode, aggregate_revision, geometry_revision, source_kind,
          source_project_id, source_feature_id, created_by
        ) VALUES (
          $1,$2::rockdev.place_kind,$3,$4,$5,$6::rockdev.place_lifecycle,
          ST_SetSRID(ST_GeomFromGeoJSON($7),4326)::geometry(Point,4326),
          ST_Buffer(ST_SetSRID(ST_GeomFromGeoJSON($7),4326)::geography,5)::geometry(Polygon,4326),
          'PROVISIONAL',$8,$9,'MERGIN',$10,$11,$12
        )
      `, [placeId, change.payload.kind, parent?.id ?? null, parent ? parent.depth + 1 : 0,
        change.payload.name, change.payload.lifecycle, newPoint,
        change.payload.aggregateRevision, change.payload.geometryRevision,
        project.id, change.featureId, actorUserId]);
      await this.recordInitialV2Geometry(
        client,
        placeId,
        actorUserId,
        { sourceProjectId: project.id, sourceFeatureId: change.featureId,
          projectVersion: finalVersion.projectVersion },
      );
      await this.assignV2PlaceCreator(
        client, placeId, false, project.id, change.featureId, actorUserId,
      );
      if (parent) {
        await this.bumpV2ContainerStructure(
          client, parent.id, actorUserId, batchId, change.featureId,
        );
      }
      await this.recordAcceptedChange(client, batchId, project.id, finalVersion, actorUserId,
        change, "development_place", placeId, change.payload.observedAt,
        "mergin.development_place.created");
      return;
    }
    const expectedAggregateRevision = Number(place.aggregate_revision) +
      (offlineV3PlaceDelta?.aggregateDelta ?? 1);
    if (change.payload.aggregateRevision !== expectedAggregateRevision) {
      throw new ChangeQuarantineError("place_revision_conflict", "Field place revision is stale or skipped");
    }
    const nextParentId = parent?.id ?? null;
    if (place.parent_id !== nextParentId) {
      throw new ChangeQuarantineError(
        "unsupported_place_reparent",
        "Field-v2 parent changes require the retained Rockdev correction workflow",
      );
    }
    const geometryChanged = place.parent_id !== nextParentId ||
      canonicalJson(JSON.parse(place.label_point)) !== canonicalJson(change.payload.location);
    const expectedGeometryRevision = Number(place.geometry_revision) +
      (offlineV3PlaceDelta?.geometryDelta ?? (geometryChanged ? 1 : 0));
    if (change.payload.geometryRevision !== expectedGeometryRevision) {
      throw new ChangeQuarantineError(
        "place_geometry_revision_conflict",
        "Field place geometry revision does not match its point or parent change",
      );
    }
    if (geometryChanged && place.footprint_mode !== "PROVISIONAL") {
      const coverage = await client.query<{ covers: boolean }>(`
        SELECT ST_Covers(
          ST_SetSRID(ST_GeomFromGeoJSON($1),4326)::geometry(Polygon,4326),
          ST_SetSRID(ST_GeomFromGeoJSON($2),4326)::geometry(Point,4326)
        ) AS covers
      `, [place.footprint, newPoint]);
      if (coverage.rows[0]?.covers !== true) {
        throw new ChangeQuarantineError(
          "label_point_outside_canonical_footprint",
          "Field point cannot move outside a canonical non-provisional footprint",
        );
      }
    }
    if (directPlaceId&&project.field_schema_version!=="rockdev-field-v5") await this.setFieldProjectionSuppressed(client, true);
    await client.query(`
      UPDATE rockdev.development_place_containers
      SET parent_id = $2, depth = $3, name = $4,
          lifecycle = $5::rockdev.place_lifecycle,
          label_point = ST_SetSRID(ST_GeomFromGeoJSON($6),4326)::geometry(Point,4326),
          footprint = CASE WHEN footprint_mode = 'PROVISIONAL' THEN
            ST_Buffer(ST_SetSRID(ST_GeomFromGeoJSON($6),4326)::geography,5)::geometry(Polygon,4326)
            ELSE footprint END,
          aggregate_revision = $7, geometry_revision = $8
      WHERE id = $1
    `, [place.id, nextParentId, parent ? parent.depth + 1 : 0, change.payload.name,
      change.payload.lifecycle, newPoint, change.payload.aggregateRevision,
      change.payload.geometryRevision]);
    if (directPlaceId&&project.field_schema_version!=="rockdev-field-v5") await this.setFieldProjectionSuppressed(client, false);
    if (geometryChanged) {
      await this.recordCurrentV2Geometry(client, place.id, actorUserId, {
        sourceProjectId: project.id,
        sourceFeatureId: change.featureId,
        projectVersion: finalVersion.projectVersion,
        action: "MERGIN_POINT_OR_PARENT_CHANGED",
      });
    }
    await this.recordAcceptedChange(client, batchId, project.id, finalVersion, actorUserId,
      change, "development_place", place.id, change.payload.observedAt,
      "mergin.development_place.updated");
  }

  private async applyDevelopmentBoulder(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginPlaceUpsert,
    parent: ResolvedV2Parent | null,
    directPlaceId?: string,
    offlineV3PlaceDelta?: OfflineV3PlaceDelta,
  ): Promise<void> {
    await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actorUserId]);
    this.requirePermission(permissions, "rockdev.boulder.add");
    if (change.payload.kind !== "BOULDER") throw new Error("unreachable container change");
    const existing = await client.query<V2BoulderSourceRow>(`
      SELECT id, parent_place_id, name, notes, standalone_lifecycle,
             CASE WHEN location IS NULL THEN NULL ELSE ST_AsGeoJSON(location,9,0)::text END AS location,
             aggregate_revision, geometry_revision, current_source_version,
             archived_at, tombstoned_at
      FROM rockdev.boulders
      WHERE place_epoch = 2 AND (
        (source_project_id = $1 AND source_feature_id = $2)
        OR ($3::uuid IS NOT NULL AND id = $3
          AND (creation_origin = 'DIRECT' OR $4::boolean))
      )
      FOR UPDATE
    `, [project.id, change.featureId, directPlaceId ?? null,
      project.field_schema_version==="rockdev-field-v5"]);
    const boulder = existing.rows[0];
    if (parent && (!boulder || boulder.parent_place_id !== parent.id)) {
      throw new ChangeQuarantineError(
        "manual_grouping_retired",
        "Field Boulder parent changes are retired; its group follows its location",
      );
    }
    const activePhotos=boulder?(await client.query<{count:number}>(
      "SELECT rockdev.active_boulder_photo_count($1) count",[boulder.id])).rows[0]!.count:0;
    if ((activePhotos===0&&["DEVELOPMENT_STARTED","DEVELOPMENT_ADVANCED"].includes(change.payload.lifecycle))||
      (activePhotos>0&&["POTENTIAL_UNVISITED","BUSTED"].includes(change.payload.lifecycle))) {
      throw new ChangeQuarantineError(
        "photo_stage_conflict",
        "Field Boulder stage conflicts with its active photos",
      );
    }
    if (change.payload.lifecycle !== (boulder?.standalone_lifecycle ?? "POTENTIAL_UNVISITED")) {
      this.requirePermission(permissions, "rockdev.location.transition");
    }
    if (boulder?.tombstoned_at || (boulder?.archived_at && parent !== null)) {
      throw new ChangeQuarantineError("archived_source_record", "Source cannot mutate an archived Boulder");
    }
    this.assertOfflineV3PlaceExistence(boulder !== undefined, offlineV3PlaceDelta);
    const point = change.payload.location === null ? null : JSON.stringify(change.payload.location);
    if (!boulder) {
      const expectedAggregateRevision = 1 + (offlineV3PlaceDelta?.aggregateDelta ?? 0);
      const expectedGeometryRevision = 1 + (offlineV3PlaceDelta?.geometryDelta ?? 0);
      if (change.payload.aggregateRevision !== expectedAggregateRevision ||
          change.payload.geometryRevision !== expectedGeometryRevision) {
        throw new ChangeQuarantineError(
          "invalid_initial_revision",
          "New field-v2 Boulder revisions do not match its retained ordered creation batch",
        );
      }
      const boulderId = randomUUID();
      await client.query(`
        INSERT INTO rockdev.boulders (
          id, site_id, name, notes, source_kind, source_project_id,
          source_feature_id, current_source_version, created_by, place_epoch,
          parent_place_id, location, position_source, aggregate_revision,
          geometry_revision, creation_origin, standalone_lifecycle, archived_at, feature_kind, membership_mode
        ) VALUES (
          $1,NULL,$2,$3,'MERGIN',$4,$5,$6,$7,2,NULL,
          CASE WHEN $9::jsonb IS NULL THEN NULL ELSE
            ST_SetSRID(ST_GeomFromGeoJSON($9::text),4326)::geometry(Point,4326) END,
          CASE WHEN $9::jsonb IS NULL THEN NULL ELSE 'MERGIN' END,
          $10,$11,'MERGIN',$12::rockdev.place_lifecycle,CASE WHEN $12='ARCHIVED' THEN clock_timestamp() END,$13,'AUTOMATIC'
        )
      `, [boulderId, change.payload.name, change.payload.notes ?? null, project.id,
        change.featureId, finalVersion.projectVersion, actorUserId, (parent?.id ?? null), point,
        change.payload.aggregateRevision, change.payload.geometryRevision, change.payload.lifecycle,change.payload.featureKind??"BOULDER"]);
      await recordPhysicalStage(client,this.pool,actorUserId,boulderId,batchId);
      await reconcilePlaceGroups(client,actorUserId,batchId);
      await this.assignV2PlaceCreator(
        client, boulderId, true, project.id, change.featureId, actorUserId,
      );
      await this.recordAcceptedChange(client, batchId, project.id, finalVersion, actorUserId,
        change, "boulder", boulderId, change.payload.observedAt,
        "mergin.development_boulder.created");
      return;
    }
    const expectedAggregateRevision = Number(boulder.aggregate_revision) +
      (offlineV3PlaceDelta?.aggregateDelta ?? 1);
    if (change.payload.aggregateRevision !== expectedAggregateRevision) {
      throw new ChangeQuarantineError("place_revision_conflict", "Field Boulder revision is stale or skipped");
    }
    const geometryChanged = boulder.location === null ? point !== null : point === null ||
      canonicalJson(JSON.parse(boulder.location)) !== canonicalJson(change.payload.location);
    const expectedGeometryRevision = Number(boulder.geometry_revision) +
      (offlineV3PlaceDelta?.geometryDelta ?? (geometryChanged ? 1 : 0));
    if (change.payload.geometryRevision !== expectedGeometryRevision) {
      throw new ChangeQuarantineError(
        "place_geometry_revision_conflict",
        "Field Boulder geometry revision does not match its point or parent change",
      );
    }
    if (directPlaceId&&project.field_schema_version!=="rockdev-field-v5") await this.setFieldProjectionSuppressed(client, true);
    await client.query(`
      UPDATE rockdev.boulders
      SET name = $3, notes = $4,
          location = CASE WHEN $5::jsonb IS NULL THEN NULL ELSE
            ST_SetSRID(ST_GeomFromGeoJSON($5::text),4326)::geometry(Point,4326) END,
          position_source = CASE WHEN $5::jsonb IS NULL THEN NULL ELSE 'MERGIN' END,
          aggregate_revision = $6, geometry_revision = $7,
          standalone_lifecycle = $10::rockdev.place_lifecycle,
          archived_at = CASE WHEN $10 = 'ARCHIVED' THEN coalesce(archived_at,clock_timestamp()) ELSE NULL END,
          current_source_version = CASE WHEN $9::boolean
            THEN current_source_version ELSE $8 END
      ,feature_kind=$11
      WHERE id = $1
    `, [boulder.id, (parent?.id ?? null), change.payload.name, change.payload.notes ?? null,
      point, change.payload.aggregateRevision, change.payload.geometryRevision,
      finalVersion.projectVersion, directPlaceId !== undefined, change.payload.lifecycle,change.payload.featureKind??"BOULDER"]);
    if (directPlaceId&&project.field_schema_version!=="rockdev-field-v5") await this.setFieldProjectionSuppressed(client, false);
    if(geometryChanged||boulder.standalone_lifecycle!==change.payload.lifecycle)await recordPhysicalStage(client,this.pool,actorUserId,boulder.id,batchId);
    await reconcilePlaceGroups(client,actorUserId,batchId);
    await this.recordAcceptedChange(client, batchId, project.id, finalVersion, actorUserId,
      change, "boulder", boulder.id, change.payload.observedAt,
      "mergin.development_boulder.updated");
  }

  private async applyPhoto(
    client: PoolClient,
    batchId: string,
    project: ProjectRow,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    permissions: EffectiveMutationPermissions,
    change: MerginPhotoUpsert,
  ): Promise<void> {
    this.requirePermission(permissions, "rockdev.photo.add");
    const {
      sha256: submittedSha256 = null,
      byteSize: submittedByteSize = null,
      mimeType: submittedMimeType = null,
      width: submittedWidth = null,
      height: submittedHeight = null,
    } = change.payload;
    const existing = await client.query<PhotoSubmissionRow>(
      `
        SELECT submission.id, submission.boulder_id, submission.relative_path,
               submission.submitted_sha256, submission.submitted_byte_size,
               submission.submitted_mime_type, submission.submitted_width,
               submission.submitted_height, submission.uploader_user_id,
               submission.source_version,
               submission.captured_at, submission.archived_at,
               EXISTS (
                 SELECT 1 FROM rockdev.protected_photos AS photo
                 WHERE photo.submission_id = submission.id
               ) AS protected
        FROM rockdev.photo_submissions AS submission
        WHERE submission.source_project_id = $1
          AND submission.source_feature_id = $2
        FOR UPDATE OF submission
      `,
      [project.id, change.featureId],
    );
    const photo = existing.rows[0];
    this.assertMutableSourceRecord(photo, finalVersion.projectVersion, "photo_submission");
    if (photo && photo.uploader_user_id !== actorUserId) {
      throw new ChangeQuarantineError(
        "photo_uploader_mismatch",
        "Source photo submission is owned by a different Mergin author and requires curator review",
      );
    }
    const boulderId = await this.resolveV2BoulderId(client, project.id, change.payload.boulderFeatureId);
    await this.assertBoulderAcceptsNewMedia(client, boulderId);
    const protectedContentChanged =
      photo?.protected === true &&
      (photo.boulder_id !== boulderId ||
        photo.relative_path !== change.payload.relativePath ||
        photo.captured_at.getTime() !== new Date(change.payload.capturedAt).getTime());
    if (protectedContentChanged) {
      throw new ChangeQuarantineError(
        "protected_photo_source_mutation",
        "Source cannot replace a photo submission after its immutable media has been protected",
      );
    }

    const photoId = photo?.id ?? randomUUID();
    if (photo) {
      await client.query(
        `
          UPDATE rockdev.photo_submissions
          SET boulder_id = $2,
              relative_path = $3,
              submitted_sha256 = $4,
              submitted_byte_size = $5,
              submitted_mime_type = $6,
              submitted_width = $7,
              submitted_height = $8,
              source_version = $9,
              captured_at = $10
          WHERE id = $1
        `,
        [
          photoId,
          boulderId,
          change.payload.relativePath,
          submittedSha256,
          submittedByteSize,
          submittedMimeType,
          submittedWidth,
          submittedHeight,
          finalVersion.projectVersion,
          change.payload.capturedAt,
        ],
      );
    } else {
      await client.query(
        `
          INSERT INTO rockdev.photo_submissions (
            id, boulder_id, relative_path, submitted_sha256,
            submitted_byte_size, submitted_mime_type,
            submitted_width, submitted_height, uploader_user_id,
            source_feature_id, source_version, captured_at,
            source_kind, source_project_id
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8,
            $9, $10, $11, $12, 'MERGIN', $13
          )
        `,
        [
          photoId,
          boulderId,
          change.payload.relativePath,
          submittedSha256,
          submittedByteSize,
          submittedMimeType,
          submittedWidth,
          submittedHeight,
          actorUserId,
          change.featureId,
          finalVersion.projectVersion,
          change.payload.capturedAt,
          project.id,
        ],
      );
    }
    const acceptedEventId = await this.recordAcceptedChange(
      client,
      batchId,
      project.id,
      finalVersion,
      actorUserId,
      change,
      "photo_submission",
      photoId,
      change.payload.capturedAt,
      photo ? "mergin.photo_submission.updated" : "mergin.photo_submission.created",
    );

    if (!photo?.protected) {
      await client.query(
        "SELECT rockdev.enqueue_mergin_attachment_import($1, $2, $3) AS import_id",
        [photoId, batchId, acceptedEventId],
      );
    }
  }

  private async recordAcceptedChange(
    client: PoolClient,
    batchId: string,
    projectId: string,
    finalVersion: MerginCeFinalVersion,
    actorUserId: string,
    change: ApplicableMerginUpsert,
    entityType: string,
    entityId: string,
    occurredAt: string,
    eventType: string,
  ): Promise<string> {
    const payload = canonicalJson({
      sourceProjectId: projectId,
      sourceProjectVersion: finalVersion.projectVersion,
      change,
    });
    const eventVersion = await this.allocateNextAcceptedEventVersion(
      client,
      entityType,
      entityId,
    );
    // Keep the bind text-typed so the digest covers the exact canonical JSON
    // string, not PostgreSQL's whitespace-bearing jsonb display format.
    const event = await client.query<{ id: string }>(
      `
        INSERT INTO rockdev.accepted_events (
          intake_batch_id, entity_type, entity_id, event_type, event_version,
          payload, payload_sha256, actor_user_id, occurred_at
        ) VALUES (
          $1, $2, $3, $4, $5, ($6::text)::jsonb,
          encode(digest(convert_to($6::text, 'UTF8'), 'sha256'), 'hex'), $7, $8
        )
        RETURNING id
      `,
      [
        batchId,
        entityType,
        entityId,
        eventType,
        eventVersion,
        payload,
        actorUserId,
        occurredAt,
      ],
    );
    const eventId = event.rows[0]?.id;
    if (!eventId) throw new Error("accepted Mergin event insert returned no identifier");

    await client.query(
      `
        INSERT INTO rockdev.audit_events (
          actor_user_id, actor_service, action, target_type, target_id, detail
        ) VALUES (
          $1, $2, 'rockdev.mergin.change.accepted', $3, $4, $5::jsonb
        )
      `,
      [
        actorUserId,
        RECONCILER_SERVICE_ID,
        `rockdev.${entityType}`,
        entityId,
        JSON.stringify({
          acceptedEventId: eventId,
          batchId,
          projectId,
          projectVersion: finalVersion.projectVersion,
          sourceFeatureId: change.featureId,
          eventType,
        }),
      ],
    );
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ('rockdev.mergin.change.accepted', $1, $2::jsonb)
      `,
      [
        entityId,
        JSON.stringify({
          acceptedEventId: eventId,
          batchId,
          projectId,
          projectVersion: finalVersion.projectVersion,
          entityType,
          entityId,
          sourceFeatureId: change.featureId,
        }),
      ],
    );
    return eventId;
  }

  private async allocateNextAcceptedEventVersion(
    client: PoolClient,
    entityType: string,
    entityId: string,
  ): Promise<number> {
    await client.query(
      `
        SELECT pg_advisory_xact_lock(
          hashtextextended('rockdev.accepted_event:' || $1 || ':' || $2::uuid::text, 0)
        )
      `,
      [entityType, entityId],
    );
    const result = await client.query<{ next_version: string }>(
      `
        SELECT (COALESCE(max(event_version), 0) + 1)::text AS next_version
        FROM rockdev.accepted_events
        WHERE entity_type = $1 AND entity_id = $2
      `,
      [entityType, entityId],
    );
    return this.positiveDbVersion(result.rows[0]?.next_version, "accepted event");
  }

  private async recordQuarantine(
    client: PoolClient,
    batchId: string,
    projectId: string,
    actorUserId: string,
    quarantine: QuarantineCandidate,
  ): Promise<void> {
    const inserted = await client.query<{ id: string }>(
      `
        INSERT INTO rockdev.quarantined_changes (
          intake_batch_id, operation, entity_kind, feature_id, payload,
          reason_code, reason_detail
        ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
        RETURNING id
      `,
      [
        batchId,
        quarantine.change.operation,
        quarantine.change.entityKind,
        quarantine.change.featureId,
        canonicalJson(quarantine.payload),
        quarantine.reasonCode,
        quarantine.reasonDetail,
      ],
    );
    const quarantineId = inserted.rows[0]?.id;
    if (!quarantineId) throw new Error("Mergin quarantine insert returned no identifier");

    await client.query(
      `
        INSERT INTO rockdev.audit_events (
          actor_user_id, actor_service, action, target_type, target_id, detail
        ) VALUES (
          $1, $2, 'rockdev.mergin.change.quarantined',
          'rockdev.quarantined_change', $3, $4::jsonb
        )
      `,
      [
        actorUserId,
        RECONCILER_SERVICE_ID,
        quarantineId,
        JSON.stringify({
          batchId,
          projectId,
          operation: quarantine.change.operation,
          entityKind: quarantine.change.entityKind,
          featureId: quarantine.change.featureId,
          reasonCode: quarantine.reasonCode,
          sourceChangeCount: quarantine.sourceChangeCount,
        }),
      ],
    );
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ('rockdev.mergin.change.quarantined', $1, $2::jsonb)
      `,
      [
        batchId,
        JSON.stringify({
          quarantineId,
          batchId,
          projectId,
          operation: quarantine.change.operation,
          entityKind: quarantine.change.entityKind,
          featureId: quarantine.change.featureId,
          reasonCode: quarantine.reasonCode,
          sourceChangeCount: quarantine.sourceChangeCount,
        }),
      ],
    );
  }

  private assertMutableSourceRecord(
    row: { current_source_version?: string; source_version?: string; archived_at: Date | null } | undefined,
    sourceVersion: number,
    entityKind: string,
  ): void {
    if (!row) return;
    if (row.archived_at) {
      throw new ChangeQuarantineError(
        "archived_entity_requires_curator",
        `Source cannot mutate an archived ${entityKind}`,
      );
    }
    const currentSourceVersion = this.dbVersion(
      row.current_source_version ?? row.source_version ?? "-1",
    );
    if (currentSourceVersion >= sourceVersion) {
      throw new ChangeQuarantineError(
        "stale_source_change",
        `${entityKind} source version did not advance`,
      );
    }
  }

  private async resolveV2Parent(
    client: PoolClient,
    projectId: string,
    featureId: string,
    fieldSchemaVersion="rockdev-field-v3",
  ): Promise<ResolvedV2Parent> {
    const result = await client.query<ResolvedV2Parent>(`
      SELECT DISTINCT candidate.id, candidate.kind, candidate.depth
      FROM rockdev.development_place_containers AS candidate
      WHERE candidate.tombstoned_at IS NULL
        AND candidate.lifecycle NOT IN ('BUSTED', 'ARCHIVED')
        AND (
          (candidate.source_project_id = $1 AND candidate.source_feature_id = $2)
          OR (candidate.source_kind = 'DIRECT' AND candidate.id = $2)
          OR ($3::boolean AND EXISTS(
            SELECT 1 FROM rockdev.subject_projection_intents_v5 intent
            JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
            WHERE intent.target_project_id=$1 AND intent.container_place_id=candidate.id
              AND intent.source_feature_id=$2 AND intent.subject_revision=candidate.aggregate_revision
              AND intent.geometry_revision=candidate.geometry_revision AND work.status='APPLIED'))
        )
        AND NOT rockdev.v2_place_has_blocked_ancestor(candidate.id)
      ORDER BY candidate.id
      LIMIT 2
    `, [projectId, featureId,fieldSchemaVersion==="rockdev-field-v5"]);
    if (result.rows.length !== 1 || !result.rows[0]) {
      throw new ChangeQuarantineError(
        result.rows.length > 1 ? "ambiguous_place_reference" : "unknown_place_reference",
        "Referenced parent is not one unambiguous active place in this field-v2 project",
      );
    }
    return result.rows[0];
  }

  private assertV2ParentKind(
    childKind: MerginDevelopmentPlaceUpsert["payload"]["kind"],
    parent: ResolvedV2Parent | null,
  ): void {
    const valid = parent === null ? true : childKind === "REGION" ? false
      : childKind === "AREA" ? parent?.kind === "REGION" || parent?.kind === "AREA"
        : childKind === "SECTOR" ? parent?.kind === "AREA" || parent?.kind === "SECTOR"
          : parent?.kind === "SECTOR";
    if (!valid) {
      throw new ChangeQuarantineError(
        "invalid_place_parent",
        "Field-v2 parent kind does not satisfy the Region/Area/Sector/Boulder hierarchy",
      );
    }
  }

  private async resolveV2BoulderId(
    client: PoolClient,
    projectId: string,
    featureId: string,
  ): Promise<string> {
    const result = await client.query<{ id: string }>(`
      SELECT DISTINCT boulder.id
      FROM rockdev.boulders AS boulder
      WHERE boulder.place_epoch = 2
        AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
        AND (
          (boulder.source_project_id = $1 AND boulder.source_feature_id = $2)
          OR (boulder.creation_origin = 'DIRECT' AND boulder.id = $2)
        )
      ORDER BY boulder.id
      LIMIT 2
    `, [projectId, featureId]);
    if (result.rows.length !== 1 || !result.rows[0]) {
      throw new ChangeQuarantineError(
        result.rows.length > 1 ? "ambiguous_boulder_reference" : "unknown_boulder_reference",
        "Referenced Boulder is not one unambiguous active field-v2 feature",
      );
    }
    return result.rows[0].id;
  }

  private async assertBoulderAcceptsNewMedia(
    client: PoolClient,
    boulderId: string,
  ): Promise<void> {
    const result = await client.query<{ available: boolean }>(
      "SELECT rockdev.lock_current_media_boulder($1) AS available",
      [boulderId],
    );
    if (result.rows[0]?.available !== true) {
      throw new ChangeQuarantineError(
        "boulder_unavailable",
        "Retired or unavailable Boulder ancestry cannot accept photo changes",
      );
    }
  }

  private fieldProjectionSnapshot(change: MerginPlaceUpsert,fieldSchemaVersion="rockdev-field-v3"): unknown {
    return {
      schemaVersion: fieldSchemaVersion==="rockdev-field-v5"?5:fieldSchemaVersion==="rockdev-field-v4"?4:3,
      fieldSchemaVersion,
      ...(fieldSchemaVersion==="rockdev-field-v5"?{subjectKind:"PLACE"}:{}),
      ...(["rockdev-field-v4","rockdev-field-v5"].includes(fieldSchemaVersion)&&change.payload.kind==="BOULDER"
        ?{featureKind:change.payload.featureKind??"BOULDER"}:{}),
      projectionIntentId: change.payload.projectionIntentId ?? null,
      sourceFeatureId: change.featureId,
      kind: change.payload.kind,
      parentFeatureId: change.payload.parentFeatureId,
      name: change.payload.name,
      lifecycle: change.payload.lifecycle,
      aggregateRevision: change.payload.aggregateRevision,
      geometryRevision: change.payload.geometryRevision,
      notes: change.payload.notes ?? null,
      ...(fieldSchemaVersion==="rockdev-field-v5"&&"characteristics" in change.payload
        ?{characteristics:change.payload.characteristics}:{}),
      location: change.payload.location,
      observedAt: change.payload.observedAt,
    };
  }

  private hasExactProjectionMarker(
    finalVersion: MerginCeFinalVersion,
    intentId: string,
    intentSha256: string,
    sourceFeatureId: string,
  ): boolean {
    const marker = finalVersion.publicationMarkers[0];
    if (!marker || marker.kind !== "FIELD_PROJECTION" || marker.ledgerId !== intentId ||
        marker.path !== projectionIntentMarkerPath(intentId)) return false;
    const expected = projectionIntentMarkerBytes({
      intentId,
      intentSha256,
      sourceFeatureId,
    });
    return marker.size === expected.byteLength &&
      marker.sha1 === createHash("sha1").update(expected).digest("hex");
  }

  private async recordProjectionEcho(
    client: PoolClient,
    batchId: string,
    projectVersion: number,
    evidence: ProjectionEchoEvidence,
    matched: boolean,
  ): Promise<void> {
    await client.query(`
      INSERT INTO rockdev.field_projection_echoes (
        id, intent_id, intake_batch_id, project_version, source_feature_id,
        observed_snapshot_sha256, matched, mismatch_reason
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (intake_batch_id, source_feature_id) DO NOTHING
    `, [randomUUID(), evidence.intentId, batchId, projectVersion, evidence.sourceFeatureId,
      evidence.observedSnapshotSha256, matched, matched ? null : evidence.mismatchReason]);
  }

  private async bumpV2ContainerStructure(
    client: PoolClient,
    placeId: string | null,
    actorUserId: string,
    batchId: string,
    childSourceFeatureId: string,
  ): Promise<void> {
    if (placeId === null) return;
    await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actorUserId]);
    const before = await this.lockV2ProjectionContainer(client, placeId);
    await client.query(`
      UPDATE rockdev.development_place_containers
      SET aggregate_revision = aggregate_revision + 1
      WHERE id = $1
    `, [placeId]);
    const after = await this.loadV2ProjectionContainer(client, placeId);
    const basis = {
      action: "CHILD_SET_CHANGED",
      intakeBatchId: batchId,
      childSourceFeatureId,
    };
    await client.query(`
      INSERT INTO rockdev.place_actions (
        id, mutation_id, action_kind, target_place_id, actor_user_id,
        request_sha256, response_snapshot, previous_aggregate_revision,
        aggregate_revision, occurred_at
      ) VALUES ($1,$2,'CHILD_SET_CHANGED',$3,$4,$5,$6::jsonb,$7,$8,clock_timestamp())
    `, [randomUUID(), randomUUID(), placeId, actorUserId, this.digest(basis),
      JSON.stringify(this.v2ContainerActionSnapshot(after)), before.aggregate_revision,
      after.aggregate_revision]);
    await this.enqueueMerginContainerProjection(client, after);
  }

  private async refreshV2AncestorFootprints(
    client: PoolClient, startingPlaceId: string | null, actorUserId: string,
    batchId: string, _boulderSourceFeatureId: string,
  ): Promise<void> {
    if (startingPlaceId === null) return;
    await refreshGroupFootprints(client, actorUserId, batchId);
  }

  private async enqueueMerginContainerProjection(
    client: PoolClient,
    place: V2ProjectionContainerRow,
  ): Promise<void> {
    if (place.source_kind !== "MERGIN") return;
    const targetProjectId = "rockdev-field-v4";
    const sourceFeatureId = place.source_project_id === targetProjectId
      ? place.source_feature_id
      : place.id;
    if (!sourceFeatureId) throw new Error("Mergin place has no immutable source feature ID");
    const parent = place.parent_id === null ? undefined : await client.query<{
      field_feature_id: string;
    }>(`
      SELECT CASE
        WHEN source_kind = 'MERGIN' AND source_project_id = $2
          THEN source_feature_id
        ELSE id
      END AS field_feature_id
      FROM rockdev.development_place_containers
      WHERE id = $1 AND tombstoned_at IS NULL
    `, [place.parent_id, targetProjectId]);
    const parentFeatureId = place.parent_id === null
      ? null
      : parent?.rows[0]?.field_feature_id;
    if (place.parent_id !== null && !parentFeatureId) {
      throw new Error("Mergin place projection parent could not be resolved");
    }
    const intentId = randomUUID();
    const snapshot = FieldProjectionSnapshotV4Schema.parse({
      schemaVersion: 4,
      fieldSchemaVersion: "rockdev-field-v4",
      projectionIntentId: intentId,
      sourceFeatureId,
      kind: place.kind,
      parentFeatureId,
      name: place.name,
      lifecycle: place.lifecycle,
      aggregateRevision: this.positiveDbVersion(place.aggregate_revision, "place aggregate"),
      geometryRevision: this.positiveDbVersion(place.geometry_revision, "place geometry"),
      notes: null,
      location: JSON.parse(place.label_point),
      observedAt: place.updated_at.toISOString(),
    });
    const inserted = await client.query<{ id: string }>(`
      INSERT INTO rockdev.field_projection_intents (
        id, target_project_id, field_schema_version, container_place_id,
        place_kind, place_aggregate_revision, place_geometry_revision,
        source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
      ) VALUES ($1,$2,'rockdev-field-v4',$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
      ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision)
      DO NOTHING RETURNING id
    `, [intentId, targetProjectId, place.id, place.kind, snapshot.aggregateRevision,
      snapshot.geometryRevision, sourceFeatureId, place.created_by,
      JSON.stringify(snapshot), this.digest(snapshot)]);
    if (inserted.rows[0]) {
      await client.query(
        "INSERT INTO rockdev.field_projection_work (intent_id) VALUES ($1)",
        [inserted.rows[0].id],
      );
    }
  }

  private async lockV2ProjectionContainer(
    client: PoolClient,
    placeId: string,
  ): Promise<V2ProjectionContainerRow> {
    const result = await client.query<V2ProjectionContainerRow>(`
      ${this.v2ProjectionContainerSelect()}
      WHERE id = $1 AND tombstoned_at IS NULL
      FOR UPDATE
    `, [placeId]);
    if (!result.rows[0]) throw new Error("active v2 ancestor disappeared during reconciliation");
    return result.rows[0];
  }

  private async loadV2ProjectionContainer(
    client: PoolClient,
    placeId: string,
  ): Promise<V2ProjectionContainerRow> {
    const result = await client.query<V2ProjectionContainerRow>(`
      ${this.v2ProjectionContainerSelect()}
      WHERE id = $1 AND tombstoned_at IS NULL
    `, [placeId]);
    if (!result.rows[0]) throw new Error("active v2 ancestor disappeared during reconciliation");
    return result.rows[0];
  }

  private v2ProjectionContainerSelect(): string {
    return `SELECT id, kind, parent_id, depth, name, lifecycle,
      ST_AsGeoJSON(label_point,9,0)::text AS label_point,
      ST_AsGeoJSON(footprint,9,0)::text AS footprint,
      footprint_mode, aggregate_revision, geometry_revision, source_kind,
      source_project_id, source_feature_id, created_by, updated_at
    FROM rockdev.development_place_containers`;
  }

  private v2ContainerActionSnapshot(place: V2ProjectionContainerRow): unknown {
    return {
      placeId: place.id,
      kind: place.kind,
      parentPlaceId: place.parent_id,
      name: place.name,
      lifecycle: place.lifecycle,
      location: JSON.parse(place.label_point),
      footprint: JSON.parse(place.footprint),
      footprintMode: place.footprint_mode,
      aggregateRevision: Number(place.aggregate_revision),
      geometryRevision: Number(place.geometry_revision),
      source: place.source_kind,
      updatedAt: place.updated_at.toISOString(),
    };
  }

  private async assignV2PlaceCreator(
    client: PoolClient,
    placeId: string,
    boulder: boolean,
    projectId: string,
    sourceFeatureId: string,
    actorUserId: string,
  ): Promise<void> {
    await client.query(`
      INSERT INTO rockdev.place_field_assignments_v2 (
        id, container_place_id, boulder_id, project_id, source_feature_id,
        actor_user_id, assigned_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$6)
      ON CONFLICT DO NOTHING
    `, [randomUUID(), boulder ? null : placeId, boulder ? placeId : null,
      projectId, sourceFeatureId, actorUserId]);
  }

  private async requireActiveV2Assignment(
    client: PoolClient,
    placeId: string,
    projectId: string,
    sourceFeatureId: string,
    actorUserId: string,
  ): Promise<void> {
    const assignment = await client.query<{ assigned: boolean }>(`
      SELECT EXISTS (
        SELECT 1
        FROM rockdev.place_field_assignments_v2
        WHERE project_id = $1 AND source_feature_id = $2
          AND actor_user_id = $3
          AND coalesce(container_place_id, boulder_id) = $4
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > clock_timestamp())
      ) AS assigned
    `, [projectId, sourceFeatureId, actorUserId, placeId]);
    if (assignment.rows[0]?.assigned !== true) {
      throw new ChangeQuarantineError(
        "assignment_required",
        "Post-projection field edits require an active assignment for their Mergin author",
      );
    }
  }

  private async recordInitialV2Geometry(
    client: PoolClient,
    placeId: string,
    actorUserId: string,
    basis: unknown,
  ): Promise<void> {
    const basisSha256 = this.digest(basis);
    await client.query(`
      INSERT INTO rockdev.place_geometry_revisions (
        id, place_id, geometry_revision, label_point, footprint,
        footprint_mode, basis, basis_sha256, actor_user_id
      )
      SELECT $1, id, geometry_revision, label_point, footprint,
             footprint_mode, $3::jsonb, $4, $5
      FROM rockdev.development_place_containers WHERE id = $2
    `, [randomUUID(), placeId, JSON.stringify(basis), basisSha256, actorUserId]);
  }

  private async recordCurrentV2Geometry(
    client: PoolClient,
    placeId: string,
    actorUserId: string,
    basis: unknown,
  ): Promise<void> {
    await this.recordInitialV2Geometry(client, placeId, actorUserId, basis);
  }

  private async setFieldProjectionSuppressed(
    client: PoolClient,
    suppressed: boolean,
  ): Promise<void> {
    await client.query(`SELECT set_config('rockdev.suppress_field_projection',$1,true),
      set_config('rockdev.suppress_subject_projection',$1,true)`,[suppressed ? "on" : "off"]);
  }

  private assertOfflineV3PlaceExistence(
    exists: boolean,
    delta: OfflineV3PlaceDelta | undefined,
  ): void {
    if (!delta) return;
    if (delta.created && exists) {
      throw new ChangeQuarantineError(
        "offline_v3_creation_conflict",
        "Retained offline creation resolves to a place that already exists",
      );
    }
    if (!delta.created && !exists) {
      throw new ChangeQuarantineError(
        "offline_v3_mutation_target_missing",
        "Retained offline mutation no longer resolves to its assigned place",
      );
    }
  }

  private digest(value: unknown): string {
    return createHash("sha256").update(canonicalJson(value)).digest("hex");
  }

  private dbVersion(value: string): number {
    const version = Number(value);
    if (!Number.isSafeInteger(version) || version < -1) {
      throw new Error(`invalid database project version ${value}`);
    }
    return version;
  }

  private positiveDbVersion(value: string | undefined, label: string): number {
    if (value === undefined) throw new Error(`${label} version query returned no row`);
    const version = Number(value);
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new Error(`invalid ${label} version ${value}`);
    }
    return version;
  }
}

export function deriveOfflineV3PlaceDeltas(
  input: unknown,
): ReadonlyMap<string, OfflineV3PlaceDelta> {
  const batch = RockdevRetainedOfflineSyncBatchSchema.parse(input);
  const creationFeatures = new Map<string, string>();
  const deltas = new Map<string, OfflineV3PlaceDelta>();
  const resolveFeatureId = (reference: {
    referenceKind: "ASSIGNED_PLACE";
    sourceFeatureId: string;
  } | {
    referenceKind: "EARLIER_IN_BATCH";
    creationOperationId: string;
  }): string => {
    if (reference.referenceKind === "ASSIGNED_PLACE") return reference.sourceFeatureId;
    const featureId = creationFeatures.get(reference.creationOperationId);
    if (!featureId) throw new Error("validated offline v3 creation reference is unresolved");
    return featureId;
  };
  for (const operation of batch.operations) {
    if (operation.kind === "PLACE_CREATE") {
      if (deltas.has(operation.featureId)) {
        throw new Error("offline v3 place feature identity is repeated");
      }
      creationFeatures.set(operation.operationId, operation.featureId);
      deltas.set(operation.featureId, {
        created: true,
        aggregateDelta: 0,
        geometryDelta: 0,
      });
      continue;
    }
    if (operation.kind === "BOULDER_PHOTO_SUBMISSION" ||
        operation.kind === "PROBLEM_CHARACTERISTICS_PATCH" ||
        operation.kind === "TOPO_CONTRIBUTION") continue;
    const featureId = resolveFeatureId(operation.target);
    const current = deltas.get(featureId) ?? {
      created: false,
      aggregateDelta: 0,
      geometryDelta: 0,
    };
    deltas.set(featureId, {
      created: current.created,
      aggregateDelta: current.aggregateDelta + 1,
      geometryDelta: current.geometryDelta +
        (operation.kind === "BOULDER_POSITION" ? 1 : 0),
    });
  }
  return deltas;
}
