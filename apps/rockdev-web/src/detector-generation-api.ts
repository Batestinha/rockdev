import {
  RockdevDetectorGenerationActivationRequestSchema,
  RockdevDetectorGenerationActivationSchema,
  RockdevDetectorGenerationJobResponseSchema,
  RockdevDetectorGenerationProfileCreateRequestSchema,
  RockdevDetectorGenerationProfileCreateResponseSchema,
  RockdevDetectorGenerationProfileListResponseSchema,
  RockdevDetectorGenerationProfileSchema,
  RockdevDetectorRunCreateRequestSchema,
  RockdevDetectorShadowRunRequestSchema,
  RockdevDetectorTrainingSnapshotV2CreateRequestSchema,
  RockdevDetectorTrainingSnapshotV2CreateResponseSchema,
  RockdevTuningStatusSchema, RockdevTuningHistorySchema, RockdevTuningHistoryQuerySchema,
  RockdevTuningPolicyRequestSchema, RockdevTuningPolicyResponseSchema, UuidSchema,
  type RockdevTuningPolicyRequest, type RockdevTuningHistoryQuery,
  type RockdevDetectorGenerationActivationRequest,
  type RockdevDetectorGenerationProfileCreateRequest,
  type RockdevDetectorRunCreateRequest,
  type RockdevDetectorShadowRunRequest,
  type RockdevDetectorTrainingSnapshotV2CreateRequest,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

export class DetectorGenerationApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function detectorJson(path: string, init?: RequestInit, limit = 4_194_304): Promise<unknown> {
  const deadline = AbortSignal.timeout(30_000);
  const response = await apiRequest(path, { ...init, cache:"no-store",redirect:"error",
    signal:init?.signal ? AbortSignal.any([init.signal,deadline]) : deadline });
  const reader=response.body?.getReader();
  if (!reader) throw new DetectorGenerationApiError(response.status,"Empty detector response");
  let size=0,text="";const decoder=new TextDecoder("utf-8",{fatal:true});
  try {
    for (;;) {
      const part=await reader.read();if(part.done) break;
      size+=part.value.byteLength;if(size>limit) throw new Error("Detector response exceeds its size limit");
      text+=decoder.decode(part.value,{stream:true});
    }
    text+=decoder.decode();
  } finally { await reader.cancel().catch(()=>undefined);reader.releaseLock(); }
  let body: unknown;
  try { body=JSON.parse(text); } catch { throw new DetectorGenerationApiError(response.status,"Invalid detector response"); }
  if (!response.ok) {
    const error=body as {message?:unknown;error?:unknown};
    throw new DetectorGenerationApiError(response.status,typeof error?.message==="string" ? error.message.slice(0,2000)
      : typeof error?.error==="string" ? error.error.slice(0,2000) : "Detector request failed");
  }
  return body;
}
const requestJson = detectorJson;

async function tuningJson(profileId: string, suffix: string, init?: RequestInit): Promise<unknown> {
  UuidSchema.parse(profileId);
  return detectorJson(`/v3/rockdev/detector/generation-profiles/${encodeURIComponent(profileId)}/${suffix}`,init,1_048_576);
}

export async function loadTuningStatus(profileId: string, signal?: AbortSignal) {
  const result = RockdevTuningStatusSchema.parse(await tuningJson(profileId, "tuning-status", { signal: signal ?? null }));
  if (result.profileId !== profileId || (result.policy && result.policy.areaPlaceId !== result.areaPlaceId)) throw new Error("Tuning response belongs to another profile or Area");
  return result;
}

export async function loadTuningHistory(profileId: string, input: RockdevTuningHistoryQuery = {}, signal?: AbortSignal) {
  const query = RockdevTuningHistoryQuerySchema.parse(input), parameters = new URLSearchParams();
  if (query.beforeJobId) parameters.set("beforeJobId", query.beforeJobId);
  if (query.beforeActivationRevision !== undefined) parameters.set("beforeActivationRevision", String(query.beforeActivationRevision));
  const result = RockdevTuningHistorySchema.parse(await tuningJson(profileId, `tuning-history${parameters.size ? `?${parameters}` : ""}`, { signal: signal ?? null }));
  if (result.profileId !== profileId) throw new Error("Tuning history belongs to another profile");
  return result;
}

export async function reviseTuningPolicy(profileId: string, input: RockdevTuningPolicyRequest, signal?: AbortSignal) {
  const request = RockdevTuningPolicyRequestSchema.parse(input);
  const result = RockdevTuningPolicyResponseSchema.parse(await tuningJson(profileId, "tuning-policy-revisions", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), signal: signal ?? null,
  }));
  if (result.profileId !== profileId || result.activationRevision !== request.expectedActivationRevision ||
    result.policy.revision !== request.expectedRevision + 1 || result.policy.enabled !== request.enabled || result.policy.reason !== request.reason) {
    throw new Error("Tuning acknowledgement does not match the reviewed policy change");
  }
  return result;
}

export async function listGenerationProfiles(areaPlaceId?: string) {
  const query = areaPlaceId ? `?areaPlaceId=${encodeURIComponent(areaPlaceId)}` : "";
  return RockdevDetectorGenerationProfileListResponseSchema.parse(
    await requestJson(`/v3/rockdev/detector/generation-profiles${query}`),
  );
}

export async function loadGenerationProfile(profileId: string) {
  return RockdevDetectorGenerationProfileSchema.parse(await requestJson(
    `/v3/rockdev/detector/generation-profiles/${encodeURIComponent(profileId)}`,
  ));
}

export async function createGenerationProfile(input: RockdevDetectorGenerationProfileCreateRequest) {
  const body = RockdevDetectorGenerationProfileCreateRequestSchema.parse(input);
  return RockdevDetectorGenerationProfileCreateResponseSchema.parse(await requestJson(
    "/v3/rockdev/detector/generation-profiles",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}

export async function runGenerationShadow(profileId: string, input: RockdevDetectorShadowRunRequest) {
  const body = RockdevDetectorShadowRunRequestSchema.parse(input);
  return RockdevDetectorGenerationJobResponseSchema.parse(await requestJson(
    `/v3/rockdev/detector/generation-profiles/${encodeURIComponent(profileId)}/shadow-runs`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}

export async function activateGenerationProfile(
  profileId: string,
  input: RockdevDetectorGenerationActivationRequest,
) {
  const body = RockdevDetectorGenerationActivationRequestSchema.parse(input);
  return RockdevDetectorGenerationActivationSchema.parse(await requestJson(
    `/v3/rockdev/detector/generation-profiles/${encodeURIComponent(profileId)}/activations`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}

export async function createGenerationRun(input: RockdevDetectorRunCreateRequest) {
  const body = RockdevDetectorRunCreateRequestSchema.parse(input);
  return RockdevDetectorGenerationJobResponseSchema.parse(await requestJson(
    "/v3/rockdev/detector/runs",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}

export async function freezeDetectorTrainingSnapshotV2(
  input: RockdevDetectorTrainingSnapshotV2CreateRequest,
) {
  const body = RockdevDetectorTrainingSnapshotV2CreateRequestSchema.parse(input);
  return RockdevDetectorTrainingSnapshotV2CreateResponseSchema.parse(await requestJson(
    "/v3/rockdev/detector/training-snapshots",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}
