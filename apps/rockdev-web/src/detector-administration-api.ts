import {
  canonicalJson, UuidSchema, RockdevDetectorSnapshotsV3QuerySchema, RockdevDetectorSnapshotsV3ResponseSchema,
  type RockdevDetectorSnapshotsV3Query,
  RockdevDetectorSourcesV3QuerySchema, RockdevDetectorSourcesV3ResponseSchema,
  RockdevDetectorRunsV3QuerySchema, RockdevDetectorRunsV3ResponseSchema,
  RockdevDetectorModelsV3QuerySchema, RockdevDetectorModelsV3ResponseSchema,
  RockdevDetectorSourceV2RegistrationRequestSchema, RockdevDetectorSourceV2RegistrationResponseSchema,
  RockdevDetectorAutoCreationRequestSchema, RockdevDetectorAutoCreationBatchSchema,
  type RockdevDetectorSourcesV3Query, type RockdevDetectorRunsV3Query, type RockdevDetectorModelsV3Query,
  type RockdevDetectorSourceV2RegistrationRequest, type RockdevDetectorAutoCreationRequest,
} from "@topomare/rockdev-contracts";
import { detectorJson } from "./detector-generation-api.js";

const path = (name: string, query: Record<string,string | undefined>) => {
  const parameters=new URLSearchParams();
  for (const [key,value] of Object.entries(query)) if (value !== undefined) parameters.set(key,value);
  return `/v3/rockdev/detector/${name}${parameters.size ? `?${parameters}` : ""}`;
};
export async function listDetectorSources(input: RockdevDetectorSourcesV3Query = {}, signal?: AbortSignal) {
  const query=RockdevDetectorSourcesV3QuerySchema.parse(input);
  const response=RockdevDetectorSourcesV3ResponseSchema.parse(await detectorJson(path("sources",query),signal ? {signal} : undefined));
  if (response.sources.some(row=>(query.areaPlaceId && row.areaPlaceId!==query.areaPlaceId) || row.sourceRegistrationId===query.beforeSourceId)) throw new Error("Source page does not match the requested Area or cursor");
  return response;
}
export async function listDetectorRuns(input: RockdevDetectorRunsV3Query = {}, signal?: AbortSignal) {
  const query=RockdevDetectorRunsV3QuerySchema.parse(input);
  const response=RockdevDetectorRunsV3ResponseSchema.parse(await detectorJson(path("runs",query),signal ? {signal} : undefined));
  if (response.runs.some(row=>(query.areaPlaceId && row.areaPlaceId!==query.areaPlaceId) || row.jobId===query.beforeJobId)) throw new Error("Run page does not match the requested Area or cursor");
  return response;
}
export async function listDetectorModels(input: RockdevDetectorModelsV3Query = {}, signal?: AbortSignal) {
  const query=RockdevDetectorModelsV3QuerySchema.parse(input);
  const response=RockdevDetectorModelsV3ResponseSchema.parse(await detectorJson(path("models",query),signal ? {signal} : undefined));
  if (response.models.some(row=>(query.areaPlaceId && row.areaPlaceId!==query.areaPlaceId) || row.receiptId===query.beforeReceiptId)) throw new Error("Model page does not match the requested Area or cursor");
  return response;
}
export async function listDetectorSnapshots(input: RockdevDetectorSnapshotsV3Query = {}, signal?: AbortSignal) {
  const query=RockdevDetectorSnapshotsV3QuerySchema.parse(input);
  const response=RockdevDetectorSnapshotsV3ResponseSchema.parse(await detectorJson(path("training-snapshots",query),signal ? {signal} : undefined));
  if (response.snapshots.some(row=>(query.areaPlaceId && row.areaPlaceId!==query.areaPlaceId) || row.snapshotId===query.beforeSnapshotId)) throw new Error("Snapshot page does not match the requested Area or cursor");
  return response;
}
export async function registerDetectorSource(input: RockdevDetectorSourceV2RegistrationRequest, signal?: AbortSignal) {
  const request=RockdevDetectorSourceV2RegistrationRequestSchema.parse(input);
  const response=RockdevDetectorSourceV2RegistrationResponseSchema.parse(await detectorJson(path("sources",{}),{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(request),...(signal ? {signal} : {}),
  }));
  if (canonicalJson(response.source)!==canonicalJson(request.source)) throw new Error("Source acknowledgement differs from the reviewed source");
  return response;
}
export async function continueDetectorRun(runId: string, input: RockdevDetectorAutoCreationRequest, signal?: AbortSignal) {
  UuidSchema.parse(runId); const request=RockdevDetectorAutoCreationRequestSchema.parse(input);
  const response=RockdevDetectorAutoCreationBatchSchema.parse(await detectorJson(path(`runs/${encodeURIComponent(runId)}/continuations`,{}),{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(request),...(signal ? {signal} : {}),
  }));
  if (response.runId!==runId) throw new Error("Creation batch acknowledgement belongs to another run");
  return response;
}
