import {
  RockdevFieldProjectConfigV2Schema,
  RockdevOfflineObjectUploadResponseSchema,
  RockdevOfflineSyncBatchV5Schema,
  RockdevOfflineSyncReceiptV1Schema,
  RockdevOfflineWorkspaceManifestV8Schema,
  type RockdevRetainedOfflineSyncBatch,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { parseServerContract } from "./server-contract.js";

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
  const response = await apiRequest("/v5/rockdev/offline/field-project");
  if (!response.ok) throw await responseError(response);
  return parseServerContract(RockdevFieldProjectConfigV2Schema, await response.json(), "field project");
}

export async function loadOfflineWorkspace(projectId?: string) {
  const query = new URLSearchParams();
  if (projectId !== undefined) query.set("projectId", projectId);
  const suffix = query.size === 0 ? "" : `?${query.toString()}`;
  const response = await apiRequest(`/v5/rockdev/offline/workspace${suffix}`);
  if (!response.ok) throw await responseError(response);
  return parseServerContract(RockdevOfflineWorkspaceManifestV8Schema, await response.json(), "offline workspace");
}

export async function submitOfflineBatch(
  batch: RockdevRetainedOfflineSyncBatch,
) {
  if(batch.schemaVersion!==5)throw Error('This retained batch belongs to a retired field project. Its original evidence is preserved; ask the field administrator to reconcile it.');
  RockdevOfflineSyncBatchV5Schema.parse(batch);
  const response = await apiRequest('/v5/rockdev/offline/batches', {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(batch),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevOfflineSyncReceiptV1Schema.parse(await response.json());
}

export async function uploadOfflineObject(
  batchId: string,
  objectId: string,
  bytes: Uint8Array,
) {
  const response = await apiRequest(
    `/v5/rockdev/offline/batches/${encodeURIComponent(batchId)}/objects/${encodeURIComponent(objectId)}`,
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
) {
  const response = await apiRequest(`/v5/rockdev/offline/batches/${encodeURIComponent(batchId)}`);
  if (!response.ok) throw await responseError(response);
  return RockdevOfflineSyncReceiptV1Schema.parse(await response.json());
}
