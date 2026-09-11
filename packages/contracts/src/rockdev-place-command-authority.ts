import { z } from "zod";
import { IsoDateTimeSchema, NonEmptyIdentifierSchema, Sha256Schema, UuidSchema } from "./common.js";

export const PLATFORM_PLACE_COMMAND_AUTHORITY_CONTRACT =
  "topomare.platform.rockdev-place-command-authority.v1" as const;
export const PLATFORM_PLACE_COMMAND_AUTHORITY_PATH =
  "/internal/v1/rockdev/place-command-authority" as const;
export const ROCKDEV_COMMAND_PUBLISHER_CLIENT_ID = "topomare-rockdev-command-publisher" as const;
export const ROCKDEV_COMMAND_INTAKE_CLIENT_ID = "topomare-rockdev-command-intake" as const;

const CommandBindingSchema = z.object({
  commandId: UuidSchema,
  actorUserId: UuidSchema,
  projectId: NonEmptyIdentifierSchema,
  placeId: UuidSchema,
  placeKind: z.enum(["REGION", "AREA", "SECTOR", "BOULDER"]),
  sourceFeatureId: UuidSchema,
  operation: z.enum(["RENAME", "LIFECYCLE", "BOULDER_POSITION", "CONTAINER_GEOMETRY"]),
  expectedSourceProjectVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
  requestSha256: Sha256Schema,
  basisSha256: Sha256Schema,
}).strict();
const RequestSchema = CommandBindingSchema.extend({
  schemaVersion: z.literal(1),
  contract: z.literal(PLATFORM_PLACE_COMMAND_AUTHORITY_CONTRACT),
  requestId: UuidSchema,
});
const PublicationRequestSchema = RequestSchema.extend({ stage: z.literal("PUBLICATION") }).strict();
const ReconciliationRequestSchema = RequestSchema.extend({
  stage: z.literal("RECONCILIATION"),
  intakeSha256: Sha256Schema,
  sourceProjectVersion: z.number().int().positive().safe(),
}).strict();

function validateBinding(
  request: z.infer<typeof PublicationRequestSchema> | z.infer<typeof ReconciliationRequestSchema>,
  context: z.RefinementCtx,
): void {
  if ((request.operation === "BOULDER_POSITION" && request.placeKind !== "BOULDER") ||
    (["LIFECYCLE", "CONTAINER_GEOMETRY"].includes(request.operation) && request.placeKind === "BOULDER")) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["operation"], message: "operation and place kind differ" });
  }
  if (request.stage === "RECONCILIATION" && request.sourceProjectVersion !== request.expectedSourceProjectVersion + 1) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["sourceProjectVersion"], message: "command proof must identify exact native N+1" });
  }
}
export const PlatformPlaceCommandAuthorityRequestV1Schema = z.discriminatedUnion("stage", [
  PublicationRequestSchema, ReconciliationRequestSchema,
]).superRefine(validateBinding);
export type PlatformPlaceCommandAuthorityRequestV1 = z.infer<typeof PlatformPlaceCommandAuthorityRequestV1Schema>;

export const PlaceCommandAuthorityPermissionsSchema = z.object({
  view: z.boolean(), curate: z.boolean(), transition: z.boolean(), position: z.boolean(),
}).strict();
const DecisionShape = {
  decisionId: UuidSchema,
  issuedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
  permissions: PlaceCommandAuthorityPermissionsSchema,
};
const CredentialSchema = z.object({
  purpose: z.literal("ROCKDEV_PLACE_COMMAND"),
  leaseId: UuidSchema,
  actorUserId: UuidSchema,
  projectId: NonEmptyIdentifierSchema,
  login: z.string().min(1).max(255),
  password: z.string().min(32).max(4096),
  expiresAt: IsoDateTimeSchema,
}).strict();
const DeniedShape = {
  ...DecisionShape,
  granted: z.literal(false),
  reason: z.enum(["PERMISSION_DENIED", "ACCOUNT_UNAVAILABLE", "PROJECT_DENIED"]),
};
export const PlatformPlaceCommandAuthorityResponseV1Schema = z.union([
  PublicationRequestSchema.extend({ ...DecisionShape, granted: z.literal(true), credential: CredentialSchema }).strict(),
  ReconciliationRequestSchema.extend({ ...DecisionShape, granted: z.literal(true) }).strict(),
  PublicationRequestSchema.extend(DeniedShape).strict(),
  ReconciliationRequestSchema.extend(DeniedShape).strict(),
]).superRefine((response, context) => {
  validateBinding(response, context);
  const lifetime = Date.parse(response.expiresAt) - Date.parse(response.issuedAt);
  if (lifetime <= 0 || lifetime > 120_000) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["expiresAt"], message: "command authority must expire within 120 seconds" });
  }
  if (response.granted && response.stage === "PUBLICATION" &&
    (response.credential.actorUserId !== response.actorUserId || response.credential.projectId !== response.projectId ||
      response.credential.expiresAt !== response.expiresAt)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["credential"], message: "credential must match the exact actor, project and authority lifetime" });
  }
});
export type PlatformPlaceCommandAuthorityResponseV1 = z.infer<typeof PlatformPlaceCommandAuthorityResponseV1Schema>;
