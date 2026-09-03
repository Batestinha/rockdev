import {
  RockdevDetectorCandidateReviewRequestSchema,
  RockdevDetectorCandidateReviewResponseSchema,
  RockdevDetectorCandidateReviewV2RequestSchema,
  RockdevDetectorCandidateReviewV2ResponseSchema,
  RockdevDetectorCandidatesResponseSchema,
  RockdevDetectorCorrectionRequestSchema,
  RockdevDetectorCorrectionResponseSchema,
  RockdevDetectorEvidenceCompletionResponseSchema,
  RockdevDetectorEvidenceIntentRequestSchema,
  RockdevDetectorEvidenceIntentResponseSchema,
  RockdevDetectorReviewQueueResponseSchema,
  RockdevDetectorSourceApprovalResponseSchema,
  RockdevDetectorSourceApprovalV2RequestSchema,
  RockdevDetectorSourcesResponseSchema,
  RockdevDetectorStatusResponseSchema,
  type RockdevDetectorCandidateReviewRequest,
  type RockdevDetectorCandidateReviewV2Request,
  type RockdevDetectorMapCandidateKind,
  type RockdevDetectorCandidateStatus,
  type RockdevDetectorCorrectionRequest,
  type RockdevDetectorEvidenceIntentRequest,
  type RockdevDetectorSourceApprovalV2Request,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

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

export async function loadDetectorStatus(signal?: AbortSignal) {
  const response = await apiRequest("/v1/rockdev/detector-status", signal ? { signal } : {});
  if (!response.ok) throw await responseError(response, "detector status failed");
  return RockdevDetectorStatusResponseSchema.parse(await response.json());
}

export async function loadDetectorCandidates(input: {
  west: number;
  south: number;
  east: number;
  north: number;
  kind?: RockdevDetectorMapCandidateKind;
  minimumScore?: number;
  status?: RockdevDetectorCandidateStatus;
}, signal?: AbortSignal) {
  const candidates = [];
  let offset = 0;
  while (offset < 5_000) {
    const query = new URLSearchParams({
      west: String(input.west), south: String(input.south),
      east: String(input.east), north: String(input.north),
      limit: "1000", offset: String(offset),
    });
    if (input.kind) query.set("kind", input.kind);
    if (input.minimumScore !== undefined) query.set("minimumScore", String(input.minimumScore));
    if (input.status) query.set("status", input.status);
    const response = await apiRequest(`/v1/rockdev/detector-candidates?${query}`, signal ? { signal } : {});
    if (!response.ok) throw await responseError(response, "detector candidates failed");
    const page = RockdevDetectorCandidatesResponseSchema.parse(await response.json());
    candidates.push(...page.candidates);
    if (!page.nextCursor) break;
    const next = Number(page.nextCursor);
    if (!Number.isSafeInteger(next) || next <= offset || next > 5_000) {
      throw new Error("detector candidate cursor is invalid");
    }
    offset = next;
  }
  return RockdevDetectorCandidatesResponseSchema.parse({ candidates });
}

export async function uploadDetectorEvidence(
  candidateId: string,
  file: File,
  input: RockdevDetectorEvidenceIntentRequest,
) {
  const request = RockdevDetectorEvidenceIntentRequestSchema.parse(input);
  const intentResponse = await apiRequest(
    `/v1/rockdev/detector-candidates/${encodeURIComponent(candidateId)}/evidence-uploads`,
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
    `/v1/rockdev/detector-evidence-uploads/${encodeURIComponent(intent.evidenceUploadId)}/complete`,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
  );
  if (!completionResponse.ok) {
    throw await responseError(completionResponse, "evidence verification failed");
  }
  return RockdevDetectorEvidenceCompletionResponseSchema.parse(await completionResponse.json());
}

export async function submitDetectorReviewV2(input: RockdevDetectorCandidateReviewV2Request) {
  const request = RockdevDetectorCandidateReviewV2RequestSchema.parse(input);
  const response = await apiRequest("/v2/rockdev/detector-reviews", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response, "field review failed");
  return RockdevDetectorCandidateReviewV2ResponseSchema.parse(await response.json());
}

export async function loadDetectorSources(signal?: AbortSignal) {
  const response = await apiRequest(
    "/v1/rockdev/detector-sources",
    signal ? { signal } : undefined,
  );
  if (!response.ok) throw await responseError(response, "detector source review failed");
  return RockdevDetectorSourcesResponseSchema.parse(await response.json());
}

export async function approveDetectorSource(input: RockdevDetectorSourceApprovalV2Request) {
  const request = RockdevDetectorSourceApprovalV2RequestSchema.parse(input);
  const response = await apiRequest("/v2/rockdev/detector-source-approvals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response, "detector source approval failed");
  return RockdevDetectorSourceApprovalResponseSchema.parse(await response.json());
}

export async function submitDetectorCorrection(input: RockdevDetectorCorrectionRequest) {
  const request = RockdevDetectorCorrectionRequestSchema.parse(input);
  const response = await apiRequest("/v1/rockdev/detector-corrections", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response, "detector correction failed");
  return RockdevDetectorCorrectionResponseSchema.parse(await response.json());
}

export async function loadDetectorReviewQueue(signal?: AbortSignal) {
  const response = await apiRequest("/v1/rockdev/detector-review-queue?limit=25",
    signal ? { signal } : undefined);
  if (!response.ok) throw new Error(`detector review queue failed (${response.status})`);
  return RockdevDetectorReviewQueueResponseSchema.parse(await response.json());
}

export async function submitDetectorReview(input: RockdevDetectorCandidateReviewRequest) {
  const request = RockdevDetectorCandidateReviewRequestSchema.parse(input);
  const response = await apiRequest("/v1/rockdev/detector-reviews", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw new Error(`detector review failed (${response.status})`);
  return RockdevDetectorCandidateReviewResponseSchema.parse(await response.json());
}
