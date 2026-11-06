import {PlacePublicationStatusV1Schema,PublicationPreviewV1Schema,PublicationMutationV1Schema,WorkFeedV1Schema,UuidSchema} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {ClimbingSharingSchema} from '@topomare/rockexplorer/climbing/sharing';
import {RecordIdSchema} from '@topomare/rockexplorer/climbing/model';

async function request(path:string,init:RequestInit={}):Promise<unknown>{
  const deadline=AbortSignal.timeout(30_000);
  const response=await apiRequest(path,{...init,cache:'no-store',redirect:'error',signal:init.signal?AbortSignal.any([init.signal,deadline]):deadline});
  const text=await response.text();
  if(text.length>1_048_576)throw new Error('The publication response exceeds its size limit');
  // A gateway error page is HTML; report the status instead of the parser's message.
  let body:unknown;
  try{body=text?JSON.parse(text) as unknown:undefined;}
  catch{if(response.ok)throw new Error('The publication response could not be read');body=undefined;}
  if(!response.ok){
    const detail=body&&typeof body==='object'?body as {message?:unknown;error?:unknown}:{};
    const error=new Error(typeof detail.message==='string'?detail.message:typeof detail.error==='string'?detail.error:`Publication request failed (${response.status})`) as Error&{status?:number;code?:string};
    error.status=response.status;if(typeof detail.error==='string')error.code=detail.error;throw error;
  }
  return body;
}
const placePath=(placeId:string)=>`/v1/rockdev/places/${encodeURIComponent(UuidSchema.parse(placeId))}/publication`;

export async function loadClimbingSharing(placeId:string,signal?:AbortSignal){
  return ClimbingSharingSchema.parse(await request('/v1/rockdev/climbing/sharing/'+encodeURIComponent(RecordIdSchema.parse(placeId)),signal?{signal}:{}));
}

export async function loadPublicationStatus(placeId:string,signal?:AbortSignal){
  const status=PlacePublicationStatusV1Schema.parse(await request(placePath(placeId),signal?{signal}:{}));
  if(status.placeId!==placeId)throw new Error('Publication status belongs to a different place');
  return status;
}
export async function loadPublicationPreview(placeId:string,action:'APPROVE'|'WITHDRAW',signal?:AbortSignal){
  const preview=PublicationPreviewV1Schema.parse(await request(`${placePath(placeId)}/preview?action=${action}`,signal?{signal}:{}));
  if(preview.placeId!==placeId||preview.action!==action)throw new Error('Publication preview belongs to a different request');
  return preview;
}
/** Idempotent: retry with the same key after a lost acknowledgement. */
export async function changePublication(placeId:string,action:'approve'|'withdraw',input:{idempotencyKey:string;expectedRevision:number}){
  const body=PublicationMutationV1Schema.parse(input);
  return PlacePublicationStatusV1Schema.parse(await request(`${placePath(placeId)}/${action}`,{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
}
export async function loadWorkFeed(signal?:AbortSignal){
  return WorkFeedV1Schema.parse(await request('/v1/rockdev/work-feed',signal?{signal}:{}));
}
/** Opens the exact source-scoped RockDB record, never a name search. */
export function rockdbRecordUrl(origin:string,itemId:string):string{
  const url=new URL(origin);url.searchParams.set('selected',itemId);return url.toString();
}
