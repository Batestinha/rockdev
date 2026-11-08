import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {topoNumberingPlan,type NativeTopoPhoto} from '@topomare/rockexplorer/climbing/topo-numbering';
import type {DatabasePool} from '../database.js';

/** Compile the owner's shared layout into native rendering jobs. Promote a
 * complete immutable presentation only after every drawing verifies it. */
export class ClimbingRenderSync{
  private after='';
  constructor(private readonly pool:DatabasePool){}
  async poll(){
    const places=(await this.pool.query<{id:string}>(`SELECT DISTINCT binding.canonical_id id FROM rockdev.climbing_media_bindings binding
      JOIN rockdev.photo_submissions s ON s.boulder_id=binding.id JOIN rockdev.protected_photos p ON p.submission_id=s.id
      CROSS JOIN rockdev.climbing_cache_state ready WHERE binding.canonical_id>$1 AND ready.singleton AND ready.configured AND ready.ready
      AND ready.refreshed_at>clock_timestamp()-interval '60 seconds' ORDER BY id LIMIT 21`,[this.after])).rows;
    let failure:unknown;
    for(const place of places.slice(0,20)){try{await this.place(place.id);}catch(error){failure??=error;}this.after=place.id;}
    if(places.length<=20)this.after='';
    if(failure)throw failure;
    return places.length>20;
  }
  private async place(id:string){
    const c=await this.pool.connect();try{
      await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='30s'");
      if(!(await c.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) locked',['rockdev:render:'+id])).rows[0].locked){await c.query('ROLLBACK');return;}
      const core=(await c.query('SELECT record FROM rockdev.climbing_cache WHERE id=$1 FOR SHARE',[id])).rows[0];
      if(!core){await c.query('ROLLBACK');return;}
      const place=ClimbingRecordSchema.parse(core.record),problems=(await c.query(`SELECT record FROM rockdev.climbing_cache
        WHERE record->>'parentId'=$1 AND record->>'kind'='PROBLEM' ORDER BY id LIMIT 4097`,[id])).rows.map(row=>ClimbingRecordSchema.parse(row.record));
      if(problems.length>4096)throw Error('Native render exceeds its problem bound');
      const photos=(await c.query<{photo_id:string;drawing_id:string|null}>(`SELECT p.id photo_id,d.id drawing_id FROM rockdev.climbing_media_bindings binding
        JOIN rockdev.photo_submissions s ON s.boulder_id=binding.id JOIN rockdev.protected_photos p ON p.submission_id=s.id
        JOIN rockdev.media_blobs b ON b.id=p.blob_id LEFT JOIN rockdev.drawing_documents d ON d.photo_id=p.id AND d.archived_at IS NULL AND d.state<>'ARCHIVED'
        WHERE binding.canonical_id=$1 AND p.deleted_at IS NULL AND p.publication_state='ACTIVE' AND s.archived_at IS NULL AND b.purged_at IS NULL
        ORDER BY p.id LIMIT 4097`,[id])).rows;
      if(photos.length>4096)throw Error('Native render exceeds its photo bound');
      const lines=(await c.query<{id:string;drawing_document_id:string;canonical_problem_id:string|null;stable_code:string;metadata_revision:string}>(`
        SELECT id,drawing_document_id,canonical_problem_id,stable_code,metadata_revision::text FROM rockdev.topo_lines
        WHERE drawing_document_id=ANY($1::uuid[]) AND state='ACTIVE' AND archived_at IS NULL ORDER BY stable_code,id LIMIT 4097`,[photos.flatMap(p=>p.drawing_id?[p.drawing_id]:[])])).rows;
      if(lines.length>4096||lines.some(line=>!line.canonical_problem_id))throw Error('Native render awaits its owner problem bindings');
      const inputs:NativeTopoPhoto[]=photos.map(photo=>({photoId:photo.photo_id,drawingId:photo.drawing_id,
        lines:lines.filter(line=>line.drawing_document_id===photo.drawing_id).map(line=>({lineId:line.id,problemId:line.canonical_problem_id!,
          stableCode:line.stable_code,revision:Number(line.metadata_revision)}))}));
      const manifest=withPrintedLabels(topoNumberingPlan(place,inputs,problems));
      await c.query('INSERT INTO rockdev.climbing_render_states(place_id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
      const state=(await c.query('SELECT revision::text,manifest FROM rockdev.climbing_render_states WHERE place_id=$1 FOR UPDATE',[id])).rows[0];
      if(canonicalValue(manifest)!==canonicalValue(state.manifest)){
        const revision=BigInt(state.revision)+1n;
        await c.query('INSERT INTO rockdev.climbing_render_generations(place_id,revision,manifest) VALUES($1,$2,$3)',[id,revision.toString(),JSON.stringify(manifest)]);
        await c.query('UPDATE rockdev.climbing_render_states SET revision=$2,manifest=$3 WHERE place_id=$1',[id,revision.toString(),JSON.stringify(manifest)]);
        for(const photo of manifest.photos.filter(photo=>photo.drawingId&&photo.problemIds.length))await c.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
          SELECT 'drawing.revision.reconcile',d.id,jsonb_build_object('drawingDocumentId',d.id,'requestedBy',d.started_by,'reason','PRESENTATION_UPGRADED',
            'idempotencyKey','climbing-numbering:'||$2::text||':'||$3::text||':'||d.id) FROM rockdev.drawing_documents d WHERE d.id=$1
           AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending WHERE pending.aggregate_id=d.id AND pending.topic='drawing.revision.reconcile' AND pending.delivered_at IS NULL)`,
          [photo.drawingId,id,revision.toString()]);
      }
      await c.query('SELECT rockdev.promote_climbing_render($1)',[id]);await c.query('COMMIT');
    }catch(error){await c.query('ROLLBACK').catch(()=>undefined);throw error;}finally{c.release();}
  }
}
const DRAWABLE_LABEL=/^[0-9]{1,4}'{0,2}$/u;
type Plan=ReturnType<typeof topoNumberingPlan>;
/** The owner's printed labels, by line on each photo, when the renderer can draw every one of them.
 * One label it cannot draw keeps the whole boulder on counted numbers, as the owner does for a missing one. */
export function withPrintedLabels(plan:Plan){
  const {labels:byProblem,...rest}=plan as Plan&{labels?:Record<string,string>};
  if(!byProblem)return rest;
  const labels=Object.fromEntries(Object.entries(byProblem).map(([id,label])=>[id,label.trim().replace(/[\u2019\u2032]/gu,"'")]));
  if(Object.values(labels).some(label=>!DRAWABLE_LABEL.test(label))||new Set(Object.values(labels)).size!==Object.keys(labels).length)return rest;
  return {...rest,labels,photos:rest.photos.map(photo=>photo.problemIds.length&&photo.ownerProblemIds.every(id=>labels[id]!==undefined)?
    {...photo,labels:Object.fromEntries(photo.problemIds.map((lineId,index)=>[lineId,labels[photo.ownerProblemIds[index]!]!]))}:photo)};
}
export function startClimbingRenderSync(service:ClimbingRenderSync,onError:(error:unknown)=>void){
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,pending:Promise<void>|undefined;
  const run=async()=>{let more=false;try{more=await service.poll();}catch(error){onError(error);}
    if(!stopped){timer=setTimeout(()=>{pending=run();},more?100:5000);timer.unref();}};
  pending=run();return async()=>{stopped=true;if(timer)clearTimeout(timer);await pending;};
}
