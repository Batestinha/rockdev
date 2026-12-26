// The detection schedule over HTTP: what people who work in RockDev may see and ask for, and what only
// administrators decide.
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z,ZodError} from 'zod';
import type {RockdevPermissionKey} from '@topomare/rockdev-contracts';
import type {RockdevActor} from '../platform-rockdev-authorization-provider.js';
import {LeadError} from './lead-reconciliation.js';
import type {DetectionSchedule} from './detection-schedule.js';
import type {RegionalLearning} from './regional-learning.js';

type Authorized=<T>(request:FastifyRequest,reply:FastifyReply,permission:RockdevPermissionKey,operation:(actor:RockdevActor)=>Promise<T>)=>Promise<T|FastifyReply>;
const Id=z.object({id:z.string().uuid()}).strict();

export function registerDetectionRoutes(server:FastifyInstance,authorized:Authorized,schedule:DetectionSchedule,learning:RegionalLearning){
  const route=(method:'get'|'post'|'put',path:string,permission:RockdevPermissionKey,handler:(request:FastifyRequest,actor:RockdevActor)=>Promise<unknown>)=>
    server[method](path,{bodyLimit:256*1024},async(request,reply)=>authorized(request,reply,permission,async actor=>{
      reply.header('cache-control','private, no-store');
      try{return await handler(request,actor);}
      catch(error){
        if(error instanceof LeadError)return reply.code(error.status).send({error:error.code,message:error.message,...error.detail});
        if(error instanceof ZodError)return reply.code(400).send({error:'invalid_request',issues:error.issues});
        throw error;
      }
    }));
  // Everyone who works in RockDev sees how far processing has come and may ask for ground to be analysed first.
  // Asking reorders waiting work; it creates none and overrides nothing an administrator set.
  route('get','/v1/rockdev/detection/coverage','rockdev.view',request=>schedule.coverage(request.query));
  route('post','/v1/rockdev/detection/overview','rockdev.view',request=>schedule.overview(request.body));
  route('post','/v1/rockdev/detection/priorities','rockdev.view',(request,actor)=>schedule.prioritise(actor.topomareUserId,request.body));
  route('get','/v1/rockdev/detection/plans','rockdev.view',()=>schedule.plans());
  // Pausing, limits, cancelling and explicit reprocessing are administration.
  route('post','/v1/rockdev/detection/plans/:id/actions','rockdev.admin',(request,actor)=>schedule.planAction(actor.topomareUserId,Id.parse(request.params).id,request.body));
  route('put','/v1/rockdev/detection/controls','rockdev.admin',(request,actor)=>schedule.setControls(actor.topomareUserId,request.body));
  route('post','/v1/rockdev/detection/sync','rockdev.admin',async()=>({...await schedule.sync(),...await schedule.plans()}));
  // What each region's detector has learned, and the one thing a person decides about it: going back.
  route('get','/v1/rockdev/learning/regional','rockdev.admin',()=>learning.status());
  route('post','/v1/rockdev/learning/regional/rounds','rockdev.admin',()=>learning.round());
  route('post','/v1/rockdev/learning/regional/rollbacks','rockdev.admin',(request,actor)=>learning.rollback(actor.topomareUserId,request.body));
  route('put','/v1/rockdev/learning/regional/controls','rockdev.admin',(request,actor)=>learning.control(actor.topomareUserId,request.body));
}
