import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {z,ZodError} from 'zod';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {ClimbingRecordSchema,RecordIdSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingCommandBatchSchema,EditSchema,MergeSchema,ObserveSchema} from '@topomare/rockexplorer/climbing/record-state';
import {MediaAttachSchema} from '@topomare/rockexplorer/climbing/media';
import {FieldEditSchema} from '@topomare/rockexplorer/climbing/fields';
import {RockdevOfflineRopedClimbsV1Schema,ROCKDEV_OFFLINE_ROPED_CLIMBS_V1_CONTRACT} from '@topomare/rockdev-contracts';

type Authorize=(request:FastifyRequest,reply:FastifyReply,work:(credential:string)=>Promise<unknown>)=>Promise<unknown>;
/** The editor transports the original credential and owner commands. Revisions,
 * idempotency, identity and relationships are checked once by Rockexplorer. */
export function registerClimbingEditorRoutes(server:FastifyInstance,client:ClimbingClient,authorize:Authorize){
  const base='/v1/rockdev/climbing';
  const route=(method:'GET'|'POST'|'PATCH',path:string,work:(credential:string,request:FastifyRequest)=>Promise<unknown>)=>
    server.route({method,url:base+path,handler:async(request,reply)=>authorize(request,reply,async credential=>{
      try{return await work(credential,request);}catch(error){
        if(error instanceof ClimbingTransportError)return reply.code(error.status).send({error:error.code});
        if(error instanceof ZodError)return reply.code(400).send({error:'invalid_climbing_request'});throw error;
      }
    })});
  const id=(request:FastifyRequest)=>z.object({id:RecordIdSchema}).strict().parse(request.params).id;
  route('GET','/records',(credential,request)=>{const q=z.object({after:RecordIdSchema.optional(),
    limit:z.coerce.number().int().min(1).max(250).default(100),
    includeArchived:z.enum(['true','false']).default('true').transform(value=>value==='true')}).strict().parse(request.query);
    return client.page(credential,{limit:q.limit,includeArchived:q.includeArchived,...(q.after?{after:q.after}:{})});});
  route('GET','/records/:id',(credential,request)=>client.editorRecord(credential,id(request)));
  route('GET','/sharing/:id',(credential,request)=>client.sharing(credential,id(request)));
  route('GET','/records/:id/evidence',(credential,request)=>client.evidence(credential,id(request)));
  route('GET','/changes',(credential,request)=>{const q=z.object({after:z.string().regex(/^\d{1,19}$/u).optional(),
    limit:z.coerce.number().int().min(1).max(250).default(100)}).strict().parse(request.query);
    return client.changes(credential,{limit:q.limit,...(q.after?{after:q.after}:{})});});
  route('GET','/explorer',(credential,request)=>client.editorExplorerPage(credential,request.query));
  // Saved for offline use: the account's readable cliffs, routes and pitches
  // with their exact owner revisions, the bases an offline edit must name.
  route('GET','/offline-roped',async credential=>{const workspace=await client.editorWorkspace(credential);
    return RockdevOfflineRopedClimbsV1Schema.parse({schemaVersion:1,contract:ROCKDEV_OFFLINE_ROPED_CLIMBS_V1_CONTRACT,revision:workspace.revision,
      records:[...workspace.places.filter(place=>place.kind==='CLIFF').map(place=>({record:place.record,updatedAt:place.updatedAt})),...workspace.ropedClimbs],
      segments:workspace.access.filter(record=>record.kind==='PATH_SEGMENT')});});
  route('GET','/explorer/detail',(credential,request)=>client.explorerDetail(credential,z.object({id:RecordIdSchema}).strict().parse(request.query).id));
  route('GET','/explorer/guide-original',(credential,request)=>{
    const q=z.object({id:RecordIdSchema,documentId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.query);
    return client.guideOriginal(credential,q.id,q.documentId,q.sha256,request.headers.range);
  });
  route('POST','/records',(credential,request)=>{const body=z.object({mutationId:z.string().uuid(),record:ClimbingRecordSchema}).strict().parse(request.body);
    return client.create(credential,body.mutationId,body.record);});
  route('PATCH','/records/:id',(credential,request)=>client.edit(credential,id(request),EditSchema.parse(request.body)));
  route('POST','/records/:id/fields',(credential,request)=>client.field(credential,id(request),FieldEditSchema.parse(request.body)));
  route('POST','/records/:id/observations',(credential,request)=>client.observe(credential,id(request),ObserveSchema.parse(request.body)));
  route('POST','/records/:id/media',(credential,request)=>client.attachMedia(credential,id(request),MediaAttachSchema.parse(request.body)));
  route('POST','/commands',(credential,request)=>client.batch(credential,ClimbingCommandBatchSchema.parse(request.body)));
  route('POST','/merges',(credential,request)=>client.merge(credential,MergeSchema.parse(request.body)));
}
