import {
  RockdevFieldProjectConfigV1Schema,
  RockdevOfflineObjectUploadResponseSchema,
  RockdevOfflineSyncBatchV1Schema,
  RockdevOfflineSyncBatchV2Schema,
  RockdevOfflineSyncBatchV3Schema,
  RockdevOfflineSyncReceiptV1Schema,
  RockdevOfflineWorkspaceManifestV2Schema,
  RockdevOfflineWorkspaceManifestV3Schema,
  RockdevOfflineWorkspaceManifestV4Schema,
  RockdevOfflineWorkspaceManifestV5Schema,
  type RockdevOfflineSyncBatchV1,
  type RockdevOfflineSyncBatchV2,
  type RockdevOfflineSyncBatchV3,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

async function responseError(response: Response): Promise<Error> {
  try {
    const body = await response.json() as { message?: unknown; error?: unknown };
    const message = typeof body.message === "string" ? body.message
      : typeof body.error === "string" ? body.error : `request failed (${response.status})`;
    return new Error(message);
  } catch {
    return new Error(`request failed (${response.status})`);
  }
}

export async function loadCurrentFieldProject() {
  const response = await apiRequest("/v2/rockdev/offline/field-project");
  if (!response.ok) throw await responseError(response);
  return RockdevFieldProjectConfigV1Schema.parse(await response.json());
}

export async function loadOfflineWorkspace(projectId?: string) {
  const query = new URLSearchParams();
  if (projectId !== undefined) query.set("projectId", projectId);
  const suffix = query.size === 0 ? "" : `?${query.toString()}`;
  const response = await apiRequest(`/v2/rockdev/offline/workspace${suffix}`);
  if (!response.ok) throw await responseError(response);
  const payload = await response.json();
  const latest = RockdevOfflineWorkspaceManifestV5Schema.safeParse(payload);
  if (latest.success) return latest.data;
  const v4 = RockdevOfflineWorkspaceManifestV4Schema.safeParse(payload);
  if (v4.success) return v4.data;
  const v3 = RockdevOfflineWorkspaceManifestV3Schema.safeParse(payload);
  return v3.success ? v3.data : RockdevOfflineWorkspaceManifestV2Schema.parse(payload);
}

export async function submitOfflineBatch(
  batch: RockdevOfflineSyncBatchV1 | RockdevOfflineSyncBatchV2 | RockdevOfflineSyncBatchV3,
) {
  const parsed = batch.schemaVersion === 3
    ? RockdevOfflineSyncBatchV3Schema.parse(batch)
    : batch.schemaVersion === 2
      ? RockdevOfflineSyncBatchV2Schema.parse(batch)
      : RockdevOfflineSyncBatchV1Schema.parse(batch);
  const version = `v${parsed.schemaVersion}` as const;
  const response = await apiRequest(`/${version}/rockdev/offline/batches`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(parsed),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevOfflineSyncReceiptV1Schema.parse(await response.json());
}

export async function uploadOfflineObject(
  batchId: string,
  objectId: string,
  bytes: Uint8Array,
  version: "v1" | "v2" | "v3" = "v1",
) {
  const response = await apiRequest(
    `/${version}/rockdev/offline/batches/${encodeURIComponent(batchId)}/objects/${encodeURIComponent(objectId)}`,
    {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: bytes as BodyInit,
    },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevOfflineObjectUploadResponseSchema.parse(await response.json());
}

export async function loadOfflineBatchStatus(
  batchId: string,
  version: "v1" | "v2" | "v3" = "v1",
) {
  const response = await apiRequest(`/${version}/rockdev/offline/batches/${encodeURIComponent(batchId)}`);
  if (!response.ok) throw await responseError(response);
  return RockdevOfflineSyncReceiptV1Schema.parse(await response.json());
}
