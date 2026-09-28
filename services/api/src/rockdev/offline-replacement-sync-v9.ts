import {RockdevOfflineSyncBatchV9Schema,type RockdevOfflineOperationV9,
  type RockdevOfflineOperationReceiptV9} from "@topomare/rockdev-contracts";
import type {PoolClient} from "pg";
import type {RockdbRequestCredential} from "./catalog-proposal-boundary.js";
import {RockdevPhotoPolicyError} from "./photo-service.js";
import {RockdevPhotoReplacementService} from "./photo-replacement-service.js";
import {RockdevOfflinePhotoSyncV9} from "./offline-photo-sync-v9.js";

type Replacement=Extract<RockdevOfflineOperationV9,{kind:"PHOTO_REPLACEMENT"}>;
type Confirmation=Extract<RockdevOfflineOperationV9,{kind:"PHOTO_REPLACEMENT_CONFIRM"}>;
type Operation=Replacement|Confirmation;
type Draft={id:string;state:string;candidate_photo_id:string|null;candidate_drawing_id:string|null};

/** Reuses normal replacement publication and preserves its source/versioned
 * evidence. Browser credentials exist only during the current HTTP request. */
export class RockdevOfflineReplacementSyncV9{
  constructor(private readonly replacements:RockdevPhotoReplacementService,private readonly photos:RockdevOfflinePhotoSyncV9){}
  private async draft(client:PoolClient,actor:string,operation:Replacement):Promise<Draft|undefined>{
    return (await client.query<Draft>(`SELECT id,state,candidate_photo_id,candidate_drawing_id
      FROM rockdev.photo_replacements WHERE actor_user_id=$1 AND mutation_id=$2 AND source_photo_id=$3`,
    [actor,operation.operationId,operation.sourcePhotoId])).rows[0];
  }
  private async source(client:PoolClient,actor:string,operation:Confirmation):Promise<Replacement>{
    const reference=operation.replacement;
    const row=(await client.query<{payload:unknown}>(`SELECT payload FROM rockdev.offline_sync_batches_v9
      WHERE batch_id=$1 AND actor_user_id=$2`,[reference.batchId,actor])).rows[0];
    const source=row?RockdevOfflineSyncBatchV9Schema.parse(row.payload).operations.find(item=>item.operationId===reference.operationId):undefined;
    if(source?.kind!=="PHOTO_REPLACEMENT"||source.localReplacementId!==reference.localReplacementId)
      throw new RockdevPhotoPolicyError("idempotency_conflict","Confirmation must retain its original account replacement");
    return source;
  }
  private photoReceipt(operation:Replacement,draft:Draft):RockdevOfflineOperationReceiptV9{
    return {operationId:operation.operationId,status:"APPLIED",recordId:draft.candidate_photo_id!,
      localPhotoId:operation.localPhotoId,blobSha256:operation.photo.sha256,
      localReplacementId:operation.localReplacementId,replacementId:draft.id};
  }
  async recover(client:PoolClient,actor:string,operation:Operation):Promise<RockdevOfflineOperationReceiptV9|undefined>{
    const source=operation.kind==="PHOTO_REPLACEMENT"?operation:await this.source(client,actor,operation);
    const draft=await this.draft(client,actor,source);
    if(!draft)return undefined;
    if(operation.kind==="PHOTO_REPLACEMENT_CONFIRM")return draft.state==="COMPLETED"?
      {operationId:operation.operationId,status:"APPLIED",recordId:draft.candidate_photo_id!,
        replacementId:draft.id,localReplacementId:source.localReplacementId}:undefined;
    const photo=await this.photos.recover(client,actor,operation);
    if(!photo||photo.recordId!==draft.candidate_photo_id||!draft.candidate_drawing_id||draft.state==="CANCELLED")return undefined;
    const carried=(await client.query<{count:string}>(`SELECT count(*)::text count FROM rockdev.photo_replacement_line_versions
      WHERE replacement_id=$1`,[draft.id])).rows[0];
    return Number(carried?.count)===operation.sourceProblems.length?this.photoReceipt(operation,draft):undefined;
  }
  async apply(client:PoolClient,actor:string,batchId:string,operation:Operation,
    credential?:RockdbRequestCredential):Promise<RockdevOfflineOperationReceiptV9>{
    if(operation.kind==="PHOTO_REPLACEMENT"){
      const started=await this.replacements.begin(actor,operation.sourcePhotoId,{mutationId:operation.operationId},operation);
      const result=await this.photos.apply(client,actor,batchId,operation,started.replacementId);
      if(result.status!=="APPLIED")return {...result,replacementId:started.replacementId,localReplacementId:operation.localReplacementId};
      await this.replacements.prepare(actor,started.replacementId);
      const draft=await this.draft(client,actor,operation);
      if(!draft||draft.candidate_photo_id!==result.recordId)throw new Error("Prepared replacement identity differs");
      return this.photoReceipt(operation,draft);
    }
    const source=await this.source(client,actor,operation),draft=await this.draft(client,actor,source);
    const pending=(reason:string):RockdevOfflineOperationReceiptV9=>({operationId:operation.operationId,status:"DEFERRED",reason});
    const original=(await client.query<{status:string;receipt:RockdevOfflineOperationReceiptV9}>(`
      SELECT status,receipt FROM rockdev.offline_sync_operation_receipts_v9 WHERE batch_id=$1 AND operation_id=$2`,
    [operation.replacement.batchId,source.operationId])).rows[0];
    if(!original)return pending("replacement_preparation_pending");
    if(original.status!=="APPLIED")return {operationId:operation.operationId,status:"REJECTED",reason:"dependency_failed",draftValue:operation};
    if(!draft||original.receipt.replacementId!==draft.id||original.receipt.localReplacementId!==source.localReplacementId||
      original.receipt.localPhotoId!==source.localPhotoId||original.receipt.blobSha256!==source.photo.sha256||
      original.receipt.recordId!==draft.candidate_photo_id)throw new RockdevPhotoPolicyError("idempotency_conflict","Replacement preparation receipt differs");
    if(!draft||!draft.candidate_drawing_id)return pending("replacement_preparation_pending");
    if(draft.state==="CANCELLED")return {operationId:operation.operationId,status:"REJECTED",reason:"replacement_cancelled",draftValue:operation};
    if(!credential)return pending("current_catalog_credential_required");
    if(draft.state==="REDRAWING"){
      const drawing=(await client.query<{state:string;verified:boolean;counts:Record<string,number>|null;leased:boolean}>(`
        SELECT document.state::text,coalesce(revision.verified,false) verified,
          revision.verification_result->'activeLinePixelCounts' counts,
          EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease WHERE lease.drawing_document_id=document.id AND lease.released_at IS NULL) leased
        FROM rockdev.drawing_documents document LEFT JOIN rockdev.drawing_revisions revision
          ON revision.id=document.latest_verified_revision_id WHERE document.id=$1`,[draft.candidate_drawing_id])).rows[0];
      if(!drawing||drawing.state!=="ACTIVE"||drawing.leased)return pending("replacement_native_preparation_pending");
      const lines=(await client.query<{candidate_line_id:string}>(`SELECT candidate_line_id FROM rockdev.photo_replacement_line_versions
        WHERE replacement_id=$1`,[draft.id])).rows;
      if(lines.length&&(!drawing.verified||lines.some(line=>(drawing.counts?.[line.candidate_line_id]??0)<1)))
        return pending("replacement_verified_redraw_pending");
    }
    const completed=await this.replacements.confirm(actor,draft.id,credential);
    if(completed.state!=="COMPLETED")return pending("replacement_publication_pending");
    return {operationId:operation.operationId,status:"APPLIED",recordId:completed.candidatePhotoId!,
      replacementId:draft.id,localReplacementId:source.localReplacementId};
  }
}
