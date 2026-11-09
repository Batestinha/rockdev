import {createHash} from "node:crypto";
import {canonicalJson,type RockdevOfflineOperationV9,type RockdevOfflineOperationReceiptV9,
  RockdevProblemCreateRequestV2Schema,RockdevProblemCreateRequestV3Schema,DrawingRevisionActiveLineSchema} from "@topomare/rockdev-contracts";
import type {PoolClient} from "pg";
import {RockdevPhotoPolicyError} from "./photo-service.js";
import {RockdevTopoWorkflowService} from "./topo-workflow-service.js";
import {offlineMarkupRecording} from "./offline-markup-recording.js";

type Operation=Extract<RockdevOfflineOperationV9,{kind:"TOPO_MARKUP"}>;
const digest=(operation:Operation)=>createHash("sha256").update(canonicalJson(operation)).digest("hex");
function contributionId(actor:string,operationId:string){
  const bytes=createHash("sha256").update(`rockdev:markup:v9:${actor}:${operationId}`).digest().subarray(0,16);
  bytes[6]=(bytes[6]!&15)|64;bytes[8]=(bytes[8]!&63)|128;
  const hex=bytes.toString("hex");return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

/** Device strokes are retained once, replayed as an attributed native branch,
 * and acknowledged only when a verified revision includes that branch. */
export class RockdevOfflineMarkupSyncV9{
  constructor(private readonly topos:RockdevTopoWorkflowService){}
  private async binding(client:PoolClient,actor:string,operation:Operation){
    const row=(await client.query<{batch_id:string;request_sha256:string}>(`
      SELECT batch_id,request_sha256 FROM rockdev.offline_markup_operations_v9
      WHERE actor_user_id=$1 AND operation_id=$2`,[actor,operation.operationId])).rows[0];
    if(row&&row.request_sha256!==digest(operation))throw new RockdevPhotoPolicyError("idempotency_conflict","Markup identity already binds another drawing");
    return row;
  }
  async recover(client:PoolClient,actor:string,operation:Operation):Promise<RockdevOfflineOperationReceiptV9|undefined>{
    await this.binding(client,actor,operation);
    const row=(await client.query<{request_sha256:string;line_id:string;stable_code:string;state:string;
      rejection_code:string|null;revision_id:string|null;rendered_png_sha256:string|null;revision_lines:unknown}>(`
      SELECT recording.request_sha256,recording.line_id,line.stable_code,contribution.state,
        contribution.rejection_code,revision.id revision_id,revision.rendered_png_sha256,revision.active_line_mapping revision_lines
      FROM rockdev.offline_markup_recordings_v9 recording
      JOIN rockdev.topo_line_contributions contribution ON contribution.id=recording.contribution_id
      JOIN rockdev.topo_lines line ON line.id=recording.line_id
      LEFT JOIN LATERAL(SELECT revision.id,revision.rendered_png_sha256,revision.active_line_mapping FROM rockdev.drawing_revisions revision
        WHERE revision.drawing_document_id=line.drawing_document_id AND revision.verified
          AND revision.verification_result->'attributedContributions' @> jsonb_build_array(
            jsonb_build_object('contributionId',contribution.id,'recordingSha256',recording.sha256))
          AND revision.active_line_mapping @> jsonb_build_array(jsonb_build_object('problemId',line.id))
        ORDER BY revision.revision_number LIMIT 1) revision ON true
      WHERE recording.actor_user_id=$1 AND recording.operation_id=$2`,[actor,operation.operationId])).rows[0];
    if(!row)return undefined;
    if(row.request_sha256!==digest(operation))throw new RockdevPhotoPolicyError("idempotency_conflict","Markup identity already binds another drawing");
    const common={operationId:operation.operationId,recordId:row.line_id,
      localProblemId:operation.localProblemId,stableCode:row.stable_code};
    if(row.revision_id&&row.rendered_png_sha256){
      const lines=DrawingRevisionActiveLineSchema.array().max(256).parse(row.revision_lines)
        .sort((a,b)=>BigInt(a.stableCode.slice(1))<BigInt(b.stableCode.slice(1))?-1:1);
      const assignedNumber=lines.findIndex(line=>line.problemId===row.line_id)+1;
      if(!assignedNumber)throw new Error("Verified markup revision is missing its numbered problem");
      return {...common,status:"APPLIED",assignedNumber,
        drawingRevisionId:row.revision_id,renderedPngSha256:row.rendered_png_sha256};
    }
    if(row.state==="REJECTED")return {...common,status:"REJECTED",reason:row.rejection_code??"native_replay_rejected",draftValue:operation};
    return {...common,status:"DEFERRED",reason:row.state==="APPLIED"?"drawing_revision_pending":"native_replay_pending"};
  }

  private async photo(client:PoolClient,actor:string,operation:Operation):Promise<string|undefined>{
    if(operation.photo.referenceKind==="PHOTO")return operation.photo.photoId;
    const source=operation.photo;
    const row=(await client.query<{payload:unknown;receipt:unknown|null}>(`
      SELECT batch.payload,receipt.receipt FROM rockdev.offline_sync_batches_v9 batch
      LEFT JOIN rockdev.offline_sync_operation_receipts_v9 receipt
        ON receipt.batch_id=batch.batch_id AND receipt.operation_id=$3
      WHERE batch.batch_id=$1 AND batch.actor_user_id=$2`,[source.batchId,actor,source.operationId])).rows[0];
    const photo=(row?.payload as {operations?:RockdevOfflineOperationV9[]})?.operations?.find(item=>item.operationId===source.operationId);
    if(!photo||(photo.kind!=="PHOTO_ADD"&&photo.kind!=="PHOTO_REPLACEMENT")||photo.localPhotoId!==source.localPhotoId||
      photo.photo.sha256!==operation.markup.image.sha256||photo.photo.width!==operation.markup.image.width||
      photo.photo.height!==operation.markup.image.height||
      photo.kind==="PHOTO_REPLACEMENT"&&(!operation.problemTarget||!photo.sourceProblems.some(problem=>problem.problemId===operation.problemTarget?.sourceProblemId))||
      photo.kind==="PHOTO_ADD"&&operation.problemTarget)
      throw new RockdevPhotoPolicyError("photo_not_found","Markup needs its original account's declared photo");
    const receipt=row?.receipt as RockdevOfflineOperationReceiptV9|null;
    if(!receipt)return undefined;
    if(receipt.status!=="APPLIED"||receipt.localPhotoId!==source.localPhotoId||receipt.blobSha256!==operation.markup.image.sha256)
      throw new RockdevPhotoPolicyError("photo_not_found","The source photo could not be committed");
    return receipt.recordId;
  }

  async apply(client:PoolClient,actor:string,batchId:string,operation:Operation):Promise<RockdevOfflineOperationReceiptV9>{
    const pending=(reason:string):RockdevOfflineOperationReceiptV9=>({operationId:operation.operationId,status:"DEFERRED",reason});
    await client.query(`INSERT INTO rockdev.offline_markup_operations_v9(actor_user_id,operation_id,batch_id,request_sha256)
      VALUES($1,$2,$3,$4) ON CONFLICT(actor_user_id,operation_id) DO NOTHING`,[actor,operation.operationId,batchId,digest(operation)]);
    const binding=await this.binding(client,actor,operation);
    if(!binding)throw new Error("Markup operation identity could not be retained");
    const originalBatchId=binding.batch_id;
    const allowDraft=(await client.query<{schema_version:number}>('SELECT schema_version FROM rockdev.offline_sync_batches_v9 WHERE batch_id=$1',[originalBatchId])).rows[0]?.schema_version===10;
    const photoId=await this.photo(client,actor,operation);
    if(!photoId)return pending("source_photo_pending");
    const image=(await client.query<{sha256:string;width:number;height:number}>(`
      SELECT blob.sha256,blob.width,blob.height FROM rockdev.protected_photos photo
      JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id WHERE photo.id=$1`,[photoId])).rows[0];
    if(!image||image.sha256!==operation.markup.image.sha256||image.width!==operation.markup.image.width||
      image.height!==operation.markup.image.height)
      throw new RockdevPhotoPolicyError("upload_verification_failed","Markup image identity or oriented dimensions differ");
    let problem:{problemId:string};
    if(operation.problemTarget){
      if(operation.photo.referenceKind!=="JOURNAL_PHOTO")throw new RockdevPhotoPolicyError("photo_not_found","Carried problems require their original replacement");
      const source=operation.photo;
      const line=(await client.query<{id:string;problem_name:string|null;grade_system:string|null;grade_value:string|null;description:string|null}>(`
        SELECT line.id,line.problem_name,line.grade_system,line.grade_value,line.description
        FROM rockdev.photo_replacements replacement JOIN rockdev.photo_replacement_line_versions version
          ON version.replacement_id=replacement.id JOIN rockdev.topo_lines line ON line.id=version.candidate_line_id
        JOIN rockdev.offline_sync_operation_identities_v9 identity ON identity.actor_user_id=replacement.actor_user_id
          AND identity.operation_id=replacement.mutation_id AND identity.batch_id=$4
        WHERE replacement.actor_user_id=$1 AND replacement.mutation_id=$2 AND version.source_line_id=$3
          AND replacement.candidate_photo_id=$5 AND replacement.state='REDRAWING' AND identity.request->>'kind'='PHOTO_REPLACEMENT' FOR UPDATE OF line`,
      [actor,source.operationId,operation.problemTarget.sourceProblemId,source.batchId,photoId])).rows[0];
      if(!line)throw new RockdevPhotoPolicyError("photo_not_found","The carried problem is unavailable in this account replacement");
      const characteristics=(await client.query<{key:string;value_schema_version:number;payload:unknown}>(`
        SELECT key::text,value_schema_version,payload FROM rockdev.subject_characteristics
        WHERE topo_line_id=$1 AND status='ACTIVE' ORDER BY key`,[line.id])).rows;
      const expected={problemName:line.problem_name,description:line.description??"",
        ...(line.grade_system&&line.grade_value?{gradeSystem:line.grade_system,gradeValue:line.grade_value}:{}),
        characteristics:characteristics.map(value=>({key:value.key,valueSchemaVersion:value.value_schema_version,value:value.payload}))};
      if(canonicalJson({...operation.problem,characteristics:[...operation.problem.characteristics].sort((a,b)=>a.key.localeCompare(b.key))})!==canonicalJson(expected))
        return {operationId:operation.operationId,status:"STALE",reason:"carried_problem_metadata_changed",currentValue:expected,draftValue:operation.problem};
      problem={problemId:line.id};
    }else problem=await this.topos.createProblemOnPhoto(actor,photoId,(allowDraft?RockdevProblemCreateRequestV3Schema:RockdevProblemCreateRequestV2Schema).parse({
      ...operation.problem,mutationId:operation.operationId,observedAt:operation.observedAt}),allowDraft);
    const drawing=(await client.query<{id:string;state:string;drawpile_session_ulid:string|null;background_pixel_sha256:string;
      line_state:string;line_archived:boolean;export_freeze_state:string;drawpile_layer_id:string|null;revision_id:string|null;cut_session_ulid:string|null;
      cut_reset_start_id:string|null;cut_history_position:string|null}>(`
      SELECT document.id,document.state,document.drawpile_session_ulid,document.background_pixel_sha256,
        line.state line_state,line.archived_at IS NOT NULL line_archived,document.export_freeze_state,
        line.drawpile_layer_id,revision.id revision_id,revision.cut_session_ulid,
        revision.cut_reset_start_id::text,revision.cut_history_position::text
      FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
      LEFT JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id AND revision.verified
      WHERE line.id=$1`,[problem.problemId])).rows[0];
    if(drawing&&(drawing.state==="ARCHIVED"||drawing.state==="FAILED"||drawing.line_archived))
      return {operationId:operation.operationId,status:"STALE",reason:"drawing_unavailable",draftValue:operation};
    // A guide's original topo stands in read-only until its cleaned photo arrives; the draft is kept.
    if(drawing&&(await client.query(`SELECT 1 FROM rockdev.drawing_documents document JOIN rockdev.source_topo_imports import
        ON import.photo_id=document.photo_id AND import.provisional WHERE document.id=$1 LIMIT 1`,[drawing.id])).rowCount)
      return {operationId:operation.operationId,status:"STALE",reason:"drawing_unavailable",draftValue:operation};
    if(drawing&&drawing.export_freeze_state!=="EDITABLE")return pending("drawing_export_pending");
    if(!drawing||drawing.state!=="ACTIVE"||drawing.line_state!=="ACTIVE"||!drawing.drawpile_layer_id||!drawing.drawpile_session_ulid)
      return pending("native_provisioning_pending");
    if(!drawing.revision_id||drawing.cut_session_ulid!==drawing.drawpile_session_ulid){
      const baseKey=`drawing-revision:markup-base:${operation.operationId}:${drawing.drawpile_session_ulid}`;
      await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',$1::uuid,jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,
          'reason','OFFLINE_MARKUP_BASE','idempotencyKey',$3::text)
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile'
          AND payload->>'idempotencyKey'=$3::text)`,[drawing.id,actor,baseKey]);
      return pending("verified_drawing_base_pending");
    }
    const bytes=offlineMarkupRecording(operation.markup),sha=createHash("sha256").update(bytes).digest("hex");
    const contribution=contributionId(actor,operation.operationId);
    await client.query(`INSERT INTO rockdev.offline_markup_recordings_v9
      (actor_user_id,operation_id,batch_id,request_sha256,photo_id,line_id,contribution_id,base_revision_id,sha256,byte_size,mime_type,bytes)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'application/x-drawpile-recording',$11)`,
    [actor,operation.operationId,originalBatchId,digest(operation),photoId,problem.problemId,contribution,drawing.revision_id,sha,bytes.length,bytes]);
    await client.query(`INSERT INTO rockdev.topo_line_contributions
      (id,line_id,actor_user_id,device_id,journal_operation_id,base_session_ulid,base_reset_start_id,
        base_history_position,background_pixel_sha256,recording_sha256,state)
      SELECT $1,$2,$3,device_id,$4,$5,$6,$7,$8,$9,'LAYER_PENDING'
      FROM rockdev.offline_sync_batches_v9 WHERE batch_id=$10 AND actor_user_id=$3`,
    [contribution,problem.problemId,actor,operation.operationId,drawing.drawpile_session_ulid,drawing.cut_reset_start_id,
      drawing.cut_history_position,drawing.background_pixel_sha256,sha,originalBatchId]);
    await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
      VALUES('drawpile.topo_contribution.replay',$1,jsonb_build_object('drawingDocumentId',$2::uuid,
        'lineId',$3::uuid,'contributionId',$1::uuid,'idempotencyKey','drawpile-contribution:'||$1::text))`,
    [contribution,drawing.id,problem.problemId]);
    return pending("native_replay_pending");
  }
}
