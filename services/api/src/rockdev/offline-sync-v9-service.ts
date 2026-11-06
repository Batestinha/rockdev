import {createHash} from "node:crypto";
import {ZodError} from "zod";
import {canonicalJson,ROCKDEV_OFFLINE_SYNC_V9_CONTRACT,
  RockdevBoulderCreateV3RequestSchema,RockdevPlaceV5Schema,
  RockdevBoulderPositionRequestSchema,RockdevPlaceTransitionV2RequestSchema,
  RockdevArchiveRequestSchema,RockdevArchiveResponseSchema,
  RockdevOfflineOperationReceiptV9Schema,RockdevOfflineSyncBatchV9Schema,
  RockdevOfflineSyncReceiptV9Schema,type RockdevOfflineOperationV9,
  type RockdevOfflineOperationReceiptV9,type RockdevOfflineSyncBatchV9,
  type RockdevOfflineSyncReceiptV9} from "@topomare/rockdev-contracts";
import type {DatabasePool} from "../database.js";
import type {PoolClient} from "pg";
import type {AccessService} from "../access-service.js";
import {CollaborationError,CollaborationService} from "./collaboration-service.js";
import {RockdevPlaceError,RockdevPlaceService} from "./place-service.js";
import {RockdevTopoWorkflowService} from "./topo-workflow-service.js";
import {RockdevPhotoPolicyError} from "./photo-service.js";
import {RockdevOfflinePhotoSyncV9} from "./offline-photo-sync-v9.js";
import {RockdevOfflineMarkupSyncV9} from "./offline-markup-sync-v9.js";
import {RockdevOfflineReplacementSyncV9} from "./offline-replacement-sync-v9.js";
import type {RockdbRequestCredential} from "./catalog-proposal-boundary.js";
import {RockdevMediaGatewayError} from "./media-gateway.js";
import {ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import type {ClimbingPlaces} from './climbing-places.js';

export class RockdevOfflineSyncV9Error extends Error{
  constructor(readonly code:"idempotency_conflict"|"batch_not_found",message:string){super(message);}
}

type BatchRow={actor_user_id:string;request_sha256:string;accepted_at:Date};
type ReceiptRow={receipt:unknown};

/** A batch identity is registered once; each domain mutation and receipt can be retried by that identity. */
export class RockdevOfflineSyncV9Service{
  // One operation holds a receipt lock while the owning domain service uses a
  // second connection. Keep spare pool slots for those writes and other reads.
  private active=0;
  private readonly waiting:Array<()=>void>=[];
  constructor(private readonly pool:DatabasePool,private readonly access:AccessService,
    private readonly places:RockdevPlaceService,private readonly collaboration:CollaborationService,
    private readonly topos?:RockdevTopoWorkflowService,private readonly photoSync?:RockdevOfflinePhotoSyncV9,
    private readonly markupSync?:RockdevOfflineMarkupSyncV9,private readonly replacementSync?:RockdevOfflineReplacementSyncV9,
    private readonly owner?:Pick<ClimbingPlaces,'create'|'position'|'stage'|'detail'>){}

  private async operationSlot():Promise<()=>void>{
    if(this.active<2)this.active++;
    else await new Promise<void>(resolve=>this.waiting.push(resolve));
    let released=false;
    return ()=>{if(released)return;released=true;
      const next=this.waiting.shift();if(next)next();else this.active--;};
  }

  async submit(actorUserId:string,raw:unknown,credential?:RockdbRequestCredential):Promise<RockdevOfflineSyncReceiptV9>{
    const batch=RockdevOfflineSyncBatchV9Schema.parse(raw);
    const digest=createHash("sha256").update(canonicalJson(batch)).digest("hex");
    const registration=await this.register(actorUserId,batch,digest);
    const committed=await this.committed(actorUserId,batch.batchId);
    if(committed)return {...committed,replayed:true};
    const results:RockdevOfflineOperationReceiptV9[]=[];
    for(const [ordinal,operation] of batch.operations.entries()){
      const dependencies=(operation.dependsOn??[]).map(id=>results.find(result=>result.operationId===id)!);
      const blocked=dependencies.some(result=>result.status==="DEFERRED")?"DEFERRED":
        dependencies.some(result=>result.status!=="APPLIED")?"REJECTED":undefined;
      results.push(await this.process(actorUserId,batch.batchId,ordinal,operation,blocked,credential));
    }
    const stage=results.some(result=>result.status==="DEFERRED")?"RETRY_PENDING":
      results.every(result=>result.status==="APPLIED")?"COMMITTED":"NEEDS_REVIEW";
    const receipt=RockdevOfflineSyncReceiptV9Schema.parse({schemaVersion:9,
      contract:ROCKDEV_OFFLINE_SYNC_V9_CONTRACT,batchId:batch.batchId,stage,
      replayed:registration.existed,acceptedAt:registration.acceptedAt,results});
    if(stage==="RETRY_PENDING")return receipt;
    return this.commit(actorUserId,receipt);
  }

  async status(actorUserId:string,batchId:string):Promise<RockdevOfflineSyncReceiptV9|undefined>{
    const committed=await this.committed(actorUserId,batchId);
    if(committed)return committed;
    const row=(await this.pool.query<{actor_user_id:string;payload:unknown;accepted_at:Date}>(`
      SELECT actor_user_id,payload,accepted_at FROM rockdev.offline_sync_batches_v9 WHERE batch_id=$1 AND schema_version=9`,[batchId])).rows[0];
    if(!row||row.actor_user_id!==actorUserId)return undefined;
    const batch=RockdevOfflineSyncBatchV9Schema.parse(row.payload);
    const retained=(await this.pool.query<ReceiptRow>(`
      SELECT receipt FROM rockdev.offline_sync_operation_receipts_v9 WHERE batch_id=$1 ORDER BY ordinal`,[batchId])).rows
      .map(result=>RockdevOfflineOperationReceiptV9Schema.parse(result.receipt));
    const results=batch.operations.map(operation=>retained.find(result=>result.operationId===operation.operationId)??{
      operationId:operation.operationId,status:"DEFERRED" as const,reason:"awaiting_retry"});
    return RockdevOfflineSyncReceiptV9Schema.parse({schemaVersion:9,contract:ROCKDEV_OFFLINE_SYNC_V9_CONTRACT,
      batchId,stage:"RETRY_PENDING",replayed:true,acceptedAt:new Date(row.accepted_at).toISOString(),results});
  }

  private async register(actorUserId:string,batch:RockdevOfflineSyncBatchV9,digest:string):Promise<{acceptedAt:string;existed:boolean}>{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const inserted=await client.query<{accepted_at:Date}>(`
        INSERT INTO rockdev.offline_sync_batches_v9
          (batch_id,actor_user_id,device_id,request_sha256,payload,created_at)
        VALUES($1,$2,$3,$4,$5::jsonb,$6::timestamptz)
        ON CONFLICT (batch_id) DO NOTHING RETURNING accepted_at`,
      [batch.batchId,actorUserId,batch.deviceId,digest,JSON.stringify(batch),batch.createdAt]);
      const row=(await client.query<BatchRow>(`
        SELECT actor_user_id,request_sha256,accepted_at FROM rockdev.offline_sync_batches_v9
        WHERE batch_id=$1`,[batch.batchId])).rows[0];
      if(!row||row.actor_user_id!==actorUserId||row.request_sha256!==digest)
        throw new RockdevOfflineSyncV9Error("idempotency_conflict","Batch ID was already used for different work");
      for(const operation of batch.operations){
        await client.query(`INSERT INTO rockdev.offline_sync_operation_identities_v9(actor_user_id,operation_id,batch_id,request)
          VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(actor_user_id,operation_id) DO NOTHING`,
        [actorUserId,operation.operationId,batch.batchId,canonicalJson(operation)]);
        const identity=(await client.query<{batch_id:string;request:unknown}>(`
          SELECT batch_id,request FROM rockdev.offline_sync_operation_identities_v9 WHERE actor_user_id=$1 AND operation_id=$2`,
        [actorUserId,operation.operationId])).rows[0];
        if(!identity||identity.batch_id!==batch.batchId||canonicalJson(identity.request)!==canonicalJson(operation))
          throw new RockdevOfflineSyncV9Error("idempotency_conflict","Operation ID already belongs to another original journal request");
      }
      await client.query("COMMIT");
      return {acceptedAt:new Date(row.accepted_at).toISOString(),existed:inserted.rowCount===0};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private async committed(actorUserId:string,batchId:string):Promise<RockdevOfflineSyncReceiptV9|undefined>{
    const row=(await this.pool.query<{actor_user_id:string;receipt:unknown}>(`
      SELECT batch.actor_user_id,commit.receipt FROM rockdev.offline_sync_commits_v9 commit
      JOIN rockdev.offline_sync_batches_v9 batch ON batch.batch_id=commit.batch_id
      WHERE commit.batch_id=$1 AND batch.schema_version=9`,[batchId])).rows[0];
    if(!row)return undefined;
    if(row.actor_user_id!==actorUserId)return undefined;
    return RockdevOfflineSyncReceiptV9Schema.parse(row.receipt);
  }

  private async process(actorUserId:string,batchId:string,ordinal:number,
    operation:RockdevOfflineOperationV9,blocked?:"DEFERRED"|"REJECTED",credential?:RockdbRequestCredential):Promise<RockdevOfflineOperationReceiptV9>{
    const releaseSlot=await this.operationSlot();
    let client:PoolClient;
    try{client=await this.pool.connect();}
    catch(error){releaseSlot();throw error;}
    try{
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`rockdev:offline-v9:${actorUserId}:${operation.operationId}`]);
      const prior=(await client.query<ReceiptRow>(`
        SELECT receipt FROM rockdev.offline_sync_operation_receipts_v9
        WHERE batch_id=$1 AND operation_id=$2`,[batchId,operation.operationId])).rows[0];
      if(prior){await client.query("COMMIT");return RockdevOfflineOperationReceiptV9Schema.parse(prior.receipt);}
      const receipt=blocked?{operationId:operation.operationId,status:blocked,
        reason:blocked==="DEFERRED"?"dependency_pending":"dependency_failed"}:
        await this.recoverApplied(client,actorUserId,operation)??await this.apply(actorUserId,operation,client,batchId,credential);
      // A held field lease is temporary. Keep the original operation identity
      // and retry it after the lease expires instead of finalizing its receipt.
      if(receipt.status!=="DEFERRED")await client.query(`
        INSERT INTO rockdev.offline_sync_operation_receipts_v9
          (batch_id,operation_id,ordinal,status,receipt)
        VALUES($1,$2,$3,$4,$5::jsonb)`,
      [batchId,operation.operationId,ordinal,receipt.status,JSON.stringify(receipt)]);
      await client.query("COMMIT");return receipt;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();releaseSlot();}
  }

  private boulderRequest(operation:Extract<RockdevOfflineOperationV9,{kind:"BOULDER_CREATE"}>){
    return RockdevBoulderCreateV3RequestSchema.parse({mutationId:operation.operationId,
      parentPlaceId:null,expectedParentAggregateRevision:null,name:operation.name,
      ...(operation.notes?{notes:operation.notes}:{}),featureKind:operation.featureKind,
      location:operation.location,positionSource:operation.positionSource});
  }

  private placeRequest(operation:Extract<RockdevOfflineOperationV9,{kind:"BOULDER_POSITION"|"PLACE_TRANSITION"}>){
    const {operationId,kind:_kind,placeId:_placeId,dependsOn:_dependsOn,...fields}=operation;
    if(operation.kind==="BOULDER_POSITION")return RockdevBoulderPositionRequestSchema.parse({
      ...fields,mutationId:operationId});
    const {observedAt:_observedAt,...transition}=fields;
    return RockdevPlaceTransitionV2RequestSchema.parse({...transition,mutationId:operationId});
  }

  private archiveRequest(operation:Extract<RockdevOfflineOperationV9,{kind:"ARCHIVE_STATE"}>){
    return RockdevArchiveRequestSchema.parse({mutationId:operation.operationId,reason:operation.reason,
      expectedLifecycleRevision:operation.expectedLifecycleRevision});
  }

  /** A domain commit can succeed even if the receipt insert loses its connection.
   * Recover that exact write before rechecking a grant, which may since be revoked. */
  async recoverApplied(client:PoolClient,actorUserId:string,operation:RockdevOfflineOperationV9):
    Promise<RockdevOfflineOperationReceiptV9|undefined>{
    if(operation.kind==="PHOTO_ADD")return this.photoSync?.recover(client,actorUserId,operation);
    if(operation.kind==="TOPO_MARKUP")return this.markupSync?.recover(client,actorUserId,operation);
    if(operation.kind==="PHOTO_REPLACEMENT"||operation.kind==="PHOTO_REPLACEMENT_CONFIRM")
      return this.replacementSync?.recover(client,actorUserId,operation);
    if(operation.kind==="ARCHIVE_STATE"){
      const row=(await client.query<{request_sha256:string;response_snapshot:unknown}>(`
        SELECT request_sha256,response_snapshot FROM rockdev.topo_lifecycle_mutations
        WHERE actor_user_id=$1 AND mutation_id=$2`,[actorUserId,operation.operationId])).rows[0];
      if(!row)return undefined;
      const digest=createHash("sha256").update(canonicalJson({targetKind:operation.targetKind,
        targetId:operation.targetId,operation:operation.archiveState==="ARCHIVED"?"ARCHIVE":"RESTORE",
        ...this.archiveRequest(operation)})).digest("hex");
      if(row.request_sha256!==digest)throw new RockdevOfflineSyncV9Error("idempotency_conflict",
        "Operation ID was already used for different archive work");
      const result=RockdevArchiveResponseSchema.parse(row.response_snapshot);
      return {operationId:operation.operationId,status:"APPLIED",recordId:result.targetId,
        lifecycleRevision:result.lifecycleRevision};
    }
    const field=operation.kind==="FIELD_PATCH";
    const row=(await client.query<{request_sha256:string;response_snapshot:unknown}>(`
      SELECT request_sha256,response_snapshot FROM ${field?
        "rockdev.collaboration_mutations":"rockdev.boulder_place_actions"}
      WHERE actor_user_id=$1 AND mutation_id=$2 ${operation.kind==="PLACE_TRANSITION"?
        "UNION ALL SELECT request_sha256,response_snapshot FROM rockdev.place_actions WHERE actor_user_id=$1 AND mutation_id=$2":""}`,
      [actorUserId,operation.operationId])).rows[0];
    if(!row)return undefined;
    const digest=field?this.collaboration.offlineMutationDigest({
      mutationId:operation.operationId,recordKind:operation.recordKind,recordId:operation.recordId,
      fieldKey:operation.fieldKey,expectedFieldRevision:operation.expectedFieldRevision,
      value:operation.value,observedAt:operation.observedAt}):
      createHash("sha256").update(canonicalJson(operation.kind==="BOULDER_CREATE"?this.boulderRequest(operation):
        operation.kind==="BOULDER_POSITION"?{boulderId:operation.placeId,request:this.placeRequest(operation)}:
        {placeId:operation.placeId,request:this.placeRequest(operation)})).digest("hex");
    if(row.request_sha256!==digest)throw new RockdevOfflineSyncV9Error("idempotency_conflict",
      "Operation ID was already used for different work");
    if(field){
      const revision=(row.response_snapshot as {fieldRevision?:unknown})?.fieldRevision;
      if(typeof revision!=="number"||!Number.isSafeInteger(revision)||revision<1)
        throw new Error("Committed field revision is unavailable");
      return {operationId:operation.operationId,status:"APPLIED",recordId:operation.recordId,
        fieldRevision:revision};
    }
    const place=RockdevPlaceV5Schema.parse(row.response_snapshot);
    return {operationId:operation.operationId,status:"APPLIED",recordId:place.placeId,
      aggregateRevision:place.aggregateRevision,geometryRevision:place.geometryRevision,
      ...(operation.kind==="BOULDER_CREATE"?{localPlaceId:operation.localPlaceId}:{})};
  }

  async apply(actorUserId:string,operation:RockdevOfflineOperationV9,client:PoolClient,batchId:string,
    credential?:RockdbRequestCredential):Promise<RockdevOfflineOperationReceiptV9>{
    const permission=operation.kind==="PHOTO_ADD"?"rockdev.photo.add":
      operation.kind==="BOULDER_CREATE"||operation.kind==="BOULDER_POSITION"?"rockdev.boulder.add":
      operation.kind==="TOPO_MARKUP"||operation.kind==="PHOTO_REPLACEMENT"||operation.kind==="PHOTO_REPLACEMENT_CONFIRM"||operation.kind==="ARCHIVE_STATE"||operation.kind==="FIELD_PATCH"&&operation.recordKind==="PROBLEM"?
        "rockdev.topo.draw":"rockdev.location.transition";
    const decision=await this.access.check({userId:actorUserId,applicationKey:"rockdev",permissionKey:permission},{fresh:true});
    if(!decision.allowed)return {operationId:operation.operationId,status:"REVOKED",reason:"grant_revoked",
      ...(operation.kind==="FIELD_PATCH"?{draftValue:operation.value}:{})};
    if(operation.kind==="PHOTO_REPLACEMENT"||operation.kind==="PHOTO_REPLACEMENT_CONFIRM"){
      for(const permissionKey of ["rockdev.photo.add","rockdev.topo.draw"] as const){
        if(!(await this.access.check({userId:actorUserId,applicationKey:"rockdev",permissionKey},{fresh:true})).allowed)
          return {operationId:operation.operationId,status:"REVOKED",reason:"grant_revoked",draftValue:operation};
      }
    }
    try{
      if(operation.kind==="PHOTO_REPLACEMENT"||operation.kind==="PHOTO_REPLACEMENT_CONFIRM"){
        if(!this.replacementSync)throw new RockdevPhotoPolicyError("media_gateway_unavailable","Replacement synchronization is unavailable");
        return await this.replacementSync.apply(client,actorUserId,batchId,operation,credential);
      }
      if(operation.kind==="TOPO_MARKUP"){
        if(!this.markupSync)throw new RockdevPhotoPolicyError("media_gateway_unavailable","Native markup synchronization is unavailable");
        return await this.markupSync.apply(client,actorUserId,batchId,operation);
      }
      if(operation.kind==="PHOTO_ADD"){
        if(!this.photoSync)throw new RockdevPhotoPolicyError("media_gateway_unavailable","Photo synchronization is unavailable");
        return await this.photoSync.apply(client,actorUserId,batchId,operation);
      }
      if(operation.kind==="ARCHIVE_STATE"){
        if(!this.topos)throw new Error("Offline topo workflows are unavailable");
        const request=this.archiveRequest(operation);
        const result=operation.targetKind==="PROBLEM"?
          operation.archiveState==="ARCHIVED"?await this.topos.archiveProblem(actorUserId,operation.targetId,request):
            await this.topos.restoreProblem(actorUserId,operation.targetId,request):
          operation.archiveState==="ARCHIVED"?await this.topos.archiveTopo(actorUserId,operation.targetId,request):
            await this.topos.restoreTopo(actorUserId,operation.targetId,request);
        return {operationId:operation.operationId,status:"APPLIED",recordId:result.targetId,
          lifecycleRevision:result.lifecycleRevision};
      }
      if(operation.kind==="FIELD_PATCH"){
        const result=await this.collaboration.mutateOffline(actorUserId,{
          mutationId:operation.operationId,recordKind:operation.recordKind,recordId:operation.recordId,
          fieldKey:operation.fieldKey,expectedFieldRevision:operation.expectedFieldRevision,
          value:operation.value,observedAt:operation.observedAt},credential?Buffer.from(JSON.stringify(credential)).toString('base64url'):undefined);
        return {operationId:operation.operationId,status:"APPLIED",recordId:operation.recordId,
          fieldRevision:result.fieldRevision};
      }
      if(this.owner){
        if(!credential)throw new ClimbingTransportError(401,'authorization_required');
        const original=Buffer.from(JSON.stringify(credential)).toString('base64url');
        // The journal keeps its original mutation identity and revision. A
        // lost reply replays the owner receipt; it never rebases a saved edit.
        const result=operation.kind==='BOULDER_CREATE'?
          await this.owner.create(original,actorUserId,this.boulderRequest(operation)):
          operation.kind==='BOULDER_POSITION'?
            await this.owner.position(original,operation.placeId,this.placeRequest(operation)):
            await this.owner.stage(original,operation.placeId,this.placeRequest(operation),operation.observedAt??null);
        return {operationId:operation.operationId,status:'APPLIED',recordId:result.place.placeId,
          aggregateRevision:result.place.aggregateRevision,geometryRevision:result.place.geometryRevision,
          ...(operation.kind==='BOULDER_CREATE'?{localPlaceId:operation.localPlaceId}:{})};
      }
      const result=operation.kind==="BOULDER_CREATE"?
        await this.places.createBoulder(actorUserId,this.boulderRequest(operation)):
        operation.kind==="BOULDER_POSITION"?
          await this.places.positionBoulder(actorUserId,operation.placeId,this.placeRequest(operation)):
          await this.places.transition(actorUserId,operation.placeId,this.placeRequest(operation));
      return {operationId:operation.operationId,status:"APPLIED",recordId:result.place.placeId,
        ...(result.place.aggregateRevision?{aggregateRevision:result.place.aggregateRevision}:{}),
        ...(result.place.geometryRevision?{geometryRevision:result.place.geometryRevision}:{}),
        ...(operation.kind==="BOULDER_CREATE"?{localPlaceId:operation.localPlaceId}:{})};
    }catch(error){
      if(error instanceof ClimbingTransportError){
        const stale=error.status===409&&['REVISION_CONFLICT','SOURCE_REVISION_CONFLICT'].includes(error.code);
        const status=error.status===401||error.status===403?'REVOKED':error.status>=500||error.status===429?'DEFERRED':stale?'STALE':'REJECTED';
        const current=stale&&this.owner&&credential&&'placeId' in operation?
          await this.owner.detail(Buffer.from(JSON.stringify(credential)).toString('base64url'),operation.placeId):undefined;
        return {operationId:operation.operationId,status,reason:error.code,draftValue:operation,
          ...(current?{recordId:current.place.placeId,aggregateRevision:current.place.aggregateRevision,
            geometryRevision:current.place.geometryRevision,currentValue:current.place}:{})};
      }
      if(error instanceof RockdevMediaGatewayError)return {operationId:operation.operationId,status:"DEFERRED",reason:error.code};
      if(error instanceof ZodError)return {operationId:operation.operationId,status:"REJECTED",reason:"invalid_field_value"};
      if(error instanceof RockdevPhotoPolicyError&&error.code==="metadata_revision_conflict"&&operation.kind==="ARCHIVE_STATE"){
        const current=(await client.query<{lifecycle_revision:string;archived:boolean}>(operation.targetKind==="PROBLEM"?
          `SELECT lifecycle_revision::text,archived_at IS NOT NULL archived FROM rockdev.topo_lines WHERE id=$1`:
          `SELECT lifecycle_revision::text,archived_at IS NOT NULL OR state='ARCHIVED' archived FROM rockdev.drawing_documents WHERE id=$1`,
        [operation.targetId])).rows[0];
        return {operationId:operation.operationId,status:"STALE",recordId:operation.targetId,reason:error.code,
          ...(current?{lifecycleRevision:Number(current.lifecycle_revision),
            currentValue:{archiveState:current.archived?"ARCHIVED":"ACTIVE",lifecycleRevision:Number(current.lifecycle_revision)}}:{}),
          draftValue:operation};
      }
      if(error instanceof RockdevPhotoPolicyError)return {operationId:operation.operationId,
        status:error.code==="permission_denied"?"REVOKED":error.code==="metadata_revision_conflict"||error.code==="archive_conflict"&&(operation.kind==="PHOTO_REPLACEMENT"||operation.kind==="PHOTO_REPLACEMENT_CONFIRM")?"STALE":
          ["field_locked","archive_conflict","editor_conflict","media_gateway_unavailable"].includes(error.code)?"DEFERRED":"REJECTED",
        reason:error.code,draftValue:operation};
      if(error instanceof CollaborationError){
        const current=error.current as {fieldRevision?:number;value?:unknown}|undefined;
        return RockdevOfflineOperationReceiptV9Schema.parse({operationId:operation.operationId,
          status:error.code==="field_locked"?"DEFERRED":error.code==="field_stale"?"STALE":"REJECTED",
          recordId:operation.kind==="FIELD_PATCH"?operation.recordId:undefined,
          ...(current?.fieldRevision?{fieldRevision:current.fieldRevision}:{}),
          ...(error.code==="field_stale"?{currentValue:current?.value,draftValue:operation.kind==="FIELD_PATCH"?operation.value:undefined}:{}),
          reason:error.code});
      }
      if(error instanceof RockdevPlaceError){
        const status=error.code==="permission_denied"?"REVOKED":error.code==="revision_conflict"?"STALE":
          error.code==="field_locked"?"DEFERRED":"REJECTED";
        const current=status==="STALE"&&"placeId" in operation?
          await this.places.detail(actorUserId,operation.placeId):undefined;
        return {operationId:operation.operationId,status,reason:error.code,
          ...(current?{aggregateRevision:current.place.aggregateRevision,geometryRevision:current.place.geometryRevision,
            currentValue:{aggregateRevision:current.place.aggregateRevision,
            geometryRevision:current.place.geometryRevision,lifecycle:current.place.lifecycle,
            ...(current.place.kind==="BOULDER"?{location:current.place.location,positionSource:current.place.positionSource}:{})},
            draftValue:operation}:{}),
        };
      }
      throw error;
    }
  }

  private async commit(actorUserId:string,receipt:RockdevOfflineSyncReceiptV9):Promise<RockdevOfflineSyncReceiptV9>{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const inserted=await client.query(`
        INSERT INTO rockdev.offline_sync_commits_v9(batch_id,stage,receipt)
        VALUES($1,$2,$3::jsonb) ON CONFLICT (batch_id) DO NOTHING`,
      [receipt.batchId,receipt.stage,JSON.stringify({...receipt,replayed:false})]);
      if(inserted.rowCount===1)await client.query(`
        INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.offline.sync_v9_committed','rockdev.offline_sync_batch',$2,$3::jsonb)`,
      [actorUserId,receipt.batchId,JSON.stringify({stage:receipt.stage,operationCount:receipt.results.length})]);
      const row=(await client.query<ReceiptRow>(`
        SELECT receipt FROM rockdev.offline_sync_commits_v9 WHERE batch_id=$1`,[receipt.batchId])).rows[0];
      if(!row)throw new Error("Offline batch commit receipt was not retained");
      await client.query("COMMIT");
      const committed=RockdevOfflineSyncReceiptV9Schema.parse(row.receipt);
      return {...committed,replayed:receipt.replayed||inserted.rowCount===0};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }
}
