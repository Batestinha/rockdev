import {apiRequest,platformRequest} from '@topomare/rockdev-web-ui';
import {z} from 'zod';
import {ClimbingRecordSchema,RecordIdSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerItemSchema,ClimbingExplorerPageSchema} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingCommandBatchSchema,type ClimbingCommandBatch} from '@topomare/rockexplorer/climbing/record-state';
async function request(path:string,init:RequestInit={}){
 const response=await apiRequest('/v1/rockdev/climbing'+path,{...init,cache:'no-store',redirect:'error',signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(60_000)]):AbortSignal.timeout(60_000)});
 return readResponse(response,16*1024**2);
}
async function readResponse(response:Response,limit:number){
 if(!response.ok){await response.body?.cancel();throw new Error(response.status===409?'This record changed. Reload before saving.':`Could not save or load the record (${response.status}).`);}
 const reader=response.body?.getReader();if(!reader)throw Error('Empty climbing response');let size=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
 try{for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>limit)throw Error('Climbing response is too large');text+=decoder.decode(chunk.value,{stream:true});}text+=decoder.decode();}
 finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}return JSON.parse(text) as unknown;
}
export async function canAcceptReview(actorId:string,signal:AbortSignal){
 const response=await platformRequest('/v1/rockdev/review-access',{signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),cache:'no-store',redirect:'error'});
 const grant=z.object({actorId:z.string().uuid(),canAccept:z.boolean()}).strict().parse(await readResponse(response,1024));
 return grant.actorId===actorId&&grant.canAccept;
}
export const loadClimbingRecord=async(id:string,signal?:AbortSignal)=>ClimbingRecordSchema.parse(await request('/records/'+encodeURIComponent(RecordIdSchema.parse(id)),signal?{signal}:{}));
export const loadClimbingAttribution=async(id:string,signal?:AbortSignal)=>ClimbingExplorerItemSchema.parse(await request('/explorer/detail?'+new URLSearchParams({id:RecordIdSchema.parse(id)}),signal?{signal}:{}));
export const loadRopedChildren=async(id:string,signal?:AbortSignal)=>ClimbingExplorerPageSchema.parse(await request('/explorer?'+new URLSearchParams({parent:id,mode:'TREE',limit:'5000'}),signal?{signal}:{}));
export async function saveClimbingBatch(input:ClimbingCommandBatch){
 const batch=ClimbingCommandBatchSchema.parse(input),receipt=z.object({records:z.array(ClimbingRecordSchema),sequence:z.string(),replayed:z.boolean()}).strict()
  .parse(await request('/commands',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(batch)}));
 const expected=new Set(batch.commands.map(c=>c.operation==='CREATE'?c.record.id:c.id));
 const returned=new Map(receipt.records.map(record=>[record.id,record]));
 // Accepting a climb can also accept its pending ancestors. Each requested target must still occur exactly once.
 const includesReview=batch.commands.some(c=>c.operation==='ACCEPT_REVIEW');
 if(returned.size!==receipt.records.length||[...expected].some(id=>!returned.has(id))||
   (!includesReview&&returned.size!==expected.size)||batch.commands.some(c=>c.operation==='ACCEPT_REVIEW'&&
     (returned.get(c.id)?.review==='PENDING'||returned.get(c.id)!.revision<=c.expectedRevision))){
   throw Error('Save receipt does not match the edited records');
 }
 return receipt;
}

export const loadRopedSectors=async(signal?:AbortSignal)=>ClimbingExplorerPageSchema.parse(await request('/explorer?kind=SECTOR&mode=FLAT&limit=5000',signal?{signal}:{}));

export const loadRopedSegments=async(signal?:AbortSignal)=>ClimbingExplorerPageSchema.parse(await request('/explorer?kind=PATH_SEGMENT&mode=FLAT&limit=5000',signal?{signal}:{}));
