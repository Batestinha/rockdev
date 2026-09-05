import { z } from "zod";
import {
  IsoDateTimeSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";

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
  "rockdev.dgt.worker",
]);
export type RockdevPermissionKey = z.infer<typeof RockdevPermissionKeySchema>;

const BoundedHeaderSchema = z.string().min(1).max(16_384);
export const PlatformRockdevRequestCredentialV1Schema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("BEARER"),
    authorization: BoundedHeaderSchema.regex(/^Bearer [!-~]+$/u),
  }).strict(),
  z.object({
    kind: z.literal("BROWSER_SESSION"),
    cookie: BoundedHeaderSchema,
    host: z.string().min(1).max(255),
    origin: z.string().url().max(2_048).optional(),
    csrf: z.string().min(1).max(1_024).optional(),
  }).strict(),
  z.object({
    kind: z.literal("MACHINE_DELEGATION"),
    authorization: BoundedHeaderSchema.regex(/^Bearer [A-Za-z0-9_-]{43,128}$/u),
  }).strict(),
]);
export type PlatformRockdevRequestCredentialV1 = z.infer<
  typeof PlatformRockdevRequestCredentialV1Schema
>;

export const PlatformRockdevSourceApprovalBindingV1Schema = z.object({
  sourceReleaseId: UuidSchema,
  manifestSha256: Sha256Schema,
  reasonSha256: Sha256Schema,
}).strict();
export type PlatformRockdevSourceApprovalBindingV1 = z.infer<
  typeof PlatformRockdevSourceApprovalBindingV1Schema
>;

const Target044RolloutPathSchema = z.union([
  z.literal("/v1/rockdev/dgt-acquisition/configuration"),
  z.literal("/v1/rockdev/dgt-acquisition/configuration/policies"),
  z.literal("/v1/rockdev/dgt-acquisition/configuration/mainland-boundaries"),
  z.literal("/v1/rockdev/dgt-acquisition/credential-validations"),
  z.string().regex(/^\/v1\/rockdev\/dgt-acquisition\/credential-validations\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
  z.literal("/v1/rockdev/dgt-acquisition/previews"),
  z.string().regex(/^\/v1\/rockdev\/dgt-acquisition\/previews\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
  z.string().regex(/^\/v1\/rockdev\/dgt-acquisition\/previews\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/confirmations$/u),
  z.string().regex(/^\/v1\/rockdev\/dgt-acquisition\/jobs\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
  z.string().regex(/^\/v1\/rockdev\/dgt-acquisition\/jobs\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/receipt$/u),
  z.literal("/v2/rockdev/places/regions"),
  z.literal("/v2/rockdev/place-geometry-previews"),
  z.string().regex(/^\/v2\/rockdev\/place-geometry-previews\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/confirmations$/u),
  z.literal("/v2/rockdev/detector-sources"),
  z.literal("/v2/rockdev/detector-generation-profiles"),
  z.string().regex(/^\/v2\/rockdev\/detector-generation-profiles\?areaPlaceId=[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
  z.string().regex(/^\/v2\/rockdev\/detector-generation-profiles\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/activations$/u),
  z.string().regex(/^\/v2\/rockdev\/detector-generation-profiles\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/shadow-runs$/u),
]);

export function isTarget044RolloutAuthorizationRequest(input: {
  method: string;
  path: string;
  permissionKey: string;
}): boolean {
  const path = Target044RolloutPathSchema.safeParse(input.path);
  if (!path.success) return false;
  const expectedPermissionKey = input.path === "/v2/rockdev/places/regions"
    ? "rockdev.curate"
    : input.path.startsWith("/v2/rockdev/place-geometry-previews")
      ? "rockdev.location.create"
      : "rockdev.admin";
  if (input.permissionKey !== expectedPermissionKey) return false;
  const readOnly = input.path === "/v1/rockdev/dgt-acquisition/configuration" ||
    input.path.includes("/credential-validations/") ||
    (/^\/v1\/rockdev\/dgt-acquisition\/previews\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(input.path)) ||
    input.path.includes("/jobs/") ||
    input.path.startsWith("/v2/rockdev/detector-generation-profiles?");
  return input.method === (readOnly ? "GET" : "POST");
}

export const PlatformRockdevAuthorizationRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT),
    requestId: UuidSchema,
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    path: z.string().startsWith("/").max(2_048),
    credential: PlatformRockdevRequestCredentialV1Schema,
    permissionKey: RockdevPermissionKeySchema,
    sourceApproval: PlatformRockdevSourceApprovalBindingV1Schema.optional(),
  })
  .strict()
  .superRefine((request, context) => {
    const approvalRequest = request.method === "POST" &&
      request.path === "/v2/rockdev/detector-source-approvals" &&
      request.permissionKey === "rockdev.admin";
    if (approvalRequest !== (request.sourceApproval !== undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sourceApproval"],
        message: "source approval binding must appear only on the exact detector approval action",
      });
    }
    const dgtWorkerRequest = request.path.startsWith("/internal/v1/rockdev/dgt-") &&
      request.permissionKey === "rockdev.dgt.worker";
    const target044RolloutRequest = isTarget044RolloutAuthorizationRequest(request);
    if (
      request.credential.kind === "MACHINE_DELEGATION" &&
      !approvalRequest && !dgtWorkerRequest && !target044RolloutRequest
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["credential", "kind"],
        message: "machine delegation is limited to reviewed source approval, target-044 rollout, and the DGT worker boundary",
      });
    }
    if (request.permissionKey === "rockdev.dgt.worker" &&
        request.credential.kind !== "MACHINE_DELEGATION") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["credential", "kind"],
        message: "the DGT worker permission requires machine delegation",
      });
    }
  });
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
          credentialKind: z.enum(["BEARER", "BROWSER_SESSION", "MACHINE_DELEGATION"]),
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
