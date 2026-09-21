import {
  CharacteristicPatchResponseSchema,
  RockdevDrawingExportJobStatusSchema,
  RockdevDrawingExportRequestResponseSchema,
  RockdevLineCreateResponseSchema,
  RockdevLineUpdateResponseSchema,
  type RockdevLineUpdateRequest,
  type CharacteristicPatch,
  RockdevPhotoDeleteResponseSchema,
  RockdevPhotoReadAuthorizationResponseSchema,
  RockdevPhotoUploadCompletionResponseSchema,
  RockdevPhotoUploadIntentResponseSchema,
  RockdevPlaceMediaResponseSchema,
  RockdevPlaceMediaQueryV3Schema,
  RockdevTopoStartResponseSchema,
  type RockdevLineCreateRequest,
    type RockdevPhotoUploadIntentRequest,
    type RockdevPhotoUploadIntentResponse,
  type RockdevTopoStartRequest,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

export class RockdevMediaRequestError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

async function responseError(response: Response): Promise<Error> {
  let code: string | undefined;
  let message = `request failed (${response.status})`;
  try {
    const body = (await response.json()) as { message?: unknown; error?: unknown };
    if (typeof body.error === "string") code = body.error;
    if (typeof body.message === "string" && body.message.trim() !== "") {
      message = body.message;
    } else if (typeof body.error === "string" && body.error.trim() !== "") {
      message = body.error;
    }
  } catch {
    // Preserve the status-derived message for non-JSON failures.
  }
  return new RockdevMediaRequestError(message, code);
}

export async function loadPlaceMedia(placeId: string, signal?: AbortSignal,
  input:unknown={}) {
  const query=RockdevPlaceMediaQueryV3Schema.parse(input);
  const parameters=new URLSearchParams({
    boulderCharacteristicFilters:JSON.stringify(query.boulderCharacteristicFilters),
    problemCharacteristicFilters:JSON.stringify(query.problemCharacteristicFilters),
  });
  const response = await apiRequest(
    `/v5/rockdev/places/${encodeURIComponent(placeId)}/media?${parameters}`,
    signal ? { signal } : {},
  );
  if (!response.ok) throw await responseError(response);
  return RockdevPlaceMediaResponseSchema.parse(await response.json());
}

export async function uploadPhoto(
  boulderId: string,
  file: File,
  declaration: RockdevPhotoUploadIntentRequest,
) {
  const intent = await createPhotoUpload(boulderId, declaration);
  await putPhotoUpload(intent, file);
  return completePhotoUpload(intent.uploadId);
}

export async function createPhotoUpload(boulderId: string, declaration: RockdevPhotoUploadIntentRequest) {
  const intentResponse = await apiRequest(
    `/v1/rockdev/boulders/${encodeURIComponent(boulderId)}/photo-uploads`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(declaration),
    },
  );
  if (!intentResponse.ok) throw await responseError(intentResponse);
  const intent = RockdevPhotoUploadIntentResponseSchema.parse(await intentResponse.json());
  return intent;
}

export async function putPhotoUpload(intent: RockdevPhotoUploadIntentResponse, file: File) {
  const uploadHeaders = new Headers(intent.requiredHeaders);
  const uploaded = await fetch(intent.uploadUrl, {
    method: intent.uploadMethod,
    headers: uploadHeaders,
    body: file,
    redirect: "error",
  });
  if (!uploaded.ok) throw new Error(`protected-media upload failed (${uploaded.status})`);
}

export async function completePhotoUpload(uploadId: string) {
  const completionResponse = await apiRequest(
    `/v1/rockdev/photo-uploads/${encodeURIComponent(uploadId)}/complete`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
  );
  if (!completionResponse.ok) throw await responseError(completionResponse);
  return RockdevPhotoUploadCompletionResponseSchema.parse(await completionResponse.json());
}

// The protected-media gateway verifies one object at a time on this host.
// Keep browser preview requests in order, including requests from separate panels.
let photoReadQueue: Promise<void> = Promise.resolve();

export function authorizePhotoRead(photoId: string) {
  const operation = photoReadQueue.then(async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await apiRequest(
        `/v1/rockdev/photos/${encodeURIComponent(photoId)}/read-authorization`,
      );
      if (response.status === 503 && attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      if (!response.ok) throw await responseError(response);
      return RockdevPhotoReadAuthorizationResponseSchema.parse(await response.json());
    }
    throw new Error("Photo preview authorization could not be completed");
  });
  photoReadQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

export async function deletePhoto(photoId: string, reason: string) {
  const response = await apiRequest(`/v1/rockdev/photos/${encodeURIComponent(photoId)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevPhotoDeleteResponseSchema.parse(await response.json());
}

export async function startTopo(photoId: string, request: RockdevTopoStartRequest) {
  const response = await apiRequest(`/v1/rockdev/photos/${encodeURIComponent(photoId)}/topo`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevTopoStartResponseSchema.parse(await response.json());
}

export async function createTopoLine(
  drawingDocumentId: string,
  request: RockdevLineCreateRequest,
) {
  const response = await apiRequest(
    `/v1/rockdev/drawing-documents/${encodeURIComponent(drawingDocumentId)}/lines`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevLineCreateResponseSchema.parse(await response.json());
}

export async function updateTopoLine(lineId: string, request: RockdevLineUpdateRequest) {
  const response = await apiRequest(`/v1/rockdev/topo-lines/${encodeURIComponent(lineId)}/metadata`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevLineUpdateResponseSchema.parse(await response.json());
}

export async function patchTopoCharacteristics(lineId: string, request: CharacteristicPatch) {
  const response = await apiRequest(
    `/v2/rockdev/topo-lines/${encodeURIComponent(lineId)}/characteristics`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!response.ok) throw await responseError(response);
  return CharacteristicPatchResponseSchema.parse(await response.json());
}

export async function requestDrawingExport(drawingDocumentId: string) {
  const response = await apiRequest(
    `/v1/rockdev/drawing-documents/${encodeURIComponent(drawingDocumentId)}/exports`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevDrawingExportRequestResponseSchema.parse(await response.json());
}

export async function loadDrawingExportStatus(exportJobId: string, signal?: AbortSignal) {
  const response = await apiRequest(
    `/v1/rockdev/drawing-export-jobs/${encodeURIComponent(exportJobId)}`,
    signal ? { signal } : {},
  );
  if (!response.ok) throw await responseError(response);
  return RockdevDrawingExportJobStatusSchema.parse(await response.json());
}

export async function photoDeclaration(file: File): Promise<{
  sha256: string;
  width: number;
  height: number;
}> {
  const [digest, dimensions] = await Promise.all([
    crypto.subtle.digest("SHA-256", await file.arrayBuffer()),
    imageDimensions(file),
  ]);
  return {
    sha256: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ...dimensions,
  };
}

async function imageDimensions(file: File): Promise<{ width: number; height: number }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    if (!Number.isInteger(image.naturalWidth) || image.naturalWidth <= 0 ||
        !Number.isInteger(image.naturalHeight) || image.naturalHeight <= 0) {
      throw new Error("selected file has no valid image dimensions");
    }
    return { width: image.naturalWidth, height: image.naturalHeight };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
