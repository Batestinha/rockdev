import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import type {DatabasePool} from '../database.js';
import type {RockdevMediaGateway} from './photo-service.js';

/** Authorize the exact owner-issued digest before signing specialist bytes. */
export function registerClimbingMediaReader(server:FastifyInstance,input:{client:ClimbingClient;pool:DatabasePool;
  media:RockdevMediaGateway|undefined;source:((id:string,sha:string)=>Promise<Buffer|undefined>)|undefined;
  credential:(request:FastifyRequest)=>string}){
  server.get('/v1/rockdev/climbing/media/:sha256',async(request,reply)=>{
    const {sha256}=z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/u)}).parse(request.params);
    try{
      const ref=await input.client.media(input.credential(request),sha256);
      reply.header('cache-control','private, no-store');
      if(ref.provider==='CATALOG'){
        const bytes=await input.source?.(ref.assetId,sha256);
        return bytes?reply.type(ref.mimeType).send(bytes):reply.code(404).send({error:'media_unavailable'});
      }
      if(ref.provider!=='ROCKDEV'||!input.media)return reply.code(404).send({error:'media_unavailable'});
      const row=ref.versionId?(await input.pool.query(`SELECT d.photo_id,r.rendered_object_key object_key FROM rockdev.drawing_revisions r
        JOIN rockdev.drawing_documents d ON d.id=r.drawing_document_id WHERE d.id=$1 AND r.id=$2 AND r.verified
        AND r.rendered_png_sha256=$3`,[ref.assetId,ref.versionId,sha256])).rows[0]:
        (await input.pool.query(`SELECT p.id photo_id,b.object_key FROM rockdev.protected_photos p JOIN rockdev.media_blobs b ON b.id=p.blob_id
          WHERE p.id=$1 AND b.sha256=$2 AND p.deleted_at IS NULL AND b.purged_at IS NULL`,[ref.assetId,sha256])).rows[0];
      if(!row)return reply.code(404).send({error:'media_unavailable'});
      const signed=ref.versionId?await input.media.authorizeComposite?.({photoId:row.photo_id,revisionId:ref.versionId,objectKey:row.object_key,sha256}):
        await input.media.authorizeRead({photoId:row.photo_id,objectKey:row.object_key,sha256});
      return signed?reply.redirect(signed.url):reply.code(503).send({error:'media_unavailable'});
    }catch(error){if(error instanceof ClimbingTransportError)return reply.code(error.status).send({error:error.code});throw error;}
  });
}
