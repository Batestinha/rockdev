import { canonicalJson, NationalMapPackRequestSchema, NationalMapPackStatusSchema,
  type NationalMapPackRequest, type NationalMapPackStatus } from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

async function readStatus(response: Response): Promise<NationalMapPackStatus> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Map download response is empty");
  const decoder = new TextDecoder("utf-8", {fatal:true}); let size=0, text="";
  try {
    for (;;) {
      const part=await reader.read(); if(part.done)break;
      size+=part.value.byteLength;
      if(size>32_768)throw new Error("Map download response exceeds its size limit");
      text+=decoder.decode(part.value,{stream:true});
    }
    text+=decoder.decode();
  } finally { await reader.cancel().catch(()=>undefined); reader.releaseLock(); }
  let body:unknown;
  try { body=JSON.parse(text); }
  catch { throw new Error(response.ok?"Map download response is invalid":`Map download request failed (HTTP ${response.status}). Try again when the connection is available.`); }
  if (!response.ok) throw new Error(body && typeof body==="object" && "message" in body && typeof body.message==="string"
    ? body.message : "Map download request failed");
  return NationalMapPackStatusSchema.parse(body);
}

export async function createNationalMapPack(input:NationalMapPackRequest):Promise<NationalMapPackStatus> {
  const request=NationalMapPackRequestSchema.parse(input);
  const status=await readStatus(await apiRequest(`/v${request.schemaVersion}/rockdev/map-packs`,{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(request),
  }));
  if(status.requestId!==request.requestId||status.catalogVersion!==request.catalogVersion||canonicalJson(status.bounds)!==canonicalJson(request.bounds))
    throw new Error("Map download receipt belongs to a different request");
  return status;
}

export async function loadNationalMapPack(previous:NationalMapPackStatus,signal?:AbortSignal):Promise<NationalMapPackStatus> {
  const expected=NationalMapPackStatusSchema.parse(previous);
  const status=await readStatus(await apiRequest(`/v${expected.schemaVersion}/rockdev/map-packs/${expected.packId}`,signal?{signal}:undefined));
  const replanned=status.schemaVersion===8&&expected.schemaVersion===7&&status.replannedFromPackId===expected.packId;
  if((!replanned&&(status.packId!==expected.packId||status.requestId!==expected.requestId||
    status.catalogVersion!==expected.catalogVersion||status.totalFiles!==expected.totalFiles||
    status.requestedAt!==expected.requestedAt||status.completedFiles<expected.completedFiles))||
    canonicalJson(status.bounds)!==canonicalJson(expected.bounds))
    throw new Error("Map download status belongs to a different request or older progress");
  return status;
}
