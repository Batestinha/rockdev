import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {topoNumberingPlan,type NativeTopoPhoto} from '@topomare/rockexplorer/climbing/topo-numbering';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';

/** Compile the owner's shared layout into native rendering jobs. Promote a
 * complete immutable presentation only after every drawing verifies it. */
export class ClimbingRenderSync{
  private followedAt=0;
  /** The render inputs each place was last rendered from, so an unchanged place costs nothing on the next pass. */
  private readonly rendered=new Map<string,{fingerprint:string;at:number}>();
  /** A place whose render failed waits RENDER_FAILURE_RETRY_MS before retrying the same inputs, so one bad place
   * cannot turn the 5 s pass into a hot loop; new inputs (a changed fingerprint) retry at once. */
  private readonly failed=new Map<string,{fingerprint:string;at:number}>();
  constructor(private readonly pool:DatabasePool){}
  /** At most once a minute, one indexed query finds the boulders holding a photo whose problems the owner files
   * elsewhere (about 60 ms, usually none); only those take the per-photo follow step. */
  private async follow(now=Date.now()){
    if(now-this.followedAt<FOLLOW_INTERVAL_MS)return 0;
    this.followedAt=now;
    const places=(await this.pool.query<{id:string}>(FOLLOW_CANDIDATES_SQL)).rows;
    let moved=0;
    for(const place of places){
      const c=await this.pool.connect();try{
        await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='30s'");
        if(!(await c.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) locked',['rockdev:render:'+place.id])).rows[0].locked){await c.query('ROLLBACK');continue;}
        moved+=await followOwnerBoulder(c,place.id);await c.query('COMMIT');
      }catch(error){await c.query('ROLLBACK').catch(()=>undefined);throw error;}finally{c.release();}
    }
    return moved;
  }
  async poll(now=Date.now()){
    await this.follow(now);
    // Every place whose render inputs changed since its last committed render, oldest first; a full recheck
    // after RENDER_RECHECK_MS keeps anything the fingerprint does not see from staying stale for long.
    const rows=(await this.pool.query<{id:string;fingerprint:string}>(RENDER_FINGERPRINTS_SQL)).rows;
    const due=rows.filter(row=>{const seen=this.rendered.get(row.id),failed=this.failed.get(row.id);
      if(failed&&failed.fingerprint===row.fingerprint&&now-failed.at<RENDER_FAILURE_RETRY_MS)return false;
      return !seen||seen.fingerprint!==row.fingerprint||now-seen.at>=RENDER_RECHECK_MS;});
    let failure:unknown;
    for(const row of due.slice(0,20)){
      // A recheck of an unchanged fingerprint usually finds nothing to do: it reads first and locks only to write.
      const recheck=this.rendered.get(row.id)?.fingerprint===row.fingerprint;
      try{if((recheck&&await this.unchanged(row.id))||await this.place(row.id)){this.rendered.set(row.id,{fingerprint:row.fingerprint,at:now});this.failed.delete(row.id);}}
      catch(error){failure??=Object.assign(error instanceof Error?error:Error(String(error)),{placeId:row.id});this.failed.set(row.id,{fingerprint:row.fingerprint,at:now});}
    }
    if(failure)throw failure;
    return due.length>20;
  }
  /** Whether this place's committed render and presentation already match its inputs, read in one snapshot without
   * locking anything. A recheck of ~700 places used to lock each one's cache row and render state just to find this
   * (two row locks per place, and a WAL full page per page first touched after a checkpoint). When it is not so, the
   * caller renders through the locked path, which decides again under its locks. */
  private async unchanged(id:string){
    const c=await this.pool.connect();try{
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query("SET LOCAL statement_timeout='30s'");
      const planned=await renderManifest(c,id,false);
      const state=planned&&(await c.query('SELECT manifest FROM rockdev.climbing_render_states WHERE place_id=$1',[id])).rows[0];
      const same=planned===null||Boolean(state&&canonicalValue(planned)===canonicalValue(state.manifest)&&
        !(await c.query<{due:boolean}>(`SELECT rockdev.climbing_render_promotion_due($1) OR EXISTS(${MISSING_RENDER_JOBS}) due`,[id])).rows[0]!.due);
      await c.query('COMMIT');return same;
    }catch(error){await c.query('ROLLBACK').catch(()=>undefined);throw error;}finally{c.release();}
  }
  private async place(id:string){
    const c=await this.pool.connect();try{
      await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='30s'");
      if(!(await c.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) locked',['rockdev:render:'+id])).rows[0].locked){await c.query('ROLLBACK');return false;}
      const manifest=await renderManifest(c,id,true);
      if(!manifest){await c.query('ROLLBACK');return true;}
      await c.query('INSERT INTO rockdev.climbing_render_states(place_id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
      const state=(await c.query('SELECT revision::text,manifest FROM rockdev.climbing_render_states WHERE place_id=$1 FOR UPDATE',[id])).rows[0];
      if(canonicalValue(manifest)!==canonicalValue(state.manifest)){
        const revision=BigInt(state.revision)+1n;
        await c.query('INSERT INTO rockdev.climbing_render_generations(place_id,revision,manifest) VALUES($1,$2,$3)',[id,revision.toString(),JSON.stringify(manifest)]);
        await c.query('UPDATE rockdev.climbing_render_states SET revision=$2,manifest=$3 WHERE place_id=$1',[id,revision.toString(),JSON.stringify(manifest)]);
      }
      // An older render can still own the pending job when the generation advances.
      // Its verified result changes the fingerprint and brings this place back here.
      await c.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',missing.id,jsonb_build_object('drawingDocumentId',missing.id,
          'requestedBy',missing.started_by,'reason','PRESENTATION_UPGRADED','idempotencyKey',missing.key)
        FROM (${MISSING_RENDER_JOBS}) missing`,[id]);
      await c.query('SELECT rockdev.promote_climbing_render($1)',[id]);await c.query('COMMIT');return true;
    }catch(error){await c.query('ROLLBACK').catch(()=>undefined);throw error;}finally{c.release();}
  }
}
// A current verified cut already satisfies this generation. An outstanding job owns
// the drawing until it settles. Leave an exhausted job to the normal failure policy.
const MISSING_RENDER_JOBS=`SELECT d.id,d.started_by,wanted.key FROM rockdev.climbing_render_states state
  CROSS JOIN LATERAL jsonb_array_elements(state.manifest->'photos') photo
  JOIN rockdev.drawing_documents d ON d.id=(photo->>'drawingId')::uuid
  LEFT JOIN rockdev.drawing_revisions r ON r.id=d.latest_verified_revision_id AND r.verified
  CROSS JOIN LATERAL (SELECT 'climbing-numbering:'||state.place_id||':'||state.revision||':'||d.id AS key) wanted
  WHERE state.place_id=$1 AND jsonb_array_length(photo->'problemIds')>0
    AND (r.verification_result#>>'{presentation,numbering,boulderId}' IS DISTINCT FROM state.place_id OR
         r.verification_result#>>'{presentation,numbering,revision}' IS DISTINCT FROM state.revision::text)
    AND NOT EXISTS(SELECT 1 FROM rockdev.outbox j WHERE j.aggregate_id=d.id AND j.topic='drawing.revision.reconcile'
      AND ((j.delivered_at IS NULL AND j.settled_at IS NULL) OR j.payload->>'idempotencyKey'=wanted.key))`;

/** The native render manifest of a place from the owner replica and its photos, drawings and lines, or null when the
 * place is not in the replica. `lock` holds the place's cache row (FOR SHARE) for a render about to be committed. */
async function renderManifest(c:Pick<PoolClient,'query'>,id:string,lock:boolean){
  const core=(await c.query(`SELECT record FROM rockdev.climbing_cache WHERE id=$1${lock?' FOR SHARE':''}`,[id])).rows[0];
  if(!core)return null;
  const place=ClimbingRecordSchema.parse(core.record);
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
  const problems=(await c.query(`SELECT record FROM rockdev.climbing_cache
    WHERE available AND record->>'stage'<>'ARCHIVED' AND record->>'kind' IN ('PROBLEM','ROUTE','PITCH')
    AND (record->>'parentId'=$1 OR id=ANY($2::text[])) ORDER BY id LIMIT 4097`,
    [id,[...place.route?.pitchIds??[],...lines.map(line=>line.canonical_problem_id!)]])).rows.map(row=>ClimbingRecordSchema.parse(row.record));
  if(problems.length>4096)throw Error('Native render exceeds its climb bound');
  // The owner withdraws an incomplete climb until it is complete (user rule 2026-11-18) and archives others; its
  // replica then marks it unavailable. Its drawn line stays in the drawing but leaves the published render until the
  // owner shows the climb again, which changes its revision and so this place's render fingerprint.
  const shown=new Set(problems.map(problem=>problem.id));
  const inputs:NativeTopoPhoto[]=photos.map(photo=>({photoId:photo.photo_id,drawingId:photo.drawing_id,
    lines:lines.filter(line=>line.drawing_document_id===photo.drawing_id&&shown.has(line.canonical_problem_id!)).map(line=>({lineId:line.id,problemId:line.canonical_problem_id!,
      stableCode:line.stable_code,revision:Number(line.metadata_revision)}))}));
  return topoNumberingPlan(place,inputs,problems);
}
export const RENDER_RECHECK_MS=30*60_000;
export const RENDER_FAILURE_RETRY_MS=5*60_000;
/** One row per place with a protected photo while the owner replica is fresh: a digest of everything its render
 * reads (the place's owner revision, its problems' revisions, its active photos with their drawing and latest
 * verified revision, and those drawings' active lines). About 40 ms for every place. */
export const RENDER_FINGERPRINTS_SQL=`WITH places AS (SELECT DISTINCT binding.canonical_id place FROM rockdev.climbing_media_bindings binding
    JOIN rockdev.photo_submissions s ON s.boulder_id=binding.id JOIN rockdev.protected_photos p ON p.submission_id=s.id
    CROSS JOIN rockdev.climbing_cache_state ready WHERE binding.canonical_id IS NOT NULL AND ready.singleton AND ready.configured AND ready.ready
    AND ready.refreshed_at>clock_timestamp()-interval '60 seconds'),
  photo AS (SELECT binding.canonical_id place,p.id photo,d.id drawing,d.latest_verified_revision_id verified
    FROM rockdev.climbing_media_bindings binding JOIN rockdev.photo_submissions s ON s.boulder_id=binding.id
    JOIN rockdev.protected_photos p ON p.submission_id=s.id JOIN rockdev.media_blobs b ON b.id=p.blob_id
    LEFT JOIN rockdev.drawing_documents d ON d.photo_id=p.id AND d.archived_at IS NULL AND d.state<>'ARCHIVED'
    WHERE binding.canonical_id IN (SELECT place FROM places) AND p.deleted_at IS NULL AND p.publication_state='ACTIVE' AND s.archived_at IS NULL AND b.purged_at IS NULL),
  photos AS (SELECT place,string_agg(photo||':'||coalesce(drawing::text,'')||':'||coalesce(verified::text,''),',' ORDER BY photo) f FROM photo GROUP BY place),
  lines AS (SELECT photo.place,string_agg(l.id||':'||l.stable_code||':'||l.metadata_revision||':'||coalesce(l.canonical_problem_id,''),',' ORDER BY l.id) f
    FROM photo JOIN rockdev.topo_lines l ON l.drawing_document_id=photo.drawing AND l.state='ACTIVE' AND l.archived_at IS NULL GROUP BY photo.place),
  problems AS (SELECT (CASE WHEN c.record#>>'{climb,ownership}'='ROCK' THEN c.record#>>'{climb,rockId}' ELSE coalesce(c.record#>>'{climb,routeId}',c.record#>>'{climb,rockId}',c.record->>'parentId') END) place,string_agg(c.id||':'||c.revision||':'||c.available,',' ORDER BY c.id) f FROM rockdev.climbing_cache c
    WHERE c.record->>'kind' IN('PROBLEM','ROUTE','PITCH') AND (CASE WHEN c.record#>>'{climb,ownership}'='ROCK' THEN c.record#>>'{climb,rockId}' ELSE coalesce(c.record#>>'{climb,routeId}',c.record#>>'{climb,rockId}',c.record->>'parentId') END) IN (SELECT place FROM places) GROUP BY 1)
SELECT places.place id,md5(coalesce(photos.f,'')||'|'||coalesce(lines.f,'')||'|'||coalesce(problems.f,'')||'|'||coalesce(core.revision::text,'')) fingerprint
FROM places LEFT JOIN photos USING(place) LEFT JOIN lines USING(place) LEFT JOIN problems USING(place)
LEFT JOIN rockdev.climbing_cache core ON core.id=places.place ORDER BY places.place`;
export const FOLLOW_INTERVAL_MS=60_000;
export const FOLLOW_CANDIDATES_SQL=`SELECT DISTINCT binding.canonical_id id FROM rockdev.climbing_media_bindings binding
  JOIN rockdev.photo_submissions s ON s.boulder_id=binding.id AND s.archived_at IS NULL
  JOIN rockdev.protected_photos p ON p.submission_id=s.id AND p.deleted_at IS NULL AND p.publication_state='ACTIVE'
  JOIN rockdev.drawing_documents d ON d.photo_id=p.id AND d.archived_at IS NULL AND d.state<>'ARCHIVED'
  JOIN rockdev.topo_lines l ON l.drawing_document_id=d.id AND l.state='ACTIVE' AND l.archived_at IS NULL
  JOIN rockdev.climbing_cache problem ON problem.id=l.canonical_problem_id AND problem.record->>'kind' IN('PROBLEM','ROUTE','PITCH')
    AND problem.record->>'stage'<>'ARCHIVED'
  WHERE (CASE WHEN problem.record#>>'{climb,ownership}'='ROCK' THEN problem.record#>>'{climb,rockId}' ELSE coalesce(problem.record#>>'{climb,routeId}',problem.record#>>'{climb,rockId}',problem.record->>'parentId') END) IS NOT NULL AND (CASE WHEN problem.record#>>'{climb,ownership}'='ROCK' THEN problem.record#>>'{climb,rockId}' ELSE coalesce(problem.record#>>'{climb,routeId}',problem.record#>>'{climb,rockId}',problem.record->>'parentId') END) IS DISTINCT FROM binding.canonical_id LIMIT 200`;
/** A photo is where the owner puts its problems. When every problem drawn on a photo now belongs to one other
 * boulder (two readings of a guide had made two copies of the boulder, and the owner kept one), the photo, its
 * drawing and its guide import move there. A problem the owner ARCHIVED has no say: Arco da Aroeira (11-20) kept its
 * photo because four archived placeholder routes still named the retired cliff while every live route was on Arco,
 * so the photo never moved and its render failed "Invalid topo owner" on every pass. A photo with any problem the owner has not placed, or problems on
 * several boulders, stays. A move the database refuses (a busted or blocked place) leaves the photo where it is. */
export async function followOwnerBoulder(c:{query:(sql:string,values?:unknown[])=>Promise<{rows:any[];rowCount?:number|null}>},placeId:string){
  // Runs on every render pass, so it must cost an index probe when nothing moved: problems are looked up by primary
  // key (the topo-line trigger stores the owner's canonical id), and only photos with a problem filed elsewhere count.
  const moves=(await c.query(`WITH line AS (SELECT s.id submission,(CASE WHEN problem.record#>>'{climb,ownership}'='ROCK' THEN problem.record#>>'{climb,rockId}' ELSE coalesce(problem.record#>>'{climb,routeId}',problem.record#>>'{climb,rockId}',problem.record->>'parentId') END) parent
        FROM rockdev.climbing_media_bindings binding JOIN rockdev.photo_submissions s ON s.boulder_id=binding.id AND s.archived_at IS NULL
        JOIN rockdev.protected_photos p ON p.submission_id=s.id AND p.deleted_at IS NULL AND p.publication_state='ACTIVE'
        JOIN rockdev.drawing_documents d ON d.photo_id=p.id AND d.archived_at IS NULL AND d.state<>'ARCHIVED'
        JOIN rockdev.topo_lines l ON l.drawing_document_id=d.id AND l.state='ACTIVE' AND l.archived_at IS NULL
        LEFT JOIN rockdev.climbing_cache problem ON problem.id=l.canonical_problem_id AND problem.record->>'kind' IN('PROBLEM','ROUTE','PITCH')
        WHERE binding.canonical_id=$1 AND (problem.id IS NULL OR problem.record->>'stage'<>'ARCHIVED')),
      photo AS (SELECT submission id,min(parent) parent FROM line GROUP BY submission
        HAVING bool_and(parent IS NOT NULL) AND count(DISTINCT parent)=1 AND min(parent)<>$1)
    SELECT photo.id submission,target.id target,owner.id owner FROM photo
    JOIN rockdev.climbing_cache owner ON owner.id=photo.parent AND owner.record->>'kind' IN ('BOULDER','CLIFF','ROUTE','SECTOR','AREA','REGION')
    JOIN rockdev.climbing_media_bindings target ON target.id::text=owner.id AND target.canonical_id=owner.id
    ORDER BY photo.id LIMIT 100`,[placeId])).rows as {submission:string;target:string;owner:string}[];
  let moved=0;
  for(const move of moves){
    await c.query('SAVEPOINT follow_owner_boulder');
    try{
      await c.query('UPDATE rockdev.photo_submissions SET boulder_id=$2 WHERE id=$1',[move.submission,move.target]);
      await c.query(`UPDATE rockdev.source_topo_imports i SET boulder_id=$2 FROM rockdev.protected_photos p
        WHERE p.submission_id=$1 AND i.photo_id=p.id`,[move.submission,move.target]);
      await c.query('RELEASE SAVEPOINT follow_owner_boulder');moved++;
    }catch{await c.query('ROLLBACK TO SAVEPOINT follow_owner_boulder');}
  }
  return moved;
}
/** Historical compatibility entry point; source labels are evidence only. */
export function withPrintedLabels(plan:ReturnType<typeof topoNumberingPlan>){return plan;}
export function startClimbingRenderSync(service:ClimbingRenderSync,onError:(error:unknown)=>void){
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,pending:Promise<void>|undefined;
  const run=async()=>{let more=false;try{more=await service.poll();}catch(error){onError(error);}
    if(!stopped){timer=setTimeout(()=>{pending=run();},more?100:5000);timer.unref();}};
  pending=run();return async()=>{stopped=true;if(timer)clearTimeout(timer);await pending;};
}
