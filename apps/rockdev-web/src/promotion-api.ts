import {
  PlacePromotionReadinessSchema,PlacePromotionHistorySchema,
  RockdevPlacePromotionV2RequestSchema, RockdevPlacePromotionSubmitRequestSchema,
  RockdevPlacePromotionSnapshotV3Schema, RockdevPlacePromotionSubmissionResponseSchema, UuidSchema,
  type RockdevPlacePromotionV2Request, type RockdevPlacePromotionSubmitRequest,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

async function result(response: Response): Promise<unknown> {
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { message?: unknown; error?: unknown };
    throw new Error(typeof body.message === "string" ? body.message : typeof body.error === "string"
      ? body.error : `Catalog promotion request failed (${response.status})`);
  }
  return response.json();
}
export async function createPromotionSnapshot(input: RockdevPlacePromotionV2Request) {
  const request = RockdevPlacePromotionV2RequestSchema.parse(input);
  return RockdevPlacePromotionSnapshotV3Schema.parse(await result(await apiRequest("/v3/rockdev/place-promotion-snapshots", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
  })));
}
export async function loadPromotionSnapshot(snapshotId: string) {
  const id = UuidSchema.parse(snapshotId);
  const snapshot = RockdevPlacePromotionSnapshotV3Schema.parse(await result(await apiRequest(
    `/v3/rockdev/place-promotion-snapshots/${encodeURIComponent(id)}`,
  )));
  if (snapshot.snapshotId !== id) throw new Error("Promotion snapshot identity mismatch");
  return snapshot;
}
export async function submitPromotionSnapshot(snapshotId: string, input: RockdevPlacePromotionSubmitRequest) {
  const id = UuidSchema.parse(snapshotId);
  const request = RockdevPlacePromotionSubmitRequestSchema.parse(input);
  const receipt = RockdevPlacePromotionSubmissionResponseSchema.parse(await result(await apiRequest(
    `/v3/rockdev/place-promotion-snapshots/${encodeURIComponent(id)}/catalog-submission`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
    },
  )));
  if (receipt.snapshotId !== id || receipt.snapshotSha256 !== request.expectedSnapshotSha256) {
    throw new Error("Catalog submission receipt does not match the reviewed snapshot");
  }
  return receipt;
}

export async function loadPromotionReadiness(placeId:string){return PlacePromotionReadinessSchema.parse(await result(await apiRequest(`/v4/rockdev/places/${UuidSchema.parse(placeId)}/catalog-readiness`)));}
export async function loadPromotionHistory(placeId:string){return PlacePromotionHistorySchema.parse(await result(await apiRequest(`/v4/rockdev/places/${UuidSchema.parse(placeId)}/catalog-history`)));}
