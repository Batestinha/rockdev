import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {RockdbServiceOriginSchema,PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT,type PlatformRockdevAuthorizationRequestV1} from '@topomare/rockdev-contracts';
import type {PlatformCredential} from './platform-rockdev-authorization-provider.js';
export const OsmLeaseSchema=z.object({accessToken:z.string().min(20).max(4096),origin:z.string().url(),osmUserId:z.string().regex(/^[1-9]\d*$/u),
 actorUserId:z.string().uuid(),approvalSha256:z.string().regex(/^[a-f0-9]{64}$/u),expiresAt:z.string().datetime()}).strict();
export type OsmLease=z.infer<typeof OsmLeaseSchema>;
export interface PlatformOsm{call(operation:'status'|'start'|'finish'|'disconnect'|'lease',authorization:PlatformRockdevAuthorizationRequestV1,payload:unknown):Promise<unknown>}
export const osmAuthorization=(method:PlatformRockdevAuthorizationRequestV1['method'],path:string,credential:PlatformCredential):PlatformRockdevAuthorizationRequestV1=>({schemaVersion:1,
 contract:PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT,requestId:randomUUID(),permissionKey:'rockdev.osm.publish',method,path,credential});
export class HttpPlatformOsm implements PlatformOsm{
 private origin:string;constructor(origin:string,private token:()=>Promise<string>,private fetcher:typeof fetch=fetch){this.origin=RockdbServiceOriginSchema.parse(origin);}
 async call(operation:'status'|'start'|'finish'|'disconnect'|'lease',authorization:PlatformRockdevAuthorizationRequestV1,payload:unknown){
  const r=await this.fetcher(this.origin+'/platform-api/internal/v1/rockdev/osm/'+operation,{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),headers:{authorization:'Bearer '+await this.token(),'content-type':'application/json'},body:JSON.stringify({authorization,payload})});
  if(!r.ok){await r.body?.cancel();throw Error('OSM account service is unavailable. Connect your own account and check your publishing permission.');}
  const reader=r.body?.getReader();if(!reader)throw Error('OSM account service returned no response.');let length=0;const parts:Uint8Array[]=[];
  try{for(;;){const part=await reader.read();if(part.done)break;length+=part.value.length;if(length>32768)throw Error('Invalid OSM account response.');parts.push(part.value);}}
  finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
 }
}
