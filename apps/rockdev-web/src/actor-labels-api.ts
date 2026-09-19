import {RockdevActorLabelsRequestSchema,RockdevActorLabelsResponseSchema} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';

export async function loadActorLabels(ids:string[],signal?:AbortSignal,
  request:(path:string,init:RequestInit)=>Promise<Response>=apiRequest){
  const body=RockdevActorLabelsRequestSchema.parse({ids:[...new Set(ids)]});
  if(!body.ids.length)return new Map<string,string>();
  const response=await request('/v4/rockdev/actors/labels',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),...(signal?{signal}:{}),cache:'no-store'});
  if(!response.ok)throw new Error(`Actor labels unavailable (${response.status})`);
  const {labels}=RockdevActorLabelsResponseSchema.parse(await response.json());
  return new Map(labels.map(label=>[label.id,label.displayName]));
}
