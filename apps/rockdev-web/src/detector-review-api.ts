import {
  DiscoveryPlaceReviewRequestSchema,RockdevPlaceMutationResponseSchema,type DiscoveryPlaceReviewRequest,
  DiscoveryScannerHistorySchema,DiscoveryCandidateSchema,DiscoveryLearningEvidenceV1Schema,DiscoveryMapPageSchema,DiscoveryStatusSchema,
  type DiscoveryMapMarker, type DiscoveryKind,
} from "@topomare/rockdev-contracts";
import {z} from 'zod';
import {ClimbingEditorPlaceMutationSchema} from '@topomare/rockexplorer/climbing/editor-places';
import { apiRequest } from "@topomare/rockdev-web-ui";

export async function discoveryJson(path:string,init?:RequestInit,maximum=8*1024**2):Promise<unknown> {
  const deadline=AbortSignal.timeout(30000);
  const response=await apiRequest(path,{...init,cache:"no-store",redirect:"error",signal:init?.signal?AbortSignal.any([init.signal,deadline]):deadline});
  const reader=response.body?.getReader();if(!reader)throw new Error("Discovery response is empty");
  let size=0,text="";const decoder=new TextDecoder("utf-8",{fatal:true});
  try {for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>maximum)throw new Error("Discovery response exceeds its size limit");text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();}
  finally {await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  let result:unknown;
  try{result=JSON.parse(text) as unknown;}catch{if(response.ok)throw new Error("Discovery response could not be read");result={};}
  if(!response.ok){const error=(result??{}) as {message?:string;error?:string};throw new Error(error.message??error.error??`Discovery request failed (${response.status})`);}
  return result;
}
export const discoveryPost=(path:string,body:unknown)=>discoveryJson(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
export async function loadDetectorStatus(signal?:AbortSignal) {
  return DiscoveryStatusSchema.parse(await discoveryJson("/v5/rockdev/detector/status",signal?{signal}:undefined));
}
export async function loadLearningEvidence(signal?:AbortSignal) {
  return DiscoveryLearningEvidenceV1Schema.parse(await discoveryJson("/v5/rockdev/detector/status?detail=learning-evidence",signal?{signal}:undefined));
}
export async function loadScannerHistory(signal?:AbortSignal){
  return DiscoveryScannerHistorySchema.parse(await discoveryJson('/v5/rockdev/detector/status?detail=scanner-revisions',signal?{signal}:undefined));
}
export const AREA_FOOTPRINT_MAX_SPAN_DEGREES=.04;
export async function loadDetectorCandidates(input:{west:number;south:number;east:number;north:number;kind?:DiscoveryKind;
  scannerRevisions?:string[];currentRevision?:string;minimumScore?:number;status?:DiscoveryMapMarker["status"];includeExcluded?:boolean;footprints?:boolean},signal?:AbortSignal,
  onPage?:(page:{candidates:DiscoveryMapMarker[];truncated:boolean})=>void) {
  const candidates=new Map<string,DiscoveryMapMarker>();let cursor:string|undefined,truncated=false;
  const seenCursors=new Set<string>();
  while(candidates.size<5000) {
    signal?.throwIfAborted();const query=new URLSearchParams({west:String(input.west),south:String(input.south),east:String(input.east),north:String(input.north),
      limit:String(Math.min(cursor?1000:500,5000-candidates.size)),includeExcluded:String(input.includeExcluded??false),detailContract:'13'});
    // Area outlines are drawn from about zoom 15, so only small viewports request them.
    if(input.footprints??input.east-input.west<=AREA_FOOTPRINT_MAX_SPAN_DEGREES)query.set('geometry','footprint');
    if(cursor)query.set("cursor",cursor);if(input.kind)query.set("kind",input.kind);if(input.status)query.set("status",input.status);
    if(input.scannerRevisions)query.set('scannerRevisions',input.scannerRevisions.length?input.scannerRevisions.join(','):'none');
    if(input.currentRevision)query.set('currentRevision',input.currentRevision);
    if(input.minimumScore!==undefined)query.set("minimumScore",String(input.minimumScore));
    const page=DiscoveryMapPageSchema.parse(await discoveryJson(`/v6/rockdev/detector/candidates/map?${query}`,signal?{signal}:undefined));
    signal?.throwIfAborted();for(const item of page.candidates)candidates.set(item.candidateId,item);
    truncated=Boolean(page.nextCursor)&&candidates.size>=5000;onPage?.({candidates:[...candidates.values()],truncated});
    if(!page.nextCursor)break;if(seenCursors.has(page.nextCursor))throw new Error("Discovery pagination did not advance");
    seenCursors.add(page.nextCursor);cursor=page.nextCursor;
  }
  return {candidates:[...candidates.values()],truncated};
}
type CandidateMapSnapshot=Awaited<ReturnType<typeof loadDetectorCandidates>>;
/** Publish a quick first page on an empty map, then a complete snapshot. A
 * viewport refresh must not shrink an existing map back to page one and rebuild
 * every cluster six times. Keep the last complete map if that refresh fails. */
export async function loadDetectorCandidateSnapshot(input:Parameters<typeof loadDetectorCandidates>[0],
  previous:CandidateMapSnapshot,signal:AbortSignal,publish:(snapshot:CandidateMapSnapshot)=>void){
  let partial:CandidateMapSnapshot|undefined,first=true,last=previous;
  const deliver=(next:CandidateMapSnapshot)=>{
    if(signal.aborted)return;
    // Identical polls must not rebuild either renderer's clustering index.
    if(next.truncated!==last.truncated||JSON.stringify(next.candidates)!==JSON.stringify(last.candidates))publish(next);
    last=next;
  };
  try {
    const complete=await loadDetectorCandidates(input,signal,page=>{
      partial=page;
      if(first&&previous.candidates.length===0)deliver(page);
      first=false;
    });
    deliver(complete);
  } catch(error) {
    if(previous.candidates.length===0&&partial)deliver(partial);
    throw error;
  }
}
function mergeDetectorSnapshots(rest?:CandidateMapSnapshot,boulders?:CandidateMapSnapshot):CandidateMapSnapshot|undefined {
  if(!rest&&!boulders)return;
  const byId=new Map<string,DiscoveryMapMarker>();
  for(const candidate of rest?.candidates??[])byId.set(candidate.candidateId,candidate);
  for(const candidate of boulders?.candidates??[])byId.set(candidate.candidateId,candidate);
  return {candidates:[...byId.values()],truncated:Boolean(rest?.truncated||boulders?.truncated)};
}
/** Area imports share one marker budget. Boulder leads, including OpenStreetMap,
 * are read on their own so a page of bedrock areas cannot hide them. */
export async function loadDetectorMapSnapshot(input:Omit<Parameters<typeof loadDetectorCandidates>[0],"kind">,
  previous:CandidateMapSnapshot,signal:AbortSignal,publish:(snapshot:CandidateMapSnapshot)=>void){
  let rest:CandidateMapSnapshot|undefined,boulders:CandidateMapSnapshot|undefined,announced=false,last=previous;
  const deliver=(next:CandidateMapSnapshot)=>{
    if(signal.aborted)return;
    if(next.truncated!==last.truncated||JSON.stringify(next.candidates)!==JSON.stringify(last.candidates))publish(next);
    last=next;
  };
  const emit=(interim:boolean)=>{
    const merged=mergeDetectorSnapshots(rest,boulders);
    if(!merged||interim&&(previous.candidates.length>0||announced||merged.candidates.length===0))return;
    if(interim)announced=true;
    deliver(merged);
  };
  const linked=new AbortController();
  const stop=()=>linked.abort();
  signal.addEventListener("abort",stop,{once:true});
  if(signal.aborted)stop();
  const loads=[
    loadDetectorCandidates(input,linked.signal,page=>{rest=page;emit(true);}),
    loadDetectorCandidates({...input,kind:"BOULDER"},linked.signal,page=>{boulders=page;emit(true);}),
  ];
  try {
    await Promise.all(loads);
    emit(false);
  } catch(error) {
    stop();
    await Promise.allSettled(loads);
    if(previous.candidates.length===0&&!signal.aborted)emit(false);
    throw error;
  } finally {
    signal.removeEventListener("abort",stop);
  }
}
export async function loadDetectorCandidate(id:string,signal:AbortSignal) {
  const candidate=DiscoveryCandidateSchema.parse(await discoveryJson(`/v6/rockdev/detector/candidates/${encodeURIComponent(id)}?detailContract=13`,{signal}));
  if(candidate.candidateId!==id)throw new Error("Candidate details do not match this selection");return candidate;
}
export async function reviewCandidateAsPlace(id:string,input:DiscoveryPlaceReviewRequest) {
  return z.union([ClimbingEditorPlaceMutationSchema,RockdevPlaceMutationResponseSchema]).parse(await discoveryPost(`/v7/rockdev/detector/candidates/${encodeURIComponent(id)}/review`,DiscoveryPlaceReviewRequestSchema.parse(input)));
}

export async function bustOpportunity(id:string,input:{requestId:string;outcome:'BUSTED';expectedObservationRevision:number}){
  return z.object({contract:z.literal('rockdev.opportunity-consumption.v1'),objectId:z.string().uuid(),outcome:z.literal('BUSTED'),placeId:z.null(),replayed:z.boolean()}).strict().parse(await discoveryPost(`/v7/rockdev/detector/candidates/${encodeURIComponent(id)}/review`,input));
}
