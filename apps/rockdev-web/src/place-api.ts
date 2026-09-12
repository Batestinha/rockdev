import {
  RockdevBootstrapV3Schema,
  RockdevPlaceDetailV2Schema,
  RockdevPlaceMerginCommandResponseSchema,
  RockdevBoulderCreateV2RequestSchema,
  RockdevBoulderPositionRequestSchema,
  RockdevContainerGeometryPreviewRequestSchema,
  RockdevFieldProjectionListResponseSchema,
  RockdevFieldProjectionRetryRequestSchema,
  RockdevFieldProjectionRetryResponseSchema,
  RockdevGeometryPreviewConfirmationRequestSchema,
  RockdevGeometryPreviewV2Schema,
  RockdevPlaceDeleteRequestSchema,
  RockdevPlaceDeleteResponseSchema,
  RockdevPlaceFeedResponseSchema,
  RockdevPlaceGeometryUpdateRequestSchema,
  RockdevPlaceMutationResponseSchema,
  RockdevParentCandidateQuerySchema,
  RockdevParentCandidatesResponseSchema,
  RockdevPointPlaceProposalRequestSchema,
  RockdevPlaceRenameRequestSchema,
  RockdevPlaceTransitionV2RequestSchema,
  RockdevPlaceTreeQuerySchema,
  RockdevPlaceViewportQuerySchema,
  RockdevRegionCreateV2RequestSchema,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { z } from "zod";

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const response = await apiRequest(path, { cache: "no-store", ...init });
  if (response.ok) return response;
  let message = `place request failed (${response.status})`;
  try {
    const body = await response.json() as { message?: unknown; error?: unknown };
    if (typeof body.message === "string" && body.message) message = body.message;
    else if (typeof body.error === "string" && body.error) message = body.error;
  } catch { /* retain HTTP status */ }
  const error = new Error(message) as Error & { status?: number };
  error.status = response.status;
  throw error;
}

export async function loadPlaceViewport(
  input: z.input<typeof RockdevPlaceViewportQuerySchema>, signal?: AbortSignal,
) {
  const query = RockdevPlaceViewportQuerySchema.parse(input);
  const response = await request(`/v2/rockdev/places/viewport?${new URLSearchParams(
    Object.fromEntries(Object.entries(query).map(([key, value]) => [key, String(value)])),
  )}`, signal ? { signal } : {});
  return RockdevPlaceFeedResponseSchema.parse(await response.json());
}

export async function loadPlaceTree(
  input: z.input<typeof RockdevPlaceTreeQuerySchema>, signal?: AbortSignal,
) {
  const query = RockdevPlaceTreeQuerySchema.parse(input);
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) parameters.set(key, String(value));
  }
  const response = await request(`/v2/rockdev/places?${parameters}`, signal ? { signal } : {});
  return RockdevPlaceFeedResponseSchema.parse(await response.json());
}

export async function loadParentCandidates(
  input: z.input<typeof RockdevParentCandidateQuerySchema>,
  signal?: AbortSignal,
) {
  const query = RockdevParentCandidateQuerySchema.parse(input);
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) parameters.set(key, String(value));
  }
  const response = await request(
    `/v2/rockdev/places/parent-candidates?${parameters.toString()}`,
    signal ? { signal } : {},
  );
  return RockdevParentCandidatesResponseSchema.parse(await response.json());
}

async function jsonMutation(path: string, method: "POST" | "PATCH" | "DELETE", body: unknown) {
  return request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export async function createRegion(input: z.input<typeof RockdevRegionCreateV2RequestSchema>) {
  const response = await jsonMutation("/v2/rockdev/places/regions", "POST",
    RockdevRegionCreateV2RequestSchema.parse(input));
  return RockdevPlaceMutationResponseSchema.parse(await response.json());
}

export async function createPointProposal(
  input: z.input<typeof RockdevPointPlaceProposalRequestSchema>,
) {
  const response = await jsonMutation(
    "/v2/rockdev/places/point-proposals",
    "POST",
    RockdevPointPlaceProposalRequestSchema.parse(input),
  );
  return RockdevPlaceMutationResponseSchema.parse(await response.json());
}

export async function previewContainer(input: z.input<typeof RockdevContainerGeometryPreviewRequestSchema>) {
  const response = await jsonMutation("/v2/rockdev/place-geometry-previews", "POST",
    RockdevContainerGeometryPreviewRequestSchema.parse(input));
  return RockdevGeometryPreviewV2Schema.parse(await response.json());
}

export async function confirmContainer(input: z.input<typeof RockdevGeometryPreviewConfirmationRequestSchema>) {
  const body = RockdevGeometryPreviewConfirmationRequestSchema.parse(input);
  const response = await jsonMutation(
    `/v2/rockdev/place-geometry-previews/${encodeURIComponent(body.previewId)}/confirmations`,
    "POST", body,
  );
  return RockdevPlaceMutationResponseSchema.parse(await response.json());
}

export async function createBoulder(input: z.input<typeof RockdevBoulderCreateV2RequestSchema>) {
  const body = RockdevBoulderCreateV2RequestSchema.parse(input);
  const response = await jsonMutation(
    `/v2/rockdev/places/${encodeURIComponent(body.parentPlaceId)}/boulders`, "POST", body,
  );
  return RockdevPlaceMutationResponseSchema.parse(await response.json());
}

export async function positionBoulder(
  placeId: string, input: z.input<typeof RockdevBoulderPositionRequestSchema>,
) {
  const response = await jsonMutation(`/v2/rockdev/places/${encodeURIComponent(placeId)}/position`,
    "POST", RockdevBoulderPositionRequestSchema.parse(input));
  return RockdevPlaceMutationResponseSchema.parse(await response.json());
}

export async function updatePlaceGeometry(
  placeId: string, input: z.input<typeof RockdevPlaceGeometryUpdateRequestSchema>,
) {
  const response = await jsonMutation(`/v2/rockdev/places/${encodeURIComponent(placeId)}/geometry`,
    "PATCH", RockdevPlaceGeometryUpdateRequestSchema.parse(input));
  return RockdevPlaceMutationResponseSchema.parse(await response.json());
}

export async function transitionPlace(
  placeId: string, input: z.input<typeof RockdevPlaceTransitionV2RequestSchema>,
) {
  const response = await jsonMutation(`/v2/rockdev/places/${encodeURIComponent(placeId)}/transitions`,
    "POST", RockdevPlaceTransitionV2RequestSchema.parse(input));
  return z.union([RockdevPlaceMutationResponseSchema, RockdevPlaceMerginCommandResponseSchema]).parse(await response.json());
}

export async function renamePlace(
  placeId: string, input: z.input<typeof RockdevPlaceRenameRequestSchema>,
) {
  const response = await jsonMutation(`/v2/rockdev/places/${encodeURIComponent(placeId)}/name`,
    "PATCH", RockdevPlaceRenameRequestSchema.parse(input));
  return z.union([RockdevPlaceMutationResponseSchema, RockdevPlaceMerginCommandResponseSchema]).parse(await response.json());
}

export async function deletePlace(
  placeId: string, input: z.input<typeof RockdevPlaceDeleteRequestSchema>,
) {
  const response = await jsonMutation(`/v2/rockdev/places/${encodeURIComponent(placeId)}`,
    "DELETE", RockdevPlaceDeleteRequestSchema.parse(input));
  return RockdevPlaceDeleteResponseSchema.parse(await response.json());
}

export async function loadFieldProjections(placeId: string, signal?: AbortSignal) {
  const response = await request(
    `/v2/rockdev/places/${encodeURIComponent(placeId)}/field-projections`,
    signal ? { signal } : {},
  );
  return RockdevFieldProjectionListResponseSchema.parse(await response.json());
}

export async function retryFieldProjection(
  placeId: string,
  input: z.input<typeof RockdevFieldProjectionRetryRequestSchema>,
) {
  const response = await jsonMutation(
    `/v2/rockdev/places/${encodeURIComponent(placeId)}/field-projections/retries`,
    "POST",
    RockdevFieldProjectionRetryRequestSchema.parse(input),
  );
  return RockdevFieldProjectionRetryResponseSchema.parse(await response.json());
}

export async function loadRockdevBootstrap(signal?: AbortSignal) {
  const response = await request("/v3/rockdev/workspace-bootstrap", { cache: "no-store", ...(signal ? { signal } : {}) });
  return RockdevBootstrapV3Schema.parse(await response.json());
}

export async function loadPlaceDetail(placeId: string, signal?: AbortSignal) {
  const response = await request(`/v2/rockdev/places/${encodeURIComponent(placeId)}`, signal ? { signal } : undefined);
  return RockdevPlaceDetailV2Schema.parse(await response.json());
}
