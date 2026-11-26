import {RockdevOfflineWorkspaceManifestV16Schema} from '@topomare/rockdev-contracts';
import {undrawnProblems} from './undrawn-problems.js';
import {RockdevOfflineWorkspaceManifestV15Schema,PathNetworkSectionSchema} from '@topomare/rockdev-contracts';
import type {RockdevTrailService} from './trail-service.js';
import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson, writeCanonicalJson,
  ROCKDEV_FIELD_PROJECT_CONFIG_V2_CONTRACT, RockdevFieldProjectConfigV2Schema,
  type RockdevFieldProjectConfigV2,
  ROCKDEV_FIELD_PROJECT_CONFIG_V3_CONTRACT, RockdevFieldProjectConfigV3Schema,
  type RockdevFieldProjectConfigV3,
  ROCKDEV_OFFLINE_V8_CONTRACT, RockdevOfflineWorkspaceManifestV8Schema,
  type RockdevOfflineWorkspaceManifestV8,
  ROCKDEV_OFFLINE_V9_CONTRACT, RockdevOfflineWorkspaceManifestV9Schema,
  type RockdevOfflineWorkspaceManifestV9, type RockdevOfflineProblemV1,
  ROCKDEV_OFFLINE_V10_CONTRACT, RockdevOfflineWorkspaceManifestV10Schema,
  type RockdevOfflineWorkspaceManifestV10, type RockdevProjectedPlaceV1,
  RockdevOfflineSyncBatchV5Schema, RockdevRetainedOfflineSyncBatchSchema,
  type RockdevOfflineSyncBatchV5, type RockdevRetainedOfflineSyncBatch,
  RockdevOfflineSyncBatchV6Schema,type RockdevOfflineSyncBatchV6,type RockdevOfflineOperationV6,
  RockdevOfflineSyncBatchV7Schema,retainRockdevOfflineSyncBatchV7,type RockdevOfflineSyncBatchV7Retained,
  ROCKDEV_FIELD_PROJECT_CONFIG_V1_CONTRACT,
  RockdevFieldProjectConfigV1Schema,
  RockdevFieldAssignmentRevokeRequestSchema,
  RockdevPlaceFieldAssignmentCreateRequestSchema,
  RockdevPlaceFieldAssignmentMutationResponseSchema,
  RockdevPlaceAssignmentQuerySchema,
  RockdevPlaceAssignmentListResponseSchema,
  RockdevOfflineObjectManifestV1Schema,
  RockdevOfflineObjectUploadResponseSchema,
  RockdevOfflineSyncBatchV3Schema,
  RockdevOfflineSyncReceiptV1Schema,
  type RockdevFieldProjectConfigV1,
  type RockdevPlaceFieldAssignmentCreateRequest,
  type RockdevPlaceFieldAssignmentMutationResponse,
  type RockdevPlaceFieldAssignmentV2,
  type RockdevPlaceAssignmentQuery,
  type RockdevPlaceAssignmentListResponse,
  type RockdevOfflineObjectManifestV1,
  type RockdevOfflineObjectUploadResponse,
  type RockdevOfflineSyncBatchV3,
  type RockdevOfflineOperationV5,
  type RockdevOfflinePlaceReferenceV3,
  type RockdevOfflineSyncReceiptV1,
  type RockdevMapCatalog,
  type RockdevPermissionKey,
  ROCKDEV_OFFLINE_V6_CONTRACT,
  RockdevOfflineWorkspaceManifestV6Schema,
  type RockdevOfflineWorkspaceManifestV6,
  ROCKDEV_FIELD_PROJECT_CONFIG_V4_CONTRACT,RockdevFieldProjectConfigV4Schema,type RockdevFieldProjectConfigV4,
  CharacteristicReadValueSchema,
  ROCKDEV_WORKSPACE_V11_CONTRACT,RockdevOfflineWorkspaceManifestV11Schema,
  type RockdevOfflineWorkspaceManifestV11,
  ROCKDEV_WORKSPACE_V12_CONTRACT,RockdevOfflineWorkspaceManifestV12Schema,
  type RockdevOfflineWorkspaceManifestV12,
  RockdevOfflineWorkspaceManifestV13Schema,type RockdevOfflineWorkspaceManifestV13,
  RockdevOfflineWorkspaceManifestV14Schema,type RockdevOfflineWorkspaceManifestV14,
  rockdevProblemDrawingStatus,rockdevProblemComplete,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";
import { RockdevPlaceService } from "./place-service.js";
import {RockdevSharedApproachService} from './shared-approach-service.js';
import {RockdevSharedApproachServiceV3} from './shared-approach-service-v3.js';
import {ClimbingOffline} from './climbing-offline.js';

interface BatchRow {
  id: string;
  actor_user_id: string;
  request_sha256: string;
  stage: Exclude<RockdevOfflineSyncReceiptV1["stage"], "LOCAL">;
  accepted_at: Date;
  mergin_project_version: string | null;
  failure_code: string | null;
}

interface PlaceAssignmentRow {
  id: string;
  container_place_id: string | null;
  boulder_id: string | null;
  place_id: string;
  place_kind: "REGION" | "AREA" | "SECTOR" | "BOULDER" | "SEARCH_AREA";
  project_id: string;
  source_feature_id: string;
  actor_user_id: string;
  assigned_by: string;
  revoked_by: string | null;
  revocation_reason: string | null;
  assigned_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
  projection_intent_id: string | null;
  subject_projection_intent_id_v5?: string | null;
}

interface AssignablePlace {
  placeId: string;
  placeKind: "REGION" | "AREA" | "SECTOR" | "BOULDER" | "SEARCH_AREA";
  projectId: string;
  fieldSchemaVersion: "rockdev-field-v4" | "rockdev-field-v5";
  sourceFeatureId: string;
  projectionId: string | null;
}

interface ObjectRow {
  batch_id: string;
  object_id: string;
  sha256: string;
  byte_size: string;
  bytes_bound: boolean;
}

type OfflinePermission = Extract<
  RockdevPermissionKey,
  | "rockdev.view"
  | "rockdev.location.create"
  | "rockdev.location.transition"
  | "rockdev.boulder.add"
  | "rockdev.photo.add"
  | "rockdev.topo.draw"
  | "rockdev.admin"
>;

export class RockdevOfflineFieldError extends Error {
  constructor(
    readonly code:
      | "workspace_busy"
      | "project_unavailable"
      | "account_unavailable"
      | "permission_denied"
      | "assignment_required"
      | "assignment_not_found"
      | "invalid_cursor"
      | "invalid_assignment_expiry"
      | "batch_not_found"
      | "object_not_found"
      | "object_integrity_mismatch"
      | "object_already_bound"
      | "batch_not_uploadable"
      | "batch_cancellation_blocked"
      | "idempotency_conflict",
    message: string,
  ) {
    super(message);
  }
}

export class RockdevOfflineFieldService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly access: AccessService,
    private readonly mapCatalog?: RockdevMapCatalog,
    private readonly climbing?:ClimbingOffline,
  ) {}

  /** The one snapshot of a composed state: its canonical JSON is hashed once, by the version that returns it. The inner
   * versions a newer one is composed from return their state without a snapshot; each used to hash the whole national
   * state and throw the result away, three passes per V16 manifest on the API's single thread (11-20). */
  private snapshotted<T extends object>(actorUserId:string,state:T):T&{snapshot:{snapshotId:string;accountId:string;stateSha256:string}}{
    const hash = createHash('sha256');
    writeCanonicalJson(state, chunk => hash.update(chunk));
    return {...state,snapshot:{snapshotId:randomUUID(),accountId:actorUserId,stateSha256:hash.digest('hex')}};
  }
  /** National manifests are CPU-bound on the API's event loop. Requests for the same account and selection share the build
   * already running, and builds run one at a time, so refreshing vaults cannot stack builds that stall every request. */
  private readonly manifestBuilds = new Map<string, Promise<unknown>>();
  private readonly manifestWaiters = new Set<() => void>();
  private manifestActive = false;

  private acquireManifestSlot(): Promise<void> {
    if (!this.manifestActive) {
      this.manifestActive = true;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.manifestWaiters.delete(start);
        reject(new RockdevOfflineFieldError("workspace_busy", "The offline workspace is busy. Retry the download."));
      }, 120_000).unref();
      this.manifestWaiters.add(start);
    });
  }

  private releaseManifestSlot() {
    const next = this.manifestWaiters.values().next();
    if (next.done) {
      this.manifestActive = false;
    } else {
      this.manifestWaiters.delete(next.value);
      next.value();
    }
  }

  private sharedManifestBuild<T>(key: string, build: () => Promise<T>): Promise<T> {
    const running = this.manifestBuilds.get(key) as Promise<T> | undefined;
    if (running) return running;
    const result = this.acquireManifestSlot().then(async () => {
      try {
        return await build();
      } finally {
        this.releaseManifestSlot();
      }
    }).finally(() => this.manifestBuilds.delete(key));
    this.manifestBuilds.set(key, result);
    return result;
  }

  async nationalWorkspaceManifestV12(actorUserId:string,snapshotClient?:PoolClient):Promise<RockdevOfflineWorkspaceManifestV12>{
    return RockdevOfflineWorkspaceManifestV12Schema.parse(this.snapshotted(actorUserId,await this.buildWorkspaceV12(actorUserId,snapshotClient)));
  }

  // Compose one snapshot, then validate its requested public version once. Each
  // version already validates all inherited invariants; parsing every intermediate
  // version repeatedly cloned the national workspace while holding a connection.
  private async buildWorkspaceV12(actorUserId:string,snapshotClient?:PoolClient):Promise<Omit<RockdevOfflineWorkspaceManifestV12,'snapshot'>>{
    if(this.climbing&&!this.climbing.current())return this.climbing.run(actorUserId,()=>this.buildWorkspaceV12(actorUserId,snapshotClient));
    await this.requirePermission(actorUserId,"rockdev.view");
    const client=snapshotClient??await this.pool.connect();
    try{
      if(!snapshotClient)await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout='30s'");
      const base=await this.nationalWorkspaceManifestV11(actorUserId,client,true);
      if(base.placeHierarchy.truncated)throw new RockdevOfflineFieldError("project_unavailable",
        "The workspace exceeds the bounded offline snapshot export");
      const ids=base.placeHierarchy.places.filter(place=>place.kind==="BOULDER").map(place=>place.placeId);
      const fieldProblems=(await client.query<{record:unknown}>(`
        SELECT jsonb_build_object('problemId',line.id,'boulderId',coalesce(binding.canonical_id,submission.boulder_id::text),
          'photoId',photo.id,'drawingDocumentId',document.id,'stableCode',line.stable_code,
          'name',line.problem_name,'number',coalesce(numbers.number,substring(line.stable_code from 2)::integer),'description',line.description,'gradeValue',line.grade_value,
          'metadataRevision',line.metadata_revision,'lifecycleRevision',CASE WHEN line.canonical_problem_id IS NOT NULL THEN line.metadata_revision ELSE line.lifecycle_revision END,
          'archiveState',CASE WHEN coalesce(line.archived_at,line.climbing_archived_at) IS NULL THEN 'ACTIVE' ELSE 'ARCHIVED' END,
          'characteristics',coalesce((SELECT jsonb_agg(jsonb_build_object(
            'key',value.key,'valueSchemaVersion',value.value_schema_version,'resolution','DIRECT',
            'sourceSubject',jsonb_build_object('kind','PROBLEM','subjectId',line.id),
            'observedAt',value.observed_at,'value',value.payload) ORDER BY value.key)
            FROM rockdev.media_characteristics value WHERE value.topo_line_id=line.id AND value.status='ACTIVE'),'[]'::jsonb)
        ) record FROM rockdev.topo_lines line
        LEFT JOIN rockdev.current_problem_numbers numbers ON numbers.problem_id=line.id
        JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
        JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        LEFT JOIN rockdev.climbing_media_bindings binding ON binding.id=submission.boulder_id
        WHERE coalesce(binding.canonical_id,submission.boulder_id::text)=ANY($1::text[]) AND line.state='ACTIVE' AND photo.deleted_at IS NULL
          AND ($2::uuid[] IS NULL OR line.id=ANY($2::uuid[]))
        ORDER BY line.id LIMIT 50001`,[ids,this.climbing?.current()?.nativeLineIds??null])).rows.map(row=>row.record);
      const drawingBases=(await client.query<{record:unknown}>(`
        SELECT jsonb_build_object('drawingDocumentId',document.id,'photoId',photo.id,
          'lifecycleRevision',document.lifecycle_revision,
          'archiveState',CASE WHEN document.archived_at IS NULL THEN 'ACTIVE' ELSE 'ARCHIVED' END,
          'revisionId',revision.id,'revisionNumber',revision.revision_number,
          'renderedPngSha256',revision.rendered_png_sha256,'verifiedAt',revision.verified_at) record
        FROM rockdev.drawing_documents document
        JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
        JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        LEFT JOIN rockdev.climbing_media_bindings binding ON binding.id=submission.boulder_id
        LEFT JOIN rockdev.presented_drawing_revisions presented ON presented.drawing_document_id=document.id
        LEFT JOIN rockdev.drawing_revisions revision ON revision.id=presented.revision_id AND revision.verified
        WHERE coalesce(binding.canonical_id,submission.boulder_id::text)=ANY($1::text[]) AND photo.deleted_at IS NULL
        ORDER BY document.id LIMIT 50001`,[ids])).rows.map(row=>row.record);
      const parsedProblems=RockdevOfflineWorkspaceManifestV12Schema.innerType().shape.fieldProblems.parse(fieldProblems).map(problem=>{
        const record=this.climbing?.current()?.nativeProblems.get(problem.problemId);if(!record)return problem;
        return {...problem,record,name:record.name,description:record.description,gradeValue:record.grade?.value??null,
          metadataRevision:record.revision,lifecycleRevision:record.revision,
          archiveState:record.stage==='ARCHIVED'?'ARCHIVED' as const:problem.archiveState,
          characteristics:record.characteristics.map(value=>({...value,resolution:'DIRECT' as const,
            sourceSubject:{kind:'PROBLEM' as const,subjectId:problem.problemId}}))};
      });
      const problemIds=parsedProblems.map(problem=>problem.problemId);
      const savedRevisions=(await client.query<{record_id:string;field_key:string;revision:string}>(`
        SELECT record_id,field_key,revision FROM rockdev.collaboration_field_revisions
        WHERE record_kind='PROBLEM' AND record_id=ANY($1::uuid[])`,[problemIds])).rows;
      const revisionByKey=new Map(savedRevisions.map(row=>[`${row.record_id}:${row.field_key}`,
        this.safeInteger(row.revision,"field revision")]));
      const fieldRevisions=this.climbing?.current()?.fieldRevisions.filter(field=>field.recordKind==='PLACE'||problemIds.includes(field.recordId))??[...base.fieldRevisions.filter(field=>field.recordKind==="PLACE"),
        ...parsedProblems.flatMap(problem=>["PROBLEM_NAME","GRADE_VALUE","DESCRIPTION",
          "CHARACTERISTIC_LANDING","CHARACTERISTIC_HIGHBALL","CHARACTERISTIC_TIDE_DEPENDENT"].map(fieldKey=>({
          recordKind:"PROBLEM" as const,recordId:problem.problemId,fieldKey,
          revision:revisionByKey.get(`${problem.problemId}:${fieldKey}`)??1,
        })))];
      const body={...base,schemaVersion:12 as const,contract:ROCKDEV_WORKSPACE_V12_CONTRACT,
        fieldProblems:parsedProblems,drawingBases:RockdevOfflineWorkspaceManifestV12Schema.innerType().shape.drawingBases.parse(drawingBases),fieldRevisions};
      if(!snapshotClient)await client.query("COMMIT");
      return body;
    }catch(error){if(!snapshotClient)await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{if(!snapshotClient)client.release();}
  }

  async nationalWorkspaceManifestV13(actorUserId:string,approaches:RockdevSharedApproachService):Promise<RockdevOfflineWorkspaceManifestV13>{
    if(this.climbing&&!this.climbing.current())return this.climbing.run(actorUserId,()=>this.nationalWorkspaceManifestV13(actorUserId,approaches));
    await this.requirePermission(actorUserId,'rockdev.view');const client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const {snapshot:_previous,...base}=await this.nationalWorkspaceManifestV12(actorUserId,client);
      const access=await approaches.offlineContext(actorUserId,base.placeHierarchy.places.filter(p=>p.kind==='SECTOR').map(p=>p.placeId),client);
      const drawings=(await client.query<{id:string;pending:boolean;verification_result:unknown}>(`SELECT document.id,
        EXISTS(SELECT 1 FROM rockdev.outbox item WHERE item.aggregate_id=document.id AND item.topic='drawing.revision.reconcile' AND item.delivered_at IS NULL AND item.settled_at IS NULL)
        OR EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease WHERE lease.drawing_document_id=document.id AND lease.released_at IS NULL) pending,
        revision.verification_result FROM rockdev.drawing_documents document
        LEFT JOIN rockdev.presented_drawing_revisions presented ON presented.drawing_document_id=document.id
        LEFT JOIN rockdev.drawing_revisions revision ON revision.id=presented.revision_id AND revision.verified
        WHERE document.id=ANY($1::uuid[])`,[base.drawingBases.map(b=>b.drawingDocumentId)])).rows;
      const fieldProblems=base.fieldProblems.map(problem=>{
        const drawing=drawings.find(d=>d.id===problem.drawingDocumentId),saved=base.drawingBases.find(d=>d.drawingDocumentId===problem.drawingDocumentId)!;
        const counts=(drawing?.verification_result as {activeLinePixelCounts?:Record<string,unknown>}|null)?.activeLinePixelCounts;
        const pixels=counts?.[problem.problemId];
        const status=rockdevProblemDrawingStatus({pending:drawing?.pending??false,
          ...(saved.revisionId&&saved.revisionNumber&&saved.renderedPngSha256&&saved.verifiedAt?{revision:{revisionId:saved.revisionId,
            revisionNumber:saved.revisionNumber,renderedPngSha256:saved.renderedPngSha256,verifiedAt:saved.verifiedAt}}:{}),
          ...(typeof pixels==='number'&&Number.isSafeInteger(pixels)&&pixels>=0?{visiblePixels:pixels}:{})});
        return {...problem,drawingStatus:status,complete:rockdevProblemComplete(problem.description,status)};
      });
      const state={...base,schemaVersion:13,contract:'topomare.rockdev.offline.v13',fieldProblems,access};
      const result=RockdevOfflineWorkspaceManifestV13Schema.parse(this.snapshotted(actorUserId,state));
      await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }

  async nationalWorkspaceManifestV16(actorUserId:string,approaches:RockdevSharedApproachServiceV3,trails:RockdevTrailService,trailIds:string[]):Promise<ReturnType<typeof RockdevOfflineWorkspaceManifestV16Schema.parse>>{
    return this.sharedManifestBuild(`v16:${actorUserId}:${[...trailIds].sort().join(',')}`,()=>this.buildManifestV16(actorUserId,approaches,trails,trailIds));
  }
  private async buildManifestV16(actorUserId:string,approaches:RockdevSharedApproachServiceV3,trails:RockdevTrailService,trailIds:string[]):Promise<ReturnType<typeof RockdevOfflineWorkspaceManifestV16Schema.parse>>{
    if(this.climbing&&!this.climbing.current())return this.climbing.run(actorUserId,()=>this.buildManifestV16(actorUserId,approaches,trails,trailIds));
    const base=await this.buildWorkspaceV15(actorUserId,approaches,trails,trailIds);
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const owner=this.climbing?.current(),places=new Map(base.placeHierarchy.places.map(place=>[place.placeId,place]));
      const problems=owner?owner.undrawnProblems.map(({record,updatedAt})=>({problemId:record.id,
        boulderId:record.climb?.rockId??(record.parentId&&places.get(record.parentId)?.kind==='BOULDER'?record.parentId:null),
        containerPlaceId:record.climb?.rockId?null:record.parentId&&places.get(record.parentId)?.kind!=='BOULDER'?record.parentId:null,
        name:record.name,description:record.description,grade:record.grade?.value??null,revision:record.revision,updatedAt,
        archived:record.stage==='ARCHIVED',record})):await undrawnProblems(client,base.placeHierarchy.places.map(p=>p.placeId));
      const revisions=(await client.query(`SELECT record_id,field_key,revision FROM rockdev.collaboration_field_revisions
        WHERE record_kind='PROBLEM' AND record_id=ANY($1::uuid[])`,[problems.map(p=>p.problemId)])).rows;
      const fields=owner?owner.fieldRevisions.filter(field=>field.recordKind==='PROBLEM'&&problems.some(problem=>problem.problemId===field.recordId)):
        problems.flatMap(p=>['PROBLEM_NAME','DESCRIPTION','GRADE_VALUE'].map(fieldKey=>({recordKind:'PROBLEM' as const,
        recordId:p.problemId,fieldKey,revision:Number(revisions.find(r=>r.record_id===p.problemId&&r.field_key===fieldKey)?.revision??1)})));
      const state={...base,schemaVersion:16,contract:'topomare.rockdev.offline.v16',undrawnProblems:problems,fieldRevisions:[...base.fieldRevisions,...fields]};
      const result=RockdevOfflineWorkspaceManifestV16Schema.parse(this.snapshotted(actorUserId,state));
      await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }

  async nationalWorkspaceManifestV15(actorUserId:string,approaches:RockdevSharedApproachServiceV3,trails:RockdevTrailService,trailIds:string[]):Promise<ReturnType<typeof RockdevOfflineWorkspaceManifestV15Schema.parse>>{
    return this.sharedManifestBuild(`v15:${actorUserId}:${[...trailIds].sort().join(',')}`,async()=>
      RockdevOfflineWorkspaceManifestV15Schema.parse(this.snapshotted(actorUserId,await this.buildWorkspaceV15(actorUserId,approaches,trails,trailIds))));
  }

  private async buildWorkspaceV15(actorUserId:string,approaches:RockdevSharedApproachServiceV3,trails:RockdevTrailService,trailIds:string[]):Promise<Omit<ReturnType<typeof RockdevOfflineWorkspaceManifestV15Schema.parse>,'snapshot'>>{
    if(this.climbing&&!this.climbing.current())return this.climbing.run(actorUserId,()=>this.buildWorkspaceV15(actorUserId,approaches,trails,trailIds));
    const base=await this.buildWorkspaceV14(actorUserId,approaches);
    const savedTrails=await trails.snapshot(trailIds),sections=[...savedTrails.records.flatMap(t=>t.sections??[]),...base.access.approaches.flatMap(a=>a.segments.flatMap(s=>s.sections))],
      ids=[...new Set(sections.flatMap(s=>s.mode==='FREE'&&s.path?[s.path.segmentId]:[]))];
    if(ids.length>256)throw Error('Save fewer paths to retain their complete shared sections offline.');
    const heads=(await this.pool.query<{payload:unknown}>('SELECT payload FROM rockdev.path_network_sections WHERE segment_id=ANY($1::uuid[]) AND superseded_by=\'{}\' ORDER BY segment_id LIMIT 257',[ids])).rows;
    if(Buffer.byteLength(JSON.stringify(heads))>8*1024**2)throw Error('Save fewer paths to retain their complete shared sections offline.');
    return {...base,schemaVersion:15 as const,contract:'topomare.rockdev.offline.v15' as const,trails:savedTrails,pathNetwork:heads.map(row=>PathNetworkSectionSchema.parse(row.payload))};
  }

  async nationalWorkspaceManifestV14(actorUserId:string,approaches:RockdevSharedApproachServiceV3):Promise<RockdevOfflineWorkspaceManifestV14>{
    return RockdevOfflineWorkspaceManifestV14Schema.parse(this.snapshotted(actorUserId,await this.buildWorkspaceV14(actorUserId,approaches)));
  }

  private async buildWorkspaceV14(actorUserId:string,approaches:RockdevSharedApproachServiceV3):Promise<Omit<RockdevOfflineWorkspaceManifestV14,'snapshot'>>{
    if(this.climbing&&!this.climbing.current())return this.climbing.run(actorUserId,()=>this.buildWorkspaceV14(actorUserId,approaches));
    await this.requirePermission(actorUserId,'rockdev.view');const client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const base=await this.buildWorkspaceV12(actorUserId,client);
      const access=await approaches.offlineContext(actorUserId,base.placeHierarchy.places.filter(place=>place.kind==='SECTOR').map(place=>place.placeId),client);
      const drawings=(await client.query<{id:string;pending:boolean;verification_result:unknown}>(`SELECT document.id,
        EXISTS(SELECT 1 FROM rockdev.outbox item WHERE item.aggregate_id=document.id AND item.topic='drawing.revision.reconcile' AND item.delivered_at IS NULL AND item.settled_at IS NULL)
        OR EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease WHERE lease.drawing_document_id=document.id AND lease.released_at IS NULL) pending,
        revision.verification_result FROM rockdev.drawing_documents document
        LEFT JOIN rockdev.presented_drawing_revisions presented ON presented.drawing_document_id=document.id
        LEFT JOIN rockdev.drawing_revisions revision ON revision.id=presented.revision_id AND revision.verified
        WHERE document.id=ANY($1::uuid[])`,[base.drawingBases.map(drawing=>drawing.drawingDocumentId)])).rows;
      const fieldProblems=base.fieldProblems.map(problem=>{
        const drawing=drawings.find(value=>value.id===problem.drawingDocumentId),saved=base.drawingBases.find(value=>value.drawingDocumentId===problem.drawingDocumentId)!;
        const counts=(drawing?.verification_result as {activeLinePixelCounts?:Record<string,unknown>}|null)?.activeLinePixelCounts,pixels=counts?.[problem.problemId];
        const status=rockdevProblemDrawingStatus({pending:drawing?.pending??false,
          ...(saved.revisionId&&saved.revisionNumber&&saved.renderedPngSha256&&saved.verifiedAt?{revision:{revisionId:saved.revisionId,
            revisionNumber:saved.revisionNumber,renderedPngSha256:saved.renderedPngSha256,verifiedAt:saved.verifiedAt}}:{}),
          ...(typeof pixels==='number'&&Number.isSafeInteger(pixels)&&pixels>=0?{visiblePixels:pixels}:{})});
        return {...problem,drawingStatus:status,complete:rockdevProblemComplete(problem.description,status)};
      });
      const state={...base,schemaVersion:14 as const,contract:'topomare.rockdev.offline.v14' as const,fieldProblems,access};
      await client.query('COMMIT');return state;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }

  async nationalWorkspaceManifestV11(actorUserId:string,snapshotClient?:PoolClient,includeArchived=false):Promise<RockdevOfflineWorkspaceManifestV11> {
    if(this.climbing&&!this.climbing.current())return this.climbing.run(actorUserId,()=>this.nationalWorkspaceManifestV11(actorUserId,snapshotClient,includeArchived));
    const db=snapshotClient??this.pool;
    await this.requirePermission(actorUserId,"rockdev.view");
    if(!this.mapCatalog||this.mapCatalog.schemaVersion!==4)
      throw new RockdevOfflineFieldError("project_unavailable","The national map source index is unavailable");
    // A field workspace is granted by Platform. Human Mergin membership is no
    // longer a prerequisite for downloading or editing Rockdev work.
    const project=(await db.query<{id:string;last_reconciled_version:string}>(`
      SELECT project.id,project.last_reconciled_version FROM rockdev.current_field_project_route route
      JOIN rockdev.mergin_projects project ON project.id=route.project_id
      WHERE route.accepts_new_work AND project.enabled AND project.last_reconciled_version>=0
      ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1`)).rows[0];
    const ownerSnapshot=this.climbing?.current();
    const hierarchy=ownerSnapshot?{places:ownerSnapshot.places,truncated:false}:await new RockdevPlaceService(this.pool,this.access).tree(actorUserId,{
      maximumDepth:32,includeArchived,limit:50_000,characteristicFilters:[]},snapshotClient);
    const projectedPlaces=project?(await this.currentProjectedPlaces(project.id,db)).filter(place=>hierarchy.places.some(p=>p.placeId===place.placeId)):[];
    const problems=project?await this.currentProjectedProblems(project.id,projectedPlaces,db):[];
    const ids=[...new Set([...hierarchy.places.map(place=>place.placeId),...problems.map(problem=>problem.problemId)])];
    const revisionRows=ids.length?await db.query<{record_kind:"PLACE"|"PROBLEM";record_id:string;field_key:string;revision:string}>(`
      SELECT record_kind,record_id,field_key,revision FROM rockdev.collaboration_field_revisions
      WHERE record_id=ANY($1::uuid[])`,[ids]):{rows:[]};
    const revisions=new Map(revisionRows.rows.map(row=>[
      `${row.record_kind}:${row.record_id}:${row.field_key}`,this.safeInteger(row.revision,"field revision")] as const));
    const fieldRevisions=ownerSnapshot?ownerSnapshot.fieldRevisions.filter(field=>field.recordKind==='PLACE'):[
      ...hierarchy.places.flatMap(place=>(place.kind==="AREA"||place.kind==="SECTOR"||place.kind==="BOULDER"
        ?["NAME","CHARACTERISTIC_TIDE_DEPENDENT"]:["NAME"]).map(fieldKey=>({
          recordKind:"PLACE" as const,recordId:place.placeId,fieldKey,
          revision:revisions.get(`PLACE:${place.placeId}:${fieldKey}`)??1,
        }))),
      ...problems.flatMap(problem=>["PROBLEM_NAME","GRADE_VALUE","DESCRIPTION","CHARACTERISTIC_LANDING",
        "CHARACTERISTIC_HIGHBALL","CHARACTERISTIC_TIDE_DEPENDENT"].map(fieldKey=>({
        recordKind:"PROBLEM" as const,recordId:problem.problemId,fieldKey,
        revision:revisions.get(`PROBLEM:${problem.problemId}:${fieldKey}`)??1,
      }))),
    ];
    const generatedAt=new Date().toISOString();
    return RockdevOfflineWorkspaceManifestV11Schema.parse({
      schemaVersion:11,contract:ROCKDEV_WORKSPACE_V11_CONTRACT,fieldSchemaVersion:"rockdev-field-v7",
      generatedAt,projectId:project?.id??null,
      projectVersion:project?this.safeInteger(project.last_reconciled_version,"Mergin project version"):null,
      projectedPlaces,problems,mapCatalog:this.mapCatalog,
      fieldRevisions,
      placeHierarchy:{rootPlaceIds:hierarchy.places.filter(place=>place.parentPlaceId===null).map(place=>place.placeId),
        places:hierarchy.places,generatedAt,truncated:hierarchy.truncated},
      limits:{maximumPortablePackBytes:17_179_869_184,maximumPortablePackEntries:58,maximumRegionalCacheTiles:20_000,
        maximumPackZoom:19,portablePackRetentionDays:7,routingGraphMaximumBytes:67_108_864,mobileDataAllowedByDefault:false},
    });
  }

  async nationalWorkspaceManifest(actorUserId: string, projectIdInput?: string): Promise<RockdevOfflineWorkspaceManifestV8> {
    await this.requirePermission(actorUserId, "rockdev.view");
    if (!this.mapCatalog || this.mapCatalog.schemaVersion !== 4) {
      throw new RockdevOfflineFieldError("project_unavailable", "The national map source index is unavailable");
    }
    const available = await this.pool.query<{ id: string; last_reconciled_version: string }>(`
      SELECT project.id, project.last_reconciled_version
      FROM rockdev.current_field_project_route AS route
      JOIN rockdev.mergin_projects AS project ON project.id = route.project_id
      JOIN rockdev.mergin_project_memberships AS membership ON membership.project_id = project.id
      JOIN rockdev.mergin_account_projections AS account ON account.user_id = membership.user_id
        AND account.mergin_username = membership.mergin_username
      WHERE route.accepts_new_work AND route.field_schema_version = 'rockdev-field-v4'
        AND project.enabled AND project.field_schema_version = route.field_schema_version
        AND membership.user_id = $1 AND membership.active AND account.active
        AND project.last_reconciled_version >= 0
        AND ($2::text IS NULL OR project.id = $2)
      ORDER BY route.occurred_at DESC, route.id DESC LIMIT 1
    `, [actorUserId, projectIdInput ?? null]);
    const project = available.rows[0];
    if (projectIdInput && !project) {
      throw new RockdevOfflineFieldError("account_unavailable", "This field project is not available to your account");
    }
    const [hierarchy, assignments] = await Promise.all([
      new RockdevPlaceService(this.pool, this.access).tree(actorUserId, {
        maximumDepth: 32, includeArchived: false, limit: 5_000, characteristicFilters: [],
      }),
      project ? this.activePlaceAssignments(actorUserId, project.id) : Promise.resolve([]),
    ]);
    const ids = new Set(hierarchy.places.map((place) => place.placeId));
    const legacyPlaces=hierarchy.places.map(({characteristics:_characteristics,...place})=>place);
    const generatedAt = new Date().toISOString();
    return RockdevOfflineWorkspaceManifestV8Schema.parse({
      schemaVersion: 8, contract: ROCKDEV_OFFLINE_V8_CONTRACT,
      fieldSchemaVersion: "rockdev-field-v4", generatedAt,
      projectId: project?.id ?? null,
      projectVersion: project ? this.safeInteger(project.last_reconciled_version, "Mergin project version") : null,
      placeAssignments: assignments.filter((assignment) => ids.has(assignment.placeId)),
      mapCatalog: this.mapCatalog,
      placeHierarchy: {
        rootPlaceIds: hierarchy.places.filter((place) => place.parentPlaceId === null).map((place) => place.placeId),
        places: legacyPlaces, generatedAt, truncated: hierarchy.truncated,
      },
      limits: {
        maximumPortablePackBytes: 17_179_869_184, maximumPortablePackEntries: 58,
        maximumRegionalCacheTiles: 20_000, maximumPackZoom: 19, portablePackRetentionDays: 7,
        routingGraphMaximumBytes: 67_108_864, mobileDataAllowedByDefault: false,
      },
    });
  }

  async nationalWorkspaceManifestV9(actorUserId:string,projectIdInput?:string):Promise<RockdevOfflineWorkspaceManifestV9> {
    await this.requirePermission(actorUserId,"rockdev.view");
    if(!this.mapCatalog||this.mapCatalog.schemaVersion!==4)throw new RockdevOfflineFieldError("project_unavailable","The national map source index is unavailable");
    const available=await this.pool.query<{id:string;last_reconciled_version:string}>(`
      SELECT project.id,project.last_reconciled_version FROM rockdev.current_field_project_route route
      JOIN rockdev.mergin_projects project ON project.id=route.project_id
      JOIN rockdev.mergin_project_memberships membership ON membership.project_id=project.id
      JOIN rockdev.mergin_account_projections account ON account.user_id=membership.user_id AND account.mergin_username=membership.mergin_username
      WHERE route.accepts_new_work AND route.field_schema_version='rockdev-field-v5' AND project.enabled
        AND project.field_schema_version=route.field_schema_version AND membership.user_id=$1 AND membership.active AND account.active
        AND membership.role IN ('writer','editor')
        AND project.last_reconciled_version>=0 AND ($2::text IS NULL OR project.id=$2)
      ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1`,[actorUserId,projectIdInput??null]);
    const project=available.rows[0];
    if(projectIdInput&&!project)throw new RockdevOfflineFieldError("account_unavailable","This field-v5 project is not available to your account");
    const [hierarchy,assignments]=await Promise.all([
      new RockdevPlaceService(this.pool,this.access).tree(actorUserId,{maximumDepth:32,includeArchived:false,limit:5000,
        characteristicFilters:[]}),
      project?this.activePlaceAssignmentsV5(actorUserId,project.id):Promise.resolve([]),
    ]);
    const ids=new Set(hierarchy.places.map(place=>place.placeId)),filteredAssignments=assignments.filter(item=>ids.has(item.placeId));
    const problems=project?await this.activeProblemsV5(actorUserId,project.id,filteredAssignments):[];
    const generatedAt=new Date().toISOString();
    return RockdevOfflineWorkspaceManifestV9Schema.parse({schemaVersion:9,contract:ROCKDEV_OFFLINE_V9_CONTRACT,
      fieldSchemaVersion:"rockdev-field-v5",generatedAt,projectId:project?.id??null,
      projectVersion:project?this.safeInteger(project.last_reconciled_version,"Mergin project version"):null,
      placeAssignments:filteredAssignments,mapCatalog:this.mapCatalog,problems,
      placeHierarchy:{rootPlaceIds:hierarchy.places.filter(place=>place.parentPlaceId===null).map(place=>place.placeId),
        places:hierarchy.places,generatedAt,truncated:hierarchy.truncated},
      limits:{maximumPortablePackBytes:17_179_869_184,maximumPortablePackEntries:58,maximumRegionalCacheTiles:20_000,
        maximumPackZoom:19,portablePackRetentionDays:7,routingGraphMaximumBytes:67_108_864,mobileDataAllowedByDefault:false},
    });
  }

  async nationalWorkspaceManifestV10(actorUserId:string,projectIdInput?:string):Promise<RockdevOfflineWorkspaceManifestV10> {
    await this.requirePermission(actorUserId,"rockdev.view");
    if(!this.mapCatalog||this.mapCatalog.schemaVersion!==4)throw new RockdevOfflineFieldError("project_unavailable","The national map source index is unavailable");
    const available=await this.pool.query<{id:string;last_reconciled_version:string}>(`
      SELECT project.id,project.last_reconciled_version FROM rockdev.current_field_project_route route
      JOIN rockdev.mergin_projects project ON project.id=route.project_id
      JOIN rockdev.mergin_project_memberships membership ON membership.project_id=project.id
      JOIN rockdev.mergin_account_projections account ON account.user_id=membership.user_id AND account.mergin_username=membership.mergin_username
      WHERE route.accepts_new_work AND route.field_schema_version='rockdev-field-v5' AND project.enabled
        AND project.field_schema_version=route.field_schema_version AND membership.user_id=$1 AND membership.active AND account.active
        AND membership.role IN ('writer','editor') AND project.last_reconciled_version>=0
        AND ($2::text IS NULL OR project.id=$2)
      ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1`,[actorUserId,projectIdInput??null]);
    const project=available.rows[0];
    if(projectIdInput&&!project)throw new RockdevOfflineFieldError("account_unavailable","This field project is not available to your writer membership");
    const hierarchy=await new RockdevPlaceService(this.pool,this.access).tree(actorUserId,{maximumDepth:32,includeArchived:false,
      limit:50_000,characteristicFilters:[]});
    const projectedPlaces=project?await this.currentProjectedPlaces(project.id):[];
    const projectedIds=new Set(projectedPlaces.map(place=>place.placeId));
    const filteredHierarchy=hierarchy.places.filter(place=>projectedIds.has(place.placeId));
    const problems=project?await this.currentProjectedProblems(project.id,projectedPlaces):[];
    const generatedAt=new Date().toISOString();
    return RockdevOfflineWorkspaceManifestV10Schema.parse({schemaVersion:10,contract:ROCKDEV_OFFLINE_V10_CONTRACT,
      fieldSchemaVersion:"rockdev-field-v6",generatedAt,projectId:project?.id??null,
      projectVersion:project?this.safeInteger(project.last_reconciled_version,"Mergin project version"):null,
      projectedPlaces,mapCatalog:this.mapCatalog,problems,
      placeHierarchy:{rootPlaceIds:filteredHierarchy.filter(place=>place.parentPlaceId===null||!projectedIds.has(place.parentPlaceId)).map(place=>place.placeId),
        places:filteredHierarchy,generatedAt,truncated:hierarchy.truncated},
      limits:{maximumPortablePackBytes:17_179_869_184,maximumPortablePackEntries:58,maximumRegionalCacheTiles:20_000,
        maximumPackZoom:19,portablePackRetentionDays:7,routingGraphMaximumBytes:67_108_864,mobileDataAllowedByDefault:false},
    });
  }

  async currentNationalFieldProject(actorUserId: string): Promise<RockdevFieldProjectConfigV3> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const result = await this.pool.query<{ id: string; project_path: string; field_schema_version: string }>(`
      SELECT project.id, project.project_path, project.field_schema_version
      FROM rockdev.current_field_project_route AS route
      JOIN rockdev.mergin_projects AS project ON project.id = route.project_id
      WHERE route.accepts_new_work AND route.field_schema_version = 'rockdev-field-v4'
        AND project.enabled AND project.field_schema_version = route.field_schema_version
      ORDER BY route.occurred_at DESC, route.id DESC LIMIT 1
    `);
    const project = result.rows[0];
    if (!project) throw new RockdevOfflineFieldError("project_unavailable", "No field project currently accepts new work");
    return RockdevFieldProjectConfigV3Schema.parse({
      schemaVersion: 3, contract: ROCKDEV_FIELD_PROJECT_CONFIG_V3_CONTRACT,
      projectId: project.id, projectPath: project.project_path,
      fieldSchemaVersion: project.field_schema_version, acceptsNewWork: true,
    });
  }

  async currentNationalFieldProjectV5(actorUserId:string):Promise<RockdevFieldProjectConfigV4> {
    await this.requirePermission(actorUserId,"rockdev.view");
    const result=await this.pool.query<{id:string;project_path:string;field_schema_version:string}>(`
      SELECT project.id,project.project_path,project.field_schema_version FROM rockdev.current_field_project_route route
      JOIN rockdev.mergin_projects project ON project.id=route.project_id WHERE route.accepts_new_work
        AND route.field_schema_version='rockdev-field-v5' AND project.enabled AND project.field_schema_version=route.field_schema_version
      ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1`);
    const project=result.rows[0];if(!project)throw new RockdevOfflineFieldError("project_unavailable","No field-v5 project currently accepts new work");
    return RockdevFieldProjectConfigV4Schema.parse({schemaVersion:4,contract:ROCKDEV_FIELD_PROJECT_CONFIG_V4_CONTRACT,
      projectId:project.id,projectPath:project.project_path,fieldSchemaVersion:"rockdev-field-v5",acceptsNewWork:true});
  }

  async submitBatchV4(actorUserId: string, input: RockdevOfflineSyncBatchV5): Promise<RockdevOfflineSyncReceiptV1> {
    return this.submitOrderedBatch(actorUserId, RockdevOfflineSyncBatchV5Schema.parse(input));
  }

  async submitBatchV6(actorUserId:string,input:RockdevOfflineSyncBatchV6):Promise<RockdevOfflineSyncReceiptV1> {
    return this.submitOrderedBatchV6(actorUserId,RockdevOfflineSyncBatchV6Schema.parse(input));
  }

  async submitBatchV7(actorUserId:string,input:unknown):Promise<RockdevOfflineSyncReceiptV1> {
    return this.submitOrderedBatch(actorUserId,retainRockdevOfflineSyncBatchV7(RockdevOfflineSyncBatchV7Schema.parse(input)));
  }

  private async submitOrderedBatchV6(actorUserId:string,input:RockdevOfflineSyncBatchV6):Promise<RockdevOfflineSyncReceiptV1> {
    return this.submitOrderedBatch(actorUserId,input);
  }

  private async submitOrderedBatch(actorUserId: string, input: RockdevOfflineSyncBatchV5|RockdevOfflineSyncBatchV6|RockdevOfflineSyncBatchV7Retained): Promise<RockdevOfflineSyncReceiptV1> {
    const batch = input.schemaVersion===7?input
      :input.schemaVersion===6?RockdevOfflineSyncBatchV6Schema.parse(input):RockdevOfflineSyncBatchV5Schema.parse(input);
    await this.requireBatchPermissions(actorUserId, batch);
    if (!await this.fieldProjectionLedgerAvailable(this.pool,batch.schemaVersion>=6)) {
      throw new RockdevOfflineFieldError(
        "project_unavailable",
        "offline sync is unavailable until its immutable projection ledger is deployed",
      );
    }
    const digest = createHash("sha256").update(canonicalJson(batch)).digest("hex");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [
        `rockdev:offline:${batch.batchId}`,
      ]);
      const replay = await client.query<BatchRow>(`
        SELECT id, actor_user_id, request_sha256, stage, accepted_at,
               mergin_project_version, failure_code
        FROM rockdev.offline_sync_batches WHERE id = $1
      `, [batch.batchId]);
      if (replay.rows[0]) {
        if (replay.rows[0].actor_user_id !== actorUserId ||
            replay.rows[0].request_sha256 !== digest) {
          throw new RockdevOfflineFieldError(
            "idempotency_conflict",
            "offline batch identifier was already used for different work",
          );
        }
        await client.query("COMMIT");
        return this.toReceipt(replay.rows[0], true);
      }
      // Use the existing restricted lock function: API callers may read these
      // projections but have no UPDATE privilege for PostgreSQL row locks.
      // Observe today's source cursor without requiring an offline batch's
      // original project version to remain the head; place revisions bind edits.
      const project = await client.query<{ accepted: boolean }>(`
        SELECT rockdev.lock_place_command_source($1,$2,
          (SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1)) AS accepted
      `, [batch.projectId, actorUserId]);
      if (project.rows[0]?.accepted !== true) {
        throw new RockdevOfflineFieldError(
          "account_unavailable",
          `offline sync v${batch.schemaVersion} requires its current field project, open route and active writer account`,
        );
      }
      await this.requireProjectAcceptsNewWork(client,batch.projectId,
        batch.schemaVersion===7?"rockdev-field-v5":batch.fieldSchemaVersion);
      await this.requireCurrentReferences(client, actorUserId, batch);
      const inserted = await client.query<BatchRow>(`
        INSERT INTO rockdev.offline_sync_batches (
          id, actor_user_id, device_id, sequence, project_id,
          base_project_version, request_sha256, payload,
          sync_schema_version, submission_state
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,'NEVER_ATTEMPTED')
        RETURNING id, actor_user_id, request_sha256, stage, accepted_at,
                  mergin_project_version, failure_code
      `, [batch.batchId, actorUserId, batch.deviceId, batch.sequence, batch.projectId,
        batch.baseProjectVersion, digest, JSON.stringify(batch), batch.schemaVersion]);
      for (const [ordinal, operation] of batch.operations.entries()) {
        const normalized = this.normalizeOperation(operation);
        await client.query(`
          INSERT INTO rockdev.offline_sync_operations_v3 (
            batch_id, ordinal, operation_id, operation_kind, payload,
            place_kind, source_feature_id,
            target_place_id, target_source_feature_id,
            earlier_creation_operation_id,
            parent_place_id, parent_source_feature_id,
            parent_creation_operation_id, object_id, operation_sha256
          ) VALUES (
            $1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15
          )
        `, [batch.batchId, ordinal, operation.operationId, operation.kind,
          JSON.stringify(operation), normalized.placeKind, normalized.sourceFeatureId,
          normalized.targetPlaceId, normalized.targetSourceFeatureId,
          normalized.earlierCreationOperationId, normalized.parentPlaceId,
          normalized.parentSourceFeatureId, normalized.parentCreationOperationId,
          normalized.objectId,
          createHash("sha256").update(canonicalJson(operation)).digest("hex")]);
      }
      for (const object of batch.objects) {
        await this.insertObjectManifest(client, batch.batchId, object);
      }
      await client.query(`
        INSERT INTO rockdev.audit_events (
          actor_user_id, action, target_type, target_id, detail
        ) VALUES ($1,$4,
          'rockdev.offline_sync_batch',$2,$3::jsonb)
      `, [actorUserId, batch.batchId, JSON.stringify({
        projectId: batch.projectId,
        operationCount: batch.operations.length,
        orderedOperationsSha256: createHash("sha256")
          .update(canonicalJson(batch.operations)).digest("hex"),
      }), `rockdev.offline.batch_v${batch.schemaVersion}.accepted`]);
      await client.query("COMMIT");
      return this.toReceipt(this.requiredBatch(inserted.rows[0]), false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async uploadObject(
    actorUserId: string,
    batchId: string,
    objectId: string,
    bytes: Uint8Array,
  ): Promise<RockdevOfflineObjectUploadResponse> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query<ObjectRow & { stage: string; submission_state: string }>(
        `
          SELECT object.batch_id, object.object_id, object.sha256,
                 object.byte_size, object.bytes IS NOT NULL AS bytes_bound,
                 batch.stage, batch.submission_state
          FROM rockdev.offline_sync_objects AS object
          JOIN rockdev.offline_sync_batches AS batch ON batch.id = object.batch_id
          WHERE object.batch_id = $1 AND object.object_id = $2
            AND batch.actor_user_id = $3 AND batch.sync_schema_version IN (4,5,6,7)
          FOR UPDATE OF object, batch
        `,
        [batchId, objectId, actorUserId],
      );
      const object = found.rows[0];
      if (!object) {
        throw new RockdevOfflineFieldError("object_not_found", "offline object was not found");
      }
      const expectedSize = this.safeInteger(object.byte_size, "offline object byte size");
      if (object.sha256 !== digest || expectedSize !== bytes.byteLength) {
        throw new RockdevOfflineFieldError(
          "object_integrity_mismatch",
          "offline object bytes differ from the immutable manifest",
        );
      }
      if (object.bytes_bound) {
        await client.query("COMMIT");
        return RockdevOfflineObjectUploadResponseSchema.parse({
          batchId,
          objectId,
          sha256: digest,
          byteSize: expectedSize,
          replayed: true,
        });
      }
      if (object.stage !== "QUEUED" || object.submission_state === "CANCELLED") {
        throw new RockdevOfflineFieldError(
          "batch_not_uploadable",
          "offline object upload closed when Mergin publication started",
        );
      }
      await client.query(
        `
          UPDATE rockdev.offline_sync_objects
          SET bytes = $3, uploaded_at = clock_timestamp()
          WHERE batch_id = $1 AND object_id = $2 AND bytes IS NULL
        `,
        [batchId, objectId, Buffer.from(bytes)],
      );
      await client.query("COMMIT");
      return RockdevOfflineObjectUploadResponseSchema.parse({
        batchId,
        objectId,
        sha256: digest,
        byteSize: expectedSize,
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async status(actorUserId: string, batchId: string): Promise<RockdevOfflineSyncReceiptV1> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const result = await this.pool.query<BatchRow>(
      `
        SELECT id, actor_user_id, request_sha256, stage, accepted_at,
               mergin_project_version, failure_code
        FROM rockdev.offline_sync_batches
        WHERE id = $1 AND actor_user_id = $2 AND sync_schema_version IN (4,5,6,7)
      `,
      [batchId, actorUserId],
    );
    if (!result.rows[0]) {
      throw new RockdevOfflineFieldError("batch_not_found", "offline batch was not found");
    }
    return this.toReceipt(result.rows[0], true);
  }

  async listPlaceAssignments(
    administratorId: string,
    input: RockdevPlaceAssignmentQuery,
  ): Promise<RockdevPlaceAssignmentListResponse> {
    await this.requirePermission(administratorId, "rockdev.admin");
    const query = RockdevPlaceAssignmentQuerySchema.parse(input);
    type ListedRow = Omit<PlaceAssignmentRow, "assigned_at" | "expires_at" | "revoked_at"> & {
      assigned_at: string; expires_at: string | null; revoked_at: string | null;
      place_name: string; status: "ACTIVE" | "EXPIRED" | "REVOKED";
    };
    const result = await this.pool.query<{ cursor_valid: boolean; assignments: ListedRow[] }>(`
      WITH eligible AS (
        SELECT ${this.placeAssignmentSelectColumns()},
          coalesce(container.name, boulder.name) AS place_name,
          CASE WHEN assignment.revoked_at IS NOT NULL THEN 'REVOKED'
            WHEN assignment.expires_at <= statement_timestamp() THEN 'EXPIRED'
            ELSE 'ACTIVE' END AS status
        FROM rockdev.place_field_assignments_v2 assignment
        JOIN rockdev.mergin_projects project ON project.id = assignment.project_id
          AND project.field_schema_version = 'rockdev-field-v4'
        LEFT JOIN rockdev.development_place_containers container ON container.id = assignment.container_place_id
        LEFT JOIN rockdev.boulders boulder ON boulder.id = assignment.boulder_id
        WHERE (container.id IS NOT NULL OR boulder.place_epoch = 2)
          AND ($1::uuid IS NULL OR coalesce(container.id, boulder.id) = $1)
          AND ($2::uuid IS NULL OR assignment.actor_user_id = $2)
      ), filtered AS (
        SELECT * FROM eligible WHERE $3 = 'ALL' OR status = $3
      ), page AS (
        SELECT * FROM filtered WHERE $4::uuid IS NULL OR (assigned_at, id) < (
          SELECT assigned_at, id FROM filtered WHERE id = $4
        ) ORDER BY assigned_at DESC, id DESC LIMIT $5
      )
      SELECT ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM filtered WHERE id = $4)) AS cursor_valid,
        coalesce((SELECT jsonb_agg(page ORDER BY page.assigned_at DESC, page.id DESC) FROM page), '[]') AS assignments
    `, [query.placeId ?? null, query.actorUserId ?? null, query.status,
      query.beforeAssignmentId ?? null, query.limit + 1]);
    const resultRow = result.rows[0];
    if (!resultRow?.cursor_valid) {
      throw new RockdevOfflineFieldError("invalid_cursor", "assignment cursor does not match the selected filters; refresh the list");
    }
    const rows = resultRow.assignments.slice(0, query.limit);
    return RockdevPlaceAssignmentListResponseSchema.parse({
      assignments: rows.map((row) => {
        const revokedAt = row.revoked_at ? new Date(row.revoked_at).toISOString() : undefined;
        return {
          ...this.placeAssignmentRecord({ ...row, assigned_at: new Date(row.assigned_at),
            expires_at: row.expires_at ? new Date(row.expires_at) : null,
            revoked_at: row.revoked_at ? new Date(row.revoked_at) : null }),
          actorUserId: row.actor_user_id, assignedBy: row.assigned_by,
          placeName: row.place_name, status: row.status,
          ...(revokedAt ? { revokedAt } : {}),
          revocation: revokedAt ? { actorUserId: row.revoked_by, reason: row.revocation_reason,
            occurredAt: revokedAt } : null,
        };
      }),
      nextAssignmentId: resultRow.assignments.length > query.limit ? rows.at(-1)!.id : null,
    });
  }

  async createPlaceAssignment(
    administratorId: string,
    input: RockdevPlaceFieldAssignmentCreateRequest,
  ): Promise<RockdevPlaceFieldAssignmentMutationResponse> {
    await this.requirePermission(administratorId, "rockdev.admin");
    const request = RockdevPlaceFieldAssignmentCreateRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:place-assignment:${request.placeId}:${request.actorUserId}`],
      );
      const retained = await this.readPlaceAssignment(client, request.assignmentId);
      if (retained) {
        this.assertAssignmentReplay(retained, administratorId, request);
        await client.query("COMMIT");
        return this.placeAssignmentResponse(retained, true);
      }
      if (request.expiresAt && new Date(request.expiresAt).getTime() <= Date.now()) {
        throw new RockdevOfflineFieldError("invalid_assignment_expiry", "a new assignment must expire in the future");
      }
      const source = await this.resolveAssignablePlace(
        client,
        request.placeId,
      );
      await this.requireProjectAcceptsNewWork(client, source.projectId, source.fieldSchemaVersion);
      const member = await client.query(`
        SELECT membership.user_id FROM rockdev.mergin_project_memberships membership
        JOIN rockdev.mergin_account_projections account ON account.user_id = membership.user_id
          AND account.mergin_username = membership.mergin_username
        JOIN rockdev.mergin_projects project ON project.id = membership.project_id
        WHERE membership.project_id = $1 AND membership.user_id = $2
          AND membership.active AND account.active AND membership.role IN ('writer','editor')
          AND project.enabled AND project.field_schema_version = $3
      `, [source.projectId, request.actorUserId, source.fieldSchemaVersion]);
      if (member.rows.length !== 1) {
        throw new RockdevOfflineFieldError("account_unavailable", "the assignee needs an active writer or editor membership in this field project");
      }
      const active = await client.query<{ id: string }>(`
        SELECT id
        FROM rockdev.place_field_assignments_v2
        WHERE actor_user_id = $1 AND revoked_at IS NULL
          AND (container_place_id = $2 OR boulder_id = $2)
        FOR SHARE
      `, [request.actorUserId, request.placeId]);
      if (active.rows[0] && active.rows[0].id !== request.assignmentId) {
        throw new RockdevOfflineFieldError(
          "idempotency_conflict",
          "the Mergin place already has a different active assignment for this actor",
        );
      }
      const inserted = await client.query<{ id: string }>(`
        INSERT INTO rockdev.place_field_assignments_v2 (
          id, container_place_id, boulder_id, project_id, source_feature_id,
          actor_user_id, assigned_by, expires_at, projection_intent_id,
          subject_projection_intent_id_v5
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `, [
        request.assignmentId,
        source.placeKind === "BOULDER" ? null : source.placeId,
        source.placeKind === "BOULDER" ? source.placeId : null,
        source.projectId,
        source.sourceFeatureId,
        request.actorUserId,
        administratorId,
        request.expiresAt ?? null,
        source.fieldSchemaVersion === "rockdev-field-v4" ? source.projectionId : null,
        source.fieldSchemaVersion === "rockdev-field-v5" ? source.projectionId : null,
      ]);
      const replayed = inserted.rows.length === 0;
      const existing = await this.readPlaceAssignment(
        client,
        request.assignmentId,
      );
      const row = existing;
      if (replayed) {
        this.assertAssignmentReplay(this.requiredPlaceAssignment(row), administratorId, request);
      } else {
        await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
          VALUES ($1,'rockdev.place_assignment.created','rockdev.place_assignment',$2,$3::jsonb)`,
        [administratorId, request.assignmentId, JSON.stringify({ placeId: request.placeId,
          actorUserId: request.actorUserId, projectId: source.projectId, sourceFeatureId: source.sourceFeatureId,
          expiresAt: request.expiresAt ? new Date(request.expiresAt).toISOString() : null })]);
      }
      await client.query("COMMIT");
      return this.placeAssignmentResponse(this.requiredPlaceAssignment(row), replayed);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async revokePlaceAssignment(
    administratorId: string,
    assignmentId: string,
    input: unknown,
  ): Promise<RockdevPlaceFieldAssignmentMutationResponse> {
    await this.requirePermission(administratorId, "rockdev.admin");
    const request = RockdevFieldAssignmentRevokeRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM rockdev.place_field_assignments_v2 WHERE id=$1 FOR UPDATE", [assignmentId]);
      const existing = await this.readPlaceAssignment(client, assignmentId);
      if (!existing) throw new RockdevOfflineFieldError("assignment_not_found", "v2 place assignment was not found");
      if (existing.revoked_at) {
        if (existing.revoked_by !== administratorId || existing.revocation_reason !== request.reason) {
          throw new RockdevOfflineFieldError("idempotency_conflict", "assignment was revoked with a different actor or reason");
        }
        await client.query("COMMIT");
        return this.placeAssignmentResponse(existing, true);
      }
      await client.query(`UPDATE rockdev.place_field_assignments_v2
        SET revoked_at=clock_timestamp(), revoked_by=$2, revocation_reason=$3 WHERE id=$1`,
      [assignmentId, administratorId, request.reason]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES ($1,'rockdev.place_assignment.revoked','rockdev.place_assignment',$2,$3::jsonb)`,
      [administratorId, assignmentId, JSON.stringify({ placeId: existing.place_id,
        actorUserId: existing.actor_user_id, reason: request.reason })]);
      const revoked = this.requiredPlaceAssignment(await this.readPlaceAssignment(client, assignmentId));
      await client.query("COMMIT");
      return this.placeAssignmentResponse(revoked, false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private assertAssignmentReplay(row: PlaceAssignmentRow, administratorId: string,
    request: RockdevPlaceFieldAssignmentCreateRequest): void {
    if (row.place_id !== request.placeId || row.actor_user_id !== request.actorUserId ||
        row.assigned_by !== administratorId || row.expires_at?.toISOString() !==
          (request.expiresAt ? new Date(request.expiresAt).toISOString() : undefined)) {
      throw new RockdevOfflineFieldError("idempotency_conflict", "assignment identifier was already used for different work");
    }
  }

  private async requireBatchPermissions(
    actorUserId: string,
    batch: RockdevOfflineSyncBatchV5|RockdevOfflineSyncBatchV6|RockdevOfflineSyncBatchV7Retained,
  ): Promise<void> {
    const permissions = new Set<OfflinePermission>(["rockdev.view"]);
    for (const operation of batch.operations) {
      if (operation.kind === "PLACE_RENAME"||operation.kind==="PLACE_CHARACTERISTICS_PATCH") continue;
      const permission: OfflinePermission = operation.kind === "PLACE_CREATE"
        ? operation.placeKind === "BOULDER" ? "rockdev.boulder.add" : "rockdev.location.create"
        : operation.kind === "PLACE_TRANSITION" ? "rockdev.location.transition"
          : operation.kind === "BOULDER_POSITION" ? "rockdev.boulder.add"
            : operation.kind === "BOULDER_PHOTO_SUBMISSION" ? "rockdev.photo.add"
              : operation.kind === "TOPO_CONTRIBUTION" ? "rockdev.topo.draw"
                : operation.kind === "PROBLEM_CHARACTERISTICS_PATCH" ? "rockdev.topo.draw"
                : "rockdev.view";
      permissions.add(permission);
      if(operation.kind === "PLACE_CREATE" && operation.lifecycle!=="DEVELOPMENT_STARTED")permissions.add("rockdev.location.transition");
    }
    await Promise.all([...permissions].map((permission) =>
      this.requirePermission(actorUserId, permission)));
  }

  private async requireCurrentReferences(
    client: PoolClient,
    actorUserId: string,
    batch: RockdevOfflineSyncBatchV5|RockdevOfflineSyncBatchV6|RockdevOfflineSyncBatchV7Retained,
  ): Promise<void> {
    type PlaceFacts = {
      placeId: string;
      sourceFeatureId: string;
      kind: "REGION" | "AREA" | "SECTOR" | "BOULDER" | "SEARCH_AREA";
      parentPlaceId: string | null;
      aggregateRevision: number;
      geometryRevision: number;
      name: string;
    };
    const references = batch.operations.flatMap((operation) => {
      const reference = operation.kind === "PROBLEM_CHARACTERISTICS_PATCH" ? null
        : operation.kind === "PLACE_CREATE" ? operation.parent
        : operation.kind === "BOULDER_PHOTO_SUBMISSION" ? operation.boulder
          : operation.kind === "TOPO_CONTRIBUTION" ? operation.place
            : operation.target;
      return reference?.referenceKind === "ASSIGNED_PLACE" ? [reference] : [];
    });
    const ids = [...new Set(references.map((reference) => reference.placeId))];
    const assigned = ids.length === 0 ? { rows: [] } : batch.schemaVersion===7
      ? await client.query<{
        place_id:string;source_feature_id:string;place_kind:PlaceFacts["kind"];parent_place_id:string|null;
        aggregate_revision:string;geometry_revision:string;name:string;source_kind:"DIRECT"|"MERGIN"|"DETECTOR";
        projection_ok:boolean;
      }>(`
        SELECT coalesce(intent.container_place_id,intent.boulder_id) place_id,intent.source_feature_id,
          CASE WHEN intent.subject_kind='BOULDER' THEN 'BOULDER'::text ELSE container.kind::text END place_kind,
          coalesce(container.parent_id,boulder.parent_place_id) parent_place_id,
          coalesce(container.aggregate_revision,boulder.aggregate_revision) aggregate_revision,
          coalesce(container.geometry_revision,boulder.geometry_revision) geometry_revision,
          coalesce(container.name,boulder.name) name,
          coalesce(container.source_kind,boulder.source_kind)::text source_kind,
          true projection_ok
        FROM rockdev.subject_projection_intents_v5 intent
        JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
        LEFT JOIN rockdev.development_place_containers container ON container.id=intent.container_place_id
        LEFT JOIN rockdev.boulders boulder ON boulder.id=intent.boulder_id
        WHERE intent.target_project_id=$2 AND coalesce(intent.container_place_id,intent.boulder_id)=ANY($3::uuid[])
          AND intent.subject_kind IN ('CONTAINER_PLACE','BOULDER') AND work.status IN ('MERGIN_COMMITTED','APPLIED')
          AND intent.subject_revision=coalesce(container.aggregate_revision,boulder.aggregate_revision)
          AND intent.geometry_revision=coalesce(container.geometry_revision,boulder.geometry_revision)
          AND (container.id IS NULL OR container.tombstoned_at IS NULL)
          AND (boulder.id IS NULL OR (boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL))
      `,[actorUserId,batch.projectId,ids])
      : await client.query<{
      place_id: string;
      source_feature_id: string;
      place_kind: PlaceFacts["kind"];
      parent_place_id: string | null;
      aggregate_revision: string;
      geometry_revision: string;
      name: string;
      source_kind: "DIRECT" | "MERGIN" | "DETECTOR";
      projection_ok: boolean;
    }>(`
      SELECT assignment.container_place_id AS place_id,
             assignment.source_feature_id,
             container.kind::text AS place_kind, container.parent_id AS parent_place_id,
             container.aggregate_revision, container.geometry_revision,
             container.name, container.source_kind::text AS source_kind,
             (container.source_kind = 'MERGIN'
               AND container.source_project_id = assignment.project_id
               AND container.source_feature_id = assignment.source_feature_id) OR EXISTS (
               SELECT 1
               FROM rockdev.field_projection_intents AS intent
               JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
               WHERE intent.target_project_id = assignment.project_id
                 AND intent.container_place_id = container.id
                 AND intent.source_feature_id = assignment.source_feature_id
                 AND intent.place_aggregate_revision = container.aggregate_revision
                 AND intent.place_geometry_revision = container.geometry_revision
                 AND work.status IN ('MERGIN_COMMITTED','APPLIED')
             ) AS projection_ok
      FROM rockdev.place_field_assignments_v2 AS assignment
      JOIN rockdev.development_place_containers AS container
        ON container.id = assignment.container_place_id
      WHERE assignment.actor_user_id = $1 AND assignment.project_id = $2
        AND assignment.container_place_id = ANY($3::uuid[])
        AND assignment.revoked_at IS NULL
        AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
        AND container.tombstoned_at IS NULL
      UNION ALL
      SELECT assignment.boulder_id AS place_id,
             assignment.source_feature_id, 'BOULDER'::text AS place_kind, boulder.parent_place_id,
             boulder.aggregate_revision, boulder.geometry_revision,
             boulder.name, boulder.source_kind::text AS source_kind,
             (boulder.source_kind = 'MERGIN'
               AND boulder.source_project_id = assignment.project_id
               AND boulder.source_feature_id = assignment.source_feature_id) OR EXISTS (
               SELECT 1
               FROM rockdev.field_projection_intents AS intent
               JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
               WHERE intent.target_project_id = assignment.project_id
                 AND intent.boulder_id = boulder.id
                 AND intent.source_feature_id = assignment.source_feature_id
                 AND intent.place_aggregate_revision = boulder.aggregate_revision
                 AND intent.place_geometry_revision = boulder.geometry_revision
                 AND work.status IN ('MERGIN_COMMITTED','APPLIED')
             ) AS projection_ok
      FROM rockdev.place_field_assignments_v2 AS assignment
      JOIN rockdev.boulders AS boulder ON boulder.id = assignment.boulder_id
      WHERE assignment.actor_user_id = $1 AND assignment.project_id = $2
        AND assignment.boulder_id = ANY($3::uuid[])
        AND assignment.revoked_at IS NULL
        AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
        AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
    `, [actorUserId, batch.projectId, ids]);
    const factsById = new Map<string, PlaceFacts>();
    for (const row of assigned.rows) {
      if (!row.projection_ok) continue;
      factsById.set(row.place_id, {
        placeId: row.place_id,
        sourceFeatureId: row.source_feature_id,
        kind: row.place_kind,
        parentPlaceId: row.parent_place_id,
        aggregateRevision: this.safeInteger(row.aggregate_revision, "place aggregate revision"),
        geometryRevision: this.safeInteger(row.geometry_revision, "place geometry revision"),
        name: row.name,
      });
    }
    const creationFacts = new Map<string, PlaceFacts>();
    const factsFor = (reference: RockdevOfflinePlaceReferenceV3): PlaceFacts => {
      const facts = reference.referenceKind === "ASSIGNED_PLACE"
        ? factsById.get(reference.placeId)
        : creationFacts.get(reference.creationOperationId);
      if (!facts) {
        throw new RockdevOfflineFieldError(
          "assignment_required",
          "offline v4 reference does not resolve in ordered batch scope",
        );
      }
      if (reference.referenceKind === "ASSIGNED_PLACE" &&
          (facts.sourceFeatureId !== reference.sourceFeatureId ||
            facts.aggregateRevision !== reference.expectedAggregateRevision ||
            facts.geometryRevision !== reference.expectedGeometryRevision)) {
        throw new RockdevOfflineFieldError(
          "assignment_required",
          "offline v4 assigned reference is missing, stale, or differs from its field projection",
        );
      }
      return facts;
    };
    const validParent = (child: PlaceFacts["kind"], parent: PlaceFacts["kind"] | null) =>
      parent === null ? true : ["REGION","SEARCH_AREA"].includes(child) ? parent === null
        : child === "AREA" ? parent === "REGION" || parent === "AREA"
          : child === "SECTOR" ? parent === "AREA" || parent === "SECTOR"
            : parent === "SECTOR";
    const objectById = new Map(batch.objects.map((object) => [object.objectId, object]));
    for (const operation of batch.operations) {
      if (operation.kind === "PLACE_CREATE") {
        if(!["BOULDER","SEARCH_AREA"].includes(operation.placeKind))throw new RockdevOfflineFieldError(
          "batch_not_uploadable","Offline manual group creation is retired");
        if(operation.parent)throw new RockdevOfflineFieldError(
          "batch_not_uploadable","Offline Boulder grouping is automatic; create it at its location");
        const parent = operation.parent ? factsFor(operation.parent) : null;
        if (!validParent(operation.placeKind, parent?.kind ?? null)) {
          throw new RockdevOfflineFieldError(
            "assignment_required",
            "offline v4 place parent kind is invalid",
          );
        }
        creationFacts.set(operation.operationId, {
          placeId: operation.featureId,
          sourceFeatureId: operation.featureId,
          kind: operation.placeKind,
          parentPlaceId: parent?.placeId ?? null,
          aggregateRevision: 1,
          geometryRevision: 1,
          name: operation.name,
        });
        continue;
      }
      if(operation.kind==="PROBLEM_CHARACTERISTICS_PATCH")continue;
      const reference = operation.kind === "BOULDER_PHOTO_SUBMISSION" ? operation.boulder
        : operation.kind === "TOPO_CONTRIBUTION" ? operation.place : operation.target;
      const target = factsFor(reference);
      if (operation.kind === "BOULDER_POSITION" && target.kind !== "BOULDER") {
        throw new RockdevOfflineFieldError("assignment_required", "only a Boulder can be positioned");
      }
      if (operation.kind === "PLACE_TRANSITION" && !["BOULDER","SEARCH_AREA"].includes(target.kind)) {
        throw new RockdevOfflineFieldError(
          "batch_not_uploadable",
          "Group stages are derived from physical descendants",
        );
      }
      if(operation.kind==='PLACE_TRANSITION'&&target.kind==='SEARCH_AREA'&&!['DEVELOPMENT_STARTED','BUSTED'].includes(operation.lifecycle))throw new RockdevOfflineFieldError('batch_not_uploadable','Search areas can only be active or busted');
      if(operation.kind==='PLACE_TRANSITION'&&target.kind==='BOULDER'){
        const count=(await client.query<{count:number}>(
          "SELECT rockdev.active_boulder_photo_count($1) count",[target.placeId])).rows[0]!.count;
        if((count===0&&operation.lifecycle==='DEVELOPMENT_ADVANCED')||
          (count>0&&operation.lifecycle==='BUSTED'))throw new RockdevOfflineFieldError(
            'batch_not_uploadable','Boulder stage must follow its active photos');
      }
      if (operation.kind === "PLACE_RENAME" && target.name !== operation.expectedName) {
        throw new RockdevOfflineFieldError(
          "batch_not_uploadable",
          "offline rename no longer matches the expected place name",
        );
      }
      if (operation.kind === "PLACE_RENAME") {
        target.name = operation.name;
        target.aggregateRevision += 1;
      } else if (operation.kind === "PLACE_TRANSITION") {
        target.aggregateRevision += 1;
      } else if (operation.kind === "BOULDER_POSITION") {
        target.aggregateRevision += 1;
        target.geometryRevision += 1;
      } else if(operation.kind==="PLACE_CHARACTERISTICS_PATCH") {
        if(operation.expectedRevision!==target.aggregateRevision)throw new RockdevOfflineFieldError(
          "batch_not_uploadable","offline place characteristic revision is stale");
        if(!["AREA","SECTOR","BOULDER"].includes(target.kind))throw new RockdevOfflineFieldError(
          "batch_not_uploadable","tide characteristics do not apply to this place kind");
        target.aggregateRevision+=1;
      }
      if (operation.kind === "BOULDER_PHOTO_SUBMISSION") {
        if (target.kind !== "BOULDER" || objectById.get(operation.objectId)?.kind !== "PHOTO") {
          throw new RockdevOfflineFieldError(
            "batch_not_uploadable",
            "offline photo requires a Boulder and one PHOTO object",
          );
        }
      }
      if (operation.kind === "TOPO_CONTRIBUTION") {
        if (reference.referenceKind !== "ASSIGNED_PLACE" || target.kind !== "BOULDER" ||
            objectById.get(operation.recordingObjectId)?.kind !== "DRAWPILE_RECORDING") {
          throw new RockdevOfflineFieldError(
            "batch_not_uploadable",
            "offline topo requires an assigned Boulder and one Drawpile recording",
          );
        }
        const topo = await client.query<{ ok: boolean }>(`
          SELECT true AS ok
          FROM rockdev.topo_lines AS line
          JOIN rockdev.drawing_documents AS document ON document.id = line.drawing_document_id
          JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
          JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
          WHERE line.id = $1 AND document.id = $2 AND submission.boulder_id = $3
            AND line.state = 'ACTIVE' AND document.state = 'ACTIVE'
            AND document.drawpile_session_ulid = $4
            AND document.background_pixel_sha256 = $5
        `, [operation.lineId, operation.drawingDocumentId, target.placeId,
          operation.baseSessionUlid, operation.backgroundPixelSha256]);
        if (!topo.rows[0]) {
          throw new RockdevOfflineFieldError(
            "batch_not_uploadable",
            "offline topo no longer matches its immutable Drawpile base",
          );
        }
      }
    }
    if(batch.schemaVersion!==5)await this.requireCurrentProblemReferences(client,actorUserId,batch);
  }

  private async requireCurrentProblemReferences(client:PoolClient,actorUserId:string,
    batch:RockdevOfflineSyncBatchV6|RockdevOfflineSyncBatchV7Retained):Promise<void> {
    const operations=batch.operations.filter((operation):operation is Extract<RockdevOfflineOperationV6,{kind:"PROBLEM_CHARACTERISTICS_PATCH"}> =>
      operation.kind==="PROBLEM_CHARACTERISTICS_PATCH");
    if(!operations.length)return;
    const ids=[...new Set(operations.map(operation=>operation.problemId))];
    const rows=await client.query<{problem_id:string;metadata_revision:string}>(`
      SELECT line.id problem_id,line.metadata_revision FROM rockdev.topo_lines line
      JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
      JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
      JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id
      LEFT JOIN rockdev.place_field_assignments_v2 assignment ON assignment.boulder_id=boulder.id
        AND assignment.actor_user_id=$1 AND assignment.project_id=$2 AND assignment.revoked_at IS NULL
        AND (assignment.expires_at IS NULL OR assignment.expires_at>clock_timestamp())
      WHERE line.id=ANY($3::uuid[]) AND line.state='ACTIVE' AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
        AND photo.deleted_at IS NULL AND (assignment.id IS NOT NULL OR ($4::boolean AND EXISTS(
          SELECT 1 FROM rockdev.mergin_project_memberships membership
          WHERE membership.project_id=$2 AND membership.user_id=$1 AND membership.active
            AND membership.role IN ('writer','editor'))))
        AND EXISTS(SELECT 1 FROM rockdev.subject_projection_intents_v5 intent
          JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
          WHERE intent.topo_line_id=line.id AND intent.target_project_id=$2
            AND intent.subject_revision=line.metadata_revision AND work.status IN ('MERGIN_COMMITTED','APPLIED'))
      FOR SHARE OF line,boulder`,[actorUserId,batch.projectId,ids,batch.schemaVersion===7]);
    const revisions=new Map(rows.rows.map(row=>[row.problem_id,this.safeInteger(row.metadata_revision,"problem metadata revision")]));
    for(const operation of operations) {
      const revision=revisions.get(operation.problemId);
      if(revision===undefined)throw new RockdevOfflineFieldError("assignment_required","offline problem is not current in this field project");
      if(revision!==operation.expectedRevision)throw new RockdevOfflineFieldError("batch_not_uploadable","offline problem characteristic revision is stale");
      revisions.set(operation.problemId,revision+1);
    }
  }

  private normalizeOperation(operation: RockdevOfflineOperationV5|RockdevOfflineOperationV6): {
    placeKind: string | null;
    sourceFeatureId: string | null;
    targetPlaceId: string | null;
    targetSourceFeatureId: string | null;
    earlierCreationOperationId: string | null;
    parentPlaceId: string | null;
    parentSourceFeatureId: string | null;
    parentCreationOperationId: string | null;
    objectId: string | null;
  } {
    const target = operation.kind === "PROBLEM_CHARACTERISTICS_PATCH" ? null
      : operation.kind === "BOULDER_PHOTO_SUBMISSION" ? operation.boulder
      : operation.kind === "TOPO_CONTRIBUTION" ? operation.place
        : operation.kind === "PLACE_CREATE" ? null : operation.target;
    const parent = operation.kind === "PLACE_CREATE" ? operation.parent : null;
    return {
      placeKind: operation.kind === "PLACE_CREATE" ? operation.placeKind : null,
      sourceFeatureId: operation.kind === "PLACE_CREATE" ? operation.featureId : null,
      targetPlaceId: target?.referenceKind === "ASSIGNED_PLACE" ? target.placeId : null,
      targetSourceFeatureId: target?.referenceKind === "ASSIGNED_PLACE"
        ? target.sourceFeatureId : null,
      earlierCreationOperationId: target?.referenceKind === "EARLIER_IN_BATCH"
        ? target.creationOperationId : null,
      parentPlaceId: parent?.referenceKind === "ASSIGNED_PLACE" ? parent.placeId : null,
      parentSourceFeatureId: parent?.referenceKind === "ASSIGNED_PLACE"
        ? parent.sourceFeatureId : null,
      parentCreationOperationId: parent?.referenceKind === "EARLIER_IN_BATCH"
        ? parent.creationOperationId : null,
      objectId: operation.kind === "BOULDER_PHOTO_SUBMISSION" ? operation.objectId : null,
    };
  }

  private async requireProjectAcceptsNewWork(
    client: PoolClient,
    projectId: string,
    expectedFieldSchemaVersion: "rockdev-field-v4"|"rockdev-field-v5",
  ): Promise<void> {
    const result = await client.query<{ accepted: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM rockdev.mergin_projects AS project
        JOIN rockdev.current_field_project_route AS route ON route.project_id = project.id
        WHERE project.id = $1 AND project.enabled AND project.field_schema_version = $2
          AND route.field_schema_version = $2 AND route.accepts_new_work
      ) AS accepted
    `, [projectId, expectedFieldSchemaVersion]);
    if (result.rows[0]?.accepted !== true) {
      throw new RockdevOfflineFieldError(
        "project_unavailable",
        "this immutable field-schema project no longer accepts new offline work",
      );
    }
  }

  private async requirePermission(actorUserId: string, permission: OfflinePermission): Promise<void> {
    const result = await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: permission,
    });
    if (!result.allowed) {
      throw new RockdevOfflineFieldError(
        "permission_denied",
        `RockDev permission ${permission} is required`,
      );
    }
  }

  private async insertObjectManifest(
    client: PoolClient,
    batchId: string,
    input: RockdevOfflineObjectManifestV1,
  ): Promise<void> {
    const object = RockdevOfflineObjectManifestV1Schema.parse(input);
    await client.query(
      `
        INSERT INTO rockdev.offline_sync_objects (
          batch_id, object_id, kind, relative_path, sha256, byte_size, mime_type
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `,
      [batchId, object.objectId, object.kind, object.relativePath,
        object.sha256, object.byteSize, object.mimeType],
    );
  }

  private async activePlaceAssignments(
    actorUserId: string,
    projectId: string,
  ): Promise<RockdevPlaceFieldAssignmentV2[]> {
    const currentProjectionFilter = `
        AND (
          (assignment.container_place_id IS NOT NULL AND (
            (container.source_kind = 'MERGIN'
              AND container.source_project_id = assignment.project_id
              AND container.source_feature_id = assignment.source_feature_id)
            OR EXISTS (
              SELECT 1
              FROM rockdev.field_projection_intents AS current_intent
              JOIN rockdev.field_projection_work AS current_work
                ON current_work.intent_id = current_intent.id
              WHERE current_intent.container_place_id = container.id
                AND current_intent.target_project_id = assignment.project_id
                AND current_intent.source_feature_id = assignment.source_feature_id
                AND current_intent.place_aggregate_revision = container.aggregate_revision
                AND current_intent.place_geometry_revision = container.geometry_revision
                AND current_work.status IN ('MERGIN_COMMITTED','APPLIED')
            )
          ))
          OR (assignment.boulder_id IS NOT NULL AND (
            (boulder.source_kind = 'MERGIN'
              AND boulder.source_project_id = assignment.project_id
              AND boulder.source_feature_id = assignment.source_feature_id)
            OR EXISTS (
              SELECT 1
              FROM rockdev.field_projection_intents AS current_intent
              JOIN rockdev.field_projection_work AS current_work
                ON current_work.intent_id = current_intent.id
              WHERE current_intent.boulder_id = boulder.id
                AND current_intent.target_project_id = assignment.project_id
                AND current_intent.source_feature_id = assignment.source_feature_id
                AND current_intent.place_aggregate_revision = boulder.aggregate_revision
                AND current_intent.place_geometry_revision = boulder.geometry_revision
                AND current_work.status IN ('MERGIN_COMMITTED','APPLIED')
            )
          ))
        )`;
    const result = await this.pool.query<PlaceAssignmentRow>(`
      SELECT ${this.placeAssignmentSelectColumns()}
      FROM rockdev.place_field_assignments_v2 assignment
      LEFT JOIN rockdev.development_place_containers container
        ON container.id = assignment.container_place_id
      LEFT JOIN rockdev.boulders boulder ON boulder.id = assignment.boulder_id
      WHERE assignment.actor_user_id = $1
        AND assignment.project_id = $2
        AND assignment.revoked_at IS NULL
        AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
        ${currentProjectionFilter}
      ORDER BY assignment.assigned_at, assignment.id
      LIMIT 10001
    `, [actorUserId, projectId]);
    if (result.rows.length > 10_000) {
      throw new RockdevOfflineFieldError(
        "project_unavailable",
        "active place assignments exceed the bounded offline workspace export",
      );
    }
    return result.rows.map((row) => this.placeAssignmentRecord(row));
  }

  private async activePlaceAssignmentsV5(actorUserId:string,projectId:string):Promise<RockdevPlaceFieldAssignmentV2[]> {
    const result=await this.pool.query<PlaceAssignmentRow>(`
      SELECT assignment.id,assignment.container_place_id,assignment.boulder_id,
        coalesce(assignment.container_place_id,assignment.boulder_id) place_id,
        CASE WHEN assignment.boulder_id IS NOT NULL THEN 'BOULDER'::text ELSE container.kind::text END place_kind,
        assignment.project_id,assignment.source_feature_id,assignment.actor_user_id,assignment.assigned_by,
        assignment.revoked_by,assignment.revocation_reason,assignment.assigned_at,assignment.expires_at,assignment.revoked_at,
        coalesce(assignment.subject_projection_intent_id_v5,projection.id) projection_intent_id,
        assignment.subject_projection_intent_id_v5
      FROM rockdev.place_field_assignments_v2 assignment
      LEFT JOIN rockdev.development_place_containers container ON container.id=assignment.container_place_id
      LEFT JOIN rockdev.boulders boulder ON boulder.id=assignment.boulder_id
      JOIN LATERAL(SELECT intent.id FROM rockdev.subject_projection_intents_v5 intent
        JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
        WHERE intent.target_project_id=assignment.project_id AND intent.source_feature_id=assignment.source_feature_id
          AND intent.subject_revision=coalesce(container.aggregate_revision,boulder.aggregate_revision)
          AND intent.geometry_revision=coalesce(container.geometry_revision,boulder.geometry_revision)
          AND work.status IN ('MERGIN_COMMITTED','APPLIED') ORDER BY intent.enqueue_order DESC LIMIT 1) projection ON true
      WHERE assignment.actor_user_id=$1 AND assignment.project_id=$2 AND assignment.revoked_at IS NULL
        AND (assignment.expires_at IS NULL OR assignment.expires_at>clock_timestamp())
        AND NOT rockdev.product_place_is_quarantined(container.id,boulder.id)
      ORDER BY assignment.assigned_at,assignment.id LIMIT 10001`,[actorUserId,projectId]);
    if(result.rows.length>10_000)throw new RockdevOfflineFieldError("project_unavailable","active place assignments exceed the bounded offline workspace export");
    return result.rows.map(row=>this.placeAssignmentRecord(row));
  }

  private async currentProjectedPlaces(projectId:string,db:Pick<DatabasePool,"query">=this.pool):Promise<RockdevProjectedPlaceV1[]> {
    const result=await db.query<{
      projection_id:string;place_id:string;place_kind:RockdevProjectedPlaceV1["placeKind"];
      source_feature_id:string;aggregate_revision:string;geometry_revision:string;
    }>(`
      SELECT DISTINCT ON (ledger.record_id) ledger.mutation_id projection_id,ledger.record_id place_id,
        CASE WHEN boulder.id IS NOT NULL THEN 'BOULDER'::text ELSE container.kind::text END place_kind,
        coalesce(container.source_feature_id,boulder.source_feature_id,ledger.record_id) source_feature_id,
        coalesce(container.aggregate_revision,boulder.aggregate_revision) aggregate_revision,
        coalesce(container.geometry_revision,boulder.geometry_revision) geometry_revision
      FROM rockdev.service_projection_ledger_v6 ledger
      LEFT JOIN rockdev.development_place_containers container ON container.id=ledger.record_id
      LEFT JOIN rockdev.boulders boulder ON boulder.id=ledger.record_id AND boulder.place_epoch=2
      WHERE ledger.target_project_id=$1 AND ledger.record_kind='PLACE' AND ledger.state='VERIFIED'
        AND coalesce((ledger.snapshot->'record'->>'deleted')::boolean,false)=false
        AND (container.id IS NOT NULL OR boulder.id IS NOT NULL)
        AND NOT rockdev.product_place_is_quarantined(container.id,boulder.id)
        AND (container.id IS NULL OR (container.tombstoned_at IS NULL AND container.lifecycle<>'ARCHIVED'))
        AND (boulder.id IS NULL OR (boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL))
        AND ledger.aggregate_revision<=coalesce(container.aggregate_revision,boulder.aggregate_revision)
      ORDER BY ledger.record_id,ledger.enqueue_order DESC
      LIMIT 50001`,[projectId]);
    if(result.rows.length>50_000)throw new RockdevOfflineFieldError("project_unavailable","projected places exceed the bounded offline workspace export");
    return result.rows.map(row=>({referenceKind:"PROJECTED_PLACE",placeId:row.place_id,placeKind:row.place_kind,
      projectId,sourceFeatureId:row.source_feature_id,projectionId:row.projection_id,
      expectedAggregateRevision:this.safeInteger(row.aggregate_revision,"place aggregate revision"),
      expectedGeometryRevision:this.safeInteger(row.geometry_revision,"place geometry revision")}));
  }

  private async currentProjectedProblems(projectId:string,places:RockdevProjectedPlaceV1[],db:Pick<DatabasePool,"query">=this.pool) {
    const boulders=places.filter(place=>place.placeKind==="BOULDER");
    if(!boulders.length)return [];
    const sourceById=new Map(boulders.map(place=>[place.placeId,place.sourceFeatureId]));
    const result=await db.query<{problem_id:string;boulder_id:string;stable_code:string;problem_name:string|null;
      description:string;metadata_revision:string;projection_id:string;characteristics:unknown}>(`
      SELECT line.id problem_id,submission.boulder_id,line.stable_code,line.problem_name,line.description,line.metadata_revision,
        projection.id projection_id,coalesce((SELECT jsonb_agg(jsonb_build_object(
          'key',characteristic.key,'valueSchemaVersion',characteristic.value_schema_version,'resolution','DIRECT',
          'sourceSubject',jsonb_build_object('kind','PROBLEM','subjectId',line.id),'observedAt',characteristic.observed_at,
          'value',characteristic.payload) ORDER BY characteristic.key) FROM rockdev.subject_characteristics characteristic
          WHERE characteristic.topo_line_id=line.id AND characteristic.status='ACTIVE'),'[]'::jsonb) characteristics
      FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
      JOIN rockdev.protected_photos photo ON photo.id=document.photo_id JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      JOIN LATERAL(SELECT ledger.mutation_id id FROM rockdev.service_projection_ledger_v6 ledger
        WHERE ledger.record_kind='PROBLEM' AND ledger.record_id=line.id
          AND ledger.target_project_id=$2 AND ledger.aggregate_revision<=line.metadata_revision
          AND ledger.state='VERIFIED'
          AND coalesce((ledger.snapshot->'record'->>'deleted')::boolean,false)=false
        ORDER BY ledger.enqueue_order DESC LIMIT 1) projection ON true
      WHERE submission.boulder_id=ANY($1::uuid[]) AND line.state='ACTIVE' AND line.archived_at IS NULL AND photo.deleted_at IS NULL
      ORDER BY submission.boulder_id,line.stable_code,line.id LIMIT 50001`,[[...sourceById.keys()],projectId]);
    if(result.rows.length>50_000)throw new RockdevOfflineFieldError("project_unavailable","projected problems exceed the bounded offline workspace export");
    return result.rows.map(row=>({problemId:row.problem_id,sourceFeatureId:row.problem_id,boulderId:row.boulder_id,
      sourceBoulderFeatureId:sourceById.get(row.boulder_id)!,projectId,projectionId:row.projection_id,stableCode:row.stable_code,
      name:row.problem_name?.trim()?row.problem_name:null,description:row.description??'',metadataRevision:this.safeInteger(row.metadata_revision,"problem metadata revision"),
      characteristics:CharacteristicReadValueSchema.array().max(32).parse(row.characteristics)}));
  }

  private async activeProblemsV5(actorUserId:string,projectId:string,assignments:RockdevPlaceFieldAssignmentV2[]):Promise<RockdevOfflineProblemV1[]> {
    const boulders=assignments.filter(assignment=>assignment.placeKind==="BOULDER");
    if(!boulders.length)return [];
    const sourceById=new Map(boulders.map(assignment=>[assignment.placeId,assignment.sourceFeatureId]));
    const result=await this.pool.query<{problem_id:string;boulder_id:string;stable_code:string;problem_name:string;
      metadata_revision:string;projection_id:string;characteristics:unknown}>(`
      SELECT line.id problem_id,submission.boulder_id,line.stable_code,line.problem_name,line.metadata_revision,
        projection.id projection_id,coalesce((SELECT jsonb_agg(jsonb_build_object(
          'key',characteristic.key,'valueSchemaVersion',characteristic.value_schema_version,'resolution','DIRECT',
          'sourceSubject',jsonb_build_object('kind','PROBLEM','subjectId',line.id),'observedAt',characteristic.observed_at,
          'value',characteristic.payload) ORDER BY characteristic.key) FROM rockdev.subject_characteristics characteristic
          WHERE characteristic.topo_line_id=line.id AND characteristic.status='ACTIVE'),'[]'::jsonb) characteristics
      FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
      JOIN rockdev.protected_photos photo ON photo.id=document.photo_id JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      JOIN LATERAL(SELECT intent.id FROM rockdev.subject_projection_intents_v5 intent
        JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id WHERE intent.topo_line_id=line.id
          AND intent.target_project_id=$2 AND intent.subject_revision=line.metadata_revision AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY intent.enqueue_order DESC LIMIT 1) projection ON true
      WHERE submission.boulder_id=ANY($1::uuid[]) AND line.state='ACTIVE' AND photo.deleted_at IS NULL
      ORDER BY submission.boulder_id,line.stable_code,line.id LIMIT 50001`,[[...sourceById.keys()],projectId]);
    if(result.rows.length>50_000)throw new RockdevOfflineFieldError("project_unavailable","assigned problem projection exceeds the bounded offline workspace export");
    return result.rows.map(row=>({problemId:row.problem_id,sourceFeatureId:row.problem_id,boulderId:row.boulder_id,
      sourceBoulderFeatureId:sourceById.get(row.boulder_id)!,projectId,projectionId:row.projection_id,stableCode:row.stable_code,
      name:row.problem_name,metadataRevision:this.safeInteger(row.metadata_revision,"problem metadata revision"),
      characteristics:CharacteristicReadValueSchema.array().max(32).parse(row.characteristics)}));
  }

  private async resolveAssignablePlace(
    client: PoolClient,
    placeId: string,
  ): Promise<AssignablePlace> {
    const route = await client.query<{
      project_id: string;
      field_schema_version: "rockdev-field-v4" | "rockdev-field-v5";
    }>(`
      SELECT route.project_id, route.field_schema_version
      FROM rockdev.current_field_project_route route
      JOIN rockdev.mergin_projects project ON project.id=route.project_id
        AND project.field_schema_version=route.field_schema_version
      WHERE route.accepts_new_work AND project.enabled
        AND route.field_schema_version IN ('rockdev-field-v4','rockdev-field-v5')
      ORDER BY CASE route.field_schema_version WHEN 'rockdev-field-v5' THEN 0 ELSE 1 END,
        route.occurred_at DESC, route.id DESC
      LIMIT 1
      FOR SHARE OF project
    `);
    const current=route.rows[0];
    if(!current)throw new RockdevOfflineFieldError("project_unavailable","No field project currently accepts new assignments");
    if(current.field_schema_version==="rockdev-field-v5") {
      return this.resolveAssignablePlaceV5(client,placeId,current.project_id);
    }
    const legacy=await this.resolveAssignablePlaceV4(client,placeId);
    if(legacy.projectId!==current.project_id)throw new RockdevOfflineFieldError(
      "assignment_required","the place is not current in the field-v4 project accepting new assignments");
    return legacy;
  }

  private async resolveAssignablePlaceV5(
    client:PoolClient,
    placeId:string,
    projectId:string,
  ):Promise<AssignablePlace> {
    type Row={place_id:string;place_kind:AssignablePlace["placeKind"];source_feature_id:string;projection_id:string};
    const containers=await client.query<Row>(`
      SELECT place.id place_id,place.kind::text place_kind,intent.source_feature_id,intent.id projection_id
      FROM rockdev.development_place_containers place
      JOIN LATERAL(
        SELECT projection.id,projection.source_feature_id
        FROM rockdev.subject_projection_intents_v5 projection
        JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=projection.id
        WHERE projection.target_project_id=$2 AND projection.container_place_id=place.id
          AND projection.subject_revision=place.aggregate_revision
          AND projection.geometry_revision=place.geometry_revision
          AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY projection.enqueue_order DESC LIMIT 1
      ) intent ON true
      WHERE place.id=$1 AND place.tombstoned_at IS NULL AND place.lifecycle<>'ARCHIVED'
      FOR SHARE OF place
    `,[placeId,projectId]);
    const boulders=await client.query<Row>(`
      SELECT boulder.id place_id,'BOULDER'::text place_kind,intent.source_feature_id,intent.id projection_id
      FROM rockdev.boulders boulder
      JOIN LATERAL(
        SELECT projection.id,projection.source_feature_id
        FROM rockdev.subject_projection_intents_v5 projection
        JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=projection.id
        WHERE projection.target_project_id=$2 AND projection.boulder_id=boulder.id
          AND projection.subject_revision=boulder.aggregate_revision
          AND projection.geometry_revision=boulder.geometry_revision
          AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY projection.enqueue_order DESC LIMIT 1
      ) intent ON true
      WHERE boulder.id=$1 AND boulder.place_epoch=2 AND boulder.archived_at IS NULL
        AND boulder.tombstoned_at IS NULL
      FOR SHARE OF boulder
    `,[placeId,projectId]);
    const matches=[...containers.rows,...boulders.rows];
    if(matches.length!==1)throw new RockdevOfflineFieldError("assignment_required",
      "field-v5 assignments require exactly one active place with a current subject projection");
    const match=matches[0]!;
    return {placeId:match.place_id,placeKind:match.place_kind,projectId,
      fieldSchemaVersion:"rockdev-field-v5",sourceFeatureId:match.source_feature_id,projectionId:match.projection_id};
  }

  private async resolveAssignablePlaceV4(
    client: PoolClient,
    placeId: string,
  ): Promise<AssignablePlace> {
    const containers = await client.query<{
      place_id: string;
      place_kind: "REGION" | "AREA" | "SECTOR";
      project_id: string;
      source_feature_id: string;
      projection_id: string | null;
    }>(`
      SELECT place.id AS place_id, place.kind::text AS place_kind,
             COALESCE(place.source_project_id, intent.target_project_id) AS project_id,
             COALESCE(place.source_feature_id, intent.source_feature_id) AS source_feature_id,
             intent.projection_id
      FROM rockdev.development_place_containers AS place
      LEFT JOIN LATERAL (
        SELECT projection.id AS projection_id, projection.target_project_id,
               projection.source_feature_id
        FROM rockdev.field_projection_intents AS projection
        JOIN rockdev.field_projection_work AS work ON work.intent_id = projection.id
        WHERE projection.container_place_id = place.id
          AND projection.place_aggregate_revision = place.aggregate_revision
          AND projection.place_geometry_revision = place.geometry_revision
          AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY projection.place_aggregate_revision DESC, projection.enqueue_order DESC
        LIMIT 1
      ) AS intent ON true
      WHERE place.id = $1
        AND (place.source_kind = 'MERGIN' OR intent.target_project_id IS NOT NULL)
        AND COALESCE(place.source_project_id, intent.target_project_id) IS NOT NULL
        AND COALESCE(place.source_feature_id, intent.source_feature_id) IS NOT NULL
        AND place.tombstoned_at IS NULL
      FOR SHARE OF place
    `, [placeId]);
    const boulders = await client.query<{
      place_id: string;
      place_kind: "BOULDER";
      project_id: string;
      source_feature_id: string;
      projection_id: string | null;
    }>(`
      SELECT boulder.id AS place_id, 'BOULDER'::text AS place_kind,
             COALESCE(boulder.source_project_id, intent.target_project_id) AS project_id,
             COALESCE(boulder.source_feature_id, intent.source_feature_id) AS source_feature_id,
             intent.projection_id
      FROM rockdev.boulders AS boulder
      LEFT JOIN LATERAL (
        SELECT projection.id AS projection_id, projection.target_project_id,
               projection.source_feature_id
        FROM rockdev.field_projection_intents AS projection
        JOIN rockdev.field_projection_work AS work ON work.intent_id = projection.id
        WHERE projection.boulder_id = boulder.id
          AND projection.place_aggregate_revision = boulder.aggregate_revision
          AND projection.place_geometry_revision = boulder.geometry_revision
          AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY projection.place_aggregate_revision DESC, projection.enqueue_order DESC
        LIMIT 1
      ) AS intent ON true
      WHERE boulder.id = $1 AND boulder.place_epoch = 2
        AND (boulder.creation_origin = 'MERGIN' OR intent.target_project_id IS NOT NULL)
        AND COALESCE(boulder.source_project_id, intent.target_project_id) IS NOT NULL
        AND COALESCE(boulder.source_feature_id, intent.source_feature_id) IS NOT NULL
        AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
      FOR SHARE OF boulder
    `, [placeId]);
    const matches = [...containers.rows, ...boulders.rows];
    if (matches.length !== 1) {
      throw new RockdevOfflineFieldError(
        "assignment_required",
        "v2 offline assignments require exactly one active place projected through Mergin",
      );
    }
    const match = matches[0]!;
    return {
      placeId: match.place_id,
      placeKind: match.place_kind,
      projectId: match.project_id,
      fieldSchemaVersion: "rockdev-field-v4",
      sourceFeatureId: match.source_feature_id,
      projectionId: match.projection_id ?? null,
    };
  }

  private async readPlaceAssignment(
    executor: DatabasePool | PoolClient,
    assignmentId: string,
  ): Promise<PlaceAssignmentRow | undefined> {
    const result = await executor.query<PlaceAssignmentRow>(`
      SELECT ${this.placeAssignmentSelectColumns()}
      FROM rockdev.place_field_assignments_v2 assignment
      LEFT JOIN rockdev.development_place_containers container
        ON container.id = assignment.container_place_id
      LEFT JOIN rockdev.boulders boulder ON boulder.id = assignment.boulder_id
      WHERE assignment.id = $1
    `, [assignmentId]);
    return result.rows[0];
  }

  private placeAssignmentSelectColumns(): string {
    return `assignment.id, assignment.container_place_id, assignment.boulder_id,
      COALESCE(assignment.container_place_id, assignment.boulder_id) AS place_id,
      CASE WHEN assignment.boulder_id IS NOT NULL THEN 'BOULDER'::text
        ELSE container.kind::text END AS place_kind,
      assignment.project_id, assignment.source_feature_id, assignment.actor_user_id,
      assignment.assigned_by, assignment.revoked_by, assignment.revocation_reason,
      assignment.assigned_at, assignment.expires_at, assignment.revoked_at,
      COALESCE(assignment.subject_projection_intent_id_v5, assignment.projection_intent_id, (
        SELECT intent.id
        FROM rockdev.subject_projection_intents_v5 AS intent
        JOIN rockdev.subject_projection_work_v5 AS work ON work.intent_id=intent.id
        WHERE intent.target_project_id=assignment.project_id
          AND intent.source_feature_id=assignment.source_feature_id
          AND intent.subject_revision=COALESCE(container.aggregate_revision,boulder.aggregate_revision)
          AND intent.geometry_revision=COALESCE(container.geometry_revision,boulder.geometry_revision)
          AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY intent.enqueue_order DESC LIMIT 1
      ), (
        SELECT intent.id
        FROM rockdev.field_projection_intents AS intent
        JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
        WHERE intent.target_project_id = assignment.project_id
          AND intent.source_feature_id = assignment.source_feature_id
          AND intent.assigned_actor_user_id = assignment.actor_user_id
          AND intent.place_aggregate_revision = COALESCE(
            container.aggregate_revision, boulder.aggregate_revision
          )
          AND intent.place_geometry_revision = COALESCE(
            container.geometry_revision, boulder.geometry_revision
          )
          AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY intent.place_aggregate_revision DESC, intent.enqueue_order DESC
        LIMIT 1
      )) AS projection_intent_id,
      assignment.subject_projection_intent_id_v5`;
  }

  private async fieldProjectionLedgerAvailable(
    executor: DatabasePool | PoolClient,
    subjectV5=false,
  ): Promise<boolean> {
    const capability = await executor.query<{ available: boolean }>(`
      SELECT to_regprocedure('rockdev.lock_place_command_source(text,uuid,bigint)') IS NOT NULL
        AND CASE WHEN $1::boolean THEN to_regclass('rockdev.subject_projection_intents_v5') IS NOT NULL
          AND to_regclass('rockdev.subject_projection_work_v5') IS NOT NULL
          ELSE to_regclass('rockdev.field_projection_intents') IS NOT NULL
            AND to_regclass('rockdev.field_projection_work') IS NOT NULL END
        AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_attribute
          WHERE attrelid = to_regclass('rockdev.place_field_assignments_v2')
            AND attname = CASE WHEN $1::boolean THEN 'subject_projection_intent_id_v5'
              ELSE 'projection_intent_id' END AND NOT attisdropped
        ) AS available
    `,[subjectV5]);
    return capability.rows[0]?.available === true;
  }

  private placeAssignmentRecord(row: PlaceAssignmentRow): RockdevPlaceFieldAssignmentV2 {
    return {
      assignmentId: row.id,
      placeId: row.place_id,
      placeKind: row.place_kind,
      projectId: row.project_id,
      sourceFeatureId: row.source_feature_id,
      ...(row.projection_intent_id ? { projectionId: row.projection_intent_id } : {}),
      assignedAt: row.assigned_at.toISOString(),
      ...(row.expires_at ? { expiresAt: row.expires_at.toISOString() } : {}),
    };
  }

  private placeAssignmentResponse(
    row: PlaceAssignmentRow,
    replayed: boolean,
  ): RockdevPlaceFieldAssignmentMutationResponse {
    return RockdevPlaceFieldAssignmentMutationResponseSchema.parse({
      assignment: {
        ...this.placeAssignmentRecord(row),
        actorUserId: row.actor_user_id,
        ...(row.revoked_at ? { revokedAt: row.revoked_at.toISOString() } : {}),
      },
      replayed,
    });
  }

  private toReceipt(row: BatchRow, replayed: boolean): RockdevOfflineSyncReceiptV1 {
    return RockdevOfflineSyncReceiptV1Schema.parse({
      batchId: row.id,
      stage: row.stage,
      replayed,
      acceptedAt: row.accepted_at.toISOString(),
      ...(row.mergin_project_version === null ? {} : {
        merginProjectVersion: this.safeInteger(
          row.mergin_project_version,
          "offline Mergin project version",
        ),
      }),
      ...(row.failure_code ? { failureCode: row.failure_code } : {}),
    });
  }

  private safeInteger(value: string, label: string): number {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(`${label} exceeds the supported integer range`);
    }
    return parsed;
  }

  private requiredBatch(row: BatchRow | undefined): BatchRow {
    if (!row) throw new Error("offline batch insert returned no row");
    return row;
  }

  private requiredPlaceAssignment(
    row: PlaceAssignmentRow | undefined,
  ): PlaceAssignmentRow {
    if (!row) throw new Error("v2 place assignment insert returned no row");
    return row;
  }
}
