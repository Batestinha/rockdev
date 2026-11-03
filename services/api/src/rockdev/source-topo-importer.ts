import {createHash} from "node:crypto";
import {canonicalJson,RockdevOfflineMarkupV1Schema} from "@topomare/rockdev-contracts";
import type {PoolClient} from "pg";
import type {DatabasePool} from "../database.js";
import {offlineMarkupRecording} from "./offline-markup-recording.js";
import {RockdevPhotoPolicyError,type RockdevPhotoService} from "./photo-service.js";
import type {RockdevTopoWorkflowService} from "./topo-workflow-service.js";

/** Every photo, problem and line written here carries this actor, so a source
 * import can never be mistaken for something a person drew. */
export const SOURCE_IMPORT_ACTOR="5f1c6a10-2b7e-4c3a-9d41-7a0e3c5b1f01";
export const SOURCE_IMPORT_DEVICE="5f1c6a10-2b7e-4c3a-9d41-7a0e3c5b1f02";

/** The system actor holds exactly the rights an import needs; everyone else
 * still goes through Platform. */
export const sourceImportAccess=(delegate:{check(input:{userId:string;applicationKey:string;permissionKey:string}):Promise<{allowed:boolean;reason?:unknown}>})=>({
  check:async(input:{userId:string;applicationKey:string;permissionKey:string})=>
    input.userId===SOURCE_IMPORT_ACTOR?{allowed:true}:delegate.check(input),
});

interface ImportRow{id:string;boulder_id:string;image_sha256:string;image_mime_type:string;image_width:number;image_height:number;
  image_bytes:Buffer;batch_id:string;upload_mutation_id:string;upload_id:string|null;photo_id:string|null;created_at:Date}
interface LineRow{operation_id:string;source_problem_id:string;markup:unknown;line_id:string|null;contribution_id:string|null;contribution_state:string|null;rejection_code:string|null}

const sha256=(value:string|Buffer)=>createHash("sha256").update(value).digest("hex");
function derivedUuid(seed:string){
  const bytes=createHash("sha256").update(seed).digest().subarray(0,16);
  bytes[6]=(bytes[6]!&15)|64;bytes[8]=(bytes[8]!&63)|128;
  const hex=bytes.toString("hex");return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

/** Moves each pending import one step closer on every tick. Waiting on Drawpile
 * is normal; a failed import stays on record and never holds up the others. */
export class SourceTopoImporter{
  constructor(private readonly pool:DatabasePool,private readonly photos:RockdevPhotoService,private readonly topos:RockdevTopoWorkflowService,
    private readonly upload:{controlOrigin:string;rockdevOrigin:string}){}

  async tick(){
    const pending=(await this.pool.query<ImportRow>(`SELECT id,boulder_id,image_sha256,image_mime_type,image_width,image_height,image_bytes,
      batch_id,upload_mutation_id,upload_id,photo_id,created_at FROM rockdev.source_topo_imports
      WHERE state='PENDING' ORDER BY created_at LIMIT 5`)).rows;
    for(const row of pending){
      try{await this.advance(row);}
      catch(error){
        if(!(error instanceof RockdevPhotoPolicyError))throw error;
        await this.pool.query(`UPDATE rockdev.source_topo_imports SET state='FAILED',failure_code=$2,completed_at=clock_timestamp() WHERE id=$1`,[row.id,error.code]);
      }
    }
  }

  private async advance(row:ImportRow){
    const photoId=row.photo_id??await this.uploadPhoto(row);
    if(!photoId)return;
    const lines=await this.lines(row.id);
    for(const line of lines.filter(item=>!item.line_id)){
      const problem=(await this.pool.query<{revision:string}>('SELECT revision FROM rockdev.undrawn_problems WHERE id=$1',[line.source_problem_id])).rows[0];
      if(!problem)throw new RockdevPhotoPolicyError("line_not_found","The imported problem is not available");
      const created=await this.topos.attachSourceProblem(SOURCE_IMPORT_ACTOR,line.source_problem_id,photoId,line.operation_id,Number(problem.revision));
      await this.pool.query('UPDATE rockdev.source_topo_import_lines SET line_id=$2 WHERE operation_id=$1',[line.operation_id,created.lineId]);
      line.line_id=created.lineId;
    }
    if(lines.some(line=>!line.contribution_id)){
      await this.drawLines(row,photoId,lines);
      return;
    }
    if(lines.some(line=>line.contribution_state==="RECEIVED"||line.contribution_state==="LAYER_PENDING"))return;
    const rejected=lines.find(line=>line.contribution_state==="REJECTED");
    if(rejected){
      await this.pool.query(`UPDATE rockdev.source_topo_imports SET state='FAILED',failure_code=$2,completed_at=clock_timestamp() WHERE id=$1`,[row.id,rejected.rejection_code??"native_replay_rejected"]);
      return;
    }
    await this.finish(row.id,lines[0]!.line_id!);
  }

  private async lines(importId:string){
    return (await this.pool.query<LineRow>(`SELECT line.operation_id,line.source_problem_id,line.markup,line.line_id,line.contribution_id,
      contribution.state::text contribution_state,contribution.rejection_code
      FROM rockdev.source_topo_import_lines line
      LEFT JOIN rockdev.topo_line_contributions contribution ON contribution.id=line.contribution_id
      WHERE line.import_id=$1 ORDER BY line.source_label`,[importId])).rows;
  }

  private async uploadPhoto(row:ImportRow):Promise<string|undefined>{
    const request={mutationId:row.upload_mutation_id,fileName:`source-topo-${row.id}.jpg`,byteSize:row.image_bytes.length,
      mimeType:row.image_mime_type as "image/jpeg",sha256:row.image_sha256,width:row.image_width,height:row.image_height,capturedAt:row.created_at.toISOString()};
    let uploadId=row.upload_id;
    if(!uploadId){
      const intent=await this.photos.createUploadIntent(SOURCE_IMPORT_ACTOR,row.boulder_id,request);
      const target=new URL(intent.uploadUrl);
      const response=await fetch(`${this.upload.controlOrigin}${target.pathname}${target.search}`,{method:"PUT",redirect:"error",
        headers:{...intent.requiredHeaders,origin:this.upload.rockdevOrigin},body:row.image_bytes,signal:AbortSignal.timeout(60_000)});
      if(!response.ok)throw new Error(`Source topo upload was refused: ${response.status}`);
      uploadId=intent.uploadId;
      await this.pool.query('UPDATE rockdev.source_topo_imports SET upload_id=$2 WHERE id=$1',[row.id,uploadId]);
    }
    const completed=await this.photos.completeUpload(SOURCE_IMPORT_ACTOR,uploadId,{});
    await this.pool.query('UPDATE rockdev.source_topo_imports SET photo_id=$2 WHERE id=$1',[row.id,completed.photoId]);
    return completed.photoId;
  }

  /** The drawing session opens asynchronously after the first problem is attached.
   * Recordings are written once every route layer and a verified base exist. */
  private async drawLines(row:ImportRow,photoId:string,lines:LineRow[]){
    const client:PoolClient=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const states=(await client.query<{id:string;document_id:string;document_state:string;session:string|null;background:string;export_state:string;
        layer:string|null;revision_id:string|null;cut_session:string|null;cut_reset:string|null;cut_position:string|null}>(`
        SELECT line.id,document.id document_id,document.state document_state,document.drawpile_session_ulid session,document.background_pixel_sha256 background,
          document.export_freeze_state export_state,line.drawpile_layer_id::text layer,revision.id revision_id,revision.cut_session_ulid cut_session,
          revision.cut_reset_start_id::text cut_reset,revision.cut_history_position::text cut_position
        FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        LEFT JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id AND revision.verified
        WHERE line.id=ANY($1::uuid[]) FOR UPDATE OF line`,[lines.map(line=>line.line_id)])).rows;
      const first=states[0];
      if(states.length!==lines.length||!first||states.some(state=>state.document_state!=="ACTIVE"||state.export_state!=="EDITABLE"||!state.layer||!state.session)){
        await client.query("ROLLBACK");return;
      }
      if(!first.revision_id||first.cut_session!==first.session){
        const key=`drawing-revision:source-import-base:${row.id}:${first.session}`;
        await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
          SELECT 'drawing.revision.reconcile',$1::uuid,jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,
            'reason','OFFLINE_MARKUP_BASE','idempotencyKey',$3::text)
          WHERE NOT EXISTS(SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile' AND payload->>'idempotencyKey'=$3::text)`,
        [first.document_id,SOURCE_IMPORT_ACTOR,key]);
        await client.query("COMMIT");return;
      }
      const operations=lines.map(line=>({kind:"TOPO_MARKUP",operationId:line.operation_id,
        photo:{referenceKind:"PHOTO",photoId},markup:RockdevOfflineMarkupV1Schema.parse(line.markup)}));
      const payload={schemaVersion:12,contract:"topomare.rockdev.offline-sync.v12",source:"SOURCE_TOPO_IMPORT",operations};
      await client.query(`INSERT INTO rockdev.offline_sync_batches_v9(batch_id,actor_user_id,device_id,request_sha256,payload,created_at,schema_version)
        VALUES($1,$2,$3,$4,$5::jsonb,clock_timestamp(),12) ON CONFLICT(batch_id) DO NOTHING`,
      [row.batch_id,SOURCE_IMPORT_ACTOR,SOURCE_IMPORT_DEVICE,sha256(canonicalJson(payload)),JSON.stringify(payload)]);
      for(const line of lines.filter(item=>!item.contribution_id)){
        const operation=operations.find(item=>item.operationId===line.operation_id)!,digest=sha256(canonicalJson(operation));
        const bytes=offlineMarkupRecording(operation.markup),recording=sha256(bytes);
        const contribution=derivedUuid(`rockdev:source-topo:${line.operation_id}`);
        await client.query(`INSERT INTO rockdev.offline_markup_operations_v9(actor_user_id,operation_id,batch_id,request_sha256) VALUES($1,$2,$3,$4)`,
          [SOURCE_IMPORT_ACTOR,line.operation_id,row.batch_id,digest]);
        await client.query(`INSERT INTO rockdev.offline_markup_recordings_v9
          (actor_user_id,operation_id,batch_id,request_sha256,photo_id,line_id,contribution_id,base_revision_id,sha256,byte_size,mime_type,bytes)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'application/x-drawpile-recording',$11)`,
        [SOURCE_IMPORT_ACTOR,line.operation_id,row.batch_id,digest,photoId,line.line_id,contribution,first.revision_id,recording,bytes.length,bytes]);
        await client.query(`INSERT INTO rockdev.topo_line_contributions
          (id,line_id,actor_user_id,device_id,journal_operation_id,base_session_ulid,base_reset_start_id,base_history_position,
            background_pixel_sha256,recording_sha256,state,source_import)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'LAYER_PENDING',true)`,
        [contribution,line.line_id,SOURCE_IMPORT_ACTOR,SOURCE_IMPORT_DEVICE,line.operation_id,first.session,first.cut_reset,first.cut_position,first.background,recording]);
        await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
          VALUES('drawpile.topo_contribution.replay',$1,jsonb_build_object('drawingDocumentId',$2::uuid,'lineId',$3::uuid,
            'contributionId',$1::uuid,'idempotencyKey','drawpile-contribution:'||$1::text))`,[contribution,first.document_id,line.line_id]);
        await client.query('UPDATE rockdev.source_topo_import_lines SET contribution_id=$2 WHERE operation_id=$1',[line.operation_id,contribution]);
      }
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  /** The import is finished when a verified revision has captured the ink. */
  private async finish(importId:string,lineId:string){
    const document=(await this.pool.query<{id:string}>('SELECT drawing_document_id id FROM rockdev.topo_lines WHERE id=$1',[lineId])).rows[0]!;
    const key=`drawing-revision:source-import-applied:${importId}`;
    await this.pool.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
      SELECT 'drawing.revision.reconcile',$1::uuid,jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,
        'reason','OFFLINE_MARKUP_APPLIED','idempotencyKey',$3::text)
      WHERE NOT EXISTS(SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile' AND payload->>'idempotencyKey'=$3::text)`,
    [document.id,SOURCE_IMPORT_ACTOR,key]);
    await this.pool.query(`UPDATE rockdev.source_topo_imports SET state='APPLIED',completed_at=clock_timestamp()
      WHERE id=$1 AND EXISTS(SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile' AND payload->>'idempotencyKey'=$2::text AND delivered_at IS NOT NULL)`,[importId,key]);
  }
}

export function startSourceTopoImports(importer:SourceTopoImporter,onError:(error:unknown)=>void){
  let pending:Promise<unknown>|undefined,stopped=false;
  const run=()=>{if(!pending&&!stopped)pending=importer.tick().catch(onError).finally(()=>{pending=undefined;});};
  const timer=setInterval(run,15_000);timer.unref();run();
  return async()=>{stopped=true;clearInterval(timer);await pending;};
}
