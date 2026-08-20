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
    url.hash.length > 0
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "OIDC URL must be credential-free HTTP(S) without query or fragment",
    });
  }
});

const EnvironmentSchema = z
  .object({
    ROCKDEV_DEPLOYMENT_MODE: z.enum(["development", "production"]).default("production"),
    ROCKDEV_DATABASE_URL_FILE: z.string().min(1),
    ROCKDEV_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
    ROCKDEV_HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3300),
    ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN: RockdbServiceOriginSchema,
    ROCKDEV_PLATFORM_OIDC_ISSUER: OidcUrlSchema,
    ROCKDEV_PLATFORM_OIDC_TOKEN_ENDPOINT: OidcUrlSchema,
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
    ROCKDEV_DRAWPILE_ORIGIN: z.string().url().optional(),
    ROCKDEV_DRAWPILE_EXTAUTH_GROUP: DrawpileGroupSchema.optional(),
    ROCKDEV_DRAWPILE_SIGNING_KEY_ID: DrawpileKeyIdSchema.optional(),
    ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE: z.string().min(1).optional(),
  })
  .strict();

export interface ApiConfig {
  databaseUrl: string;
  httpHost: string;
  httpPort: number;
  platformAuthorization: {
    origin: string;
    issuer: string;
    tokenEndpoint: string;
    clientId: string;
    clientSecretFile: string;
    timeoutMs: number;
  };
  rockdb: { origin: string; timeoutMs: number };
  catalogEvidence: { token: string; ttlMs: number };
  mediaGateway?: { controlOrigin: string; publicOrigin: string; token: string; timeoutMs: number };
  drawpileExternalAuth?: { origin: string; group: string; keyId: string; privateKey: string };
}

async function readSecret(path: string, label: string): Promise<string> {
  let handle;
  try {
    if (!isAbsolute(path) || resolve(path) !== path) throw new Error("invalid secret path");
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > 16_384 || (stat.mode & 0o077) !== 0) {
      throw new Error("invalid secret metadata");
    }
    const text = await handle.readFile("utf8");
    const value = text.endsWith("\r\n") ? text.slice(0, -2)
      : text.endsWith("\n") ? text.slice(0, -1) : text;
    if (!value || value !== value.trim() || /[\r\n\0]/u.test(value)) throw new Error("invalid secret");
    return value;
  } catch {
    throw new Error(`${label} secret file could not be read`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function readPlatformClientSecret(path: string): Promise<string> {
  return PlatformClientSecretSchema.parse(await readSecret(path, "Platform OAuth client"));
}

export async function loadConfig(environment: NodeJS.ProcessEnv = process.env): Promise<ApiConfig> {
  const parsed = EnvironmentSchema.parse({
    ROCKDEV_DEPLOYMENT_MODE: environment.ROCKDEV_DEPLOYMENT_MODE,
    ROCKDEV_DATABASE_URL_FILE: environment.ROCKDEV_DATABASE_URL_FILE,
    ROCKDEV_HTTP_HOST: environment.ROCKDEV_HTTP_HOST,
    ROCKDEV_HTTP_PORT: environment.ROCKDEV_HTTP_PORT,
    ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN: environment.ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN,
    ROCKDEV_PLATFORM_OIDC_ISSUER: environment.ROCKDEV_PLATFORM_OIDC_ISSUER,
    ROCKDEV_PLATFORM_OIDC_TOKEN_ENDPOINT: environment.ROCKDEV_PLATFORM_OIDC_TOKEN_ENDPOINT,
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
    ROCKDEV_DRAWPILE_ORIGIN: environment.ROCKDEV_DRAWPILE_ORIGIN,
    ROCKDEV_DRAWPILE_EXTAUTH_GROUP: environment.ROCKDEV_DRAWPILE_EXTAUTH_GROUP,
    ROCKDEV_DRAWPILE_SIGNING_KEY_ID: environment.ROCKDEV_DRAWPILE_SIGNING_KEY_ID,
    ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE: environment.ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE,
  });
  if (parsed.ROCKDEV_DEPLOYMENT_MODE === "production") {
    for (const [label, value] of [
      ["Platform authorization", parsed.ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN],
      ["Platform OIDC issuer", parsed.ROCKDEV_PLATFORM_OIDC_ISSUER],
      ["Platform OIDC token endpoint", parsed.ROCKDEV_PLATFORM_OIDC_TOKEN_ENDPOINT],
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
  const drawpileConfigured = [
    parsed.ROCKDEV_DRAWPILE_ORIGIN,
    parsed.ROCKDEV_DRAWPILE_EXTAUTH_GROUP,
    parsed.ROCKDEV_DRAWPILE_SIGNING_KEY_ID,
    parsed.ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE,
  ].filter(Boolean).length;
  if (drawpileConfigured !== 0 && drawpileConfigured !== 4) {
    throw new Error("all Drawpile external-auth settings must be configured together");
  }
  const [databaseUrl, platformClientSecret, evidenceToken] = await Promise.all([
    readSecret(parsed.ROCKDEV_DATABASE_URL_FILE, "database URL").then((value) => DatabaseUrlSchema.parse(value)),
    readPlatformClientSecret(parsed.ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_SECRET_FILE),
    readSecret(parsed.ROCKDEV_CATALOG_EVIDENCE_TOKEN_FILE, "Catalog evidence"),
  ]);
  OpaqueServiceTokenSchema.parse(evidenceToken);
  if (platformClientSecret === evidenceToken) throw new Error("provider credentials must be distinct");
  const mediaToken = parsed.ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE
    ? OpaqueServiceTokenSchema.parse(await readSecret(parsed.ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE, "media gateway"))
    : undefined;
  const signingKey = parsed.ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE
    ? await readSecret(parsed.ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE, "Drawpile signing")
    : undefined;
  return {
    databaseUrl,
    httpHost: parsed.ROCKDEV_HTTP_HOST,
    httpPort: parsed.ROCKDEV_HTTP_PORT,
    platformAuthorization: {
      origin: parsed.ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN,
      issuer: parsed.ROCKDEV_PLATFORM_OIDC_ISSUER,
      tokenEndpoint: parsed.ROCKDEV_PLATFORM_OIDC_TOKEN_ENDPOINT,
      clientId: parsed.ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_ID,
      clientSecretFile: parsed.ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_SECRET_FILE,
      timeoutMs: parsed.ROCKDEV_PLATFORM_AUTHORIZATION_TIMEOUT_MS,
    },
    rockdb: { origin: parsed.ROCKDEV_ROCKDB_ORIGIN, timeoutMs: parsed.ROCKDEV_ROCKDB_TIMEOUT_MS },
    catalogEvidence: { token: evidenceToken, ttlMs: parsed.ROCKDEV_CATALOG_EVIDENCE_TTL_MS },
    ...(mediaToken ? {
      mediaGateway: {
        controlOrigin: parsed.ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN!,
        publicOrigin: parsed.ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN!,
        token: mediaToken,
        timeoutMs: parsed.ROCKDEV_MEDIA_GATEWAY_TIMEOUT_MS,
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
  };
}
