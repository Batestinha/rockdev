import {
  PLATFORM_DGT_CREDENTIAL_PATH,
  RockdevDgtAcquisitionHistoryResponseSchema,
  RockdevDgtAcquisitionJobSchema,
  RockdevDgtAcquisitionReceiptSchema,
  RockdevDgtConfigurationResponseSchema,
  RockdevDgtCredentialMetadataSchema,
  RockdevDgtCredentialValidationAcceptedSchema,
  RockdevDgtCredentialValidationStatusSchema,
  RockdevDgtJobMutationRequestSchema,
  RockdevDgtPreviewAcceptedSchema,
  RockdevDgtPreviewConfirmationRequestSchema,
  RockdevDgtPreviewCreateRequestSchema,
  RockdevDgtPreviewSchema,
  type RockdevDgtCredentialWriteRequest,
  type RockdevDgtPreviewCreateRequest,
} from "@topomare/rockdev-contracts";
import { apiRequest, platformRequest } from "@topomare/rockdev-web-ui";

async function responseError(response: Response): Promise<Error> {
  let message = `request failed (${response.status})`;
  try {
    const body = await response.json() as { message?: unknown; error?: unknown };
    if (typeof body.message === "string" && body.message) message = body.message;
    else if (typeof body.error === "string" && body.error) message = body.error;
  } catch { /* retain status-only diagnostic */ }
  return new Error(message);
}

const noStore = { cache: "no-store" as const, headers: { "cache-control": "no-store" } };

export async function loadDgtConfiguration(signal?: AbortSignal) {
  const response = await apiRequest("/v1/rockdev/dgt-acquisition/configuration", {
    ...noStore, ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevDgtConfigurationResponseSchema.parse(await response.json());
}

export async function loadDgtCredentialMetadata(signal?: AbortSignal) {
  const response = await platformRequest(PLATFORM_DGT_CREDENTIAL_PATH, {
    ...noStore, ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevDgtCredentialMetadataSchema.parse(await response.json());
}

export async function saveDgtCredential(input: RockdevDgtCredentialWriteRequest) {
  const response = await platformRequest(PLATFORM_DGT_CREDENTIAL_PATH, {
    method: "PUT", cache: "no-store",
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevDgtCredentialMetadataSchema.parse(await response.json());
}

export async function deleteDgtCredential(): Promise<void> {
  const response = await platformRequest(PLATFORM_DGT_CREDENTIAL_PATH, {
    method: "DELETE", ...noStore,
  });
  if (!response.ok && response.status !== 204) throw await responseError(response);
  await response.body?.cancel().catch(() => undefined);
}

export async function validateDgtCredential(accountId?:string,credentialVersion?:number) {
  const response = await apiRequest("/v1/rockdev/dgt-acquisition/credential-validations", {
    method: "POST", cache: "no-store", headers: {
      "content-type": "application/json", "cache-control": "no-store",
    }, body: JSON.stringify({ mutationId: crypto.randomUUID(),...(accountId?{accountId,credentialVersion}:{}) }),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevDgtCredentialValidationAcceptedSchema.parse(await response.json());
}

export async function loadDgtCredentialValidation(validationId: string, signal?: AbortSignal) {
  const response = await apiRequest(
    `/v1/rockdev/dgt-acquisition/credential-validations/${encodeURIComponent(validationId)}`,
    { ...noStore, ...(signal ? { signal } : {}) },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevDgtCredentialValidationStatusSchema.parse(await response.json());
}

export async function createDgtPreview(input: RockdevDgtPreviewCreateRequest) {
  const request = RockdevDgtPreviewCreateRequestSchema.parse(input);
  const response = await apiRequest("/v1/rockdev/dgt-acquisition/previews", {
    method: "POST", cache: "no-store", headers: {
      "content-type": "application/json", "cache-control": "no-store",
    }, body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevDgtPreviewAcceptedSchema.parse(await response.json());
}

export async function loadDgtPreview(previewId: string, signal?: AbortSignal) {
  const response = await apiRequest(
    `/v1/rockdev/dgt-acquisition/previews/${encodeURIComponent(previewId)}`,
    { ...noStore, ...(signal ? { signal } : {}) },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevDgtPreviewSchema.parse(await response.json());
}

export async function confirmDgtPreview(previewId: string, inventorySha256: string) {
  const body = RockdevDgtPreviewConfirmationRequestSchema.parse({
    mutationId: crypto.randomUUID(), inventorySha256,
  });
  const response = await apiRequest(
    `/v1/rockdev/dgt-acquisition/previews/${encodeURIComponent(previewId)}/confirmations`,
    { method: "POST", cache: "no-store", headers: {
      "content-type": "application/json", "cache-control": "no-store",
    }, body: JSON.stringify(body) },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevDgtAcquisitionJobSchema.parse(await response.json());
}

export async function loadDgtHistory(signal?: AbortSignal) {
  const response = await apiRequest("/v1/rockdev/dgt-acquisition/history?limit=50&offset=0", {
    ...noStore, ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevDgtAcquisitionHistoryResponseSchema.parse(await response.json());
}

export async function mutateDgtJob(jobId: string, operation: "cancel" | "resume", reason: string) {
  const body = RockdevDgtJobMutationRequestSchema.parse({ mutationId: crypto.randomUUID(), reason });
  const response = await apiRequest(
    `/v1/rockdev/dgt-acquisition/jobs/${encodeURIComponent(jobId)}/${operation}`,
    { method: "POST", cache: "no-store", headers: {
      "content-type": "application/json", "cache-control": "no-store",
    }, body: JSON.stringify(body) },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevDgtAcquisitionJobSchema.parse(await response.json());
}

export async function downloadDgtReceipt(jobId: string): Promise<void> {
  const response = await apiRequest(
    `/v1/rockdev/dgt-acquisition/jobs/${encodeURIComponent(jobId)}/receipt`, noStore,
  );
  if (!response.ok) throw await responseError(response);
  const receipt = RockdevDgtAcquisitionReceiptSchema.parse(await response.json());
  const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], {
    type: "application/json",
  }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = `dgt-acquisition-${jobId}.receipt.json`;
    link.click();
  } finally { URL.revokeObjectURL(url); }
}
