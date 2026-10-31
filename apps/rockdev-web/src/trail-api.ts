import {apiRequest} from '@topomare/rockdev-web-ui';
import {mapQueryBounds} from '@topomare/rockexplorer/map/primitives';
import {TrailListSchema,TrailRecordSchema,TrailMutationResponseSchema,TrailMergeRequestSchema,TrailMergeResponseSchema,TrailSplitRequestSchema,TrailSplitResponseSchema,trailOperationRequest,UuidSchema,
  type TrailRecord,type RockdevOfflineTrailOperation} from '@topomare/rockdev-contracts';

export class TrailRequestError extends Error{constructor(message:string,readonly status:number,readonly current?:TrailRecord){super(message);}}
export async function readTrailResponse(response:Response,maximum=9*1024**2){
  const reader=response.body?.getReader();if(!reader)throw new TrailRequestError('The trail service returned no response. Your drawing is retained. Please retry.',response.status);
  const decoder=new TextDecoder('utf-8',{fatal:true});let value='',bytes=0;
  try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>maximum)throw Error('The trail response exceeds its size limit.');
    value+=decoder.decode(part.value,{stream:true});}value+=decoder.decode();}
  catch{throw new TrailRequestError('The trail service returned an unreadable response. Your drawing is retained. Please retry.',response.status);}
  finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  if(!response.ok){let body:{message?:unknown;current?:unknown}={};
    try{body=JSON.parse(value) as typeof body;}catch{}
    const current=TrailRecordSchema.safeParse(body?.current);
    throw new TrailRequestError(typeof body?.message==='string'?body.message:
      response.status===401?'Sign in again to save your trail. Your drawing is retained.':
      response.status===403?'You do not have permission to save this trail. Your drawing is retained.':
      `The trail service is unavailable (${response.status}). Your drawing is retained. Please retry.`,response.status,current.success?current.data:undefined);
  }
  try{return JSON.parse(value) as unknown;}catch{throw new TrailRequestError('The trail service returned an unreadable response. Your drawing is retained. Please retry.',response.status);}
}
async function request(path:string,init:RequestInit={}){
  const response=await apiRequest(path,{...init,cache:'no-store',redirect:'error',signal:init.signal?
    AbortSignal.any([init.signal,AbortSignal.timeout(30_000)]):AbortSignal.timeout(30_000)});
  return readTrailResponse(response);
}
export async function loadTrailPage(query:{bbox?:readonly number[];search?:string;cursor?:string},signal?:AbortSignal){
  const parameters=new URLSearchParams({limit:'100'});
  if(query.bbox)parameters.set('bbox',query.bbox.join(','));if(query.search)parameters.set('search',query.search);
  if(query.cursor)parameters.set('cursor',query.cursor);
  return TrailListSchema.parse(await request('/v3/rockdev/trails?'+parameters,signal?{signal}:{}));
}
/** Keep wrapped world cameras within the provider bounds and share one request
 * and record budget across both sides of the dateline. */
export async function loadTrailViewport(bounds:readonly [number,number,number,number],signal?:AbortSignal){
  const boxes=mapQueryBounds(bounds,85),records=new Map<string,TrailRecord>();let pages=0,limited=false;
  for(const bbox of boxes){
    let cursor:string|undefined;
    do{
      signal?.throwIfAborted();
      if(pages>=5){limited=true;break;}
      const result=await loadTrailPage({bbox,...(cursor?{cursor}:{})},signal);pages++;
      for(const record of result.records){
        const previous=records.get(record.trailId);
        if(!previous&&records.size>=500){limited=true;continue;}
        if(!previous||record.revision>previous.revision)records.set(record.trailId,record);
      }
      cursor=result.nextCursor??undefined;
    }while(cursor);
  }
  signal?.throwIfAborted();return {records:[...records.values()],limited};
}
export async function loadTrail(id:string,signal?:AbortSignal){const record=TrailRecordSchema.parse(await request('/v3/rockdev/trails/'+UuidSchema.parse(id),signal?{signal}:{}));
  if(record.trailId!==id)throw Error('This trail response belongs to another record.');return record;}
export async function saveTrail(operation:RockdevOfflineTrailOperation){
  const method=operation.kind==='TRAIL_CREATE'?'POST':operation.kind==='TRAIL_UPDATE'?'PATCH':'DELETE';
  const result=TrailMutationResponseSchema.parse(await request('/v3/rockdev/trails'+(method==='POST'?'':'/'+operation.trailId),
    {method,headers:{'content-type':'application/json'},body:JSON.stringify(trailOperationRequest(operation))}));
  if(result.mutationId!==operation.operationId||result.record.trailId!==operation.trailId)throw Error('The save receipt does not match this trail.');return result;
}
/** Join trails into the first one. Online only: absorbed trails retire in the same transaction. */
export async function mergeTrails(trails:readonly TrailRecord[]){
  const body=TrailMergeRequestSchema.parse({mutationId:crypto.randomUUID(),observedAt:new Date().toISOString(),
    trails:trails.map(t=>({trailId:t.trailId,expectedRevision:t.revision}))});
  return TrailMergeResponseSchema.parse(await request('/v3/rockdev/trails/merge',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
}
/** Move some of a trail's sections into a new trail of their own. */
export async function splitTrail(trail:TrailRecord,segmentIds:readonly string[]){
  const body=TrailSplitRequestSchema.parse({mutationId:crypto.randomUUID(),observedAt:new Date().toISOString(),expectedRevision:trail.revision,
    newTrailId:crypto.randomUUID(),segmentIds});
  return TrailSplitResponseSchema.parse(await request(`/v3/rockdev/trails/${UuidSchema.parse(trail.trailId)}/split`,
    {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
}
