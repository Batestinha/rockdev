import { createPrivateKey } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  DrawpileGroupSchema,
  DrawpileKeyIdSchema,
  MediaGatewayControlOriginSchema,
  MediaGatewayPublicOriginSchema,
  RockdbServiceOriginSchema,
} from "@topomare/rockdev-contracts";
import { z } from "zod";

const DatabaseUrlSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (url.protocol !== "postgresql:" || !url.username || !url.password || url.pathname === "/") {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "database URL is incomplete" });
  }
});
const OpaqueServiceTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);
const PlatformClientSecretSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,4096}$/u);
const ServiceClientIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/u);
const OidcUrlSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    value !== url.toString().replace(/\/$/u, "")
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "OIDC URL must be credential-free HTTP(S) without query or fragment",
    });
  }
});
const MerginPublicOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.pathname !== "/" ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    value !== url.origin
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Mergin public origin must be a credential-free HTTPS origin",
    });
  }
});
const MerginProjectPathSchema = z.string().regex(
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\/[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u,
);
const MerginBrowserCredentialSchema = z.object({
  login: z.string().min(1).max(255),
  password: z.string().min(32).max(4096),
}).strict();

const EnvironmentSchema = z
  .object({
    ROCKDEV_DEPLOYMENT_MODE: z.enum(["development", "production"]).default("production"),
    ROCKDEV_DATABASE_URL_FILE: z.string().min(1),
    ROCKDEV_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
    ROCKDEV_HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3300),
    ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN: RockdbServiceOriginSchema,
    ROCKDEV_PLATFORM_OIDC_ISSUER: OidcUrlSchema,
    ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_ID: ServiceClientIdSchema,
    ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_SECRET_FILE: z.string().min(1),
    ROCKDEV_PLATFORM_AUTHORIZATION_TIMEOUT_MS: z.coerce.number().int().min(250).max(30_000).default(5_000),
    ROCKDEV_ROCKDB_ORIGIN: RockdbServiceOriginSchema,
    ROCKDEV_ROCKDB_TIMEOUT_MS: z.coerce.number().int().min(250).max(30_000).default(10_000),
    ROCKDEV_CATALOG_EVIDENCE_TOKEN_FILE: z.string().min(1),
    ROCKDEV_CATALOG_EVIDENCE_TTL_MS: z.coerce.number().int().min(1_000).max(300_000).default(60_000),
    ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: MediaGatewayControlOriginSchema.optional(),
    ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: MediaGatewayPublicOriginSchema.optional(),
    ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE: z.string().min(1).optional(),
    ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS: z.coerce.number().int().min(250).max(30_000).default(10_000),
    ROCKDEV_DRAWPILE_EXPORT_PRODUCER_TOKEN_FILE: z.string().min(1).optional(),
    ROCKDEV_DRAWPILE_EXPORT_WRITE_TOKEN_FILE: z.string().min(1).optional(),
    ROCKDEV_DRAWPILE_ACTIVITY_TOKEN_FILE: z.string().min(1).optional(),
    ROCKDEV_DRAWPILE_EXPORT_SOURCE_MAX_BYTES: z.coerce.number().int()
      .min(1_024).max(1_073_741_824).default(67_108_864),
    ROCKDEV_DRAWPILE_EXPORT_SOURCE_TIMEOUT_MS: z.coerce.number().int()
      .min(250).max(120_000).default(30_000),
    ROCKDEV_DRAWING_REVISION_PRODUCER_ORIGIN: z.string().url().optional(),
    ROCKDEV_DRAWING_REVISION_PRODUCER_TOKEN_FILE: z.string().min(1).optional(),
    ROCKDEV_DRAWING_REVISION_PRODUCER_TIMEOUT_MS: z.coerce.number().int()
      .min(1_000).max(300_000).default(120_000),
    ROCKDEV_DRAWING_REVISION_WORKER_POLL_MS: z.coerce.number().int()
      .min(250).max(60_000).default(1_000),
    ROCKDEV_DRAWPILE_ORIGIN: z.string().url().optional(),
    ROCKDEV_DRAWPILE_EXTAUTH_GROUP: DrawpileGroupSchema.optional(),
    ROCKDEV_DRAWPILE_SIGNING_KEY_ID: DrawpileKeyIdSchema.optional(),
    ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE: z.string().min(1).optional(),
    ROCKDEV_MERGIN_BROWSER_SESSION_CREDENTIAL_FILE: z.string().min(1).optional(),
    ROCKDEV_MERGIN_BROWSER_SESSION_INTERNAL_ORIGIN:
      z.literal("http://mergin-server:5000").optional(),
    ROCKDEV_MERGIN_BROWSER_SESSION_PUBLIC_ORIGIN: MerginPublicOriginSchema.optional(),
    ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_ID: z.string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,254}$/u).optional(),
    ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_PATH: MerginProjectPathSchema.optional(),
    ROCKDEV_MERGIN_BROWSER_SESSION_HANDOFF_TTL_MS: z.coerce.number()
      .int().min(10_000).max(300_000).default(60_000),
    ROCKDEV_MERGIN_BROWSER_SESSION_TIMEOUT_MS: z.coerce.number()
      .int().min(250).max(30_000).default(5_000),
    ROCKDEV_MAP_CATALOG_FILE: z.string().min(1).optional(),
    ROCKDEV_MAP_CACHE_ROOT: z.string().refine(value=>isAbsolute(value)&&value!=="/", "map cache must use a scoped absolute path").optional(),
    ROCKDEV_DISCOVERY_TOKEN_FILE: z.string().min(1).optional(),
    ROCKDEV_DISCOVERY_IMAGE_DIGEST: z.string().regex(/^sha256:[a-f0-9]{64}$/u).optional(),
    ROCKDEV_DGT_AGENT_IMAGE_DIGEST: z.string().regex(/^sha256:[a-f0-9]{64}$/u).optional(),
    ROCKDEV_SPATIAL_EPOCH_ENABLED: z.enum(["true", "false"]).default("false")
      .transform((value) => value === "true"),
    ROCKDEV_DGT_ACQUISITION_ENABLED: z.enum(["true", "false"]).default("false")
      .transform((value) => value === "true"),
    ROCKDEV_DISCOVERY_ENABLED: z.enum(["true", "false"]).default("false")
      .transform((value) => value === "true"),
    ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED: z.enum(["true", "false"]).default("false")
      .transform((value) => value === "true"),
  })
  .strict();

export interface ApiConfig {
  databaseUrl: string;
  httpHost: string;
  httpPort: number;
  platformAuthorization: {
    origin: string;
    issuer: string;
    clientId: string;
    clientSecretFile: string;
    timeoutMs: number;
  };
  rockdb: { origin: string; timeoutMs: number };
  catalogEvidence: { token: string; ttlMs: number };
  mediaGateway?: { controlOrigin: string; publicOrigin: string; token: string; timeoutMs: number };
  drawpileExportSource?: {
    producerToken: string;
    writeToken: string;
    maximumPngBytes: number;
    timeoutMs: number;
  };
  drawingRevisionProducer?: {
    origin: string;
    token: string;
    timeoutMs: number;
    pollMs: number;
  };
  drawpileActivityToken?: string;
  drawpileExternalAuth?: { origin: string; group: string; keyId: string; privateKey: string };
  merginBrowserSession?: {
    credential: { login: string; password: string };
    internalOrigin: string;
    publicOrigin: string;
    projectId: string;
    projectPath: string;
    handoffTtlMs: number;
    timeoutMs: number;
  };
  mapCatalogFile?: string;
  mapCacheRoot?: string;
  discoveryWorker?: { token: string; imageDigest: string };
  dgtAgentImageDigest?: string;
  featureFlags: {
    spatialEpoch: boolean;
    dgtAcquisition: boolean;
    discovery: boolean;
    merginPlaceCommands: boolean;
  };
}

async function readPrivateText(path: string, label: string): Promise<string> {
  let handle;
  try {
    if (!isAbsolute(path) || resolve(path) !== path) throw new Error("invalid secret path");
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > 16_384 || (stat.mode & 0o077) !== 0) {
      throw new Error("invalid secret metadata");
    }
    const bytes = await handle.readFile();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text;
  } catch {
    throw new Error(`${label} secret file could not be read`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readSecret(path: string, label: string): Promise<string> {
  try {
    const text = await readPrivateText(path, label);
    const value = text.endsWith("\r\n") ? text.slice(0, -2)
      : text.endsWith("\n") ? text.slice(0, -1) : text;
    if (!value || value !== value.trim() || /[\r\n\0]/u.test(value)) throw new Error("invalid secret");
    return value;
  } catch {
    throw new Error(`${label} secret file could not be read`);
  }
}

async function readDrawpileSigningPrivateKey(path: string): Promise<string> {
  const label = "Drawpile signing";
  try {
    const value = await readPrivateText(path, label);
    if (/\r|\0/u.test(value)) throw new Error("invalid PEM encoding");
    const key = createPrivateKey(value);
    if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") {
      throw new Error("unexpected signing key type");
    }
    const canonical = key.export({ format: "pem", type: "pkcs8" }).toString();
    if (value !== canonical && value !== canonical.slice(0, -1)) {
      throw new Error("signing key is not canonical PKCS#8 PEM");
    }
    return value;
  } catch {
    throw new Error(`${label} secret file could not be read`);
  }
}

export function validateProductionDatabaseUrl(value: string): string {
  const url = new URL(DatabaseUrlSchema.parse(value));
  if (
    !/^postgresql:\/\/rockdev_api:[^/?#@]+@database:5432\/rockdev$/u.test(value) ||
    url.username !== "rockdev_api" ||
    url.hostname !== "database" ||
    url.port !== "5432" ||
    url.pathname !== "/rockdev" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(
      "production API database URL must use rockdev_api@database:5432/rockdev without query or fragment",
    );
  }
  return value;
}

export async function readPlatformClientSecret(path: string): Promise<string> {
  return PlatformClientSecretSchema.parse(await readSecret(path, "Platform OAuth client"));
}

export async function loadConfig(environment: NodeJS.ProcessEnv = process.env): Promise<ApiConfig> {
  if (environment.ROCKDEV_PLATFORM_OIDC_TOKEN_ENDPOINT !== undefined) {
    throw new Error(
      "ROCKDEV_PLATFORM_OIDC_TOKEN_ENDPOINT is not supported; the endpoint is derived from the issuer",
    );
  }
  const retired=Object.keys(environment).find(key=>key.startsWith("ROCKDEV_DETECTOR_")&&environment[key]!==undefined);
  if(retired)throw new Error(`${retired} is retired; configure the current discovery worker`);
  const parsed = EnvironmentSchema.parse({
    ROCKDEV_DEPLOYMENT_MODE: environment.ROCKDEV_DEPLOYMENT_MODE,
    ROCKDEV_DATABASE_URL_FILE: environment.ROCKDEV_DATABASE_URL_FILE,
    ROCKDEV_HTTP_HOST: environment.ROCKDEV_HTTP_HOST,
    ROCKDEV_HTTP_PORT: environment.ROCKDEV_HTTP_PORT,
    ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN: environment.ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN,
    ROCKDEV_PLATFORM_OIDC_ISSUER: environment.ROCKDEV_PLATFORM_OIDC_ISSUER,
    ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_ID: environment.ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_ID,
    ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_SECRET_FILE: environment.ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_SECRET_FILE,
    ROCKDEV_PLATFORM_AUTHORIZATION_TIMEOUT_MS: environment.ROCKDEV_PLATFORM_AUTHORIZATION_TIMEOUT_MS,
    ROCKDEV_ROCKDB_ORIGIN: environment.ROCKDEV_ROCKDB_ORIGIN,
    ROCKDEV_ROCKDB_TIMEOUT_MS: environment.ROCKDEV_ROCKDB_TIMEOUT_MS,
    ROCKDEV_CATALOG_EVIDENCE_TOKEN_FILE: environment.ROCKDEV_CATALOG_EVIDENCE_TOKEN_FILE,
    ROCKDEV_CATALOG_EVIDENCE_TTL_MS: environment.ROCKDEV_CATALOG_EVIDENCE_TTL_MS,
    ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: environment.ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN,
    ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: environment.ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN,
    ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE: environment.ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE,
    ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS: environment.ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS,
    ROCKDEV_DRAWPILE_EXPORT_PRODUCER_TOKEN_FILE:
      environment.ROCKDEV_DRAWPILE_EXPORT_PRODUCER_TOKEN_FILE,
    ROCKDEV_DRAWPILE_EXPORT_WRITE_TOKEN_FILE:
      environment.ROCKDEV_DRAWPILE_EXPORT_WRITE_TOKEN_FILE,
    ROCKDEV_DRAWPILE_ACTIVITY_TOKEN_FILE:
      environment.ROCKDEV_DRAWPILE_ACTIVITY_TOKEN_FILE,
    ROCKDEV_DRAWPILE_EXPORT_SOURCE_MAX_BYTES:
      environment.ROCKDEV_DRAWPILE_EXPORT_SOURCE_MAX_BYTES,
    ROCKDEV_DRAWPILE_EXPORT_SOURCE_TIMEOUT_MS:
      environment.ROCKDEV_DRAWPILE_EXPORT_SOURCE_TIMEOUT_MS,
    ROCKDEV_DRAWING_REVISION_PRODUCER_ORIGIN:
      environment.ROCKDEV_DRAWING_REVISION_PRODUCER_ORIGIN,
    ROCKDEV_DRAWING_REVISION_PRODUCER_TOKEN_FILE:
      environment.ROCKDEV_DRAWING_REVISION_PRODUCER_TOKEN_FILE,
    ROCKDEV_DRAWING_REVISION_PRODUCER_TIMEOUT_MS:
      environment.ROCKDEV_DRAWING_REVISION_PRODUCER_TIMEOUT_MS,
    ROCKDEV_DRAWING_REVISION_WORKER_POLL_MS:
      environment.ROCKDEV_DRAWING_REVISION_WORKER_POLL_MS,
    ROCKDEV_DRAWPILE_ORIGIN: environment.ROCKDEV_DRAWPILE_ORIGIN,
    ROCKDEV_DRAWPILE_EXTAUTH_GROUP: environment.ROCKDEV_DRAWPILE_EXTAUTH_GROUP,
    ROCKDEV_DRAWPILE_SIGNING_KEY_ID: environment.ROCKDEV_DRAWPILE_SIGNING_KEY_ID,
    ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE: environment.ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE,
    ROCKDEV_MERGIN_BROWSER_SESSION_CREDENTIAL_FILE:
      environment.ROCKDEV_MERGIN_BROWSER_SESSION_CREDENTIAL_FILE,
    ROCKDEV_MERGIN_BROWSER_SESSION_INTERNAL_ORIGIN:
      environment.ROCKDEV_MERGIN_BROWSER_SESSION_INTERNAL_ORIGIN,
    ROCKDEV_MERGIN_BROWSER_SESSION_PUBLIC_ORIGIN:
      environment.ROCKDEV_MERGIN_BROWSER_SESSION_PUBLIC_ORIGIN,
    ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_ID:
      environment.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_ID,
    ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_PATH:
      environment.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_PATH,
    ROCKDEV_MERGIN_BROWSER_SESSION_HANDOFF_TTL_MS:
      environment.ROCKDEV_MERGIN_BROWSER_SESSION_HANDOFF_TTL_MS,
    ROCKDEV_MERGIN_BROWSER_SESSION_TIMEOUT_MS:
      environment.ROCKDEV_MERGIN_BROWSER_SESSION_TIMEOUT_MS,
    ROCKDEV_MAP_CATALOG_FILE: environment.ROCKDEV_MAP_CATALOG_FILE,
    ROCKDEV_MAP_CACHE_ROOT: environment.ROCKDEV_MAP_CACHE_ROOT,
    ROCKDEV_DISCOVERY_TOKEN_FILE: environment.ROCKDEV_DISCOVERY_TOKEN_FILE,
    ROCKDEV_DISCOVERY_IMAGE_DIGEST: environment.ROCKDEV_DISCOVERY_IMAGE_DIGEST,
    ROCKDEV_DGT_AGENT_IMAGE_DIGEST: environment.ROCKDEV_DGT_AGENT_IMAGE_DIGEST,
    ROCKDEV_SPATIAL_EPOCH_ENABLED: environment.ROCKDEV_SPATIAL_EPOCH_ENABLED,
    ROCKDEV_DGT_ACQUISITION_ENABLED: environment.ROCKDEV_DGT_ACQUISITION_ENABLED,
    ROCKDEV_DISCOVERY_ENABLED: environment.ROCKDEV_DISCOVERY_ENABLED,
    ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED: environment.ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED,
  });
  if (parsed.ROCKDEV_DEPLOYMENT_MODE === "production") {
    for (const [label, value] of [
      ["Platform authorization", parsed.ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN],
      ["Platform OIDC issuer", parsed.ROCKDEV_PLATFORM_OIDC_ISSUER],
      ["RockDB", parsed.ROCKDEV_ROCKDB_ORIGIN],
    ] as const) {
      if (new URL(value).protocol !== "https:") {
        throw new Error(`${label} requires HTTPS in production`);
      }
    }
  }
  const mediaConfigured = [
    parsed.ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN,
    parsed.ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN,
    parsed.ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE,
  ].filter(Boolean).length;
  if (mediaConfigured !== 0 && mediaConfigured !== 3) {
    throw new Error("all Rockdev media-gateway settings must be configured together");
  }
  const drawpileExportSourceConfigured = [
    parsed.ROCKDEV_DRAWPILE_EXPORT_PRODUCER_TOKEN_FILE,
    parsed.ROCKDEV_DRAWPILE_EXPORT_WRITE_TOKEN_FILE,
  ].filter(Boolean).length;
  if (drawpileExportSourceConfigured !== 0 && drawpileExportSourceConfigured !== 2) {
    throw new Error("all Drawpile export source settings must be configured together");
  }
  if (drawpileExportSourceConfigured !== 0 && mediaConfigured !== 3) {
    throw new Error("Drawpile export source publication requires the media gateway origin");
  }
  const drawingRevisionProducerConfigured = [
    parsed.ROCKDEV_DRAWING_REVISION_PRODUCER_ORIGIN,
    parsed.ROCKDEV_DRAWING_REVISION_PRODUCER_TOKEN_FILE,
  ].filter(Boolean).length;
  if (drawingRevisionProducerConfigured !== 0 && drawingRevisionProducerConfigured !== 2) {
    throw new Error("all drawing revision producer settings must be configured together");
  }
  if (drawingRevisionProducerConfigured !== 0 && mediaConfigured !== 3) {
    throw new Error("drawing revision production requires the protected media gateway");
  }
  const drawpileConfigured = [
    parsed.ROCKDEV_DRAWPILE_ORIGIN,
    parsed.ROCKDEV_DRAWPILE_EXTAUTH_GROUP,
    parsed.ROCKDEV_DRAWPILE_SIGNING_KEY_ID,
    parsed.ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE,
  ].filter(Boolean).length;
  if (drawpileConfigured !== 0 && drawpileConfigured !== 4) {
    throw new Error("all Drawpile external-auth settings must be configured together");
  }
  const merginBrowserSessionConfigured = [
    parsed.ROCKDEV_MERGIN_BROWSER_SESSION_CREDENTIAL_FILE,
    parsed.ROCKDEV_MERGIN_BROWSER_SESSION_INTERNAL_ORIGIN,
    parsed.ROCKDEV_MERGIN_BROWSER_SESSION_PUBLIC_ORIGIN,
    parsed.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_ID,
    parsed.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_PATH,
  ].filter(Boolean).length;
  if (merginBrowserSessionConfigured !== 0 && merginBrowserSessionConfigured !== 5) {
    throw new Error("all Mergin browser-session settings must be configured together");
  }
  if(parsed.ROCKDEV_DISCOVERY_ENABLED&&(!parsed.ROCKDEV_DISCOVERY_TOKEN_FILE||!parsed.ROCKDEV_SPATIAL_EPOCH_ENABLED||!parsed.ROCKDEV_DISCOVERY_IMAGE_DIGEST))
    throw new Error("discovery requires its service token, reviewed worker image and current spatial data");
  if(parsed.ROCKDEV_DISCOVERY_TOKEN_FILE&&!parsed.ROCKDEV_DISCOVERY_IMAGE_DIGEST)
    throw new Error("discovery worker credentials require the reviewed worker image digest");
  if(parsed.ROCKDEV_DGT_ACQUISITION_ENABLED&&!parsed.ROCKDEV_DGT_AGENT_IMAGE_DIGEST)
    throw new Error("DGT acquisition requires the current agent image digest");
  if (parsed.ROCKDEV_MAP_CATALOG_FILE && !isAbsolute(parsed.ROCKDEV_MAP_CATALOG_FILE)) {
    throw new Error("RockDev map catalog file must be an absolute path");
  }
  const [databaseUrl, platformClientSecret, evidenceToken] = await Promise.all([
    readSecret(parsed.ROCKDEV_DATABASE_URL_FILE, "database URL").then((value) => DatabaseUrlSchema.parse(value)),
    readPlatformClientSecret(parsed.ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_SECRET_FILE),
    readSecret(parsed.ROCKDEV_CATALOG_EVIDENCE_TOKEN_FILE, "Catalog evidence"),
  ]);
  if (parsed.ROCKDEV_DEPLOYMENT_MODE === "production") {
    validateProductionDatabaseUrl(databaseUrl);
  }
  OpaqueServiceTokenSchema.parse(evidenceToken);
  if (platformClientSecret === evidenceToken) throw new Error("provider credentials must be distinct");
  const mediaToken = parsed.ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE
    ? OpaqueServiceTokenSchema.parse(await readSecret(parsed.ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE, "media gateway"))
    : undefined;
  const drawpileExportProducerToken = parsed.ROCKDEV_DRAWPILE_EXPORT_PRODUCER_TOKEN_FILE
    ? OpaqueServiceTokenSchema.parse(await readSecret(
        parsed.ROCKDEV_DRAWPILE_EXPORT_PRODUCER_TOKEN_FILE,
        "Drawpile export producer",
      ))
    : undefined;
  const drawpileExportWriteToken = parsed.ROCKDEV_DRAWPILE_EXPORT_WRITE_TOKEN_FILE
    ? OpaqueServiceTokenSchema.parse(await readSecret(
        parsed.ROCKDEV_DRAWPILE_EXPORT_WRITE_TOKEN_FILE,
        "Drawpile export source writer",
      ))
    : undefined;
  const drawpileActivityToken = parsed.ROCKDEV_DRAWPILE_ACTIVITY_TOKEN_FILE
    ? OpaqueServiceTokenSchema.parse(await readSecret(
        parsed.ROCKDEV_DRAWPILE_ACTIVITY_TOKEN_FILE,
        "Drawpile editor activity",
      ))
    : undefined;
  const signingKey = parsed.ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE
    ? await readDrawpileSigningPrivateKey(parsed.ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE)
    : undefined;
  const drawingRevisionProducerToken = parsed.ROCKDEV_DRAWING_REVISION_PRODUCER_TOKEN_FILE
    ? OpaqueServiceTokenSchema.parse(await readSecret(
        parsed.ROCKDEV_DRAWING_REVISION_PRODUCER_TOKEN_FILE,
        "drawing revision producer",
      ))
    : undefined;
  const merginBrowserCredential = parsed.ROCKDEV_MERGIN_BROWSER_SESSION_CREDENTIAL_FILE
    ? await readPrivateText(
        parsed.ROCKDEV_MERGIN_BROWSER_SESSION_CREDENTIAL_FILE,
        "Mergin browser session",
      ).then((document) => {
        try {
          return MerginBrowserCredentialSchema.parse(JSON.parse(document));
        } catch {
          throw new Error("Mergin browser session secret file could not be read");
        }
      })
    : undefined;
  const discoveryToken = parsed.ROCKDEV_DISCOVERY_TOKEN_FILE
    ? OpaqueServiceTokenSchema.parse(await readSecret(
        parsed.ROCKDEV_DISCOVERY_TOKEN_FILE,
        "discovery worker",
      ))
    : undefined;
  const boundedCredentials = [
    platformClientSecret,
    evidenceToken,
    ...(mediaToken ? [mediaToken] : []),
    ...(drawpileExportProducerToken ? [drawpileExportProducerToken] : []),
    ...(drawpileExportWriteToken ? [drawpileExportWriteToken] : []),
    ...(drawpileActivityToken ? [drawpileActivityToken] : []),
    ...(drawingRevisionProducerToken ? [drawingRevisionProducerToken] : []),
    ...(merginBrowserCredential ? [merginBrowserCredential.password] : []),
    ...(discoveryToken ? [discoveryToken] : []),
  ];
  if (new Set(boundedCredentials).size !== boundedCredentials.length) {
    throw new Error("Rockdev service credentials must be distinct");
  }
  return {
    databaseUrl,
    httpHost: parsed.ROCKDEV_HTTP_HOST,
    httpPort: parsed.ROCKDEV_HTTP_PORT,
    platformAuthorization: {
      origin: parsed.ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN,
      issuer: parsed.ROCKDEV_PLATFORM_OIDC_ISSUER,
      clientId: parsed.ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_ID,
      clientSecretFile: parsed.ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_SECRET_FILE,
      timeoutMs: parsed.ROCKDEV_PLATFORM_AUTHORIZATION_TIMEOUT_MS,
    },
    rockdb: { origin: parsed.ROCKDEV_ROCKDB_ORIGIN, timeoutMs: parsed.ROCKDEV_ROCKDB_TIMEOUT_MS },
    catalogEvidence: { token: evidenceToken, ttlMs: parsed.ROCKDEV_CATALOG_EVIDENCE_TTL_MS },
    ...(parsed.ROCKDEV_DGT_AGENT_IMAGE_DIGEST ? {dgtAgentImageDigest: parsed.ROCKDEV_DGT_AGENT_IMAGE_DIGEST} : {}),
    featureFlags: {
      spatialEpoch: parsed.ROCKDEV_SPATIAL_EPOCH_ENABLED,
      dgtAcquisition: parsed.ROCKDEV_DGT_ACQUISITION_ENABLED,
      discovery: parsed.ROCKDEV_DISCOVERY_ENABLED,
      merginPlaceCommands: parsed.ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED,
    },
    ...(mediaToken ? {
      mediaGateway: {
        controlOrigin: parsed.ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN!,
        publicOrigin: parsed.ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN!,
        token: mediaToken,
        timeoutMs: parsed.ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS,
      },
    } : {}),
    ...(drawpileExportProducerToken && drawpileExportWriteToken ? {
      drawpileExportSource: {
        producerToken: drawpileExportProducerToken,
        writeToken: drawpileExportWriteToken,
        maximumPngBytes: parsed.ROCKDEV_DRAWPILE_EXPORT_SOURCE_MAX_BYTES,
        timeoutMs: parsed.ROCKDEV_DRAWPILE_EXPORT_SOURCE_TIMEOUT_MS,
      },
    } : {}),
    ...(drawpileActivityToken ? { drawpileActivityToken } : {}),
    ...(drawingRevisionProducerToken ? {
      drawingRevisionProducer: {
        origin: parsed.ROCKDEV_DRAWING_REVISION_PRODUCER_ORIGIN!,
        token: drawingRevisionProducerToken,
        timeoutMs: parsed.ROCKDEV_DRAWING_REVISION_PRODUCER_TIMEOUT_MS,
        pollMs: parsed.ROCKDEV_DRAWING_REVISION_WORKER_POLL_MS,
      },
    } : {}),
    ...(signingKey ? {
      drawpileExternalAuth: {
        origin: parsed.ROCKDEV_DRAWPILE_ORIGIN!,
        group: parsed.ROCKDEV_DRAWPILE_EXTAUTH_GROUP!,
        keyId: parsed.ROCKDEV_DRAWPILE_SIGNING_KEY_ID!,
        privateKey: signingKey,
      },
    } : {}),
    ...(merginBrowserCredential ? {
      merginBrowserSession: {
        credential: merginBrowserCredential,
        internalOrigin: parsed.ROCKDEV_MERGIN_BROWSER_SESSION_INTERNAL_ORIGIN!,
        publicOrigin: parsed.ROCKDEV_MERGIN_BROWSER_SESSION_PUBLIC_ORIGIN!,
        projectId: parsed.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_ID!,
        projectPath: parsed.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_PATH!,
        handoffTtlMs: parsed.ROCKDEV_MERGIN_BROWSER_SESSION_HANDOFF_TTL_MS,
        timeoutMs: parsed.ROCKDEV_MERGIN_BROWSER_SESSION_TIMEOUT_MS,
      },
    } : {}),
    ...(parsed.ROCKDEV_MAP_CATALOG_FILE ? {
      mapCatalogFile: parsed.ROCKDEV_MAP_CATALOG_FILE,
    } : {}),
    ...(parsed.ROCKDEV_MAP_CACHE_ROOT ? {mapCacheRoot:parsed.ROCKDEV_MAP_CACHE_ROOT}:{}),
    ...(discoveryToken ? {
      discoveryWorker: {
        token: discoveryToken,
        imageDigest: parsed.ROCKDEV_DISCOVERY_IMAGE_DIGEST!,
      },
    } : {}),
  };
}
