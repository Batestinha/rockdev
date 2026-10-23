import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {CoordinateContextRequestSchema,IcnfIdentifyRequestSchema,RockdevSearchQuerySchema,NavigationRequestSchema,GeographicOfflineRequestSchema} from '@topomare/rockdev-contracts';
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
export function registerExplorerToolProvider(input:{server:FastifyInstance;pool:DatabasePool;layers:MapLayerService;navigation?:NavigationService;authenticate:(request:FastifyRequest)=>Promise<void>}){
  const base='/v1/providers/rockdb-explorer/tools',opts={onRequest:input.authenticate},search=new GeographicSearchService(input.pool),land=new LandContextService(input.pool),cadastre=new CadastralContextService(input.pool);
  input.server.get(base+'/capabilities',opts,async(_request,reply)=>reply.header('cache-control','private, no-store').send({schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:Boolean(input.navigation),inspect:true}));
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
