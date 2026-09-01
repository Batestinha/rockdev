import {
  RockdevPortableMapPackCreateRequestSchema,
  RockdevPortableMapPackSchema,
  type RockdevPortableMapPackCreateRequest,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

async function errorResponse(response: Response): Promise<Error> {
  const body = await response.json().catch(() => ({})) as { message?: unknown; error?: unknown };
  return new Error(typeof body.message === "string" ? body.message
    : typeof body.error === "string" ? body.error : `map pack request failed (${response.status})`);
}

export async function createPortableMapPack(input: RockdevPortableMapPackCreateRequest) {
  const request = RockdevPortableMapPackCreateRequestSchema.parse(input);
  const response = await apiRequest("/v1/rockdev/map-packs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await errorResponse(response);
  return RockdevPortableMapPackSchema.parse(await response.json());
}

export async function loadPortableMapPack(packId: string, signal?: AbortSignal) {
  const response = await apiRequest(`/v1/rockdev/map-packs/${encodeURIComponent(packId)}`,
    signal ? { signal } : undefined);
  if (!response.ok) throw await errorResponse(response);
  return RockdevPortableMapPackSchema.parse(await response.json());
}

export function portableMapPackDownloadUrl(packId: string): string {
  return `/api/v1/rockdev/map-packs/${encodeURIComponent(packId)}/file`;
}
