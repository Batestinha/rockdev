import {
  RockdevPlaceAssignmentListResponseSchema, RockdevPlaceAssignmentQuerySchema,
  RockdevPlaceFieldAssignmentCreateRequestSchema, RockdevPlaceFieldAssignmentMutationResponseSchema,
  RockdevFieldAssignmentRevokeRequestSchema, UuidSchema,
  type RockdevPlaceFieldAssignmentCreateRequest,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import type { z } from "zod";

const path = "/v2/rockdev/place-field-assignments";
export class AssignmentApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
async function json(url: string, init: RequestInit = {}): Promise<unknown> {
  const deadline = AbortSignal.timeout(30_000);
  const response = await apiRequest(url, { ...init, cache: "no-store", redirect: "error",
    signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Assignment response is empty");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > 1_048_576) throw new Error("Assignment response exceeds its size limit");
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  const body = JSON.parse(text) as unknown;
  if (!response.ok) {
    const error = body as { message?: unknown; error?: unknown };
    throw new AssignmentApiError(response.status, typeof error?.error === "string" ? error.error : "request_failed",
      typeof error?.message === "string" ? error.message.slice(0, 2000)
      : typeof error?.error === "string" ? error.error.slice(0, 2000) : `Assignment request failed (${response.status})`);
  }
  return body;
}

export async function listPlaceAssignments(input: z.input<typeof RockdevPlaceAssignmentQuerySchema> = {}, signal?: AbortSignal) {
  const query = RockdevPlaceAssignmentQuerySchema.parse(input);
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) parameters.set(key, String(value));
  const result = RockdevPlaceAssignmentListResponseSchema.parse(await json(`${path}?${parameters}`, signal ? { signal } : {}));
  if (result.assignments.length > query.limit || result.assignments.some(row =>
    (query.placeId && row.placeId !== query.placeId) || (query.actorUserId && row.actorUserId !== query.actorUserId) ||
    (query.status !== "ALL" && row.status !== query.status) || row.assignmentId === query.beforeAssignmentId) ||
    (result.nextAssignmentId !== null && result.nextAssignmentId !== result.assignments.at(-1)?.assignmentId)) {
    throw new Error("Assignment page does not match the requested filters or cursor");
  }
  return result;
}

export async function createPlaceAssignment(input: RockdevPlaceFieldAssignmentCreateRequest) {
  const request = RockdevPlaceFieldAssignmentCreateRequestSchema.parse(input);
  const result = RockdevPlaceFieldAssignmentMutationResponseSchema.parse(await json(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
  }));
  const row = result.assignment;
  if (row.assignmentId !== request.assignmentId || row.placeId !== request.placeId || row.actorUserId !== request.actorUserId ||
      row.expiresAt !== (request.expiresAt ? new Date(request.expiresAt).toISOString() : undefined)) {
    throw new Error("Assignment acknowledgement does not match the reviewed request");
  }
  return result;
}

export async function revokePlaceAssignment(assignmentId: string, reason: string) {
  UuidSchema.parse(assignmentId);
  const request = RockdevFieldAssignmentRevokeRequestSchema.parse({ reason });
  const result = RockdevPlaceFieldAssignmentMutationResponseSchema.parse(await json(`${path}/${assignmentId}/revoke`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
  }));
  if (result.assignment.assignmentId !== assignmentId || !result.assignment.revokedAt) {
    throw new Error("Revocation acknowledgement does not match the selected assignment");
  }
  return result;
}
