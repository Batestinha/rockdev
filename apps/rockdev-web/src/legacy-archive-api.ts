import {
  RockdevLegacyArchiveQuerySchema, RockdevLegacyArchivePageSchema, RockdevLegacyRetirementSchema,
  RockdevLegacyArchiveOverviewSchema, RockdevLegacyArchiveEvidenceQuerySchema, RockdevLegacyArchiveEvidencePageSchema,
  RockdevPhotoReadAuthorizationResponseSchema, UuidSchema, Sha256Schema,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import type { z } from "zod";

const root="/v2/rockdev/legacy-archive";
async function json(path:string,signal?:AbortSignal):Promise<unknown> {
  const deadline=AbortSignal.timeout(30_000);
  const response=await apiRequest(`${root}${path}`,{cache:"no-store",redirect:"error",signal:signal?AbortSignal.any([signal,deadline]):deadline});
  const reader=response.body?.getReader(); if(!reader) throw new Error("Archive response is empty");
  const decoder=new TextDecoder("utf-8",{fatal:true});let size=0,text="";
  try {
    for(;;) {const part=await reader.read();if(part.done)break;size+=part.value.byteLength;
      if(size>3_145_728)throw new Error("Archive response exceeds its size limit");text+=decoder.decode(part.value,{stream:true});}
    text+=decoder.decode();
  } finally {await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  if(!response.ok) throw new Error(response.status===403?"Archive access is no longer authorized."
    :response.status===404?"The archived record or protected object is unavailable.":`Archive request failed (${response.status}).`);
  return JSON.parse(text) as unknown;
}
const parameters=(query:Record<string,unknown>)=>new URLSearchParams(Object.entries(query).flatMap(([key,value])=>value===undefined?[]:[[key,String(value)]]));
export const archiveOverview=async(signal?:AbortSignal)=>RockdevLegacyArchiveOverviewSchema.parse(await json("",signal));
export async function archiveRetirements(input:z.input<typeof RockdevLegacyArchiveQuerySchema>={},signal?:AbortSignal) {
  const query=RockdevLegacyArchiveQuerySchema.parse(input);
  const result=RockdevLegacyArchivePageSchema.parse(await json(`/retirements?${parameters(query)}`,signal));
  if(result.retirements.length>query.limit||result.retirements.some(row=>(query.kind!=="ALL"&&row.kind!==query.kind)||
    (query.siteId&&row.siteId!==query.siteId)||row.retirementId===query.beforeRetirementId)||
    (result.nextRetirementId!==null&&result.nextRetirementId!==result.retirements.at(-1)?.retirementId)) throw new Error("Archive page does not match the requested scope");
  return result;
}
export async function archiveRetirement(id:string,signal?:AbortSignal) {
  UuidSchema.parse(id);const result=RockdevLegacyRetirementSchema.parse(await json(`/retirements/${id}`,signal));
  if(result.retirementId!==id)throw new Error("Archive response belongs to another retirement");return result;
}
export async function archiveEvidence(input:z.input<typeof RockdevLegacyArchiveEvidenceQuerySchema>,signal?:AbortSignal) {
  const query=RockdevLegacyArchiveEvidenceQuerySchema.parse(input);
  const result=RockdevLegacyArchiveEvidencePageSchema.parse(await json(`/evidence?${parameters(query)}`,signal));
  if(result.category!==query.category||result.retirementId!==(query.retirementId??null)||result.records.length>query.limit||
    result.records.some(row=>row.key===query.beforeKey)||(result.nextKey!==null&&result.nextKey!==result.records.at(-1)?.key)) throw new Error("Archive evidence does not match the requested scope");
  return result;
}
export async function archivePhoto(retirementId:string,photoId:string,sha256:string,signal?:AbortSignal) {
  UuidSchema.parse(retirementId);UuidSchema.parse(photoId);Sha256Schema.parse(sha256);
  const result=RockdevPhotoReadAuthorizationResponseSchema.parse(await json(`/retirements/${retirementId}/photos/${photoId}/read-authorization`,signal));
  if(result.sha256!==sha256)throw new Error("Protected archive response belongs to another image");return result;
}
