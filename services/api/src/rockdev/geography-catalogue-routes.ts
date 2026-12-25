// The geographical dataset catalogue lives in RockExplorer Geography. RockDev is its only writer: these routes add
// RockDev's permissions and the acting person, and pass the catalogue's own refusals through so a person can act on
// them. Nothing about a dataset is decided here.
import type {GeographyClient} from '@topomare/geography-client';
import {GeographyRefusal} from '@topomare/geography-client';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import type {RockdevPermissionKey} from '@topomare/rockdev-contracts';
import type {RockdevActor} from '../platform-rockdev-authorization-provider.js';

type Authorized=<T>(request:FastifyRequest,reply:FastifyReply,permission:RockdevPermissionKey,operation:(actor:RockdevActor)=>Promise<T>)=>Promise<T|FastifyReply>;
/** One part of an uploaded file. Smaller than every proxy between the browser and the catalogue allows. */
export const CATALOGUE_UPLOAD_PART_BYTES=8*1024*1024;
const Uuid=z.string().uuid(),Region=z.string().regex(/^[a-z][a-z0-9-]{1,62}$/u),Revision=z.number().int().positive().safe();
// The catalogue validates what a declaration says. This only bounds what is passed on.
const Passed=z.record(z.unknown()).refine(value=>JSON.stringify(value).length<=200_000,'Too large');
export const CatalogueOperationSchema=z.discriminatedUnion('operation',[
  z.object({operation:z.literal('region.install'),configuration:z.record(z.unknown()),mutationId:Uuid}).strict(),
  z.object({operation:z.literal('region.retire'),regionId:Region,mutationId:Uuid}).strict(),
  z.object({operation:z.literal('mount.list'),mountId:z.string().min(1).max(64),path:z.string().max(1000).optional()}).strict(),
  z.object({operation:z.literal('registrations'),regionId:Region}).strict(),
  z.object({operation:z.literal('registration.start'),registration:Passed}).strict(),
  z.object({operation:z.literal('registration.read'),id:Uuid}).strict(),
  z.object({operation:z.literal('registration.declare'),id:Uuid,expectedRevision:Revision,declaration:Passed}).strict(),
  z.object({operation:z.literal('registration.preview'),id:Uuid}).strict(),
  z.object({operation:z.literal('registration.estimate'),id:Uuid}).strict(),
  z.object({operation:z.literal('registration.activate'),id:Uuid,expectedRevision:Revision,mutationId:Uuid,detectors:z.array(z.string().max(64)).max(32)}).strict(),
  z.object({operation:z.literal('registration.abandon'),id:Uuid,expectedRevision:Revision}).strict(),
  z.object({operation:z.literal('dataset.change'),id:Uuid,expectedRevision:Revision,mutationId:Uuid,change:Passed}).strict(),
]);
export type CatalogueOperation=z.infer<typeof CatalogueOperationSchema>;

export function catalogueCall(geography:GeographyClient,input:CatalogueOperation,actor:string):Promise<unknown>{
  switch(input.operation){
    case 'region.install':return geography.post('/v1/catalogue/regions',{configuration:input.configuration,actor,mutationId:input.mutationId});
    case 'region.retire':return geography.call('catalogue.region.retire',[input.regionId,actor,input.mutationId]);
    case 'mount.list':return geography.call('catalogue.mount.list',[input.mountId,input.path]);
    case 'registrations':return geography.call('catalogue.registrations',[input.regionId]);
    case 'registration.start':return geography.call('catalogue.registration.start',[input.registration,actor]);
    case 'registration.read':return geography.call('catalogue.registration.read',[input.id]);
    case 'registration.declare':return geography.call('catalogue.registration.declare',[input.id,input.expectedRevision,input.declaration,actor]);
    case 'registration.preview':return geography.call('catalogue.registration.preview',[input.id]);
    case 'registration.estimate':return geography.call('catalogue.registration.estimate',[input.id]);
    case 'registration.activate':return geography.call('catalogue.registration.activate',[input.id,input.expectedRevision,input.mutationId,input.detectors,actor]);
    case 'registration.abandon':return geography.call('catalogue.registration.abandon',[input.id,input.expectedRevision,actor]);
    case 'dataset.change':return geography.call('catalogue.dataset.change',[input.id,input.expectedRevision,input.change,input.mutationId,actor]);
  }
}
/** A file name that is the same before and after URL encoding, so every proxy on the way reads the same path. The
 * browser reduces the name a person chose to this form and keeps the original as the suggested title. */
const UploadName=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u).refine(name=>!name.includes('..'));

export function registerGeographyCatalogueRoutes(server:FastifyInstance,authorized:Authorized,geography:GeographyClient|undefined,regionsChanged?:()=>Promise<unknown>){
  const provider=()=>{if(!geography)throw Object.assign(Error('catalogue_unavailable'),{statusCode:503,code:'catalogue_unavailable'});return geography;};
  const answer=async(reply:FastifyReply,work:()=>Promise<unknown>)=>{
    reply.header('cache-control','private, no-store');
    try{return await work();}
    catch(error){
      if(error instanceof GeographyRefusal){
        const held=typeof error.body.held==='number'?{held:error.body.held}:{};
        return reply.code(error.statusCode).send({error:error.code,...(error.detail?{message:error.detail}:{}),...held});
      }
      if(error&&typeof error==='object'&&'code' in error&&error.code==='catalogue_unavailable')return reply.code(503).send({error:'catalogue_unavailable',message:'The dataset catalogue is not configured on this installation.'});
      throw error;
    }
  };
  // Everyone who works in RockDev sees which regions exist, what data covers the ground and whether it is processed.
  server.get('/v1/rockdev/geography/catalogue',async(request,reply)=>authorized(request,reply,'rockdev.view',()=>answer(reply,()=>provider().call('catalogue.regions'))));
  server.get('/v1/rockdev/geography/catalogue/regions/:regionId/datasets',async(request,reply)=>authorized(request,reply,'rockdev.view',()=>
    answer(reply,()=>provider().call('catalogue.datasets',[z.object({regionId:Region}).strict().parse(request.params).regionId]))));
  server.get('/v1/rockdev/geography/catalogue/regions/:regionId/coverage',async(request,reply)=>authorized(request,reply,'rockdev.view',()=>
    answer(reply,()=>provider().call('catalogue.coverage',[z.object({regionId:Region}).strict().parse(request.params).regionId]))));
  server.get('/v1/rockdev/geography/catalogue/datasets/:id',async(request,reply)=>authorized(request,reply,'rockdev.view',()=>
    answer(reply,()=>provider().call('catalogue.dataset',[z.object({id:Uuid}).strict().parse(request.params).id]))));
  // Registering, changing and retiring datasets is administration.
  server.post('/v1/rockdev/geography/catalogue/operations',{bodyLimit:8*1024*1024},async(request,reply)=>authorized(request,reply,'rockdev.admin',actor=>answer(reply,async()=>{
    const input=CatalogueOperationSchema.parse(request.body),result=await catalogueCall(provider(),input,actor.topomareUserId);
    // A newly installed region may be the one that gives the scanner its grid. Its failure is not this request's.
    if(input.operation==='region.install'&&regionsChanged)await regionsChanged().catch(()=>undefined);
    return result;
  })));
  server.put('/v1/rockdev/geography/catalogue/uploads/:group/:name',{bodyLimit:CATALOGUE_UPLOAD_PART_BYTES},async(request,reply)=>authorized(request,reply,'rockdev.admin',actor=>answer(reply,async()=>{
    const params=z.object({group:Uuid,name:UploadName}).strict().parse(request.params);
    const query=z.object({offset:z.coerce.number().int().nonnegative().safe(),final:z.enum(['0','1'])}).strict().parse(request.query);
    if(!Buffer.isBuffer(request.body))return reply.code(415).send({error:'upload_content_type',message:'Send the file part as application/octet-stream.'});
    return provider().put(`/v1/catalogue/uploads/${params.group}/${params.name}?actor=${actor.topomareUserId}&offset=${query.offset}&final=${query.final}`,request.body);
  })));
}
