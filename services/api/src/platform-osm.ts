import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {RockdbServiceOriginSchema,PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT,type PlatformRockdevAuthorizationRequestV1} from '@topomare/rockdev-contracts';
import type {PlatformCredential} from './platform-rockdev-authorization-provider.js';
export const OsmLeaseSchema=z.object({accountMode:z.literal('SHARED').optional(),accessToken:z.string().min(20).max(4096),origin:z.string().url(),osmUserId:z.string().regex(/^[1-9]\d*$/u),
 actorUserId:z.string().uuid(),approvalSha256:z.string().regex(/^[a-f0-9]{64}$/u),expiresAt:z.string().datetime()}).strict();
export type OsmLease=z.infer<typeof OsmLeaseSchema>;
const SharedOsmStatusSchema=z.object({accountMode:z.literal('SHARED'),configured:z.boolean(),connected:z.boolean(),
 origin:z.enum(['https://www.openstreetmap.org','https://master.apis.dev.openstreetmap.org']).optional(),
 osmUserId:z.string().regex(/^[1-9]\d*$/u).optional(),displayName:z.string().max(240).optional()}).strict()
 .refine(v=>!v.connected||(v.configured&&!!v.origin&&!!v.osmUserId&&v.displayName!==undefined));
export function parseSharedOsmStatus(value:unknown){const result=SharedOsmStatusSchema.safeParse(value);
 if(!result.success)throw Error('The shared OSM account is unavailable. Contact the RockDev administrator.');return result.data;}
export function parseSharedOsmLease(value:unknown){const result=OsmLeaseSchema.safeParse(value);
 if(!result.success||result.data.accountMode!=='SHARED')throw Error('The shared OSM account has not been commissioned.');return result.data;}
export interface PlatformOsm{call(operation:'status'|'start'|'finish'|'disconnect'|'lease',authorization:PlatformRockdevAuthorizationRequestV1,payload:unknown):Promise<unknown>}
export const osmAuthorization=(method:PlatformRockdevAuthorizationRequestV1['method'],path:string,credential:PlatformCredential):PlatformRockdevAuthorizationRequestV1=>({schemaVersion:1,
 contract:PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT,requestId:randomUUID(),permissionKey:'rockdev.osm.publish',method,path,credential});
export class HttpPlatformOsm implements PlatformOsm{
 private origin:string;constructor(origin:string,private token:()=>Promise<string>,private fetcher:typeof fetch=fetch){this.origin=RockdbServiceOriginSchema.parse(origin);}
 async call(operation:'status'|'start'|'finish'|'disconnect'|'lease',authorization:PlatformRockdevAuthorizationRequestV1,payload:unknown){
  const r=await this.fetcher(this.origin+'/platform-api/internal/v1/rockdev/osm/'+operation,{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),headers:{authorization:'Bearer '+await this.token(),'content-type':'application/json'},body:JSON.stringify({authorization,payload})});
  if(!r.ok){await r.body?.cancel();throw Error('The shared OSM account service is unavailable. Check your publishing permission or contact the RockDev administrator.');}
  const reader=r.body?.getReader();if(!reader)throw Error('OSM account service returned no response.');let length=0;const parts:Uint8Array[]=[];
  try{for(;;){const part=await reader.read();if(part.done)break;length+=part.value.length;if(length>32768)throw Error('Invalid OSM account response.');parts.push(part.value);}}
  finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
 }
}
