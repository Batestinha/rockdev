import {
  RockdevPortableMapPackCreateV2RequestSchema,
  RockdevPortableMapPackV2Schema,
  UuidSchema,
  type RockdevPortableMapPackCreateV2Request,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

async function errorResponse(response: Response): Promise<Error> {
  const body = await response.json().catch(() => ({})) as { message?: unknown; error?: unknown };
  return new Error(typeof body.message === "string" ? body.message
    : typeof body.error === "string" ? body.error : `map pack request failed (${response.status})`);
}

export async function createPortableMapPackV2(input: RockdevPortableMapPackCreateV2Request) {
  const request = RockdevPortableMapPackCreateV2RequestSchema.parse(input);
  const response = await apiRequest("/v2/rockdev/map-packs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await errorResponse(response);
  const pack = RockdevPortableMapPackV2Schema.parse(await response.json());
  if (pack.requestId !== request.requestId || pack.catalogVersion !== request.catalogVersion ||
      pack.imagerySourceId !== request.imagerySourceId || pack.geologySourceId !== request.geologySourceId) {
    throw new Error("Map bundle receipt does not match the requested sources");
  }
  return pack;
}

export async function loadPortableMapPackV2(packId: string, signal?: AbortSignal) {
  const id = UuidSchema.parse(packId);
  const response = await apiRequest(`/v2/rockdev/map-packs/${encodeURIComponent(id)}`,
    signal ? { signal } : undefined);
  if (!response.ok) throw await errorResponse(response);
  const pack = RockdevPortableMapPackV2Schema.parse(await response.json());
  if (pack.packId !== id) throw new Error("Map bundle identity mismatch");
  return pack;
}

export function portableMapPackV2DownloadUrl(packId: string): string {
  return `/api/v2/rockdev/map-packs/${encodeURIComponent(UuidSchema.parse(packId))}/file`;
}
