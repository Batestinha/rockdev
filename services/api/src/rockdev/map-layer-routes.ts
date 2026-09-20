import { z } from "zod";
import { Sha256Schema } from "@topomare/rockdev-contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MapLayerService } from "./map-layer-service.js";
import {GeologyContextService} from './geology-context-service.js';
import {LnegSheetCatalog} from './lneg-sheet-catalog.js';
import type { DatabasePool } from "../database.js";

export function registerMapLayerRoutes(input:{server:FastifyInstance;pool:DatabasePool;
  authorize:(request:FastifyRequest,reply:FastifyReply,work:()=>Promise<unknown>)=>Promise<unknown>;
  domainError:(error:unknown,reply:FastifyReply)=>unknown}) {
  const service=new MapLayerService(input.pool),geology=new GeologyContextService(input.pool),sheets=new LnegSheetCatalog(),query=z.object({sourceSha256:Sha256Schema.optional()}).strict();
  const identity=z.object({layerId:z.string().regex(/^[a-z][a-z0-9-]{0,79}$/u),revision:z.string().regex(/^[0-9]{1,18}$/u)}).strict();
  const safe=(request:FastifyRequest,reply:FastifyReply,work:()=>Promise<unknown>)=>input.authorize(request,reply,async()=>{
    try{return await work();}catch(error){return input.domainError(error,reply);}
  });
  input.server.get('/v4/rockdev/map-layers',async(request,reply)=>safe(request,reply,()=>service.catalog(request.query)));
  input.server.get('/v4/rockdev/map-layers/lneg/legend',async(request,reply)=>safe(request,reply,()=>service.geologyLegend()));
  input.server.post('/v4/rockdev/geology/context',{bodyLimit:8192},async(request,reply)=>
    safe(request,reply,()=>geology.atPoints(request.body)));
  input.server.post('/v1/rockdev/geology/unit-outline',{bodyLimit:2048},async(request,reply)=>
    safe(request,reply,()=>geology.outline(request.body)));
  input.server.get('/v4/rockdev/geology/sheets',async(request,reply)=>safe(request,reply,async()=>({sheets:sheets.list()})));
  input.server.get('/v4/rockdev/geology/sheets/:code/legend',async(request,reply)=>safe(request,reply,async()=>{
    const {code}=z.object({code:z.string().max(30)}).strict().parse(request.params);
    return sheets.get(code)??reply.code(404).send({error:'lneg_sheet_not_found'});
  }));
  input.server.get('/v1/rockdev/geology/local-sheets/:code',async(request,reply)=>safe(request,reply,async()=>{
    const {code}=z.object({code:z.string().regex(/^[0-9]{2}-[A-D]{1,2}(?:_[0-9]{2}-[A-D])?$/u)}).strict().parse(request.params);
    const {revision}=z.object({revision:z.string().regex(/^[0-9]{1,18}$/u).optional()}).strict().parse(request.query);
    return await service.lneg.local.sheet(code,revision)??reply.code(404).send({error:'local_carta_missing'});
  }));
  input.server.get('/v1/rockdev/geology/releases/:revision/artifacts/:sha256',async(request,reply)=>safe(request,reply,async()=>{
    const {revision,sha256}=z.object({revision:z.string().regex(/^[0-9]{1,18}$/u),sha256:Sha256Schema}).strict().parse(request.params);
    const {artifact,stream}=await service.lneg.local.artifact(revision,sha256);
    const inline=artifact.mediaType==='application/pdf'||artifact.mediaType==='image/png'||artifact.mediaType==='image/jpeg';
    return reply.header('cache-control','private, max-age=31536000, immutable').header('etag',`"${sha256}"`)
      .header('x-content-type-options','nosniff').header('content-length',artifact.byteSize)
      .header('content-disposition',inline?'inline':'attachment').type(inline?artifact.mediaType:'application/octet-stream').send(stream);
  }));
  for(const values of [false,true])input.server.get(`/v4/rockdev/map-layer-tiles/:layerId/:revision/:z/:x/:y${values?'.values':''}.png`,
    async(request,reply)=>safe(request,reply,async()=>{
      const p=identity.extend({z:z.coerce.number().int(),x:z.coerce.number().int(),y:z.coerce.number().int()}).parse(request.params);
      const q=query.parse(request.query),bytes=await service.tile(p.layerId,p.revision,p.z,p.x,p.y,values,q.sourceSha256);
      return reply.header('cache-control','private, max-age=86400, immutable').type('image/png').send(bytes);
    }));
  input.server.post('/v4/rockdev/map-layers/:layerId/:revision/inspect',{bodyLimit:16384},async(request,reply)=>safe(request,reply,async()=>{
    const p=identity.parse(request.params),q=query.parse(request.query);
    const body=z.object({coordinates:z.array(z.tuple([z.number().min(-180).lt(180),z.number().min(-85).max(85)])).min(1).max(64)}).strict().parse(request.body);
    return service.inspect(p.layerId,p.revision,body.coordinates,q.sourceSha256);
  }));
}
