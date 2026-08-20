import { z } from "zod";
import {
  IsoDateTimeSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import { PlatformRequestCredentialV1Schema } from "./providers.js";

export const PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT =
  "topomare.platform.rockdev-request-authorization.v1" as const;
export const PLATFORM_ROCKDEV_AUTHORIZATION_ENDPOINT =
  "/internal/v1/rockdev/request-authorization" as const;
export const PLATFORM_ROCKDEV_AUTHORIZATION_MAXIMUM_RESPONSE_BYTES = 262_144 as const;

export const RockdevPermissionKeySchema = z.enum([
  "rockdev.view",
  "rockdev.location.create",
  "rockdev.location.transition",
  "rockdev.curate",
  "rockdev.boulder.add",
  "rockdev.photo.add",
  "rockdev.photo.delete-own-unfrozen",
  "rockdev.topo.draw",
  "rockdev.admin",
]);
export type RockdevPermissionKey = z.infer<typeof RockdevPermissionKeySchema>;

export const PlatformRockdevAuthorizationRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT),
    requestId: UuidSchema,
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    path: z.string().startsWith("/").max(2_048),
    credential: PlatformRequestCredentialV1Schema,
    permissionKey: RockdevPermissionKeySchema,
  })
  .strict();
export type PlatformRockdevAuthorizationRequestV1 = z.infer<
  typeof PlatformRockdevAuthorizationRequestV1Schema
>;

const PlatformRockdevDecisionEvidenceV1Schema = z
  .object({
    decisionId: UuidSchema,
    issuedAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
    decisionSha256: Sha256Schema,
  })
  .strict()
  .superRefine((evidence, context) => {
    if (Date.parse(evidence.expiresAt) <= Date.parse(evidence.issuedAt)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expiresAt"],
        message: "authorization evidence must expire after it is issued",
      });
    }
  });

export const PlatformRockdevAuthorizationResponseV1Schema = z.discriminatedUnion("allowed", [
  z
    .object({
      schemaVersion: z.literal(1),
      contract: z.literal(PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT),
      requestId: UuidSchema,
      allowed: z.literal(false),
      reason: z.enum([
        "UNAUTHENTICATED",
        "ACCOUNT_INACTIVE",
        "APPLICATION_DISABLED",
        "DEFAULT_DENY",
        "EXPLICIT_DENY",
      ]),
      evidence: PlatformRockdevDecisionEvidenceV1Schema,
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      contract: z.literal(PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT),
      requestId: UuidSchema,
      allowed: z.literal(true),
      actor: z
        .object({
          topomareUserId: UuidSchema,
          displayName: z.string().trim().min(1).max(240),
          credentialKind: z.enum(["BEARER", "BROWSER_SESSION"]),
        })
        .strict(),
      evidence: PlatformRockdevDecisionEvidenceV1Schema,
    })
    .strict(),
]);
export type PlatformRockdevAuthorizationResponseV1 = z.infer<
  typeof PlatformRockdevAuthorizationResponseV1Schema
>;

/**
 * Platform v1 predates RockDB's Unicode-scalar canonical JSON contract. Keep
 * this canonicalizer local to the Platform decision boundary so RockDB
 * evidence continues to use packages/contracts/src/canonical-json.ts exactly.
 */
export function canonicalPlatformRockdevAuthorizationDecisionV1(
  requestInput: PlatformRockdevAuthorizationRequestV1,
  responseInput: PlatformRockdevAuthorizationResponseV1,
): string {
  const request = PlatformRockdevAuthorizationRequestV1Schema.parse(requestInput);
  const response = PlatformRockdevAuthorizationResponseV1Schema.parse(responseInput);
  return JSON.stringify(sortPlatformValue({
    request,
    response: {
      ...response,
      evidence: { ...response.evidence, decisionSha256: undefined },
    },
  }));
}

function sortPlatformValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortPlatformValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, entry]) => [key, sortPlatformValue(entry)]),
    );
  }
  return value;
}
