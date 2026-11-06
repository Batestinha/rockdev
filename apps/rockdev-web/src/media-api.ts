import {RockdevPreviewAuthorizationV2Schema} from '@topomare/rockdev-contracts';
import {
  BoulderPhotoOrderSchema,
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
  RockdevPhotoReplacementDraftSchema,
  RockdevPlaceMediaResponseSchema,
  RockdevPlaceMediaQueryV3Schema,
  RockdevTopoStartResponseSchema,
  RockdevArchiveResponseSchema,
  RockdevEditorDoneResponseSchema,
  RockdevEditorLaunchResponseSchema,
  RockdevPlaceMediaQueryV4Schema,
  RockdevPlaceMediaResponseV4Schema,
  RockdevPlaceMediaResponseV5Schema,RockdevProblemCreateRequestV3Schema,
  RockdevPreviewAuthorizationResponseSchema,
  RockdevProblemCreateRequestV2Schema,
  RockdevProblemMutationResponseV2Schema,
  RockdevProblemUpdateRequestV2Schema,
  type RockdevArchiveRequest,
  type RockdevProblemCreateRequestV2,
  type RockdevProblemUpdateRequestV2,
  type RockdevLineCreateRequest,
    type RockdevPhotoUploadIntentRequest,
    type RockdevPhotoUploadIntentResponse,
  type RockdevTopoStartRequest,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

export async function loadBoulderPhotoOrder(boulderId:string,signal?:AbortSignal){
  const response=await apiRequest(`/v1/rockdev/boulders/${encodeURIComponent(boulderId)}/photo-order`,signal?{signal}:{});
  if(!response.ok)throw await responseError(response);return BoulderPhotoOrderSchema.parse(await response.json());
}
export async function saveBoulderPhotoOrder(boulderId:string,input:{mutationId:string;expectedRevision:number;photoIds:string[]}){
  const response=await apiRequest(`/v1/rockdev/boulders/${encodeURIComponent(boulderId)}/photo-order`,{
    method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(input)});
  if(!response.ok)throw await responseError(response);return BoulderPhotoOrderSchema.parse(await response.json());
}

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

export async function loadPlaceMediaV4(placeId: string, signal?: AbortSignal, input: unknown = {}) {
  const query = RockdevPlaceMediaQueryV4Schema.parse(input);
  const parameters = new URLSearchParams({
    boulderCharacteristicFilters: JSON.stringify(query.boulderCharacteristicFilters),
    problemCharacteristicFilters: JSON.stringify(query.problemCharacteristicFilters),
    includeArchived: String(query.includeArchived),
  });
  const response = await apiRequest(`/v6/rockdev/places/${encodeURIComponent(placeId)}/media?${parameters}`,
    signal ? { signal } : {});
  if (!response.ok) throw await responseError(response);
  return RockdevPlaceMediaResponseV4Schema.parse(await response.json());
}

export async function loadPlaceMediaV5(placeId:string,signal?:AbortSignal,input:unknown={}){
  const query=RockdevPlaceMediaQueryV4Schema.parse(input),parameters=new URLSearchParams({
    boulderCharacteristicFilters:JSON.stringify(query.boulderCharacteristicFilters),problemCharacteristicFilters:JSON.stringify(query.problemCharacteristicFilters),
    includeArchived:String(query.includeArchived)});
  const response=await apiRequest(`/v7/rockdev/places/${encodeURIComponent(placeId)}/media?${parameters}`,signal?{signal}:{});
  if(!response.ok)throw await responseError(response);
  return RockdevPlaceMediaResponseV5Schema.parse(await response.json());
}

export async function authorizeTopoPreview(photoId: string, signal?: AbortSignal) {
  const response = await apiRequest(`/v7/rockdev/photos/${encodeURIComponent(photoId)}/preview-authorization`,
    signal ? { signal } : {});
  if (!response.ok) throw await responseError(response);
  return RockdevPreviewAuthorizationV2Schema.parse(await response.json());
}

export async function startTopoV2(photoId: string) {
  const response = await apiRequest(`/v6/rockdev/photos/${encodeURIComponent(photoId)}/topo`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  if (!response.ok) throw await responseError(response);
  return RockdevTopoStartResponseSchema.parse(await response.json());
}

export async function createProblem(drawingDocumentId: string, input: RockdevProblemCreateRequestV2) {
  const request = RockdevProblemCreateRequestV2Schema.parse(input);
  const response = await apiRequest(`/v6/rockdev/drawing-documents/${encodeURIComponent(drawingDocumentId)}/problems`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevProblemMutationResponseV2Schema.parse(await response.json());
}

export async function createProblemOnPhoto(photoId: string, input: RockdevProblemCreateRequestV2) {
  const request = RockdevProblemCreateRequestV2Schema.parse(input);
  const response = await apiRequest(`/v6/rockdev/photos/${encodeURIComponent(photoId)}/problems`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevProblemMutationResponseV2Schema.parse(await response.json());
}

export async function createProblemDraft(target:{photoId:string}|{drawingDocumentId:string},input:RockdevProblemCreateRequestV2){
  const body=RockdevProblemCreateRequestV3Schema.parse(input),path='photoId' in target?
    `photos/${encodeURIComponent(target.photoId)}`:`drawing-documents/${encodeURIComponent(target.drawingDocumentId)}`;
  const response=await apiRequest(`/v7/rockdev/${path}/problems`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  if(!response.ok)throw await responseError(response);
  return RockdevProblemMutationResponseV2Schema.parse(await response.json());
}

export async function updateProblem(problemId: string, input: RockdevProblemUpdateRequestV2) {
  const request = RockdevProblemUpdateRequestV2Schema.parse(input);
  const response = await apiRequest(`/v6/rockdev/topo-problems/${encodeURIComponent(problemId)}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevProblemMutationResponseV2Schema.parse(await response.json());
}

export async function launchProblemEditor(problemId: string,options:{mutationId?:string;signal?:AbortSignal}={}) {
  const response = await apiRequest(`/v6/rockdev/topo-problems/${encodeURIComponent(problemId)}/editor-launches`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mutationId: options.mutationId??crypto.randomUUID() }),
    ...(options.signal?{signal:options.signal}:{}),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevEditorLaunchResponseSchema.parse(await response.json());
}

export async function finishProblemEditor(problemId: string, launchId: string) {
  const response = await apiRequest(`/v6/rockdev/topo-problems/${encodeURIComponent(problemId)}/editor-done`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ launchId }),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevEditorDoneResponseSchema.parse(await response.json());
}

async function mutateArchive(kind: "topo-problems" | "drawing-documents", id: string,
  operation: "archive" | "restore", request: RockdevArchiveRequest) {
  const response = await apiRequest(`/v6/rockdev/${kind}/${encodeURIComponent(id)}/${operation}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevArchiveResponseSchema.parse(await response.json());
}

export const archiveProblem = (id: string, reason: string, expectedLifecycleRevision:number) => mutateArchive("topo-problems", id, "archive", { mutationId: crypto.randomUUID(), reason,expectedLifecycleRevision });
export const restoreProblem = (id: string, reason: string, expectedLifecycleRevision:number) => mutateArchive("topo-problems", id, "restore", { mutationId: crypto.randomUUID(), reason,expectedLifecycleRevision });
export const archiveTopo = (id: string, reason: string) => mutateArchive("drawing-documents", id, "archive", { mutationId: crypto.randomUUID(), reason });
export const restoreTopo = (id: string, reason: string) => mutateArchive("drawing-documents", id, "restore", { mutationId: crypto.randomUUID(), reason });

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

async function replacementRequest(path: string, method: "GET" | "POST", body?: unknown) {
  const response = await apiRequest(path, method === "GET" ? {} : {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevPhotoReplacementDraftSchema.parse(await response.json());
}

export const beginPhotoReplacement = (photoId: string, mutationId: string) =>
  replacementRequest(`/v1/rockdev/photos/${encodeURIComponent(photoId)}/replacements`, "POST", { mutationId });
export const readPhotoReplacement = (replacementId: string) =>
  replacementRequest(`/v1/rockdev/photo-replacements/${encodeURIComponent(replacementId)}`, "GET");
export const preparePhotoReplacement = (replacementId: string) =>
  replacementRequest(`/v1/rockdev/photo-replacements/${encodeURIComponent(replacementId)}/prepare`, "POST");
export const cancelPhotoReplacement = (replacementId: string) =>
  replacementRequest(`/v1/rockdev/photo-replacements/${encodeURIComponent(replacementId)}/cancel`, "POST");
export const confirmPhotoReplacement = (replacementId: string) =>
  replacementRequest(`/v1/rockdev/photo-replacements/${encodeURIComponent(replacementId)}/confirm`, "POST");
export async function createReplacementPhotoUpload(replacementId: string, declaration: RockdevPhotoUploadIntentRequest) {
  const response = await apiRequest(`/v1/rockdev/photo-replacements/${encodeURIComponent(replacementId)}/photo-uploads`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(declaration),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevPhotoUploadIntentResponseSchema.parse(await response.json());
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
