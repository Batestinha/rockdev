import { z } from "zod";
import {
  DiscoveryPlaceReviewRequestSchema,RockdevPlaceMutationResponseSchema,type DiscoveryPlaceReviewRequest,
  DiscoveryCandidateSchema, DiscoveryMapPageSchema, DiscoveryStatusSchema, DiscoveryObservationRequestSchema,
  RockdevDetectorEvidenceIntentRequestSchema, RockdevDetectorEvidenceIntentResponseSchema, RockdevDetectorEvidenceCompletionResponseSchema,
  type DiscoveryMapMarker, type DiscoveryKind, type DiscoveryObservationRequest, type RockdevDetectorEvidenceIntentRequest,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

export async function discoveryJson(path:string,init?:RequestInit,maximum=8*1024**2):Promise<unknown> {
  const deadline=AbortSignal.timeout(30000);
  const response=await apiRequest(path,{...init,cache:"no-store",redirect:"error",signal:init?.signal?AbortSignal.any([init.signal,deadline]):deadline});
  const reader=response.body?.getReader();if(!reader)throw new Error("Discovery response is empty");
  let size=0,text="";const decoder=new TextDecoder("utf-8",{fatal:true});
  try {for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>maximum)throw new Error("Discovery response exceeds its size limit");text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();}
  finally {await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  const result=JSON.parse(text) as unknown;
  if(!response.ok){const error=result as {message?:string;error?:string};throw new Error(error.message??error.error??`Discovery request failed (${response.status})`);}
  return result;
}
export const discoveryPost=(path:string,body:unknown)=>discoveryJson(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
export async function loadDetectorStatus(signal?:AbortSignal) {
  return DiscoveryStatusSchema.parse(await discoveryJson("/v5/rockdev/detector/status",signal?{signal}:undefined));
}
export async function loadDetectorCandidates(input:{west:number;south:number;east:number;north:number;kind?:DiscoveryKind;
  minimumScore?:number;status?:DiscoveryMapMarker["status"];includeExcluded?:boolean},signal?:AbortSignal,
  onPage?:(page:{candidates:DiscoveryMapMarker[];truncated:boolean})=>void) {
  const candidates=new Map<string,DiscoveryMapMarker>();let cursor:string|undefined,truncated=false;
  const seenCursors=new Set<string>();
  while(candidates.size<5000) {
    signal?.throwIfAborted();const query=new URLSearchParams({west:String(input.west),south:String(input.south),east:String(input.east),north:String(input.north),
      limit:String(Math.min(cursor?1000:500,5000-candidates.size)),includeExcluded:String(input.includeExcluded??false)});
    if(cursor)query.set("cursor",cursor);if(input.kind)query.set("kind",input.kind);if(input.status)query.set("status",input.status);
    if(input.minimumScore!==undefined)query.set("minimumScore",String(input.minimumScore));
    const page=DiscoveryMapPageSchema.parse(await discoveryJson(`/v6/rockdev/detector/candidates/map?${query}`,signal?{signal}:undefined));
    signal?.throwIfAborted();for(const item of page.candidates)candidates.set(item.candidateId,item);
    truncated=Boolean(page.nextCursor)&&candidates.size>=5000;onPage?.({candidates:[...candidates.values()],truncated});
    if(!page.nextCursor)break;if(seenCursors.has(page.nextCursor))throw new Error("Discovery pagination did not advance");
    seenCursors.add(page.nextCursor);cursor=page.nextCursor;
  }
  return {candidates:[...candidates.values()],truncated};
}
export async function loadDetectorCandidate(id:string,signal:AbortSignal) {
  const candidate=DiscoveryCandidateSchema.parse(await discoveryJson(`/v6/rockdev/detector/candidates/${encodeURIComponent(id)}?includeFeedback=true`,{signal}));
  if(candidate.candidateId!==id)throw new Error("Candidate details do not match this selection");return candidate;
}
export async function uploadDetectorEvidence(objectId:string,file:File,input:RockdevDetectorEvidenceIntentRequest) {
  const request=RockdevDetectorEvidenceIntentRequestSchema.parse(input);
  const intent=RockdevDetectorEvidenceIntentResponseSchema.parse(await discoveryPost(`/v5/rockdev/detector/objects/${encodeURIComponent(objectId)}/evidence`,request));
  const response=await fetch(intent.uploadUrl,{method:intent.uploadMethod,headers:new Headers(intent.requiredHeaders),body:file,redirect:"error"});
  if(!response.ok)throw new Error(`Protected field photo upload failed (${response.status})`);
  return RockdevDetectorEvidenceCompletionResponseSchema.parse(await discoveryPost(`/v5/rockdev/detector/evidence/${intent.evidenceUploadId}/complete`,{}));
}
export async function submitDetectorReview(input:DiscoveryObservationRequest) {
  return z.object({objectId:z.string().uuid(),observationId:z.string().uuid(),revision:z.number().int(),replayed:z.boolean()}).strict()
    .parse(await discoveryPost("/v5/rockdev/detector/observations",DiscoveryObservationRequestSchema.parse(input)));
}

export async function reviewCandidateAsPlace(id:string,input:DiscoveryPlaceReviewRequest) {
  return RockdevPlaceMutationResponseSchema.parse(await discoveryPost(`/v7/rockdev/detector/candidates/${encodeURIComponent(id)}/review`,DiscoveryPlaceReviewRequestSchema.parse(input)));
}
