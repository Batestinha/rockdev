import {
  RockdevFieldProjectConfigV4Schema,
  RockdevOfflineObjectUploadResponseSchema,
  RockdevOfflineSyncBatchV5Schema,
  RockdevOfflineSyncBatchV6Schema,
  RockdevOfflineSyncReceiptV1Schema,
  RockdevOfflineWorkspaceManifestV8Schema,
  RockdevOfflineWorkspaceManifestV9Schema,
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
  const response = await apiRequest("/v6/rockdev/offline/field-project");
  if (!response.ok) throw await responseError(response);
  return parseServerContract(RockdevFieldProjectConfigV4Schema, await response.json(), "field project");
}

export async function loadOfflineWorkspace(projectId?: string) {
  const query = new URLSearchParams();
  if (projectId !== undefined) query.set("projectId", projectId);
  const suffix = query.size === 0 ? "" : `?${query.toString()}`;
  const response = await apiRequest(`/v6/rockdev/offline/workspace${suffix}`);
  if (!response.ok) throw await responseError(response);
  return parseServerContract(RockdevOfflineWorkspaceManifestV9Schema, await response.json(), "offline workspace");
}

export async function submitOfflineBatch(
  batch: RockdevRetainedOfflineSyncBatch,
) {
  if(batch.schemaVersion!==5&&batch.schemaVersion!==6)throw Error('This retained batch belongs to a retired field project. Its original evidence is preserved; ask the field administrator to reconcile it.');
  if(batch.schemaVersion===6)RockdevOfflineSyncBatchV6Schema.parse(batch);else RockdevOfflineSyncBatchV5Schema.parse(batch);
  const response = await apiRequest(`/v${batch.schemaVersion}/rockdev/offline/batches`, {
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
  syncSchemaVersion: 5|6=6,
) {
  const response = await apiRequest(
    `/v${syncSchemaVersion}/rockdev/offline/batches/${encodeURIComponent(batchId)}/objects/${encodeURIComponent(objectId)}`,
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
  syncSchemaVersion:5|6=6,
) {
  const response = await apiRequest(`/v${syncSchemaVersion}/rockdev/offline/batches/${encodeURIComponent(batchId)}`);
  if (!response.ok) throw await responseError(response);
  return RockdevOfflineSyncReceiptV1Schema.parse(await response.json());
}
