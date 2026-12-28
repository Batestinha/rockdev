// Leads over HTTP. New, versioned routes: the opportunity routes keep their meaning for the screens that still use
// them. Identifiers of discovery objects and candidates are accepted wherever a lead is named, so old links work.
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z,ZodError} from 'zod';
import type {RockdevPermissionKey} from '@topomare/rockdev-contracts';
import type {RockdevActor} from '../platform-rockdev-authorization-provider.js';
import {LeadError} from './lead-reconciliation.js';
import type {LeadService} from './lead-service.js';
import type {LeadProjection} from './lead-projection.js';

type Authorized=<T>(request:FastifyRequest,reply:FastifyReply,permission:RockdevPermissionKey,operation:(actor:RockdevActor)=>Promise<T>)=>Promise<T|FastifyReply>;
const Id=z.object({id:z.string().uuid()}).strict();

export function registerLeadRoutes(server:FastifyInstance,authorized:Authorized,leads:LeadService,projection:LeadProjection,credential?:(request:FastifyRequest)=>string){
  const route=(method:'get'|'post',path:string,permission:RockdevPermissionKey,handler:(request:FastifyRequest,actor:RockdevActor,reply:FastifyReply)=>Promise<unknown>)=>
    server[method](path,{bodyLimit:512*1024},async(request,reply)=>authorized(request,reply,permission,async actor=>{
      reply.header('cache-control','private, no-store');
      try{return await handler(request,actor,reply);}
      catch(error){
        if(error instanceof LeadError)return reply.code(error.status).send({error:error.code,message:error.message,...error.detail});
        if(error instanceof ZodError)return reply.code(400).send({error:'invalid_request',issues:error.issues});
        throw error;
      }
    }));
  // Everyone who works in RockDev sees leads. Ordinary climbers have no RockDev permission and see none.
  route('get','/v1/rockdev/leads','rockdev.view',request=>leads.query(request.query));
  route('get','/v1/rockdev/leads/geography','rockdev.view',request=>leads.geography(request.query));
  route('get','/v1/rockdev/leads/matches','rockdev.view',request=>{
    const query=z.object({state:z.enum(['PENDING','SAME','DIFFERENT','OBSOLETE']).default('PENDING'),limit:z.coerce.number().int().min(1).max(500).default(100)}).strict().parse(request.query);
    return leads.matches(query.state,query.limit);
  });
  route('get','/v1/rockdev/leads/migration','rockdev.view',()=>projection.status());
  route('get','/v1/rockdev/leads/searched','rockdev.view',request=>leads.searchedGround(request.query));
  route('get','/v1/rockdev/leads/:id','rockdev.view',async(request,_actor,reply)=>
    await leads.dossier(Id.parse(request.params).id)??reply.code(404).send({error:'lead_not_found',message:'This lead does not exist.'}));
  // Contributions: whoever may add places may report leads and record what they found.
  route('post','/v1/rockdev/leads','rockdev.location.create',(request,actor)=>leads.report(actor.topomareUserId,request.body));
  route('post','/v1/rockdev/leads/:id/findings','rockdev.location.create',(request,actor)=>leads.recordFinding(actor.topomareUserId,Id.parse(request.params).id,request.body));
  route('post','/v1/rockdev/leads/findings/:id/withdrawal','rockdev.location.create',(request,actor)=>leads.withdrawFinding(actor.topomareUserId,Id.parse(request.params).id,request.body));
  // Searched ground is a contribution like a finding. Completing, busting and reopening change what a lead is for
  // everyone, so they ask for the permission that changes a place's stage.
  route('post','/v1/rockdev/leads/:id/searched','rockdev.location.create',(request,actor)=>leads.recordSearched(actor.topomareUserId,Id.parse(request.params).id,request.body));
  route('post','/v1/rockdev/leads/searched/:id/withdrawal','rockdev.location.create',(request,actor)=>leads.withdrawSearched(actor.topomareUserId,Id.parse(request.params).id,request.body));
  route('post','/v1/rockdev/leads/:id/resolution','rockdev.location.transition',(request,actor)=>leads.resolveLead(actor.topomareUserId,Id.parse(request.params).id,request.body));
  // Confirming creates or names a climbing place, so it asks for what adding a place asks for. The owner of climbing
  // places checks the person's own credential again.
  route('post','/v1/rockdev/leads/:id/confirmation','rockdev.location.create',(request,actor,reply)=>credential
    ?leads.confirm(actor.topomareUserId,credential(request),Id.parse(request.params).id,request.body)
    :Promise.resolve(reply.code(503).send({error:'climbing_unavailable',message:'Climbing places cannot be reached right now.'})));
  // Identity is a curator's decision.
  route('post','/v1/rockdev/leads/:id/merge','rockdev.curate',(request,actor)=>leads.merge(actor.topomareUserId,Id.parse(request.params).id,request.body));
  route('post','/v1/rockdev/leads/:id/split','rockdev.curate',(request,actor)=>leads.split(actor.topomareUserId,Id.parse(request.params).id,request.body));
  route('post','/v1/rockdev/leads/matches/:id/decision','rockdev.curate',(request,actor)=>leads.decideMatch(actor.topomareUserId,Id.parse(request.params).id,request.body));
  route('post','/v1/rockdev/leads/migration','rockdev.admin',async(request,actor)=>{
    const body=z.object({operation:z.enum(['start','report']),runId:z.string().uuid().optional()}).strict()
      .refine(value=>value.operation!=='start'||value.runId!==undefined,'Starting a run names it').parse(request.body);
    return body.operation==='start'?projection.startMigration('user:'+actor.topomareUserId,body.runId!):projection.report();
  });
}
