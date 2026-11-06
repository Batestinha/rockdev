import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {GeographyClient} from '@topomare/geography-client';
import {GeographicSearchQuerySchema,GlobalGeographicResultSchema} from '@topomare/geography-contracts';

/** The same owner endpoint used by RockDB, after the original browser's authorization. */
export function registerGeographicSearchRoute(server:FastifyInstance,client:GeographyClient|undefined,
  authorize:(request:FastifyRequest,reply:FastifyReply,work:()=>Promise<unknown>)=>Promise<unknown>){
  server.get('/v2/rockdev/geographic-search',(request,reply)=>authorize(request,reply,async()=>{
    if(!client)return reply.code(503).send({error:'geography_unavailable'});
    const query=GeographicSearchQuerySchema.parse(request.query),parameters=new URLSearchParams();
    for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,String(value));
    return reply.header('cache-control','private, no-store').send(GlobalGeographicResultSchema.parse(
      await client.json('/v2/search?'+parameters)));
  }));
}
