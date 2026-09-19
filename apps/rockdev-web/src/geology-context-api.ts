import {GeologyContextRequestSchema,GeologyContextResponseSchema} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';

export async function loadGeologyContext(coordinates:[number,number][],signal?:AbortSignal,
  request:(path:string,init:RequestInit)=>Promise<Response>=apiRequest) {
  const body=GeologyContextRequestSchema.parse({coordinates});
  const response=await request('/v4/rockdev/geology/context',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),...(signal?{signal}:{}),cache:'no-store'});
  if(!response.ok)throw new Error(`Geological context unavailable (${response.status})`);
  return GeologyContextResponseSchema.parse(await response.json());
}
