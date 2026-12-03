import {createHash} from "node:crypto";
import {z} from "zod";
import {canonicalJson,RockdevOfflineMarkupV1Schema} from "@topomare/rockdev-contracts";
import type {PoolClient} from "pg";
import type {DatabasePool} from "../database.js";
import {offlineMarkupRecording,sourceRecordingChanged} from "./offline-markup-recording.js";
import {RockdevPhotoPolicyError,type RockdevPhotoService} from "./photo-service.js";
import type {RockdevTopoWorkflowService} from "./topo-workflow-service.js";
import {SourcePhotoHasEditorWork,type RockdevPhotoReplacementService} from "./photo-replacement-service.js";
import {climbingCacheConfigured} from './climbing-editor-fields.js';
import {ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {receiveCanonicalTopo} from './canonical-topo-import.js';

/** Every photo, problem and line written here carries this actor, so a source
 * import can never be mistaken for something a person drew. */
export const SOURCE_IMPORT_ACTOR="5f1c6a10-2b7e-4c3a-9d41-7a0e3c5b1f01";
export const SOURCE_IMPORT_DEVICE="5f1c6a10-2b7e-4c3a-9d41-7a0e3c5b1f02";

/** A fresh owner replica shows the holder, by its id or as a merged alias, visible and not archived (2026-11-20). Two
 * lookups the indexes answer (the primary key and the GIN index on aliases), never one scan of the whole cache per import:
 * `c.id=x OR x=ANY(c.aliases)` defeated both and read the 25 MB cache once per pending row on every tick. */
export function liveHolderSql(column:string,kinds?:readonly string[]){
  const kind=kinds?` AND c.record->>'kind' IN (${kinds.map(value=>`'${value}'`).join(',')})`:'';
  const visible=`c.available AND c.record->>'stage'<>'ARCHIVED'${kind}`;
  return `(EXISTS(SELECT 1 FROM rockdev.climbing_cache c WHERE c.id=${column}::text AND ${visible})
    OR EXISTS(SELECT 1 FROM rockdev.climbing_cache c WHERE c.aliases @> ARRAY[${column}::text] AND ${visible}))`;
}

/** The system actor holds exactly the rights an import needs; everyone else
 * still goes through Platform. */
export const sourceImportAccess=(delegate:{check(input:{userId:string;applicationKey:string;permissionKey:string}):Promise<{allowed:boolean;reason?:unknown}>})=>({
  check:async(input:{userId:string;applicationKey:string;permissionKey:string})=>
    input.userId===SOURCE_IMPORT_ACTOR?{allowed:true}:delegate.check(input),
});

interface ImportRow{id:string;boulder_id:string;image_sha256:string;image_mime_type:string;image_width:number;image_height:number;
  upload_mutation_id:string;upload_id:string|null;photo_id:string|null;created_at:Date}
interface RestyleRow{import_id:string;source_photo_id:string;image_sha256:string;image_width:number;image_height:number;image_bytes:Buffer;upload_mutation_id:string;
  replacement_mutation_id:string;replacement_id:string|null;upload_id:string|null;created_at:Date;owner_moved?:boolean;source_geometry_correction?:boolean}
interface RestyledPhoto{photo_id:string;drawing_id:string;image_sha256:string;image_width:number;image_height:number}
interface LineRow{operation_id:string;batch_id:string;source_problem_id:string;markup:unknown;line_id:string|null;contribution_id:string|null;contribution_state:string|null;rejection_code:string|null}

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
    private readonly upload:{controlOrigin:string;rockdevOrigin:string},private readonly replacements?:RockdevPhotoReplacementService){}

  async tick(){
    await this.pool.query("SELECT rockdev.advance_source_topo_reset_replays()");
    // A cache gap or a media outage is recoverable. Reopen only retained
    // transient failures whose physical owner is present in a fresh replica;
    // keep the exact upload/line identities and audit the previous failure.
    if(this.photos.climbing)await this.pool.query(`WITH retry AS MATERIALIZED (
      SELECT i.id,i.failure_code,i.completed_at FROM rockdev.source_topo_imports i
      WHERE i.state='FAILED' AND i.failure_code IN ('boulder_unavailable','media_gateway_unavailable','upload_expired','drawing_unavailable')
        -- Each retry waits longer (1, 2, 4 … up to 60 minutes), so a row that keeps failing
        -- can't hold the window that fresh imports pass through.
        AND i.completed_at<clock_timestamp()-least(interval '60 minutes',interval '1 minute'*power(2,least(10,(SELECT count(*) FROM rockdev.audit_events e
          WHERE e.target_type='source_topo_import' AND e.target_id=i.id::text AND e.action='source_topo_import.retry'))))
        AND (i.failure_code<>'drawing_unavailable' OR (
          EXISTS(SELECT 1 FROM rockdev.drawing_documents d WHERE d.photo_id=i.photo_id AND d.state IN ('PENDING_PROVISION','ACTIVE'))
          AND NOT EXISTS(SELECT 1 FROM rockdev.source_topo_import_lines l JOIN rockdev.topo_line_contributions c ON c.id=l.contribution_id
            WHERE l.import_id=i.id AND c.state='REJECTED')))
        AND EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND ready
          AND refreshed_at>clock_timestamp()-interval '60 seconds')
        AND ${liveHolderSql('i.boulder_id',['BOULDER','CLIFF','SECTOR','AREA','REGION','ROUTE'])}
      ORDER BY i.completed_at,i.id LIMIT 5 FOR UPDATE OF i SKIP LOCKED
    ), audit AS (
      INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
      SELECT 'source-topo-importer','source_topo_import.retry','source_topo_import',id::text,
        jsonb_build_object('previousFailureCode',failure_code,'previousCompletedAt',completed_at,'reason','dependency_recovery')
      FROM retry RETURNING target_id
    ) UPDATE rockdev.source_topo_imports i SET state='PENDING',failure_code=NULL,completed_at=NULL
      FROM audit WHERE i.id::text=audit.target_id`);
    // An import whose holder the owner archived, and whose source page another import has since applied (Rockingest
    // re-delivered it onto the current boulder, cliff or sector), can never complete: it is retired, audited, never polled
    // again (2026-11-20: "never let something fail repeatedly"). Only on a fresh replica that still lists the archived holder,
    // so a cache gap retires nothing. An archived holder with no applied successor stays parked: a delivery may restore it.
    if(this.photos.climbing)await this.pool.query(`WITH superseded AS MATERIALIZED (
      SELECT i.id,(SELECT a.id FROM rockdev.source_topo_imports a WHERE a.state='APPLIED' AND a.id<>i.id AND a.source_id=i.source_id
          AND a.source_page=i.source_page ORDER BY a.completed_at DESC NULLS LAST,a.id LIMIT 1) applied_id
      FROM rockdev.source_topo_imports i
      WHERE i.state='PENDING' AND i.photo_id IS NULL
        AND EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND ready AND refreshed_at>clock_timestamp()-interval '60 seconds')
        AND EXISTS(SELECT 1 FROM rockdev.climbing_cache c WHERE c.id=i.boulder_id::text AND (NOT c.available OR c.record->>'stage'='ARCHIVED'))
        AND NOT ${liveHolderSql('i.boulder_id')}
        AND EXISTS(SELECT 1 FROM rockdev.source_topo_imports a WHERE a.state='APPLIED' AND a.id<>i.id AND a.source_id=i.source_id AND a.source_page=i.source_page)
      FOR UPDATE OF i SKIP LOCKED
    ), audit AS (
      INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
      SELECT 'source-topo-importer','source_topo_import.superseded','source_topo_import',id::text,
        jsonb_build_object('reason','holder_archived_source_page_applied_elsewhere','appliedImportId',applied_id)
      FROM superseded RETURNING target_id
    ) UPDATE rockdev.source_topo_imports i SET state='FAILED',failure_code='superseded_by_redelivery',completed_at=clock_timestamp()
      FROM audit WHERE i.id::text=audit.target_id`);
    // The image is read only for the upload that needs it (uploadPhoto): an import waiting on its drawing reads no bytes.
    const pending=(await this.pool.query<ImportRow>(`SELECT id,boulder_id,image_sha256,image_mime_type,image_width,image_height,
      upload_mutation_id,upload_id,photo_id,created_at FROM rockdev.source_topo_imports
      WHERE state='PENDING' AND (NOT $1::boolean OR (
        EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND ready
          AND refreshed_at>clock_timestamp()-interval '60 seconds')
        AND ${liveHolderSql('source_topo_imports.boulder_id')}))
      ORDER BY (SELECT count(*) FROM rockdev.audit_events e WHERE e.target_type='source_topo_import'
        AND e.target_id=source_topo_imports.id::text AND e.action='source_topo_import.retry'),created_at LIMIT 5`,[Boolean(this.photos.climbing)])).rows;
    let failure:unknown;
    for(const row of pending){
      try{await this.advance(row);}
      catch(error){
        // A withdrawn legacy owner must not hold every later canonical topo.
        // The replica filter runs before LIMIT; transport failures after that
        // snapshot remain retryable and cannot abort this admitted batch.
        if(!(error instanceof RockdevPhotoPolicyError)){failure??=error;continue;}
        await this.pool.query(`UPDATE rockdev.source_topo_imports SET state='FAILED',failure_code=$2,completed_at=clock_timestamp() WHERE id=$1`,[row.id,error.code]);
      }
    }
    if(this.replacements)await this.restyle(this.replacements);
    if(failure)throw failure;
  }

  /** Swaps an earlier import for the current look through the normal photo replacement.
   * Replacement conflicts mean "not ready yet", so the row simply waits for the next pass. */
  private async restyle(replacements:RockdevPhotoReplacementService){
    const rows=(await this.pool.query<RestyleRow>(`SELECT restyle.*,import.photo_id source_photo_id,
      coalesce(replacement.state IN ('AWAITING_UPLOAD','CANCELLED') AND replacement.candidate_photo_id IS NULL
        AND replacement.source_snapshot->>'boulderId'<>submission.boulder_id::text,false) owner_moved
      FROM rockdev.source_topo_restyles restyle
      JOIN rockdev.source_topo_imports import ON import.id=restyle.import_id
      LEFT JOIN rockdev.photo_replacements replacement ON replacement.id=restyle.replacement_id
      LEFT JOIN rockdev.protected_photos photo ON photo.id=import.photo_id
      LEFT JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      WHERE restyle.state='PENDING' AND import.state='APPLIED' ORDER BY restyle.created_at LIMIT 5`)).rows;
    let failure:unknown;
    for(const row of rows){
      // One row's trouble never holds up the others.
      try{await this.advanceRestyle(replacements,row);}
      catch(error){
        if(error instanceof SourcePhotoHasEditorWork){
          if(row.replacement_id){
            const draft=await replacements.read(SOURCE_IMPORT_ACTOR,row.replacement_id);
            if(draft.state==="AWAITING_UPLOAD"||draft.state==="REDRAWING")await replacements.cancel(SOURCE_IMPORT_ACTOR,row.replacement_id);
          }
          await this.failRestyle(row.import_id,"source_photo_has_editor_work");
        }else if(!(error instanceof RockdevPhotoPolicyError))failure??=error;
      }
    }
    if(failure)throw failure;
  }

  private async advanceRestyle(replacements:RockdevPhotoReplacementService,row:RestyleRow){
    if(row.owner_moved&&row.replacement_id){
      const mutationId=derivedUuid(`rockdev:source-topo-relocated:${row.import_id}:${row.replacement_id}`);
      const next=await replacements.restartRelocatedSource(SOURCE_IMPORT_ACTOR,row.replacement_id,mutationId);
      if(next.replacementId!==row.replacement_id){
        await this.pool.query(`UPDATE rockdev.source_topo_restyles SET replacement_id=$2,replacement_mutation_id=$3,
          upload_id=NULL,upload_mutation_id=$4 WHERE import_id=$1 AND replacement_id=$5 AND state='PENDING'`,
          [row.import_id,next.replacementId,mutationId,derivedUuid(`rockdev:source-topo-relocated-upload:${next.replacementId}`),row.replacement_id]);
        return;
      }
    }
    const replacementId=row.replacement_id??(await replacements.begin(SOURCE_IMPORT_ACTOR,row.source_photo_id,
      {mutationId:row.replacement_mutation_id},undefined,row.source_geometry_correction)).replacementId;
    if(!row.replacement_id)await this.pool.query('UPDATE rockdev.source_topo_restyles SET replacement_id=$2 WHERE import_id=$1',[row.import_id,replacementId]);
    let draft=await replacements.read(SOURCE_IMPORT_ACTOR,replacementId);
    if(draft.state==="CANCELLED"){await this.failRestyle(row.import_id,"replacement_cancelled");return;}
    if(draft.state==="AWAITING_UPLOAD"){
      const request={mutationId:row.upload_mutation_id,fileName:`source-topo-${row.import_id}.jpg`,byteSize:row.image_bytes.length,mimeType:"image/jpeg" as const,
        sha256:row.image_sha256,width:row.image_width,height:row.image_height,capturedAt:row.created_at.toISOString()};
      let uploadId=row.upload_id;
      if(!uploadId){
        const intent=await replacements.uploadIntent(SOURCE_IMPORT_ACTOR,replacementId,request);
        await this.send(intent,row.image_bytes);
        uploadId=intent.uploadId;
        await this.pool.query('UPDATE rockdev.source_topo_restyles SET upload_id=$2 WHERE import_id=$1',[row.import_id,uploadId]);
      }
      await this.photos.completeUpload(SOURCE_IMPORT_ACTOR,uploadId,{});
      return;
    }
    if(draft.state==="REDRAWING"){
      if(!draft.candidateDrawingId)draft=await replacements.prepare(SOURCE_IMPORT_ACTOR,replacementId);
      // A recording must bind the operation that created its line, so it takes the new line's mutation id.
      for(const problem of draft.problems)if(problem.candidateProblemId)await this.pool.query(`UPDATE rockdev.source_topo_restyle_lines restyle SET candidate_line_id=line.id,operation_id=line.mutation_id
        FROM rockdev.topo_lines line WHERE line.id=$3 AND restyle.import_id=$1 AND restyle.source_line_id=$2 AND restyle.contribution_id IS NULL`,[row.import_id,problem.sourceProblemId,problem.candidateProblemId]);
      const lines=(await this.pool.query<LineRow>(`SELECT line.operation_id,line.batch_id,line.source_line_id source_problem_id,line.markup,line.candidate_line_id line_id,line.contribution_id,
        contribution.state::text contribution_state,contribution.rejection_code FROM rockdev.source_topo_restyle_lines line
        LEFT JOIN rockdev.topo_line_contributions contribution ON contribution.id=line.contribution_id WHERE line.import_id=$1`,[row.import_id])).rows;
      if(lines.some(line=>!line.line_id))return;
      if(lines.some(line=>!line.contribution_id)){await this.drawLines({id:row.import_id},draft.candidatePhotoId!,lines,"source_topo_restyle_lines");return;}
      if(lines.some(line=>line.contribution_state==="RECEIVED"||line.contribution_state==="LAYER_PENDING"))return;
      const rejected=lines.find(line=>line.contribution_state==="REJECTED");
      if(rejected){await replacements.cancel(SOURCE_IMPORT_ACTOR,replacementId);await this.failRestyle(row.import_id,rejected.rejection_code??"native_replay_rejected");return;}
      const key=`drawing-revision:source-import-restyled:${row.import_id}`;
      await this.pool.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',$1::uuid,jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,'reason','OFFLINE_MARKUP_APPLIED','idempotencyKey',$3::text)
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile' AND payload->>'idempotencyKey'=$3::text)`,[draft.candidateDrawingId,SOURCE_IMPORT_ACTOR,key]);
    }
    if(draft.state==="REDRAWING"||draft.state==="PUBLISHING"||draft.state==="CATALOG_PUBLISHED")draft=await replacements.confirm(SOURCE_IMPORT_ACTOR,replacementId,undefined as never);
    if(draft.state==="COMPLETED"){
      // Canonical problem identities survive replacement. Only the retired
      // standalone installation needs its historical source-binding migration.
      const client=await this.pool.connect();
      try{
        await client.query("BEGIN");
        for(const problem of this.photos.climbing?[]:draft.problems){
          if(!problem.candidateProblemId)continue;
          // Later source updates read the problem record under the id the binding names.
          await client.query(`INSERT INTO rockdev.undrawn_problems(id,boulder_id,name,description,grade,created_by,local_edit_at,last_editor_id,drawing_document_id)
            SELECT $2::uuid,boulder_id,name,description,grade,created_by,local_edit_at,last_editor_id,$3::uuid FROM rockdev.undrawn_problems WHERE id=$1
            ON CONFLICT(id) DO NOTHING`,[problem.sourceProblemId,problem.candidateProblemId,draft.candidateDrawingId]);
          await client.query(`UPDATE rockdev.undrawn_problems SET archived_at=coalesce(archived_at,clock_timestamp()),updated_at=clock_timestamp() WHERE id=$1`,[problem.sourceProblemId]);
          await client.query(`UPDATE rockdev.catalog_source_bindings SET record_id=$2,updated_at=clock_timestamp()
            WHERE record_id=$1 AND record_kind='PROBLEM'`,[problem.sourceProblemId,problem.candidateProblemId]);
        }
        await client.query(`UPDATE rockdev.source_topo_restyles SET state='APPLIED',completed_at=clock_timestamp() WHERE import_id=$1`,[row.import_id]);
        // Problems the replaced photo lacked are drawn on the new one by the import itself.
        await client.query(`UPDATE rockdev.source_topo_imports SET state='PENDING',failure_code=NULL,completed_at=NULL WHERE id=$1
          AND EXISTS(SELECT 1 FROM rockdev.source_topo_import_lines WHERE import_id=$1 AND line_id IS NULL)`,[row.import_id]);
        await client.query("COMMIT");
      }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
      finally{client.release();}
    }
  }

  private async failRestyle(importId:string,code:string){
    await this.pool.query(`UPDATE rockdev.source_topo_restyles SET state='FAILED',failure_code=$2,completed_at=clock_timestamp() WHERE import_id=$1`,[importId,code]);
  }

  private async send(intent:{uploadUrl:string;requiredHeaders:Record<string,string>},bytes:Buffer){
    const target=new URL(intent.uploadUrl);
    const response=await fetch(`${this.upload.controlOrigin}${target.pathname}${target.search}`,{method:"PUT",redirect:"error",
      headers:{...intent.requiredHeaders,origin:this.upload.rockdevOrigin},body:bytes,signal:AbortSignal.timeout(60_000)});
    if(!response.ok)throw new Error(`Source topo upload was refused: ${response.status}`);
  }

  private async advance(row:ImportRow){
    const restyled=(await this.pool.query<RestyledPhoto>(`SELECT replacement.candidate_photo_id photo_id,replacement.candidate_drawing_id drawing_id,
      restyle.image_sha256,restyle.image_width,restyle.image_height FROM rockdev.source_topo_restyles restyle
      JOIN rockdev.photo_replacements replacement ON replacement.id=restyle.replacement_id
      WHERE restyle.import_id=$1 AND restyle.state='APPLIED' AND replacement.state='COMPLETED'`,[row.id])).rows[0];
    const photoId=restyled?.photo_id??row.photo_id??await this.uploadPhoto(row);
    if(!photoId)return;
    const lines=restyled?await this.lateLines(row.id,restyled):await this.lines(row.id);
    if(restyled&&!await this.retireCrops(row.id,restyled.drawing_id,lines))return;
    for(const line of lines.filter(item=>!item.line_id)){
      const problem=this.photos.climbing?{revision:(await this.photos.climbing.cached(line.source_problem_id)).record.revision}:
        (await this.pool.query<{revision:string}>('SELECT revision FROM rockdev.undrawn_problems WHERE id=$1',[line.source_problem_id])).rows[0];
      if(!problem)throw new RockdevPhotoPolicyError("line_not_found","The imported problem is not available");
      const created=await this.topos.attachSourceProblem(SOURCE_IMPORT_ACTOR,line.source_problem_id,photoId,line.operation_id,Number(problem.revision));
      await this.pool.query('UPDATE rockdev.source_topo_import_lines SET line_id=$2 WHERE operation_id=$1',[line.operation_id,created.lineId]);
      line.line_id=created.lineId;
    }
    if(!restyled&&lines.some(line=>!line.contribution_id)){
      const linked=await this.linkRedeliveries(row.id);
      if(linked==="wait")return;
      if(linked==="linked")return;
    }
    if(lines.some(line=>!line.contribution_id)){
      await this.drawLines(row,photoId,lines);
      return;
    }
    if(lines.some(line=>line.contribution_state==="RECEIVED"||line.contribution_state==="LAYER_PENDING"))return;
    const rejected=lines.find(line=>line.contribution_state==="REJECTED");
    if(rejected){
      await this.pool.query(`UPDATE rockdev.source_topo_imports SET state='FAILED',failure_code=$2,completed_at=clock_timestamp()
        WHERE id=$1 AND state='PENDING' AND EXISTS (SELECT 1 FROM rockdev.source_topo_import_lines
          WHERE import_id=$1 AND contribution_id=$3 FOR UPDATE)`,[row.id,rejected.rejection_code??"native_replay_rejected",rejected.contribution_id]);
      return;
    }
    await this.finish(row.id,lines[0]!.line_id!,restyled?`late:${lines.length}`:lines.length);
  }

  /** Other crops of the boulder this import's photo replaced: once the new photo is in,
   * they are archived and their problems drawn on it. Each is checked again first; if a
   * person has worked on one since, the import stops there and their work stands.
   * Returns false while the archive has to wait (someone has the topo open). */
  private async retireCrops(importId:string,candidateDrawingId:string,lines:LineRow[]){
    const open=lines.filter(line=>!line.line_id).map(line=>line.source_problem_id);
    if(!open.length)return true;
    const source=(await this.pool.query<{source_id:string}>('SELECT source_id FROM rockdev.source_topo_imports WHERE id=$1',[importId])).rows[0]!;
    const own=new Set((await this.pool.query<{problem_id:string}>(`SELECT source_problem_id problem_id FROM rockdev.source_topo_import_lines WHERE import_id=$1
      UNION SELECT line.canonical_problem_id FROM rockdev.source_topo_restyle_lines restyle JOIN rockdev.topo_lines line ON line.id=restyle.source_line_id
      WHERE restyle.import_id=$1`,[importId])).rows.map(row=>row.problem_id));
    const crops=(await this.pool.query<{drawing_id:string;photo_id:string}>(`SELECT DISTINCT document.id drawing_id,document.photo_id
      FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
      WHERE line.canonical_problem_id=ANY($1::text[]) AND line.state='ACTIVE' AND line.archived_at IS NULL
        AND document.state<>'ARCHIVED' AND document.archived_at IS NULL AND document.id<>$2::uuid`,[open,candidateDrawingId])).rows;
    for(const crop of crops){
      const client=await this.pool.connect();
      let ours=false;
      try{
        ours=Boolean(await sourcePhotoImport(client,source.source_id,crop.photo_id));
        const onPhoto=(await client.query<{problem_id:string|null;touched:boolean}>(`SELECT line.canonical_problem_id problem_id,
            EXISTS(SELECT 1 FROM rockdev.topo_line_contributions c WHERE c.line_id=line.id AND NOT c.source_import) touched
          FROM rockdev.topo_lines line WHERE line.drawing_document_id=$1 AND line.state='ACTIVE' AND line.archived_at IS NULL`,[crop.drawing_id])).rows;
        ours&&=!onPhoto.some(line=>line.touched||!line.problem_id||!own.has(line.problem_id));
      }finally{client.release();}
      if(!ours){
        await this.pool.query(`UPDATE rockdev.source_topo_imports SET state='FAILED',failure_code='retired_photo_changed',completed_at=clock_timestamp() WHERE id=$1`,[importId]);
        return false;
      }
      try{
        await this.topos.archiveTopo(SOURCE_IMPORT_ACTOR,crop.drawing_id,{mutationId:derivedUuid(`rockdev:source-topo-retire:${importId}:${crop.drawing_id}`),
          reason:'Replaced by a newer photo from the same source'});
        // The photo goes with its topo, as a replaced photo does: otherwise it stays listed with no drawing.
        await this.pool.query(`UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,
            archive_reason='Replaced by a newer photo from the same source'
          WHERE id=(SELECT submission_id FROM rockdev.protected_photos WHERE id=$1) AND archived_at IS NULL`,[crop.photo_id,SOURCE_IMPORT_ACTOR]);
      }catch(error){
        // Someone has the topo open: the import waits for them to leave.
        if(error instanceof RockdevPhotoPolicyError&&(error.code==='archive_conflict'||error.code==='field_locked'))return false;
        throw error;
      }
    }
    return true;
  }

  /** A line can reach an import after its photo was swapped for the current look.
   * It belongs on the photo that replaced it, drawn the way that photo's lines are. */
  private async lateLines(importId:string,restyled:RestyledPhoto){
    const current=new Set((await this.pool.query<{id:string}>('SELECT id FROM rockdev.topo_lines WHERE drawing_document_id=$1',[restyled.drawing_id])).rows.map(line=>line.id));
    const lines=(await this.lines(importId)).filter(line=>!line.line_id||current.has(line.line_id));
    for(const line of lines.filter(item=>!item.contribution_id)){
      const strokes=RockdevOfflineMarkupV1Schema.parse(line.markup).strokes.map(stroke=>stroke.points);
      line.markup=sourceMarkup(restyled.image_sha256,restyled.image_width,restyled.image_height,strokes[0]!,strokes);
      await this.pool.query('UPDATE rockdev.source_topo_import_lines SET markup=$2::jsonb WHERE operation_id=$1',[line.operation_id,JSON.stringify(line.markup)]);
    }
    return lines;
  }

  private async lines(importId:string){
    return (await this.pool.query<LineRow>(`SELECT line.operation_id,line.batch_id,line.source_problem_id,line.markup,line.line_id,line.contribution_id,
      contribution.state::text contribution_state,contribution.rejection_code
      FROM rockdev.source_topo_import_lines line
      LEFT JOIN rockdev.topo_line_contributions replay ON replay.source_reset_replay_of=line.contribution_id
      LEFT JOIN rockdev.topo_line_contributions contribution ON contribution.id=coalesce(replay.id,line.contribution_id)
      WHERE line.import_id=$1 ORDER BY line.source_label`,[importId])).rows;
  }

  private async uploadPhoto(row:ImportRow):Promise<string|undefined>{
    // An expired intent is retained evidence. Allocate the next deterministic
    // attempt only after the photo service has resolved that intent as EXPIRED.
    // A cancelled, rejected or possibly completed upload is never replaced here.
    const nextMutation=derivedUuid('source-topo-upload-renew:'+row.upload_mutation_id);
    const renewed=await this.pool.query(`WITH expired AS MATERIALIZED (
      SELECT i.id,u.id upload_id,u.mutation_id FROM rockdev.source_topo_imports i
      JOIN rockdev.photo_upload_intents u ON u.mutation_id=i.upload_mutation_id AND u.uploader_user_id=$3
      WHERE i.id=$1 AND i.photo_id IS NULL AND i.upload_mutation_id=$2 AND u.state='EXPIRED'
        AND (i.upload_id IS NULL OR i.upload_id=u.id) FOR UPDATE OF i
    ), audit AS (
      INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
      SELECT 'source-topo-importer','source_topo_import.upload_renew','source_topo_import',id::text,
        jsonb_build_object('expiredUploadId',upload_id,'previousMutationId',mutation_id,'nextMutationId',$4::text)
      FROM expired RETURNING target_id
    ) UPDATE rockdev.source_topo_imports i SET upload_id=NULL,upload_mutation_id=$4::uuid
      FROM audit WHERE i.id::text=audit.target_id RETURNING i.id`,[row.id,row.upload_mutation_id,SOURCE_IMPORT_ACTOR,nextMutation]);
    if(renewed.rowCount)return undefined;
    const bytes=(await this.pool.query<{image_bytes:Buffer}>('SELECT image_bytes FROM rockdev.source_topo_imports WHERE id=$1',[row.id])).rows[0]?.image_bytes;
    if(!bytes)return undefined;
    const request={mutationId:row.upload_mutation_id,fileName:`source-topo-${row.id}.jpg`,byteSize:bytes.length,
      mimeType:row.image_mime_type as "image/jpeg",sha256:row.image_sha256,width:row.image_width,height:row.image_height,capturedAt:row.created_at.toISOString()};
    let uploadId=row.upload_id;
    if(!uploadId){
      const intent=await this.photos.createUploadIntent(SOURCE_IMPORT_ACTOR,row.boulder_id,request);
      await this.send(intent,bytes);
      uploadId=intent.uploadId;
      await this.pool.query('UPDATE rockdev.source_topo_imports SET upload_id=$2 WHERE id=$1',[row.id,uploadId]);
    }
    const completed=await this.photos.completeUpload(SOURCE_IMPORT_ACTOR,uploadId,{});
    await this.pool.query('UPDATE rockdev.source_topo_imports SET photo_id=$2 WHERE id=$1',[row.id,completed.photoId]);
    return completed.photoId;
  }

  /** A repeated delivery of a page binds to the line an earlier import of it drew (planning does so while that line has
   * no ink yet). The line's recording belongs to the earlier operation, and the recording guard requires exactly that,
   * so the repeat never records again: it links the earlier contribution. A changed source line never overwrites the
   * drawn one (a person's work always stands, and the same image has no restyle): the drawn line is kept and the
   * difference is audited for review. Returns "linked" after linking (the next pass finishes the import), "wait" while
   * the earlier import is still drawing, "none" when no line is a repeat. Live 2026-11-19: two repeats failed the
   * guard on every pass (lines cf677ac4, b9f8d173). */
  private async linkRedeliveries(importId:string):Promise<"linked"|"wait"|"none">{
    const client:PoolClient=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const rows=(await client.query<{operation_id:string;line_id:string;earlier_operation:string|null;earlier_line:boolean;
        earlier_contribution:string|null;earlier_state:string|null;same:boolean|null;person:boolean}>(`
        SELECT n.operation_id,n.line_id,line.mutation_id::text earlier_operation,o.operation_id IS NOT NULL earlier_line,
          o.contribution_id::text earlier_contribution,c.state::text earlier_state,o.markup=n.markup same,
          EXISTS(SELECT 1 FROM rockdev.topo_line_contributions h WHERE h.line_id=line.id AND NOT h.source_import) person
        FROM rockdev.source_topo_import_lines n JOIN rockdev.topo_lines line ON line.id=n.line_id
        LEFT JOIN LATERAL (SELECT e.operation_id,e.contribution_id,e.markup FROM rockdev.source_topo_import_lines e WHERE e.operation_id=line.mutation_id
          UNION ALL SELECT e.operation_id,e.contribution_id,e.markup FROM rockdev.source_topo_restyle_lines e WHERE e.operation_id=line.mutation_id LIMIT 1) o ON true
        LEFT JOIN rockdev.topo_line_contributions c ON c.id=o.contribution_id
        WHERE n.import_id=$1 AND n.contribution_id IS NULL AND line.mutation_id IS DISTINCT FROM n.operation_id
        ORDER BY n.operation_id FOR UPDATE OF n`,[importId])).rows;
      if(!rows.length){await client.query("ROLLBACK");return "none";}
      if(rows.some(r=>r.earlier_line&&!r.earlier_contribution)){await client.query("ROLLBACK");return "wait";}
      const foreign=rows.find(r=>!r.earlier_line);
      if(foreign){
        // The line was not drawn by an import: it is someone's own line. Keep it; nothing is recorded over it.
        await client.query(`UPDATE rockdev.source_topo_imports SET state='FAILED',failure_code='existing_line_kept',completed_at=clock_timestamp() WHERE id=$1 AND state='PENDING'`,[importId]);
        await client.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail) VALUES('source-topo-importer','source_topo_import.line_kept',
          'source_topo_import',$1,jsonb_build_object('operationId',$2::text,'lineId',$3::text,'lineOperationId',$4::text,'reason','LINE_NOT_IMPORTED'))`,
          [importId,foreign.operation_id,foreign.line_id,foreign.earlier_operation]);
        await client.query("COMMIT");return "wait";
      }
      for(const r of rows){
        await client.query('UPDATE rockdev.source_topo_import_lines SET contribution_id=$2::uuid WHERE operation_id=$1 AND contribution_id IS NULL',[r.operation_id,r.earlier_contribution]);
        await client.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail) VALUES('source-topo-importer',$2,'source_topo_import',$1,
          jsonb_build_object('operationId',$3::text,'lineId',$4::text,'earlierOperationId',$5::text,'contributionId',$6::text,'contributionState',$7::text,
            'reason',CASE WHEN $8::boolean THEN 'SAME_MARKUP' WHEN $9::boolean THEN 'PERSON_EDITED' ELSE 'SOURCE_CHANGED' END))`,
          [importId,r.same?'source_topo_import.redelivery_linked':'source_topo_import.line_kept',r.operation_id,r.line_id,r.earlier_operation,r.earlier_contribution,r.earlier_state,Boolean(r.same),r.person]);
      }
      await client.query("COMMIT");return "linked";
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  /** The drawing session opens asynchronously after the first problem is attached.
   * Recordings are written once every route layer and a verified base exist. */
  private async drawLines(row:{id:string},photoId:string,lines:LineRow[],table:"source_topo_import_lines"|"source_topo_restyle_lines"="source_topo_import_lines"){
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
        await client.query("ROLLBACK");
        // A drawing that failed or was archived never becomes drawable: the import stops waiting on it (it was polled every
        // 15 s since 11-18) and the retry above reopens it, with its backoff, once the photo has a provisioned drawing again.
        if(table==="source_topo_import_lines"&&states.length===lines.length&&states.some(state=>state.document_state==="FAILED"||state.document_state==="ARCHIVED"))
          await this.pool.query(`WITH failed AS (UPDATE rockdev.source_topo_imports SET state='FAILED',failure_code='drawing_unavailable',completed_at=clock_timestamp()
              WHERE id=$1 AND state='PENDING' RETURNING id)
            INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
            SELECT 'source-topo-importer','source_topo_import.drawing_unavailable','source_topo_import',id::text,
              jsonb_build_object('documentStates',$2::jsonb) FROM failed`,[row.id,JSON.stringify([...new Set(states.map(state=>state.document_state))])]);
        return;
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
      for(const line of lines.filter(item=>!item.contribution_id)){
        const operation={kind:"TOPO_MARKUP",operationId:line.operation_id,photo:{referenceKind:"PHOTO",photoId},markup:RockdevOfflineMarkupV1Schema.parse(line.markup)};
        const digest=sha256(canonicalJson(operation));
        const payload={schemaVersion:12,contract:"topomare.rockdev.offline-sync.v12",source:"SOURCE_TOPO_IMPORT",operations:[operation]};
        await client.query(`INSERT INTO rockdev.offline_sync_batches_v9(batch_id,actor_user_id,device_id,request_sha256,payload,created_at,schema_version)
          VALUES($1,$2,$3,$4,$5::jsonb,clock_timestamp(),12) ON CONFLICT(batch_id) DO NOTHING`,
        [line.batch_id,SOURCE_IMPORT_ACTOR,SOURCE_IMPORT_DEVICE,sha256(canonicalJson(payload)),JSON.stringify(payload)]);
        const bytes=offlineMarkupRecording(operation.markup,{dashed:true}),recording=sha256(bytes);
        const contribution=derivedUuid(`rockdev:source-topo:${line.operation_id}`);
        await client.query(`INSERT INTO rockdev.offline_markup_operations_v9(actor_user_id,operation_id,batch_id,request_sha256) VALUES($1,$2,$3,$4)`,
          [SOURCE_IMPORT_ACTOR,line.operation_id,line.batch_id,digest]);
        await client.query(`INSERT INTO rockdev.offline_markup_recordings_v9
          (actor_user_id,operation_id,batch_id,request_sha256,photo_id,line_id,contribution_id,base_revision_id,sha256,byte_size,mime_type,bytes)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'application/x-drawpile-recording',$11)`,
        [SOURCE_IMPORT_ACTOR,line.operation_id,line.batch_id,digest,photoId,line.line_id,contribution,first.revision_id,recording,bytes.length,bytes]);
        await client.query(`INSERT INTO rockdev.topo_line_contributions
          (id,line_id,actor_user_id,device_id,journal_operation_id,base_session_ulid,base_reset_start_id,base_history_position,
            background_pixel_sha256,recording_sha256,state,source_import)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'LAYER_PENDING',true)`,
        [contribution,line.line_id,SOURCE_IMPORT_ACTOR,SOURCE_IMPORT_DEVICE,line.operation_id,first.session,first.cut_reset,first.cut_position,first.background,recording]);
        await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
          VALUES('drawpile.topo_contribution.replay',$1,jsonb_build_object('drawingDocumentId',$2::uuid,'lineId',$3::uuid,
            'contributionId',$1::uuid,'idempotencyKey','drawpile-contribution:'||$1::text))`,[contribution,first.document_id,line.line_id]);
        await client.query(`UPDATE rockdev.${table} SET contribution_id=$2 WHERE operation_id=$1`,[line.operation_id,contribution]);
      }
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  /** The import is finished when a verified revision has captured the ink. */
  private async finish(importId:string,lineId:string,count:number|string){
    const document=(await this.pool.query<{id:string}>('SELECT drawing_document_id id FROM rockdev.topo_lines WHERE id=$1',[lineId])).rows[0]!;
    const key=`drawing-revision:source-import-applied:${importId}:${count}`;
    await this.pool.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
      SELECT 'drawing.revision.reconcile',$1::uuid,jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,
        'reason','OFFLINE_MARKUP_APPLIED','idempotencyKey',$3::text)
      WHERE NOT EXISTS(SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile' AND payload->>'idempotencyKey'=$3::text)`,
    [document.id,SOURCE_IMPORT_ACTOR,key]);
    await this.pool.query(`UPDATE rockdev.source_topo_imports SET state='APPLIED',completed_at=clock_timestamp()
      WHERE id=$1 AND EXISTS(SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile' AND payload->>'idempotencyKey'=$2::text AND delivered_at IS NOT NULL)`,[importId,key]);
  }
}

const FeedSchema=z.object({items:z.array(z.object({sequence:z.number().int().positive(),sourceId:z.string().uuid(),sourceDocumentId:z.string().uuid(),
  imageSha256:z.string().regex(/^[a-f0-9]{64}$/u),mimeType:z.literal("image/jpeg"),width:z.number().int().min(1),height:z.number().int().min(1),
  page:z.number().int().min(1),citation:z.string().min(1).max(2000),
  lines:z.array(z.object({sourceSubjectId:z.string().min(1),label:z.string().min(1).max(100),
    points:z.array(z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)})).min(2).max(1024)})).min(1),
  imageBase64:z.string().min(1),provisional:z.boolean().optional()})).max(5)});
type InboxLine=z.infer<typeof FeedSchema>["items"][number]["lines"][number]&{strokes?:{x:number;y:number}[][];canonicalClimbId?:string;mediaOwnerId?:string};
type SourceProblem={id:string;boulder_id:string|null;drawing_document_id:string|null;archived_at:Date|null};

async function sourceProblem(client:PoolClient,sourceId:string,subjectId:string,canonical?:Pick<InboxLine,'canonicalClimbId'|'mediaOwnerId'>):Promise<SourceProblem|undefined>{
  if(!await climbingCacheConfigured(client))return (await client.query<SourceProblem>(`
    SELECT problem.id,problem.boulder_id,problem.drawing_document_id,problem.archived_at
    FROM rockdev.catalog_source_bindings binding JOIN rockdev.undrawn_problems problem ON problem.id=binding.record_id
    WHERE binding.source_id=$1 AND binding.source_subject_id=$2 AND binding.record_kind='PROBLEM'
      AND binding.withdrawn_at IS NULL FOR UPDATE OF problem`,[sourceId,subjectId])).rows[0];
  if(!(await client.query(`SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND ready
    AND refreshed_at>clock_timestamp()-interval '60 seconds'`)).rowCount)
    throw new ClimbingTransportError(503,'climbing_replica_pending');
  // A line waits, pass after pass, until its problem is delivered and placed on a boulder. Locking the problem's cache
  // row to find that it still is not wrote a row lock each time (11-10: ~15 aborted lock-only transactions a minute),
  // so the problem is read first and locked, and read again under the lock, only when it can be used.
  const lookup=async(lock:boolean)=>(await client.query<SourceProblem>(`
    SELECT problem.id,parent.id boulder_id,
      NULL::uuid drawing_document_id,
      CASE WHEN NOT problem.available OR problem.record->>'stage'='ARCHIVED' THEN problem.updated_at END archived_at
    FROM rockdev.climbing_cache problem LEFT JOIN rockdev.climbing_media_bindings parent
      ON parent.canonical_id=coalesce($3::text,problem.record->>'parentId') AND parent.id::text=parent.canonical_id
    -- Current source climbs have a physical rock parent; historical records
    -- retain their original parent binding until the producer replaces them.
    WHERE problem.record->>'kind' IN ('PROBLEM','ROUTE','PITCH')
      AND (CASE WHEN $2::text IS NULL THEN problem.record->'sources' @> $1::jsonb ELSE problem.id=$2 END)
      AND (parent.canonical_id=problem.record->>'parentId' OR parent.canonical_id IN
        (problem.record#>>'{climb,sectorId}',problem.record#>>'{climb,areaId}',problem.record#>>'{climb,regionId}'))
    ORDER BY problem.id LIMIT 2${lock?' FOR SHARE OF problem':''}`,[JSON.stringify([{sourceId,subjectId}]),canonical?.canonicalClimbId??null,canonical?.mediaOwnerId??null])).rows;
  // Conflicting source identity is not permission to pick an arbitrary route.
  const unique=(matches:SourceProblem[])=>{if(matches.length>1)throw new ClimbingTransportError(409,'ambiguous_source_problem');return matches[0];};
  const seen=unique(await lookup(false));
  return seen?.boulder_id?unique(await lookup(true)):seen;
}

/** A line the width of what a person draws by default on this size of photo. */
export function sourceMarkup(sha:string,width:number,height:number,points:InboxLine["points"],strokes?:InboxLine['strokes']){
  const short=Math.min(width,height),pixels=Math.round(1.25*Math.max(8,Math.min(20,Math.round(short*0.005))));
  return RockdevOfflineMarkupV1Schema.parse({schemaVersion:1,contract:"topomare.rockdev.offline-markup.v1",image:{sha256:sha,width,height},
    strokes:(strokes??[points]).map(points=>({colour:"YELLOW",widthFraction:Math.min(0.05,Math.max(0.001,pixels/short)),points}))});
}

/** Takes what RockDB passes on and turns each line into an import once its problem exists. */
export class SourceTopoFeed{
  constructor(private readonly pool:DatabasePool,private readonly origin:string,private readonly token:string){}
  async receive(){
    if(await climbingCacheConfigured(this.pool))return receiveCanonicalTopo(this.pool,this.origin,this.token);
    const state=(await this.pool.query<{after_sequence:string}>("SELECT after_sequence FROM rockdev.source_topo_feed_state")).rows[0]!;
    const response=await fetch(`${this.origin.replace(/\/$/u,"")}/v1/rockdev-projections/source-topos?after=${state.after_sequence}&limit=1`,
      {headers:{authorization:`Bearer ${this.token}`},redirect:"error",signal:AbortSignal.timeout(60_000)});
    if(!response.ok)throw new Error(`Source topo feed refused: ${response.status}`);
    const {items}=FeedSchema.parse(await response.json());
    for(const item of items){
      await this.pool.query(`INSERT INTO rockdev.source_topo_inbox(sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes,provisional)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) ON CONFLICT(sequence) DO NOTHING`,
      [item.sequence,item.sourceId,item.sourceDocumentId,item.imageSha256,item.width,item.height,item.page,item.citation,JSON.stringify(item.lines),Buffer.from(item.imageBase64,"base64"),item.provisional??false]);
      await this.pool.query("UPDATE rockdev.source_topo_feed_state SET after_sequence=greatest(after_sequence,$1)",[item.sequence]);
    }
    return items.length;
  }
  async admit(){
    const rows=(await this.pool.query<{sequence:string;source_id:string;image_sha256:string;width:number;height:number;page:number;citation:string;lines:InboxLine[];provisional:boolean}>(`
      SELECT sequence::text,source_id,image_sha256,width,height,page,citation,lines,provisional FROM rockdev.source_topo_inbox inbox
      WHERE (SELECT count(*) FROM rockdev.source_topo_inbox_lines done WHERE done.sequence=inbox.sequence)<jsonb_array_length(inbox.lines)
      ORDER BY sequence LIMIT 50`)).rows;
    for(const row of rows){
      // A photo waits while an earlier replacement on its boulder is still under way,
      // so it can replace that boulder's photo too rather than land beside it.
      // A provisional original never replaces a photo: it only shows problems that have none yet.
      const canonical=row.lines.every(line=>Boolean(line.canonicalClimbId&&line.mediaOwnerId));
      if(canonical&&await this.superseded(row))continue;
      if(!row.provisional&&(canonical||!await climbingCacheConfigured(this.pool))&&await this.replace(row,canonical)==="wait")continue;
      for(const line of row.lines){
      const client=await this.pool.connect();
      try{
        await client.query("BEGIN");
        if((await client.query("SELECT 1 FROM rockdev.source_topo_inbox_lines WHERE sequence=$1 AND source_subject_id=$2",[row.sequence,line.sourceSubjectId])).rowCount){await client.query("ROLLBACK");continue;}
        const problem=await sourceProblem(client,row.source_id,line.sourceSubjectId,line);
        if(!problem||!problem.boulder_id){await client.query("ROLLBACK");continue;} // Not delivered or not placed on a boulder yet.
        if(problem.drawing_document_id||problem.archived_at){
          // Someone drew or removed this problem. Their work always stands.
          await client.query("INSERT INTO rockdev.source_topo_inbox_lines(sequence,source_subject_id,outcome) VALUES($1,$2,'ALREADY_DRAWN')",[row.sequence,line.sourceSubjectId]);
          await client.query("COMMIT");continue;
        }
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rocksuite:source-view:${row.image_sha256}`]);
        // A later delivery of a photo the boulder already has adds its new lines to that photo:
        // the one an earlier import put there, or that replaced an earlier crop with it.
        const keptView=(await client.query<{photo_id:string;replacement:boolean}>(`SELECT photo.id photo_id,
            EXISTS(SELECT 1 FROM rockdev.photo_replacements applied WHERE applied.candidate_photo_id=photo.id AND applied.state='COMPLETED') replacement
            FROM rockdev.source_topo_imports i
            LEFT JOIN rockdev.source_topo_restyles r ON r.import_id=i.id
            LEFT JOIN rockdev.photo_replacements pr ON pr.id=r.replacement_id AND pr.state='COMPLETED' AND r.state='APPLIED'
            JOIN rockdev.protected_photos photo ON photo.id=CASE WHEN r.import_id IS NULL THEN i.photo_id ELSE pr.candidate_photo_id END
            JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
          WHERE i.boulder_id=$2::uuid AND i.image_sha256=$3 AND $1::text IS NOT NULL AND submission.archived_at IS NULL AND photo.publication_state='ACTIVE'
          ORDER BY (SELECT count(*) FROM rockdev.topo_lines l JOIN rockdev.drawing_documents d ON d.id=l.drawing_document_id
            WHERE d.photo_id=photo.id AND l.state='ACTIVE' AND l.archived_at IS NULL) DESC,photo.id LIMIT 1`,[row.source_id,problem.boulder_id,row.image_sha256])).rows[0];
        const kept=keptView?.photo_id??null;
        const importId=derivedUuid(line.canonicalClimbId?`rocksuite:source-view:${row.image_sha256}:${problem.boulder_id}${keptView?.replacement?`:${kept}`:""}`:
          `rockdev:source-topo-import:${row.source_id}:${row.image_sha256}:${problem.boulder_id}`);
        const existing=kept&&line.canonicalClimbId?(await client.query<{id:string;ink:boolean;human:boolean}>(`SELECT l.id,
          coalesce((r.verification_result#>>ARRAY['activeLinePixelCounts',l.id::text])::bigint,0)>0 ink,
          EXISTS(SELECT 1 FROM rockdev.topo_line_contributions c WHERE c.line_id=l.id AND NOT c.source_import) human
          FROM rockdev.topo_lines l JOIN rockdev.drawing_documents d ON d.id=l.drawing_document_id
          LEFT JOIN rockdev.drawing_revisions r ON r.id=d.latest_verified_revision_id
          WHERE d.photo_id=$1 AND l.canonical_problem_id=$2 AND l.state='ACTIVE' AND l.archived_at IS NULL
            AND d.state<>'ARCHIVED' AND d.archived_at IS NULL LIMIT 1`,[kept,problem.id])).rows[0]:undefined;
        if(existing&&(existing.ink||existing.human)){
          await client.query("INSERT INTO rockdev.source_topo_inbox_lines(sequence,source_subject_id,outcome) VALUES($1,$2,'ALREADY_DRAWN')",[row.sequence,line.sourceSubjectId]);
          await client.query('COMMIT');continue;
        }
        await client.query(`INSERT INTO rockdev.source_topo_imports(id,boulder_id,source_id,source_page,citation,image_sha256,image_mime_type,image_width,image_height,image_bytes,upload_mutation_id,photo_id,provisional)
          SELECT $1::uuid,$2::uuid,$3::text,$4::integer,$5::text,$6::text,'image/jpeg',$7::integer,$8::integer,inbox.image_bytes,$9::uuid,$11::uuid,inbox.provisional FROM rockdev.source_topo_inbox inbox WHERE inbox.sequence=$10::bigint
          ON CONFLICT(id) DO UPDATE SET state='PENDING',failure_code=NULL,completed_at=NULL,photo_id=coalesce(EXCLUDED.photo_id,source_topo_imports.photo_id)`,
        [importId,problem.boulder_id,row.source_id,row.page,row.citation,row.image_sha256,row.width,row.height,derivedUuid(`rockdev:source-topo-upload:${importId}`),row.sequence,kept]);
        const operationId=derivedUuid(`rockdev:source-topo-line:${importId}:${problem.id}`);
        // A later version of the photo repeats the lines an earlier one delivered. While that earlier
        // import is still being drawn, its line is already queued here: the repeat is the same line.
        await client.query(`INSERT INTO rockdev.source_topo_import_lines(import_id,operation_id,batch_id,source_problem_id,source_label,markup,line_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)
          ON CONFLICT(import_id,operation_id) DO NOTHING`,
          [importId,operationId,derivedUuid(`rockdev:source-topo-batch:${operationId}`),problem.id,line.label,JSON.stringify(sourceMarkup(row.image_sha256,row.width,row.height,line.points,line.strokes)),existing?.id??null]);
        await client.query("INSERT INTO rockdev.source_topo_inbox_lines(sequence,source_subject_id,outcome) VALUES($1,$2,'IMPORTED')",[row.sequence,line.sourceSubjectId]);
        await client.query("COMMIT");
      }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
      finally{client.release();}
      }
    }
  }

  private async superseded(row:{sequence:string;image_sha256:string;lines:InboxLine[]}){
    // Canonical sequences count down. Each inbox item contains the owner's entire photo.
    const decision=await this.pool.query(`INSERT INTO rockdev.source_topo_inbox_lines(sequence,source_subject_id,outcome)
      SELECT $1::bigint,subject,'SUPERSEDED' FROM unnest($4::text[]) subject
      WHERE EXISTS(SELECT 1 FROM rockdev.source_topo_inbox newer WHERE newer.sequence<0 AND newer.sequence<$1
        AND newer.image_sha256=$2 AND newer.lines#>>'{0,mediaOwnerId}'=$3)
      ON CONFLICT DO NOTHING`,[row.sequence,row.image_sha256,row.lines[0]!.mediaOwnerId,row.lines.map(line=>line.sourceSubjectId)]);
    return Boolean(decision.rowCount);
  }

  /** A newer photo from the same source replaces the one an earlier import put on a boulder,
   * through the normal photo replacement (the old photo and lines stay as history). Only when
   * that photo still holds exactly the source's lines, untouched by anyone: a person's work
   * always stands. Problems the earlier photo lacked are drawn on the new one once it is in.
   * A photo showing several boulders replaces each boulder's photo on its own. Lines it does
   * not replace are left to the ordinary import. */
  async replace(row:{sequence:string;source_id:string;image_sha256:string;width:number;height:number;page:number;citation:string;lines:InboxLine[]},canonical=false):Promise<"wait"|"done">{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      if(canonical)await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rocksuite:source-view:${row.image_sha256}`]);
      const done=new Set((await client.query<{source_subject_id:string}>("SELECT source_subject_id FROM rockdev.source_topo_inbox_lines WHERE sequence=$1",[row.sequence])).rows.map(r=>r.source_subject_id));
      if(row.lines.every(line=>done.has(line.sourceSubjectId))){await client.query("ROLLBACK");return "done";}
      // Every line of the photo counts, also those already decided: a boulder's
      // problems belong together on the photo that replaces its earlier ones.
      const found:{line:InboxLine;problem:SourceProblem;open:boolean}[]=[];
      for(const line of row.lines){
        const problem=await sourceProblem(client,row.source_id,line.sourceSubjectId,canonical?line:undefined);
        const open=!done.has(line.sourceSubjectId);
        if(!problem||!problem.boulder_id){if(open){await client.query("ROLLBACK");return "done";}continue;}
        found.push({line,problem,open});
      }
      const boulders=new Map<string,typeof found>();
      for(const item of found)boulders.set(item.problem.boulder_id!,[...(boulders.get(item.problem.boulder_id!)??[]),item]);
      let replaced=0;
      for(const [boulderId,group] of boulders){
        if(!group.some(item=>item.open)||group.some(item=>item.problem.archived_at))continue;
        const ids=group.map(item=>item.problem.id),wanted=new Set(ids);
        if(canonical&&(await client.query(`SELECT 1 FROM rockdev.source_topo_imports i
          LEFT JOIN rockdev.source_topo_restyles r ON r.import_id=i.id WHERE i.boulder_id=$1 AND i.image_sha256=$2
            AND (i.state='PENDING' OR r.state='PENDING') LIMIT 1`,[boulderId,row.image_sha256])).rowCount){
          await client.query("ROLLBACK");return "wait";
        }
        // The photos these problems are drawn on now: active lines only, history excluded.
        const drawn=(await client.query<{problem_id:string;drawing_id:string;photo_id:string}>(`SELECT line.canonical_problem_id problem_id,document.id drawing_id,document.photo_id
          FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
          JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
          JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
          JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
          WHERE line.canonical_problem_id=ANY($1::text[]) AND line.state='ACTIVE' AND line.archived_at IS NULL
            AND document.archived_at IS NULL AND document.state<>'ARCHIVED'
            AND (NOT $2::boolean OR (blob.sha256=$3 AND submission.boulder_id=$4 AND
              submission.archived_at IS NULL AND photo.publication_state='ACTIVE'))`,[ids,canonical,row.image_sha256,boulderId])).rows;
        const photos=[...new Map(drawn.map(item=>[item.photo_id,item.drawing_id])).entries()];
        if(!photos.length)continue;
        // Each of them must be this source's own work, untouched: a person's work always stands.
        const crops:{photoId:string;drawingId:string;importId:string;sha:string;created:Date;changed:boolean;lines:{id:string;problem_id:string}[]}[]=[];
        for(const [photoId,drawingId] of photos){
          const earlier=await sourcePhotoImport(client,row.source_id,photoId);
          if(!earlier)break;
          const onPhoto=(await client.query<{id:string;problem_id:string|null;touched:boolean;markup:unknown;recording_sha256:string|null}>(`SELECT line.id,line.canonical_problem_id problem_id,
              EXISTS(SELECT 1 FROM rockdev.topo_line_contributions c WHERE c.line_id=line.id AND NOT c.source_import) touched,
              (SELECT c.recording_sha256 FROM rockdev.topo_line_contributions c WHERE c.line_id=line.id
                AND c.journal_operation_id=line.mutation_id AND c.source_import AND c.state='APPLIED') recording_sha256,
              CASE WHEN $2::boolean THEN coalesce(
                (SELECT m.markup FROM rockdev.source_topo_import_lines m WHERE m.operation_id=line.mutation_id),
                (SELECT m.markup FROM rockdev.source_topo_restyle_lines m WHERE m.operation_id=line.mutation_id)) END markup
            FROM rockdev.topo_lines line WHERE line.drawing_document_id=$1 AND line.state='ACTIVE' AND line.archived_at IS NULL`,[drawingId,canonical])).rows;
          if(onPhoto.some(line=>line.touched||!line.problem_id||!wanted.has(line.problem_id)))break;
          if(canonical&&onPhoto.some(line=>!line.markup||!line.recording_sha256))break;
          const changed=canonical&&onPhoto.some(item=>{
            const incoming=group.find(entry=>entry.problem.id===item.problem_id)!.line;
            const wanted=sourceMarkup(row.image_sha256,row.width,row.height,incoming.points,incoming.strokes);
            return canonicalJson(item.markup)!==canonicalJson(wanted)||sourceRecordingChanged(wanted,item.recording_sha256!);
          });
          crops.push({photoId,drawingId,importId:earlier.id,sha:earlier.image_sha256,created:earlier.created_at,changed,lines:onPhoto as {id:string;problem_id:string}[]});
        }
        if(crops.length!==photos.length)continue;
        // The fullest earlier crop of another image is replaced; every other crop of this boulder
        // (another cut of the page, or an earlier partial delivery of this photo) is retired once
        // the new photo is in, and its problems are drawn on the new photo.
        if(canonical&&crops.length!==1)continue;
        const primary=crops.filter(crop=>canonical?crop.changed:crop.sha!==row.image_sha256)
          .sort((a,b)=>b.lines.length-a.lines.length||b.created.getTime()-a.created.getTime())[0];
        if(!primary)continue;
        // One replacement at a time on a boulder: this photo waits for the one under way.
        if((await client.query(`SELECT 1 FROM rockdev.source_topo_imports i JOIN rockdev.source_topo_restyles r ON r.import_id=i.id
            WHERE r.state='PENDING' AND i.boulder_id=$1`,[boulderId])).rowCount){await client.query("ROLLBACK");return "wait";}
        const importId=derivedUuid(`rockdev:source-topo-import:${row.source_id}:${row.image_sha256}:${boulderId}:replace:${row.sequence}`);
        const inserted=await client.query(`INSERT INTO rockdev.source_topo_imports(id,boulder_id,source_id,source_page,citation,image_sha256,image_mime_type,image_width,image_height,image_bytes,
            upload_mutation_id,photo_id,state,completed_at)
          SELECT $1::uuid,$2::uuid,$3::text,$4::integer,$5::text,$6::text,'image/jpeg',$7::integer,$8::integer,inbox.image_bytes,$9::uuid,$10::uuid,'APPLIED',clock_timestamp()
          FROM rockdev.source_topo_inbox inbox WHERE inbox.sequence=$11::bigint ON CONFLICT DO NOTHING RETURNING id`,
          [importId,boulderId,row.source_id,row.page,row.citation,row.image_sha256,row.width,row.height,derivedUuid(`rockdev:source-topo-upload:${importId}`),primary.photoId,row.sequence]);
        if(!inserted.rowCount)continue;
        await client.query(`INSERT INTO rockdev.source_topo_restyles(import_id,image_sha256,image_width,image_height,image_bytes,upload_mutation_id,replacement_mutation_id,source_geometry_correction)
          SELECT $1::uuid,$2::text,$3::integer,$4::integer,inbox.image_bytes,$5::uuid,$6::uuid,$8 FROM rockdev.source_topo_inbox inbox WHERE inbox.sequence=$7::bigint`,
          [importId,row.image_sha256,row.width,row.height,derivedUuid(`rockdev:source-topo-replace-upload:${importId}`),derivedUuid(`rockdev:source-topo-replace:${importId}`),row.sequence,canonical]);
        const byProblem=new Map(group.map(item=>[item.problem.id,item.line]));
        for(const line of primary.lines){
          const operationId=derivedUuid(`rockdev:source-topo-replace-line:${importId}:${line.id}`);
          await client.query(`INSERT INTO rockdev.source_topo_restyle_lines(import_id,source_line_id,operation_id,batch_id,markup) VALUES($1,$2,$3,$4,$5::jsonb)`,
            [importId,line.id,operationId,derivedUuid(`rockdev:source-topo-batch:${operationId}`),
              JSON.stringify(sourceMarkup(row.image_sha256,row.width,row.height,byProblem.get(line.problem_id)!.points,byProblem.get(line.problem_id)!.strokes))]);
        }
        const onPrimary=new Set(primary.lines.map(line=>line.problem_id));
        for(const {line,problem} of group.filter(item=>!canonical&&!onPrimary.has(item.problem.id))){
          const operationId=derivedUuid(`rockdev:source-topo-line:${importId}:${problem.id}`);
          await client.query(`INSERT INTO rockdev.source_topo_import_lines(import_id,operation_id,batch_id,source_problem_id,source_label,markup) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
            [importId,operationId,derivedUuid(`rockdev:source-topo-batch:${operationId}`),problem.id,line.label,JSON.stringify(sourceMarkup(row.image_sha256,row.width,row.height,line.points,line.strokes))]);
        }
        for(const {line} of group.filter(item=>item.open&&(!canonical||onPrimary.has(item.problem.id))))await client.query("INSERT INTO rockdev.source_topo_inbox_lines(sequence,source_subject_id,outcome) VALUES($1,$2,'IMPORTED')",[row.sequence,line.sourceSubjectId]);
        await client.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail) VALUES('source-topo-importer','source_topo_import.replace',
          'source_topo_import',$1,jsonb_build_object('replacedImportId',$2::text,'photoId',$3::text,'sequence',$4::text,'retiredPhotoIds',$5::jsonb))`,
          [importId,primary.importId,primary.photoId,row.sequence,JSON.stringify(crops.filter(crop=>crop!==primary).map(crop=>crop.photoId))]);
        replaced++;
      }
      await client.query(replaced?"COMMIT":"ROLLBACK");
      return canonical&&replaced?"wait":"done";
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }
}

/** The import of this source that put a photo on its boulder, or replaced one that did.
 * An import that failed after its photo and lines landed still counts: the lines are its own. */
async function sourcePhotoImport(client:PoolClient,sourceId:string,photoId:string){
  return (await client.query<{id:string;image_sha256:string;created_at:Date}>(`SELECT i.id,blob.sha256 image_sha256,i.created_at FROM rockdev.source_topo_imports i
    LEFT JOIN rockdev.source_topo_restyles r ON r.import_id=i.id AND r.state='APPLIED'
    LEFT JOIN rockdev.photo_replacements pr ON pr.id=r.replacement_id AND pr.state='COMPLETED'
    JOIN rockdev.protected_photos photo ON photo.id=coalesce(pr.candidate_photo_id,i.photo_id)
    JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
    WHERE i.source_id=$1 AND i.state IN ('APPLIED','FAILED') AND coalesce(pr.candidate_photo_id,i.photo_id)=$2::uuid
    ORDER BY i.created_at DESC LIMIT 1`,[sourceId,photoId])).rows[0];
}


export function startSourceTopoImports(importer:SourceTopoImporter,feed:SourceTopoFeed|undefined,onError:(error:unknown)=>void){
  let pending:Promise<unknown>|undefined,stopped=false;
  const run=()=>{if(!pending&&!stopped)pending=(async()=>{
    // Imports already admitted are drawn even when receiving or admitting new photos fails:
    // one bad inbox row must not hold back every other photo.
    if(feed)await (async()=>{await feed.receive();await feed.admit();})().catch(onError);
    await importer.tick();})().catch(onError).finally(()=>{pending=undefined;});};
  const timer=setInterval(run,15_000);timer.unref();run();
  return async()=>{stopped=true;clearInterval(timer);await pending;};
}

/** What the source topo importer is doing, for operators: a pending import whose boulder the owner currently hides is
 * parked by design (it resumes when a delivery shows the boulder again), never stuck. */
export async function sourceTopoImportStatus(pool:Pick<DatabasePool,'query'>){
  const states=(await pool.query<{state:string;n:string}>('SELECT state::text,count(*) n FROM rockdev.source_topo_imports GROUP BY 1')).rows;
  const pending=(await pool.query<{reason:string;detail:string|null;n:string;oldest:Date;sample:string}>(`
    SELECT CASE WHEN c.id IS NULL THEN 'BOULDER_NOT_IN_OWNER_REPLICA' WHEN NOT c.available OR c.record->>'stage'='ARCHIVED' THEN 'PARKED_BOULDER_HIDDEN_ON_OWNER'
        WHEN i.photo_id IS NULL THEN 'WAITING_FOR_PHOTO' ELSE 'DRAWING' END reason,
      CASE WHEN c.id IS NOT NULL AND (NOT c.available OR c.record->>'stage'='ARCHIVED')
        THEN 'boulder '||CASE WHEN c.record->>'stage'='ARCHIVED' THEN 'archived' ELSE 'not readable' END||' on the owner'||coalesce('; last owner change by '||(c.owner_provenance->>'actor'),'') END detail,
      count(*)::text n,min(i.created_at) oldest,min(i.id::text) sample
    FROM rockdev.source_topo_imports i
    LEFT JOIN LATERAL (SELECT * FROM (SELECT * FROM rockdev.climbing_cache c WHERE c.id=i.boulder_id::text
      UNION ALL SELECT * FROM rockdev.climbing_cache c WHERE c.aliases @> ARRAY[i.boulder_id::text]) c LIMIT 1) c ON true
    WHERE i.state='PENDING' GROUP BY 1,2 ORDER BY 3 DESC`)).rows;
  const decisions=(await pool.query<{action:string;reason:string;n:string}>(`SELECT action,detail->>'reason' reason,count(*)::text n FROM rockdev.audit_events
    WHERE target_type='source_topo_import' AND action IN ('source_topo_import.redelivery_linked','source_topo_import.line_kept') GROUP BY 1,2`)).rows;
  return {schemaVersion:1 as const,states:Object.fromEntries(states.map(r=>[r.state,Number(r.n)])),
    pending:pending.map(r=>({reason:r.reason,detail:r.detail,count:Number(r.n),oldest:r.oldest.toISOString(),sampleImportId:r.sample})),
    redeliveries:decisions.map(r=>({action:r.action,reason:r.reason,count:Number(r.n)}))};
}
