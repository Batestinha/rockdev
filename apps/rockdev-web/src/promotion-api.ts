import {
  PlacePromotionReadinessSchema,PlacePromotionHistorySchema,
  RockdevCatalogBindingsRequestSchema,RockdevCatalogBindingsResponseSchema,type RockdevCatalogBindingsRequest,
  RockdevPlacePromotionV2RequestSchema, RockdevPlacePromotionV5RequestSchema, RockdevPlacePromotionSubmitRequestSchema,
  RockdevPlacePromotionSnapshotV4Schema, RockdevPlacePromotionSnapshotV5Schema, RockdevPlacePromotionSubmissionResponseSchema, UuidSchema,
  type RockdevPlacePromotionV2Request, type RockdevPlacePromotionV5Request, type RockdevPlacePromotionSubmitRequest,
} from "@topomare/rockdev-contracts";
import { sharedApproachesEnabled } from "./combined-features.js";
import { apiRequest } from "@topomare/rockdev-web-ui";

async function result(response: Response): Promise<unknown> {
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { message?: unknown; error?: unknown };
    throw new Error(typeof body.message === "string" ? body.message : typeof body.error === "string"
      ? body.error : `Catalog promotion request failed (${response.status})`);
  }
  return response.json();
}
export async function createPromotionSnapshot(input: RockdevPlacePromotionV2Request | RockdevPlacePromotionV5Request) {
  const request = (sharedApproachesEnabled?RockdevPlacePromotionV5RequestSchema:RockdevPlacePromotionV2RequestSchema).parse(input);
  return (sharedApproachesEnabled?RockdevPlacePromotionSnapshotV5Schema:RockdevPlacePromotionSnapshotV4Schema).parse(await result(await apiRequest(`/v${sharedApproachesEnabled?5:3}/rockdev/place-promotion-snapshots`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
  })));
}
export async function loadPromotionSnapshot(snapshotId: string) {
  const id = UuidSchema.parse(snapshotId);
  const snapshot = (sharedApproachesEnabled?RockdevPlacePromotionSnapshotV5Schema:RockdevPlacePromotionSnapshotV4Schema).parse(await result(await apiRequest(
    `/v${sharedApproachesEnabled?5:3}/rockdev/place-promotion-snapshots/${encodeURIComponent(id)}`,
  )));
  if (snapshot.snapshotId !== id) throw new Error("Promotion snapshot identity mismatch");
  return snapshot;
}
export async function submitPromotionSnapshot(snapshotId: string, input: RockdevPlacePromotionSubmitRequest) {
  const id = UuidSchema.parse(snapshotId);
  const request = RockdevPlacePromotionSubmitRequestSchema.parse(input);
  const receipt = RockdevPlacePromotionSubmissionResponseSchema.parse(await result(await apiRequest(
    `/v${sharedApproachesEnabled?5:3}/rockdev/place-promotion-snapshots/${encodeURIComponent(id)}/catalog-submission`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
    },
  )));
  if (receipt.snapshotId !== id || receipt.snapshotSha256 !== request.expectedSnapshotSha256) {
    throw new Error("Catalog submission receipt does not match the reviewed snapshot");
  }
  return receipt;
}

export async function loadPromotionReadiness(placeId:string,scope:"ALL"|"APPROACHES"="ALL"){return PlacePromotionReadinessSchema.parse(await result(await apiRequest(`/v${sharedApproachesEnabled?5:4}/rockdev/places/${UuidSchema.parse(placeId)}/catalog-readiness${sharedApproachesEnabled?`?scope=${scope}`:""}`)));}
export async function loadPromotionHistory(placeId:string){return PlacePromotionHistorySchema.parse(await result(await apiRequest(`/v${sharedApproachesEnabled?5:4}/rockdev/places/${UuidSchema.parse(placeId)}/catalog-history`)));}
export async function refreshAcceptedCatalogBindings(snapshotId:string,input:RockdevCatalogBindingsRequest) {
  const id=UuidSchema.parse(snapshotId),request=RockdevCatalogBindingsRequestSchema.parse(input);
  const response=RockdevCatalogBindingsResponseSchema.parse(await result(await apiRequest(
    `/v5/rockdev/place-promotion-snapshots/${id}/catalog-bindings`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request)})));
  if(response.snapshotId!==id||response.snapshotSha256!==request.expectedSnapshotSha256)
    throw new Error('Catalog identities do not match the retained snapshot');
  return response;
}
