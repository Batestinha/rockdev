import {GeologyContextRequestSchema,GeologyContextResponseSchema,GeologyUnitOutlineSchema,type GeologyContextUnit} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
export async function loadGeologyOutline(unit:GeologyContextUnit){
  const {unitId,sourceId,sourceSha256,releaseId}=unit;
  const response=await apiRequest('/v1/rockdev/geology/unit-outline',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({unitId,sourceId,sourceSha256,...(releaseId?{releaseId}:{})})});
  if(!response.ok)throw Error('The retained unit outline could not be loaded');
  return GeologyUnitOutlineSchema.parse(await response.json());
}

export async function loadGeologyContext(coordinates:[number,number][],signal?:AbortSignal,
  request:(path:string,init:RequestInit)=>Promise<Response>=apiRequest) {
  const body=GeologyContextRequestSchema.parse({coordinates});
  const response=await request('/v4/rockdev/geology/context',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),...(signal?{signal}:{}),cache:'no-store'});
  if(!response.ok)throw new Error(`Geological context unavailable (${response.status})`);
  return GeologyContextResponseSchema.parse(await response.json());
}
