import {z} from 'zod';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {ApproachMutationResponseSchema,ApproachQueryV2Schema,RockdevAccessPlaceResponseV2Schema,RockdevOfflineApproachOperationSchema,
  rockdevOfflineApproachRequest,UuidSchema,RockdevAccessEndpointContextV2Schema,type RockdevOfflineApproachOperation} from '@topomare/rockdev-contracts';

async function boundedJson(response:Response,maximum:number){
  const reader=response.body?.getReader();if(!reader)throw Error('The approach response is empty.');
  let text='',size=0;const decoder=new TextDecoder('utf-8',{fatal:true});
  try{for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;
    if(size>maximum)throw Error('The approach response exceeds its size limit.');text+=decoder.decode(chunk.value,{stream:true});}text+=decoder.decode();
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}return JSON.parse(text) as unknown;
}
async function request(path:string,init:RequestInit={}){
  const response=await apiRequest(path,{...init,cache:'no-store',redirect:'error',
    signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(30_000)]):AbortSignal.timeout(30_000)});
  if(response.ok)return response;
  let detail=`Could not save approach (${response.status}).`;
  try{const body=await boundedJson(response,16384) as {message?:unknown};if(typeof body.message==='string')detail=body.message;}catch{/* Keep HTTP error. */}
  throw Object.assign(new Error(detail),{status:response.status});
}
export async function loadSharedPlaceAccess(placeId:string,signal?:AbortSignal,input:unknown={characteristicFilters:[]}){
  UuidSchema.parse(placeId);const query=ApproachQueryV2Schema.parse(input),parameters=new URLSearchParams({characteristicFilters:JSON.stringify(query.characteristicFilters)});
  const value=RockdevAccessPlaceResponseV2Schema.parse(await boundedJson(await request(`/v2/rockdev/places/${encodeURIComponent(placeId)}/access?${parameters}`,
    signal?{signal}:{}),16*1024**2));
  if(value.placeId!==placeId)throw Error('Approach response belongs to a different place.');return value;
}
export async function loadSharedEndpointContext(id:string,kind:'PARKING'|'ENTRY_POINT',signal?:AbortSignal){
  UuidSchema.parse(id);
  const response=RockdevAccessEndpointContextV2Schema.parse(await boundedJson(await request(
    `/v2/rockdev/access/${kind==='PARKING'?'parkings':'sector-points'}/${id}/context`,signal?{signal}:{}),131072));
  if(response.endpointId!==id||response.endpointKind!==kind)throw Error('Shared endpoint context belongs to a different point.');
  return response;
}
export function approachOperationEndpoint(op:RockdevOfflineApproachOperation):{path:string;method:'POST'|'PATCH'|'DELETE'}{
  const root='/v2/rockdev/access',id=(value:string)=>encodeURIComponent(UuidSchema.parse(value));
  switch(op.kind){
    case 'APPROACH_CREATE':return {path:`${root}/approaches`,method:'POST'};
    case 'APPROACH_IDENTITY':return {path:`${root}/approaches/${id(op.approachId)}`,method:'PATCH'};
    case 'APPROACH_SEGMENT':return {path:`${root}/approaches/${id(op.approachId)}/segments/${id(op.segmentId)}`,method:'PATCH'};
    case 'APPROACH_PATH':return {path:`${root}/approaches/${id(op.approachId)}/paths/${id(op.pathId)}`,method:'PATCH'};
    case 'APPROACH_OWNERS':return {path:`${root}/approaches/${id(op.approachId)}/owners`,method:'PATCH'};
    case 'APPROACH_RETIRE':return {path:`${root}/approaches/${id(op.approachId)}`,method:'DELETE'};
    case 'APPROACH_PREFERENCES':return {path:`${root}/sectors/${id(op.sectorId)}/preferences`,method:'PATCH'};
    case 'APPROACH_PARKING_CREATE':return {path:`${root}/parkings`,method:'POST'};
    case 'APPROACH_PARKING_UPDATE':return {path:`${root}/parkings/${id(op.parkingId)}`,method:'PATCH'};
    case 'APPROACH_ENTRY_CREATE':return {path:`${root}/sector-points`,method:'POST'};
    case 'APPROACH_ENTRY_UPDATE':return {path:`${root}/sector-points/${id(op.entryPointId)}`,method:'PATCH'};
    case 'APPROACH_ENDPOINT_RETIRE':return {path:`${root}/${op.endpointKind==='PARKING'?'parkings':'sector-points'}/${id(op.endpointId)}`,method:'DELETE'};
  }
}
export async function submitSharedApproachOperation(input:RockdevOfflineApproachOperation){
  const op=RockdevOfflineApproachOperationSchema.parse(input),endpoint=approachOperationEndpoint(op),body=rockdevOfflineApproachRequest(op);
  const result=ApproachMutationResponseSchema.parse(await boundedJson(await request(endpoint.path,{method:endpoint.method,
    headers:{'content-type':'application/json'},body:JSON.stringify(body)}),65536));
  if(result.mutationId!==op.operationId)throw Error('Approach receipt does not bind the original edit.');return result;
}
export async function saveApproachSnapRadius(radiusMetres:number){
  z.number().finite().min(1).max(100).parse(radiusMetres);
  const result=z.object({snapRadiusMetres:z.number().finite().min(1).max(100)}).strict().parse(await boundedJson(
    await request('/v2/rockdev/access/snap-radius',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({radiusMetres})}),4096));
  if(result.snapRadiusMetres!==radiusMetres)throw Error('Snapping radius response differs from the selected value.');return result.snapRadiusMetres;
}
