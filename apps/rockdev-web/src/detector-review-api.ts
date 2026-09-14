import {z} from "zod";
import {
  RockdevDetectorCandidateReviewV3RequestSchema,
  RockdevDetectorCandidateReviewV3ResponseSchema,
  RockdevDetectorCandidateReviewV4ResponseSchema,
  RockdevDetectorMapPageSchema,
  RockdevDetectorCandidateMapItemSchema,
  type RockdevDetectorMapMarker,
  RockdevDetectorEvidenceCompletionResponseSchema,
  RockdevDetectorEvidenceIntentRequestSchema,
  RockdevDetectorEvidenceIntentResponseSchema,
  RockdevDetectorStatusV4ResponseSchema,
  type RockdevDetectorCandidateReviewV3Request,
  type RockdevDetectorEvidenceIntentRequest,
} from "@topomare/rockdev-contracts";
import { detectorJson } from "./detector-generation-api.js";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { isCurrentDetectorCandidate, type CurrentDetectorCandidateMapItem } from "./detector-map-policy.js";

async function responseError(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json() as { message?: unknown; error?: unknown };
    const detail = typeof body.message === "string" ? body.message
      : typeof body.error === "string" ? body.error : undefined;
    if (detail) return new Error(detail);
  } catch {
    // Preserve the bounded status-derived fallback for non-JSON responses.
  }
  return new Error(`${fallback} (${response.status})`);
}

export async function loadDetectorStatus(signal?: AbortSignal, areaPlaceId?: string) {
  const query = areaPlaceId ? `?${new URLSearchParams({areaPlaceId})}` : "";
  return RockdevDetectorStatusV4ResponseSchema.parse(await detectorJson(`/v4/rockdev/detector/status${query}`,signal ? {signal} : undefined));
}

export async function loadDetectorCandidates(input: {
  west: number;
  south: number;
  east: number;
  north: number;
  kind?: CurrentDetectorCandidateMapItem["candidateKind"];
  minimumScore?: number;
  status?: CurrentDetectorCandidateMapItem["status"];
}, signal?: AbortSignal, onPage?:(page:{candidates:RockdevDetectorMapMarker[];truncated:boolean})=>void) {
  const candidates = new Map<string,RockdevDetectorMapMarker>();
  let truncated=false;
  let offset = 0;
  while (offset < 5_000) {
    signal?.throwIfAborted();
    const query = new URLSearchParams({
      west: String(input.west), south: String(input.south),
      east: String(input.east), north: String(input.north),
      limit: String(Math.min(offset===0?500:1000,5000-offset)), offset: String(offset),
    });
    if (input.kind) query.set("kind", input.kind);
    if (input.minimumScore !== undefined) query.set("minimumScore", String(input.minimumScore));
    if (input.status) query.set("status", input.status);
    const response = await apiRequest(`/v4/rockdev/detector/candidates/map?${query}`, signal ? { signal } : {});
    if (!response.ok) throw await responseError(response, "detector candidates failed");
    const page = RockdevDetectorMapPageSchema.parse(await response.json());
    if (!page.candidates.every(isCurrentDetectorCandidate)) {
      throw new Error("Retired detector candidates are unavailable in the current workspace.");
    }
    signal?.throwIfAborted();
    for(const candidate of page.candidates)candidates.set(candidate.candidateId,candidate);
    truncated=Boolean(page.nextCursor)&&Number(page.nextCursor)>=5000;
    onPage?.({candidates:[...candidates.values()],truncated});
    if (!page.nextCursor) break;
    const next = Number(page.nextCursor);
    if (!Number.isSafeInteger(next) || next <= offset || next > 5_000) {
      throw new Error("detector candidate cursor is invalid");
    }
    offset = next;
  }
  return {candidates:[...candidates.values()],truncated};
}

export async function loadDetectorCandidate(candidateId:string,signal:AbortSignal) {
  const response=await apiRequest(`/v4/rockdev/detector/candidates/${encodeURIComponent(candidateId)}`,{signal});
  if(!response.ok)throw await responseError(response,'Candidate details unavailable');
  const candidate=RockdevDetectorCandidateMapItemSchema.parse(await response.json());
  signal.throwIfAborted();
  if(candidate.candidateId!==candidateId||!isCurrentDetectorCandidate(candidate))throw new Error('Candidate details do not match the selection');
  return candidate;
}

export async function uploadDetectorEvidence(
  candidateId: string,
  file: File,
  input: RockdevDetectorEvidenceIntentRequest,
  correction=false,
) {
  const request = RockdevDetectorEvidenceIntentRequestSchema.parse(input);
  const intentResponse = await apiRequest(
    correction?`/v4/rockdev/detector/candidates/${encodeURIComponent(candidateId)}/correction-evidence`:`/v3/rockdev/detector/candidates/${encodeURIComponent(candidateId)}/evidence-uploads`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!intentResponse.ok) throw await responseError(intentResponse, "evidence intent failed");
  const intent = RockdevDetectorEvidenceIntentResponseSchema.parse(await intentResponse.json());
  const upload = await fetch(intent.uploadUrl, {
    method: intent.uploadMethod,
    headers: new Headers(intent.requiredHeaders),
    body: file,
    redirect: "error",
  });
  if (!upload.ok) throw new Error(`protected detector evidence upload failed (${upload.status})`);
  const completionResponse = await apiRequest(
    `/v3/rockdev/detector/evidence-uploads/${encodeURIComponent(intent.evidenceUploadId)}/complete`,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
  );
  if (!completionResponse.ok) {
    throw await responseError(completionResponse, "evidence verification failed");
  }
  return RockdevDetectorEvidenceCompletionResponseSchema.parse(await completionResponse.json());
}

export async function submitDetectorReview(input: RockdevDetectorCandidateReviewV3Request, national = false) {
  const request = RockdevDetectorCandidateReviewV3RequestSchema.parse(input);
  const response = await apiRequest(national ? "/v4/rockdev/detector/reviews" : "/v3/rockdev/detector/reviews", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response, "field review failed");
  return (national ? RockdevDetectorCandidateReviewV4ResponseSchema : RockdevDetectorCandidateReviewV3ResponseSchema).parse(await response.json());
}

const CorrectionBasis=z.object({reviewId:z.string().uuid(),priorCorrectionId:z.string().uuid().nullable(),label:z.enum(['POSITIVE','NEGATIVE','UNSURE'])}).strict();
export async function loadNationalCorrection(candidateId:string,signal:AbortSignal) {
  const r=await apiRequest(`/v4/rockdev/detector/candidates/${candidateId}/review`,{signal});
  if(r.status===403||r.status===404)return undefined;
  if(!r.ok)throw await responseError(r,'Field correction unavailable');return CorrectionBasis.parse(await r.json());
}
export async function submitNationalCorrection(basis:{reviewId:string;priorCorrectionId:string|null},mutationId:string,reason:string,review:RockdevDetectorCandidateReviewV3Request) {
  const r=await apiRequest('/v4/rockdev/detector/review-corrections',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({...basis,mutationId,reason,review:RockdevDetectorCandidateReviewV3RequestSchema.parse(review)})});
  if(!r.ok)throw await responseError(r,'Field correction failed');
  return z.object({correctionId:z.string().uuid(),replayed:z.boolean()}).strict().parse(await r.json());
}
