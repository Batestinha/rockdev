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

async function responseError(response: Response): Promise<DetectorGenerationApiError> {
  const body = await response.json().catch(() => ({})) as { message?: unknown; error?: unknown };
  const message = typeof body.message === "string" ? body.message
    : typeof body.error === "string" ? body.error : `detector generation request failed (${response.status})`;
  return new DetectorGenerationApiError(response.status, message);
}

async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
  const response = await apiRequest(path, { cache: "no-store", ...init });
  if (!response.ok) throw await responseError(response);
  return await response.json();
}

export async function listGenerationProfiles(areaPlaceId?: string) {
  const query = areaPlaceId ? `?areaPlaceId=${encodeURIComponent(areaPlaceId)}` : "";
  return RockdevDetectorGenerationProfileListResponseSchema.parse(
    await requestJson(`/v2/rockdev/detector-generation-profiles${query}`),
  );
}

export async function loadGenerationProfile(profileId: string) {
  return RockdevDetectorGenerationProfileSchema.parse(await requestJson(
    `/v2/rockdev/detector-generation-profiles/${encodeURIComponent(profileId)}`,
  ));
}

export async function createGenerationProfile(input: RockdevDetectorGenerationProfileCreateRequest) {
  const body = RockdevDetectorGenerationProfileCreateRequestSchema.parse(input);
  return RockdevDetectorGenerationProfileCreateResponseSchema.parse(await requestJson(
    "/v2/rockdev/detector-generation-profiles",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}

export async function runGenerationShadow(profileId: string, input: RockdevDetectorShadowRunRequest) {
  const body = RockdevDetectorShadowRunRequestSchema.parse(input);
  return RockdevDetectorGenerationJobResponseSchema.parse(await requestJson(
    `/v2/rockdev/detector-generation-profiles/${encodeURIComponent(profileId)}/shadow-runs`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}

export async function activateGenerationProfile(
  profileId: string,
  input: RockdevDetectorGenerationActivationRequest,
) {
  const body = RockdevDetectorGenerationActivationRequestSchema.parse(input);
  return RockdevDetectorGenerationActivationSchema.parse(await requestJson(
    `/v2/rockdev/detector-generation-profiles/${encodeURIComponent(profileId)}/activations`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}

export async function createGenerationRun(input: RockdevDetectorRunCreateRequest) {
  const body = RockdevDetectorRunCreateRequestSchema.parse(input);
  return RockdevDetectorGenerationJobResponseSchema.parse(await requestJson(
    "/v2/rockdev/detector-runs",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}

export async function freezeDetectorTrainingSnapshotV2(
  input: RockdevDetectorTrainingSnapshotV2CreateRequest,
) {
  const body = RockdevDetectorTrainingSnapshotV2CreateRequestSchema.parse(input);
  return RockdevDetectorTrainingSnapshotV2CreateResponseSchema.parse(await requestJson(
    "/v2/rockdev/detector-training-snapshots",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ));
}
