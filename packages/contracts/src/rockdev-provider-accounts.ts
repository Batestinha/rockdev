import { z } from "zod";

// Mirrored at the independently versioned RockDev/Platform HTTP boundary.
export const ROCKDEV_PROVIDER_ACCOUNTS_PATH = "/v1/applications/rockdev/provider-accounts";
export const ROCKDEV_PROVIDER_INTERNAL_PATH = "/internal/v2/rockdev/provider-accounts";
export const LEGACY_DGT_ACCOUNT_ID = "935f13ab-f1bd-46eb-ae19-d18e04b3d241";
export const LEGACY_GOOGLE_ACCOUNT_ID = "c1fb63b6-73c7-4cc3-b51e-82c107b20b6d";
export const ProviderKeySchema = z.enum(["dgt-cdd", "google-maps", "cesium-ion"]);
export type ProviderKey = z.infer<typeof ProviderKeySchema>;
const Id = z.string().uuid();
const Version = z.number().int().positive().safe();
export const MAX_PROVIDER_ACCOUNTS = 32;
export const ProviderCredentialSchema = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("dgt-cdd"), login: z.string().trim().min(1).max(255),
    password: z.string().min(1).max(4096) }).strict(),
  z.object({ provider: z.literal("google-maps"), projectId: z.string().trim().regex(/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/u),
    apiKey: z.string().trim().regex(/^[A-Za-z0-9_-]{20,200}$/u) }).strict(),
  z.object({ provider: z.literal("cesium-ion"),
    accessToken: z.string().trim().min(20).max(4096).regex(/^[A-Za-z0-9_.-]+$/u) }).strict(),
]);
export type ProviderCredential = z.infer<typeof ProviderCredentialSchema>;
export const ProviderValidationSchema = z.object({
  credentialVersion: Version,
  result: z.enum(["VALID", "INVALID", "MFA_REQUIRED", "CAPTCHA_REQUIRED", "CONSENT_REQUIRED",
    "PROVIDER_DRIFT", "NETWORK_ERROR", "UNKNOWN_ERROR", "QUOTA_EXCEEDED", "BROWSER_UNSUPPORTED"]),
  checkedAt: z.string().datetime(), source: z.enum(["WORKER", "BROWSER"]),
}).strict();
export const ProviderAccountMetadataSchema = z.object({
  accountId: Id, provider: ProviderKeySchema, label: z.string().trim().min(1).max(120),
  enabled: z.boolean(), revision: Version, credentialVersion: Version,
  maskedIdentifier: z.string().min(1).max(255), updatedAt: z.string().datetime(),
  lastValidation: ProviderValidationSchema.nullable(),
}).strict();
export type ProviderAccountMetadata = z.infer<typeof ProviderAccountMetadataSchema>;
export const ProviderAccountListSchema = z.object({
  provider: ProviderKeySchema, revision: Version, selectionRevision: Version,
  preferredAccountId: Id.nullable(), accounts: z.array(ProviderAccountMetadataSchema).max(MAX_PROVIDER_ACCOUNTS),
}).strict();
export type ProviderAccountList = z.infer<typeof ProviderAccountListSchema>;
export const ProviderAccountCreateSchema = z.object({
  expectedRevision: Version, label: z.string().trim().min(1).max(120), credential: ProviderCredentialSchema,
}).strict();
export const ProviderAccountUpdateSchema = z.object({
  expectedRevision: Version, label: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(), credential: ProviderCredentialSchema.optional(),
}).strict().refine(v => v.label !== undefined || v.enabled !== undefined || v.credential !== undefined,
  {message: "At least one account change is required"});
export const ProviderAccountDeleteSchema = z.object({expectedRevision: Version}).strict();
export const ProviderAccountPolicySchema = z.object({
  expectedRevision: Version, preferredAccountId: Id.nullable(),
  order: z.array(Id).max(MAX_PROVIDER_ACCOUNTS),
}).strict().refine(v => new Set(v.order).size === v.order.length, {message: "Account order contains duplicates"});
export const ProviderCredentialGrantRequestSchema = z.object({
  schemaVersion: z.literal(2), requestId: Id, provider: ProviderKeySchema,
  purpose: z.enum(["VALIDATE", "PREVIEW", "DOWNLOAD", "GOOGLE_VIEW", "CESIUM_VIEW"]),
  accountId: Id.optional(), expectedCredentialVersion: Version.optional(),
  excludedAccountIds: z.array(Id).max(MAX_PROVIDER_ACCOUNTS).default([]),
  acquisitionJobId: Id.optional(), requestedTtlSeconds: z.number().int().min(30).max(300),
}).strict().superRefine((v, ctx) => {
  if ((v.purpose === "DOWNLOAD") !== (v.acquisitionJobId !== undefined))
    ctx.addIssue({code: "custom", message: "Download grants bind exactly one job"});
  const purposes = {"google-maps": ["VALIDATE", "GOOGLE_VIEW"],
    "cesium-ion": ["VALIDATE", "CESIUM_VIEW"], "dgt-cdd": ["VALIDATE", "PREVIEW", "DOWNLOAD"]};
  if (!purposes[v.provider].includes(v.purpose))
    ctx.addIssue({code: "custom", message: "Invalid provider purpose"});
  if (v.purpose === "VALIDATE" && !v.accountId)
    ctx.addIssue({code: "custom", message: "Validation requires an exact account"});
  if (v.expectedCredentialVersion !== undefined && !v.accountId)
    ctx.addIssue({code: "custom", message: "Version requires an exact account"});
});
export type ProviderCredentialGrantRequest = z.infer<typeof ProviderCredentialGrantRequestSchema>;
export const ProviderCredentialGrantSchema = z.object({
  schemaVersion: z.literal(2), requestId: Id, grantId: Id, accountId: Id, credentialVersion: Version,
  selectionRevision: Version, expiresAt: z.string().datetime(),
}).strict();
export type ProviderCredentialGrant = z.infer<typeof ProviderCredentialGrantSchema>;
export const ProviderCredentialLeaseRequestSchema = z.object({
  schemaVersion: z.literal(2), requestId: Id, grantId: Id, accountId: Id, credentialVersion: Version,
  workerSubject: z.enum(["rockdev.dgt.worker", "rockdev.google.renderer", "rockdev.cesium.renderer"]), acquisitionJobId: Id.optional(),
}).strict();
export const ProviderCredentialLeaseSchema = z.object({
  schemaVersion: z.literal(2), requestId: Id, leaseId: Id, accountId: Id, credentialVersion: Version,
  selectionRevision: Version, label: z.string().min(1).max(120),
  credential: ProviderCredentialSchema, expiresAt: z.string().datetime(),
}).strict();
export type ProviderCredentialLease = z.infer<typeof ProviderCredentialLeaseSchema>;

export function orderedProviderAccounts(pool: ProviderAccountList, excluded: readonly string[] = []) {
  return pool.accounts.filter(a => a.enabled && !excluded.includes(a.accountId)).sort((a, b) =>
    Number(b.accountId === pool.preferredAccountId) - Number(a.accountId === pool.preferredAccountId));
}
