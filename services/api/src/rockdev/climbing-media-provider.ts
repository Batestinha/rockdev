import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {MediaProofRequestSchema,MediaProofSchema} from '@topomare/rockexplorer/climbing/media';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import type {DatabasePool} from '../database.js';
import type {RockdevMediaGateway} from './photo-service.js';
import {catalogTopoPresentation,hasVisibleTopoInk} from './catalog-topo-presentation.js';

const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/u);
type NativeMedia={place_id:string;photo_id:string;revision_id:string|null;object_key:string;sha256:string;byte_size:string;
  mime_type:string;revision_number:number;verification_result:unknown;captured_at:Date};
/** Rockdev proves specialist bytes and their native association. The climbing
 * owner alone decides where and to whom the reference is published. */
export function registerClimbingMediaProvider(input:{server:FastifyInstance;pool:DatabasePool;media?:RockdevMediaGateway},
  authenticate:(request:FastifyRequest)=>Promise<void>){
  const base='/v1/providers/rockdb-explorer',options={onRequest:authenticate};let active=0;
  const lookup=async(asset:string,version:string|null,current:boolean):Promise<NativeMedia|undefined>=>{
    uuid.parse(asset);if(version)uuid.parse(version);
    const result=version?await input.pool.query(`SELECT s.boulder_id place_id,d.photo_id,r.id revision_id,
      r.rendered_object_key object_key,r.rendered_png_sha256 sha256,r.rendered_png_byte_size byte_size,
      'image/png' mime_type,r.revision_number,r.verification_result,s.captured_at
      FROM rockdev.drawing_documents d JOIN rockdev.drawing_revisions r ON r.drawing_document_id=d.id
      JOIN rockdev.protected_photos p ON p.id=d.photo_id JOIN rockdev.photo_submissions s ON s.id=p.submission_id
      WHERE d.id=$1 AND r.id=$2 AND r.verified AND p.deleted_at IS NULL AND
      (NOT $3::boolean OR (p.publication_state='ACTIVE' AND s.archived_at IS NULL AND d.archived_at IS NULL AND d.state<>'ARCHIVED'
        AND EXISTS(SELECT 1 FROM rockdev.presented_drawing_revisions shown WHERE shown.drawing_document_id=d.id AND shown.revision_id=r.id)))`,[asset,version,current]):
      await input.pool.query(`SELECT s.boulder_id place_id,p.id photo_id,NULL::uuid revision_id,b.object_key,b.sha256,b.byte_size,b.mime_type,
        1 revision_number,NULL::jsonb verification_result,s.captured_at FROM rockdev.protected_photos p
        JOIN rockdev.media_blobs b ON b.id=p.blob_id JOIN rockdev.photo_submissions s ON s.id=p.submission_id
        WHERE p.id=$1 AND p.deleted_at IS NULL AND b.purged_at IS NULL
        AND (NOT $2::boolean OR (p.publication_state='ACTIVE' AND s.archived_at IS NULL))`,[asset,current]);
    const row=result.rows[0] as NativeMedia|undefined;
    return row&&row.place_id&&row.object_key&&hash.safeParse(row.sha256).success&&Number(row.byte_size)>0&&Number(row.byte_size)<=64*1024*1024?row:undefined;
  };
  input.server.post(base+'/climbing-media-proof',options,async(request,reply)=>{
    const body=MediaProofRequestSchema.parse(request.body),row=await lookup(body.assetId,body.versionId,true);
    if(!row||body.versionId&&!hasVisibleTopoInk(row.verification_result))return reply.code(404).send({error:'media_unavailable'});
    const presentation=body.versionId?catalogTopoPresentation({id:body.assetId,photo_id:row.photo_id,revision_id:row.revision_id,
      sha256:row.sha256,verification_result:row.verification_result},[]):undefined;
    if(body.versionId&&!presentation)return reply.code(409).send({error:'media_presentation_unavailable'});
    const now=Date.now(),proof={requestId:body.requestId,placeId:row.place_id,
      media:{id:body.assetId,assetId:body.assetId,versionId:body.versionId,provider:'ROCKDEV',kind:body.versionId?'TOPO':'PHOTO',
        revision:Number(row.revision_number),status:'READY',sha256:row.sha256,byteSize:Number(row.byte_size),mimeType:row.mime_type,
        capturedAt:row.captured_at.toISOString(),
        problemIds:presentation?.routes.map(route=>route.problemId)??[],...(presentation?{presentation}:{})},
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
