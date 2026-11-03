import {GeographyClient} from '@topomare/geography-client';
import {sharedLayers} from './shared-geography.js';
import { z } from "zod";
import { Sha256Schema } from "@topomare/rockdev-contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MapLayerService } from "./map-layer-service.js";
import type { DatabasePool } from "../database.js";

export function registerMapLayerRoutes(input:{server:FastifyInstance;pool:DatabasePool;
  service?:MapLayerService;sharedGeography?:GeographyClient;
  authorize:(request:FastifyRequest,reply:FastifyReply,work:()=>Promise<unknown>)=>Promise<unknown>;
  domainError:(error:unknown,reply:FastifyReply)=>unknown}) {
  const service=input.sharedGeography?sharedLayers(input.sharedGeography):input.service??new MapLayerService(input.pool),query=z.object({sourceSha256:Sha256Schema.optional()}).strict();
  const dataQuery=z.object({revision:z.string().regex(/^[0-9]{1,18}$/u).optional()}).strict();
  input.server.addHook('onClose',async()=>service.geology.close());
  const identity=z.object({layerId:z.string().regex(/^[a-z][a-z0-9-]{0,79}$/u),revision:z.string().regex(/^[0-9]{1,18}$/u)}).strict();
  const safe=(request:FastifyRequest,reply:FastifyReply,work:()=>Promise<unknown>)=>input.authorize(request,reply,async()=>{
    try{return await work();}catch(error){return input.domainError(error,reply);}
  });
  input.server.get('/v4/rockdev/map-layers',async(request,reply)=>safe(request,reply,()=>service.catalog(request.query)));
  input.server.get('/v1/rockdev/geology/rock-types/tiles/:z/:x/:y',async(request,reply)=>safe(request,reply,async()=>{
    const {revision,format}=dataQuery.extend({format:z.enum(['vector']).optional(),
      // Tiles are cached as immutable: this changes whenever the same revision is drawn differently.
      display:z.enum(['2','3']).optional()}).parse(request.query);
    const packet=format==='vector'?await service.geology.vectorTile(request.params,revision):await service.geology.tile(request.params,revision);
    if(format==='vector')reply.type('application/vnd.mapbox-vector-tile');
    return reply.header('cache-control',revision?'private, max-age=31536000, immutable':'private, max-age=60').send(packet);
  }));
  input.server.post('/v5/rockdev/geology/context',{bodyLimit:8192},async(request,reply)=>
    safe(request,reply,()=>service.lneg.context(request.body,dataQuery.parse(request.query).revision)));
  input.server.get('/v5/rockdev/geology/legends',async(request,reply)=>safe(request,reply,async()=>{
    const cursor=z.object({longitude:z.coerce.number().min(-180).max(180),latitude:z.coerce.number().min(-85).max(85)}).strict();
    if(cursor.safeParse(request.query).success){
      const {longitude,latitude}=cursor.parse(request.query),result=await service.lneg.context({coordinates:[[longitude,latitude]]});
      const maps=result.samples[0]!.maps;
      return {schemaVersion:5,contract:'topomare.rockdev.geology-legends.v5',observedAt:result.observedAt,
        page:1,pageSize:20,total:maps.length,maps};
    }
    return service.lneg.legends(request.query);
  }));
  input.server.get('/v5/rockdev/geology/maps/:revision/:id/legend',async(request,reply)=>safe(request,reply,async()=>{
    const {revision,id}=z.object({revision:z.string().regex(/^[0-9]{1,18}$/u),id:z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/u)}).strict().parse(request.params);
    return service.lneg.map(id,revision);
  }));
  input.server.get('/v5/rockdev/geology/maps/:revision/:id/artifacts/:sha256',async(request,reply)=>safe(request,reply,async()=>{
    const {revision,id,sha256}=z.object({revision:z.string().regex(/^[0-9]{1,18}$/u),id:z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/u),sha256:Sha256Schema}).strict().parse(request.params);
    const {artifact,stream}=await service.lneg.artifact(id,revision,sha256);
    const inline=artifact.mediaType==='application/pdf'||artifact.mediaType==='image/png'||artifact.mediaType==='image/jpeg';
    return reply.header('cache-control','private, max-age=31536000, immutable').header('etag',`"${sha256}"`)
      .header('x-content-type-options','nosniff').header('content-length',artifact.byteSize)
      .header('content-disposition',inline?'inline':'attachment').type(inline?artifact.mediaType:'application/octet-stream').send(stream);
  }));
  input.server.get('/v5/rockdev/geology/outline/:collectionId/:featureId',async(request,reply)=>safe(request,reply,async()=>{
    const {collectionId,featureId}=z.object({collectionId:z.string().max(120),featureId:z.string().max(200)}).strict().parse(request.params);
    return service.lneg.outline(collectionId,featureId,dataQuery.parse(request.query).revision);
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
