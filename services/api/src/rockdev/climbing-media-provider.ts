import {TopoPresentationSchema} from '@topomare/rockexplorer/model';
import {SOURCE_IMPORT_ACTOR} from './source-topo-actor.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {MediaProofRequestSchema,MediaProofSchema,MediaChangesSchema,MediaSnapshotRequestSchema,MediaSnapshotProofSchema,
  type MediaSnapshotContent} from '@topomare/rockexplorer/climbing/media';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import type {DatabasePool} from '../database.js';
import type {RockdevMediaGateway} from './photo-service.js';
import {catalogTopoPresentation,catalogTopoPublication,hasVisibleTopoInk} from './catalog-topo-presentation.js';

const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/u);
type NativeMedia={place_id:string;photo_id:string;revision_id:string|null;object_key:string;sha256:string;byte_size:string;
  mime_type:string;revision_number:number;verification_result:unknown;captured_at:Date};
function reference(row:NativeMedia,assetId:string,bindings:ReadonlyMap<string,{id:string;kind:'PROBLEM'|'ROUTE'|'PITCH'}>=new Map()):MediaSnapshotContent['media'][number]|undefined{
  if(!hash.safeParse(row.sha256).success||Number(row.byte_size)<=0||Number(row.byte_size)>64*1024*1024)return;
  const presentation=row.revision_id?catalogTopoPresentation({id:assetId,photo_id:row.photo_id,revision_id:row.revision_id,
    sha256:row.sha256,verification_result:row.verification_result},[]):undefined;
  if(row.revision_id&&(!hasVisibleTopoInk(row.verification_result)||!presentation))return;
  const publication=row.revision_id?catalogTopoPublication({...row,revision_id:row.revision_id},bindings):undefined;
  if(row.revision_id&&!publication)return;
  const typed=presentation?TopoPresentationSchema.parse({...presentation,schemaVersion:presentation.routes.some(r=>['ROUTE','PITCH'].includes(bindings.get(r.problemId)?.kind??''))?2:1,routes:presentation.routes.map(route=>{const target=bindings.get(route.problemId);return {...route,problemId:target?.id??route.problemId,...(presentation.routes.some(r=>['ROUTE','PITCH'].includes(bindings.get(r.problemId)?.kind??''))?{climb:target??{id:route.problemId,kind:'PROBLEM'}}:{})};})}):undefined;
  return {id:assetId,assetId,versionId:row.revision_id,provider:'ROCKDEV',kind:row.revision_id?'TOPO':'PHOTO',
    revision:Number(row.revision_number),status:'READY',sha256:row.sha256,byteSize:Number(row.byte_size),mimeType:row.mime_type,
    capturedAt:row.captured_at.toISOString(),problemIds:typed?.routes.map(route=>route.problemId)??[],...(typed?{presentation:typed}:{}),
    ...(publication?{publication,imageView:{id:row.photo_id,role:'PROCESSED' as const,originalSha256:publication.originalSha256,processing:'READY' as const}}:
      {imageView:{id:row.photo_id,role:'ORIGINAL' as const,originalSha256:row.sha256,processing:'READY' as const}})};
}
/** Rockdev proves specialist bytes and their native association. The climbing
 * owner alone decides where and to whom the reference is published. */
export function registerClimbingMediaProvider(input:{server:FastifyInstance;pool:DatabasePool;media?:RockdevMediaGateway},
  authenticate:(request:FastifyRequest)=>Promise<void>){
  const base='/v1/providers/rockdb-explorer',options={onRequest:authenticate};let active=0;
  input.server.get(base+'/climbing-media-changes',options,async(request,reply)=>{
    const query=z.object({after:z.string().regex(/^\d{1,19}$/u),limit:z.coerce.number().int().min(1).max(100).default(20)}).strict().parse(request.query);
    const rows=(await input.pool.query<{sequence:string;place_id:string}>(`SELECT feed.revision::text sequence,feed.place_id
      FROM rockdev.climbing_media_places feed WHERE feed.revision>$1 AND EXISTS(
        SELECT 1 FROM rockdev.climbing_cache core WHERE core.id=feed.place_id::text OR feed.place_id::text=ANY(core.aliases))
      ORDER BY feed.revision LIMIT $2`,[query.after,query.limit+1])).rows;
    const entries=rows.slice(0,query.limit).map(row=>({sequence:row.sequence,placeId:row.place_id}));
    return reply.header('cache-control','no-store').send(MediaChangesSchema.parse({entries,through:entries.at(-1)?.sequence??query.after,hasMore:rows.length>query.limit}));
  });
  // Imports also used the direct upload workflow. Resolve the physical photo,
  // including restyled guide pages, independently of place or drawing ownership.
  input.server.post(base+'/original-photos',options,async(request,reply)=>{
    const {requestId,ids}=z.object({requestId:uuid,ids:z.array(uuid).min(1).max(4096)}).strict().parse(request.body);
    const photos=(await input.pool.query(`SELECT p.id,b.sha256 FROM rockdev.protected_photos p
      JOIN rockdev.photo_submissions s ON s.id=p.submission_id
      JOIN rockdev.media_blobs b ON b.id=p.blob_id
      WHERE p.id=ANY($1::uuid[]) AND p.publication_state='ACTIVE' AND p.deleted_at IS NULL
        AND s.archived_at IS NULL AND b.purged_at IS NULL
        AND p.uploader_user_id<>$2::uuid AND s.uploader_user_id<>$2::uuid
        AND NOT EXISTS(SELECT 1 FROM rockdev.source_topo_imports i WHERE i.photo_id=p.id)
        AND NOT EXISTS(SELECT 1 FROM rockdev.source_topo_restyles r WHERE r.replacement_id=p.replacement_id)
        AND EXISTS(SELECT 1 FROM rockdev.climbing_presented_photos shown WHERE shown.photo_id=p.id)
      ORDER BY p.id LIMIT 4096`,[ids,SOURCE_IMPORT_ACTOR])).rows;
    return reply.header('cache-control','no-store').send({requestId,photos:z.array(z.object({id:uuid,sha256:hash}).strict()).parse(photos)});
  });
  input.server.post(base+'/climbing-media-snapshot',options,async(request,reply)=>{
    const body=MediaSnapshotRequestSchema.parse(request.body);uuid.parse(body.placeId);
    const c=await input.pool.connect();
    try{
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const cursor=(await c.query<{revision:string}>('SELECT revision::text FROM rockdev.climbing_media_places WHERE place_id=$1',[body.placeId])).rows[0];
      if(!cursor){await c.query('COMMIT');return reply.code(404).send({error:'media_unavailable'});}
      const identities=(await c.query<{id:string}>(`SELECT p.id FROM rockdev.protected_photos p
        JOIN rockdev.photo_submissions s ON s.id=p.submission_id WHERE s.boulder_id=$1
        UNION SELECT d.id FROM rockdev.drawing_documents d JOIN rockdev.protected_photos p ON p.id=d.photo_id
        JOIN rockdev.photo_submissions s ON s.id=p.submission_id WHERE s.boulder_id=$1 ORDER BY id LIMIT 4097`,[body.placeId])).rows;
      if(identities.length>4096)throw Error('Media snapshot exceeds its bound');
      const photos=(await c.query<NativeMedia&{id:string}>(`SELECT p.id,s.boulder_id place_id,p.id photo_id,NULL::uuid revision_id,
        b.object_key,b.sha256,b.byte_size,b.mime_type,1 revision_number,NULL::jsonb verification_result,s.captured_at
        FROM rockdev.protected_photos p JOIN rockdev.photo_submissions s ON s.id=p.submission_id JOIN rockdev.media_blobs b ON b.id=p.blob_id
        WHERE s.boulder_id=$1 AND p.deleted_at IS NULL AND b.purged_at IS NULL
          AND p.publication_state='ACTIVE' AND s.archived_at IS NULL
          AND EXISTS(SELECT 1 FROM rockdev.climbing_presented_photos presented WHERE presented.photo_id=p.id)
        ORDER BY p.id LIMIT 4097`,[body.placeId])).rows;
      const drawings=(await c.query<NativeMedia&{id:string}>(`SELECT d.id,s.boulder_id place_id,p.id photo_id,r.id revision_id,
        r.rendered_object_key object_key,r.rendered_png_sha256 sha256,r.rendered_png_byte_size byte_size,'image/png' mime_type,
        r.revision_number,r.verification_result,s.captured_at FROM rockdev.drawing_documents d
        JOIN rockdev.presented_drawing_revisions shown ON shown.drawing_document_id=d.id
        JOIN rockdev.drawing_revisions r ON r.id=shown.revision_id AND r.verified
        JOIN rockdev.protected_photos p ON p.id=d.photo_id JOIN rockdev.photo_submissions s ON s.id=p.submission_id
        WHERE s.boulder_id=$1 AND p.deleted_at IS NULL AND p.publication_state='ACTIVE' AND s.archived_at IS NULL
          AND d.archived_at IS NULL AND d.state<>'ARCHIVED'
          AND EXISTS(SELECT 1 FROM rockdev.climbing_presented_photos presented WHERE presented.photo_id=p.id)
        ORDER BY d.id LIMIT 4097`,[body.placeId])).rows;
      const bindings=new Map((await c.query<{id:string;canonical_problem_id:string;kind:'PROBLEM'|'ROUTE'|'PITCH'}>(`SELECT line.id,line.canonical_problem_id,core.record->>'kind' kind FROM rockdev.topo_lines line JOIN rockdev.climbing_cache core ON core.id=line.canonical_problem_id
        WHERE drawing_document_id=ANY($1::uuid[]) AND canonical_problem_id IS NOT NULL`,[drawings.map(row=>row.id)])).rows.map(row=>[row.id,{id:row.canonical_problem_id,kind:row.kind}]));
      const media=[...photos,...drawings].flatMap(row=>{const value=reference(row,row.id,bindings);return value?[value]:[];}).sort((a,b)=>a.id.localeCompare(b.id));
      const now=Date.now(),proof={requestId:body.requestId,content:{provider:'ROCKDEV',placeId:body.placeId,revision:cursor.revision,
        assetIds:identities.map(row=>row.id),media},issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+60000).toISOString()};
      const result=MediaSnapshotProofSchema.parse({...proof,proofSha256:createHash('sha256').update(canonicalValue(proof)).digest('hex')});
      await c.query('COMMIT');return reply.header('cache-control','no-store').send(result);
    }catch(error){await c.query('ROLLBACK').catch(()=>undefined);throw error;}finally{c.release();}
  });
  const lookup=async(asset:string,version:string|null,current:boolean):Promise<NativeMedia|undefined>=>{
    uuid.parse(asset);if(version)uuid.parse(version);
    const result=version?await input.pool.query(`SELECT s.boulder_id place_id,d.photo_id,r.id revision_id,
      r.rendered_object_key object_key,r.rendered_png_sha256 sha256,r.rendered_png_byte_size byte_size,
      'image/png' mime_type,r.revision_number,r.verification_result,s.captured_at
      FROM rockdev.drawing_documents d JOIN rockdev.drawing_revisions r ON r.drawing_document_id=d.id
      JOIN rockdev.protected_photos p ON p.id=d.photo_id JOIN rockdev.photo_submissions s ON s.id=p.submission_id
      WHERE d.id=$1 AND r.id=$2 AND r.verified AND p.deleted_at IS NULL AND
      (NOT $3::boolean OR (p.publication_state='ACTIVE' AND s.archived_at IS NULL AND d.archived_at IS NULL AND d.state<>'ARCHIVED'
        AND EXISTS(SELECT 1 FROM rockdev.presented_drawing_revisions shown WHERE shown.drawing_document_id=d.id AND shown.revision_id=r.id)
        AND EXISTS(SELECT 1 FROM rockdev.climbing_presented_photos shown WHERE shown.photo_id=p.id)))`,[asset,version,current]):
      await input.pool.query(`SELECT s.boulder_id place_id,p.id photo_id,NULL::uuid revision_id,b.object_key,b.sha256,b.byte_size,b.mime_type,
        1 revision_number,NULL::jsonb verification_result,s.captured_at FROM rockdev.protected_photos p
        JOIN rockdev.media_blobs b ON b.id=p.blob_id JOIN rockdev.photo_submissions s ON s.id=p.submission_id
        WHERE p.id=$1 AND p.deleted_at IS NULL AND b.purged_at IS NULL
        AND (NOT $2::boolean OR (p.publication_state='ACTIVE' AND s.archived_at IS NULL
          AND EXISTS(SELECT 1 FROM rockdev.climbing_presented_photos shown WHERE shown.photo_id=p.id)))`,[asset,current]);
    const row=result.rows[0] as NativeMedia|undefined;
    return row&&row.place_id&&row.object_key&&hash.safeParse(row.sha256).success&&Number(row.byte_size)>0&&Number(row.byte_size)<=64*1024*1024?row:undefined;
  };
  input.server.post(base+'/climbing-media-proof',options,async(request,reply)=>{
    const body=MediaProofRequestSchema.parse(request.body),row=await lookup(body.assetId,body.versionId,true);
    if(!row||body.versionId&&!hasVisibleTopoInk(row.verification_result))return reply.code(404).send({error:'media_unavailable'});
    const bindings=body.versionId?new Map((await input.pool.query<{id:string;canonical_problem_id:string;kind:'PROBLEM'|'ROUTE'|'PITCH'}>(`SELECT line.id,line.canonical_problem_id,core.record->>'kind' kind FROM rockdev.topo_lines line JOIN rockdev.climbing_cache core ON core.id=line.canonical_problem_id
      WHERE drawing_document_id=$1 AND canonical_problem_id IS NOT NULL`,[body.assetId])).rows.map(row=>[row.id,{id:row.canonical_problem_id,kind:row.kind}])):new Map<string,{id:string;kind:'PROBLEM'|'ROUTE'|'PITCH'}>();
    const media=reference(row,body.assetId,bindings);
    if(!media)return reply.code(409).send({error:'media_presentation_unavailable'});
    const now=Date.now(),proof={requestId:body.requestId,placeId:row.place_id,
      media,
      issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+60000).toISOString()};
    return reply.header('cache-control','no-store').send(MediaProofSchema.parse({...proof,
      proofSha256:createHash('sha256').update(canonicalValue(proof)).digest('hex')}));
  });
  input.server.get(base+'/media/climbing/:assetId/:versionId/:sha256',options,async(request,reply)=>{
    const p=z.object({assetId:uuid,versionId:z.union([uuid,z.literal('photo')]),sha256:hash}).strict().parse(request.params);
    if(!input.media)return reply.code(503).send({error:'media_provider_unavailable'});
    if(active>=2)return reply.header('retry-after','1').code(429).send({error:'media_busy'});
    active++;
    try{
      // Frozen editions may need a previous verified revision. The independent
      // provider credential does not grant a browser access to these bytes.
      const row=await lookup(p.assetId,p.versionId==='photo'?null:p.versionId,false);
      if(!row||row.sha256!==p.sha256)return reply.code(404).send({error:'media_unavailable'});
      if(row.revision_id&&!input.media.authorizeComposite)return reply.code(503).send({error:'media_provider_unavailable'});
      const signed=row.revision_id?await input.media.authorizeComposite!({photoId:row.photo_id,revisionId:row.revision_id,objectKey:row.object_key,sha256:row.sha256}):
        await input.media.authorizeRead({photoId:row.photo_id,objectKey:row.object_key,sha256:row.sha256});
      const response=await fetch(signed.url,{redirect:'error',signal:AbortSignal.timeout(60000)});
      if(!response.ok||!response.body){await response.body?.cancel();throw Error('media_read_failed');}
      const reader=response.body.getReader(),parts:Buffer[]=[];let size=0;
      try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;
        if(size>Number(row.byte_size))throw Error('media_integrity');parts.push(Buffer.from(part.value));}}
      finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
      const bytes=Buffer.concat(parts);
      if(size!==Number(row.byte_size)||createHash('sha256').update(bytes).digest('hex')!==p.sha256)throw Error('media_integrity');
      return reply.header('cache-control','no-store').header('x-content-sha256',p.sha256).header('content-length',size).type(row.mime_type).send(bytes);
    }finally{active--;}
  });
}
