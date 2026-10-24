import {LnegBoundsSchema,LnegLegendsResponseSchema,LnegMapResponseSchema,type LnegMapSummary} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
const idPattern=/^[a-z0-9][a-z0-9._-]{0,79}$/u;
export function canListLnegMaps(bounds:{west:number;south:number;east:number;north:number}){
  const {west,south,east,north}=bounds;return LnegBoundsSchema.safeParse({west,south,east,north}).success;
}
export async function loadLnegMaps(bounds:{west:number;south:number;east:number;north:number;zoom?:number},page:number,signal?:AbortSignal){
  const {west,south,east,north,zoom}=bounds;
  const query=new URLSearchParams({west:String(west),south:String(south),east:String(east),north:String(north),
    ...(zoom===undefined?{}:{zoom:String(zoom)}),page:String(page)});
  const response=await apiRequest(`/v5/rockdev/geology/legends?${query}`,signal?{signal}:undefined);
  if(!response.ok)throw Error(`Geological maps unavailable (${response.status})`);
  return LnegLegendsResponseSchema.parse(await response.json());
}
export async function loadLnegMap({id,revision}:Pick<LnegMapSummary,'id'|'revision'>,signal?:AbortSignal){
  if(!idPattern.test(id)||!/^[0-9]{1,18}$/u.test(revision))throw Error('Invalid local map ID');
  const response=await apiRequest(`/v5/rockdev/geology/maps/${revision}/${id}/legend`,signal?{signal}:undefined);
  if(!response.ok)throw Error(`Printed map unavailable (${response.status})`);
  return LnegMapResponseSchema.parse(await response.json());
}
export function lnegArtifactUrl(map:Pick<LnegMapSummary,'id'|'revision'>,sha256:string){
  if(!idPattern.test(map.id)||!/^[0-9]{1,18}$/u.test(map.revision)||!/^[a-f0-9]{64}$/u.test(sha256))throw Error('Invalid map artifact');
  return `/api/v5/rockdev/geology/maps/${map.revision}/${map.id}/artifacts/${sha256}`;
}
