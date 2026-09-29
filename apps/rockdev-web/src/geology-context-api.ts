import {LnegContextRequestSchema,LnegContextResponseSchema,RockdevGeoJsonAreaSchema,type LnegUnit} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
export async function loadGeologyOutline(unit:LnegUnit,revision?:string){
  const response=await apiRequest(`/v5/rockdev/geology/outline/${encodeURIComponent(unit.collectionId)}/${encodeURIComponent(unit.featureId)}${revision?`?revision=${revision}`:''}`);
  if(!response.ok)throw Error('LNEG unit outline unavailable');
  const raw=await response.json() as {geometry:unknown;name:unknown};
  return {geometry:RockdevGeoJsonAreaSchema.parse(raw.geometry),name:String(raw.name)};
}

export async function loadGeologyContext(coordinates:[number,number][],signal?:AbortSignal,
  request:(path:string,init:RequestInit)=>Promise<Response>=apiRequest,revision?:string) {
  const body=LnegContextRequestSchema.parse({coordinates});
  const response=await request(`/v5/rockdev/geology/context${revision?`?revision=${revision}`:''}`,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),...(signal?{signal}:{}),cache:'no-store'});
  if(!response.ok)throw new Error(`Geological context unavailable (${response.status})`);
  return LnegContextResponseSchema.parse(await response.json());
}
