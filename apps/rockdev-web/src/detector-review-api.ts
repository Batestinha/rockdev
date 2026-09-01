import {
  RockdevDetectorCandidateReviewRequestSchema,
  RockdevDetectorCandidateReviewResponseSchema,
  RockdevDetectorReviewQueueResponseSchema,
  type RockdevDetectorCandidateReviewRequest,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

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
