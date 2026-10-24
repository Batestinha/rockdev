import {GeographyClient} from '@topomare/geography-client';
import {forwardGeography} from './shared-geography.js';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {CoordinateContextRequestSchema,IcnfIdentifyRequestSchema,RockdevSearchQuerySchema,NavigationRequestSchema,GeographicOfflineRequestSchema,TrailQuerySchema,trailLines,pathDifficulty} from '@topomare/rockdev-contracts';
import {RockdevTrailService} from './trail-service.js';
import type {DatabasePool} from '../database.js';
import {GeographicSearchService} from './geographic-search-service.js';
import {NavigationError,type NavigationService} from './navigation-service.js';
import {LandContextService} from './land-context-service.js';
import {CadastralContextService} from './cadastral-context-service.js';
import {identifyIcnf} from './icnf-overlay-service.js';
import {budgetMapRead} from './map-read-budget.js';
import type {MapLayerService} from './map-layer-service.js';
const SearchQuery=z.object({q:z.string().trim().max(240),limit:z.coerce.number().int().min(1).max(100).default(25),
  geographicCursor:z.string().min(1).max(2048).optional(),longitude:z.coerce.number().min(-180).max(180).optional(),latitude:z.coerce.number().min(-90).max(90).optional()}).strict();
/** Public geographic context only. No working-place searches, editor or discovery commands. */
export function registerExplorerToolProvider(input:{server:FastifyInstance;pool:DatabasePool;layers:MapLayerService;navigation?:Pick<NavigationService,'route'>;sharedGeography?:GeographyClient;authenticate:(request:FastifyRequest)=>Promise<void>}){
  const base='/v1/providers/rockdb-explorer/tools',opts={onRequest:input.authenticate,preHandler:async(request:FastifyRequest,reply:FastifyReply)=>{const path=request.url.slice(base.length);if(input.sharedGeography&&!/^\/(trails|parkings)(?:\?|$)/u.test(path))return forwardGeography(input.sharedGeography,'/v1/tools'+path,request,reply);}},search=new GeographicSearchService(input.pool),land=new LandContextService(input.pool),cadastre=new CadastralContextService(input.pool);
  input.server.get(base+'/capabilities',opts,async(_request,reply)=>reply.header('cache-control','private, no-store').send({schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:Boolean(input.navigation),inspect:true}));
  const trails=new RockdevTrailService(input.pool);
  input.server.get(base+'/parkings',opts,async(request,reply)=>{
    const q=TrailQuerySchema.parse(request.query),b=q.bbox;
    const rows=await budgetMapRead(input.pool,()=>input.pool.query(`SELECT id,name,notes,capacity,aggregate_revision,ST_AsGeoJSON(location)::jsonb geometry
      FROM rockdev.access_parkings WHERE tombstoned_at IS NULL AND ($1::uuid IS NULL OR id>$1)
      AND ($2::float8 IS NULL OR location && ST_MakeEnvelope($2,$3,$4,$5,4326)) ORDER BY id LIMIT $6`,[q.cursor??null,...(b??[null,null,null,null]),q.limit+1]),AbortSignal.timeout(15000));
    return reply.header('cache-control','private, no-store').send({schemaVersion:1,contract:'topomare.explorer-parkings.v1',
      records:rows.rows.slice(0,q.limit).map(p=>({id:p.id,name:p.name,notes:p.notes??'',capacity:p.capacity===null?null:Number(p.capacity),revision:Number(p.aggregate_revision),geometry:p.geometry})),
      nextCursor:rows.rows.length>q.limit?rows.rows[q.limit-1]!.id:null});
  });
  input.server.get(base+'/trails',opts,async(request,reply)=>{
    const result=await budgetMapRead(input.pool,()=>trails.list(TrailQuerySchema.parse(request.query)),AbortSignal.timeout(15000));
    return reply.header('cache-control','private, no-store').send({schemaVersion:1,contract:'topomare.explorer-trails.v1',nextCursor:result.nextCursor,
      records:result.records.map(record=>({id:record.trailId,name:record.name??'Unnamed trail',notes:record.notes,revision:record.revision,
        parts:record.sections?.length?record.sections.flatMap(section=>section.mode==='FREE'&&section.backing!=='OSM'?[{coordinates:section.coordinates,difficulty:pathDifficulty([section]).difficulty}]:[]):trailLines(record.geometry).map(coordinates=>({coordinates,difficulty:record.difficulty})),
      }))});
  });
  input.server.get(base+'/search',opts,async(request,reply)=>{
    const q=SearchQuery.parse(request.query),result=await search.geographic(RockdevSearchQuerySchema.parse({...q,scope:'GEOGRAPHIC'}));
    return reply.header('cache-control','private, no-store').send(result);
  });
  input.server.get(base+'/search-region',opts,async(request,reply)=>reply.header('cache-control','private, no-store').send(await search.offlineRegion('rockdb-provider',GeographicOfflineRequestSchema.parse(request.query))));
  input.server.post(base+'/route',{...opts,bodyLimit:4096},async(request,reply)=>{
    reply.header('cache-control','private, no-store');if(!input.navigation)return reply.code(503).send({error:'navigation_unavailable'});
    try{return await input.navigation.route(NavigationRequestSchema.parse(request.body));}catch(error){if(error instanceof NavigationError)return reply.code(error.status).send({error:error.code});throw error;}
  });
  input.server.post(base+'/inspect/:section',{...opts,bodyLimit:8192},async(request,reply)=>{
    const section=z.enum(['icnf','classification','ownership','cadastral','geology']).parse((request.params as {section:string}).section);
    const body=section==='icnf'?IcnfIdentifyRequestSchema.parse(request.body):CoordinateContextRequestSchema.parse(request.body);
    const signal=AbortSignal.timeout(15_000);
    const value=await budgetMapRead(input.pool,async()=>{
      if(section==='cadastral')return cadastre.context(body,signal);
      if(section==='classification'||section==='ownership')return land.context({...body,section});
      if(section==='geology')return input.layers.lneg.context({coordinates:[body.coordinate]});
      const client=await input.pool.connect();
      try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query('SET LOCAL statement_timeout=10000');
        const data=await identifyIcnf(client,body);await client.query('COMMIT');return data;
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    },signal);
    return reply.header('cache-control','private, no-store').send(value);
  });
}
