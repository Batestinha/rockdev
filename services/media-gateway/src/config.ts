import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { pixelDecoderSha256, verifyPixelDecoderKnownAnswer } from "./decoder.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const ServiceTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);
const ExactOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (value !== url.origin || url.username || url.password || url.search || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "origin must be one exact credential-free origin",
    });
  }
});

const EnvironmentSchema = z
  .object({
    ROCKDEV_DEPLOYMENT_MODE: z.enum(["development", "production"]).default("production"),
    ROCKDEV_MEDIA_GATEWAY_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
    ROCKDEV_MEDIA_GATEWAY_HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(59090),
    ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: ExactOriginSchema,
    ROCKDEV_MEDIA_GATEWAY_ROCKDEV_ORIGIN: ExactOriginSchema,
    ROCKDEV_MEDIA_GATEWAY_DATA_ROOT: z.string().min(1),
    ROCKDEV_MEDIA_GATEWAY_SERVICE_TOKEN_FILE: z.string().min(1),
    ROCKDEV_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE: z.string().min(1),
    ROCKDEV_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE: z.string().min(1),
    ROCKDEV_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE: z.string().min(1),
    ROCKDEV_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE: z.string().min(1),
    ROCKDEV_MEDIA_GATEWAY_DRAWPILE_READ_AUTHORIZATION_TOKEN_FILE: z.string().min(1),
    ROCKDEV_MEDIA_GATEWAY_ROCKDB_SOURCE_TOKEN_FILE: z.string().min(1),
    ROCKDEV_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE: z.string().min(1),
    ROCKDEV_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256: Sha256Schema,
    ROCKDEV_MEDIA_GATEWAY_MAX_UPLOAD_BYTES: z.coerce.number().int().min(1_024).max(1_073_741_824).default(67_108_864),
    ROCKDEV_MEDIA_GATEWAY_MAX_PIXELS: z.coerce.number().int().min(1).max(100_000_000).default(20_000_000),
    ROCKDEV_MEDIA_GATEWAY_MAX_UPLOAD_AUTH_SECONDS: z.coerce.number().int().min(60).max(3_600).default(900),
    ROCKDEV_MEDIA_GATEWAY_READ_AUTH_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
    ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_FINALIZATIONS: z.coerce.number().int().min(1).max(16).default(2),
    ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS: z.coerce.number().int().min(1).max(32).default(4),
    ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_READS: z.coerce.number().int().min(1).max(64).default(8),
    ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES: z.coerce.number().int().min(1).max(16).default(2),
  })
  .passthrough();

export interface MediaGatewayConfig {
  httpHost: string;
  httpPort: number;
  publicOrigin: string;
  rockdevOrigin: string;
  dataRoot: string;
  serviceToken: string;
  retentionServiceToken: string;
  merginImportToken: string;
  merginProtectedPromotionToken: string;
  drawpileExportWriteToken: string;
  drawpileReadAuthorizationToken: string;
  rockdbSourceToken: string;
  capabilityHmacKey: Buffer;
  pixelDecoderSha256: string;
  maxUploadBytes: number;
  maxPixels: number;
  maxUploadAuthorizationSeconds: number;
  readAuthorizationSeconds: number;
  maxConcurrentFinalizations: number;
  maxConcurrentUploads: number;
  maxConcurrentReads: number;
  maxConcurrentSourceWrites: number;
}

async function readPrivateFile(path: string, maximumBytes: number): Promise<string> {
  let handle;
  try {
    if (!isAbsolute(path) || resolve(path) !== path) throw new Error("invalid private file path");
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > maximumBytes || (stat.mode & 0o077) !== 0) {
      throw new Error("invalid private file");
    }
    const value = await handle.readFile({ encoding: "utf8" });
    if (/\0/u.test(value)) throw new Error("invalid private file");
    return value.endsWith("\r\n") ? value.slice(0, -2) : value.endsWith("\n") ? value.slice(0, -1) : value;
  } catch {
    throw new Error("media gateway private configuration could not be read");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function requireTransportSecurity(origin: string, development: boolean): void {
  const url = new URL(origin);
  if (url.protocol === "https:") return;
  if (development && url.protocol === "http:") return;
  throw new Error("media gateway origins require HTTPS in production");
}

export async function loadMediaGatewayConfig(environment: NodeJS.ProcessEnv = process.env): Promise<MediaGatewayConfig> {
  const parsed = EnvironmentSchema.parse(environment);
  const development = parsed.ROCKDEV_DEPLOYMENT_MODE === "development";
  requireTransportSecurity(parsed.ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN, development);
  requireTransportSecurity(parsed.ROCKDEV_MEDIA_GATEWAY_ROCKDEV_ORIGIN, development);
  if (!isAbsolute(parsed.ROCKDEV_MEDIA_GATEWAY_DATA_ROOT) || resolve(parsed.ROCKDEV_MEDIA_GATEWAY_DATA_ROOT) !== parsed.ROCKDEV_MEDIA_GATEWAY_DATA_ROOT || parsed.ROCKDEV_MEDIA_GATEWAY_DATA_ROOT === "/") {
    throw new Error("media gateway data root must be one normalized absolute non-root path");
  }
  if (new URL(parsed.ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN).hostname === new URL(parsed.ROCKDEV_MEDIA_GATEWAY_ROCKDEV_ORIGIN).hostname) {
    throw new Error("media gateway and Rockdev must use distinct hostnames");
  }

  const [serviceTokenText, retentionServiceTokenText, merginImportTokenText, merginProtectedPromotionTokenText, drawpileExportWriteTokenText, drawpileReadAuthorizationTokenText, rockdbSourceTokenText, hmacKeyText] = await Promise.all([
    readPrivateFile(parsed.ROCKDEV_MEDIA_GATEWAY_SERVICE_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.ROCKDEV_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.ROCKDEV_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.ROCKDEV_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.ROCKDEV_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.ROCKDEV_MEDIA_GATEWAY_DRAWPILE_READ_AUTHORIZATION_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.ROCKDEV_MEDIA_GATEWAY_ROCKDB_SOURCE_TOKEN_FILE, 1_024),
    readPrivateFile(parsed.ROCKDEV_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE, 1_024),
  ]);
  const serviceToken = ServiceTokenSchema.parse(serviceTokenText);
  const retentionServiceToken = ServiceTokenSchema.parse(retentionServiceTokenText);
  const merginImportToken = ServiceTokenSchema.parse(merginImportTokenText);
  const merginProtectedPromotionToken = ServiceTokenSchema.parse(merginProtectedPromotionTokenText);
  const drawpileExportWriteToken = ServiceTokenSchema.parse(drawpileExportWriteTokenText);
  const drawpileReadAuthorizationToken = ServiceTokenSchema.parse(
    drawpileReadAuthorizationTokenText,
  );
  const rockdbSourceToken = ServiceTokenSchema.parse(rockdbSourceTokenText);
  if (new Set([
    serviceToken,
    retentionServiceToken,
    merginImportToken,
    merginProtectedPromotionToken,
    drawpileExportWriteToken,
    drawpileReadAuthorizationToken,
    rockdbSourceToken,
  ]).size !== 7) {
    throw new Error("media gateway authorities require distinct service tokens");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(hmacKeyText)) throw new Error("media gateway capability key must be canonical base64");
  const capabilityHmacKey = Buffer.from(hmacKeyText, "base64");
  if (capabilityHmacKey.length !== 32 || capabilityHmacKey.toString("base64") !== hmacKeyText) {
    throw new Error("media gateway capability key must decode to exactly 32 bytes");
  }
  await verifyPixelDecoderKnownAnswer();
  const decoderDigest = pixelDecoderSha256();
  if (decoderDigest !== parsed.ROCKDEV_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256) {
    throw new Error("media gateway pixel decoder digest does not match the reviewed release");
  }

  return {
    httpHost: parsed.ROCKDEV_MEDIA_GATEWAY_HTTP_HOST,
    httpPort: parsed.ROCKDEV_MEDIA_GATEWAY_HTTP_PORT,
    publicOrigin: parsed.ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN,
    rockdevOrigin: parsed.ROCKDEV_MEDIA_GATEWAY_ROCKDEV_ORIGIN,
    dataRoot: parsed.ROCKDEV_MEDIA_GATEWAY_DATA_ROOT,
    serviceToken,
    retentionServiceToken,
    merginImportToken,
    merginProtectedPromotionToken,
    drawpileExportWriteToken,
    drawpileReadAuthorizationToken,
    rockdbSourceToken,
    capabilityHmacKey,
    pixelDecoderSha256: decoderDigest,
    maxUploadBytes: parsed.ROCKDEV_MEDIA_GATEWAY_MAX_UPLOAD_BYTES,
    maxPixels: parsed.ROCKDEV_MEDIA_GATEWAY_MAX_PIXELS,
    maxUploadAuthorizationSeconds: parsed.ROCKDEV_MEDIA_GATEWAY_MAX_UPLOAD_AUTH_SECONDS,
    readAuthorizationSeconds: parsed.ROCKDEV_MEDIA_GATEWAY_READ_AUTH_SECONDS,
    maxConcurrentFinalizations: parsed.ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_FINALIZATIONS,
    maxConcurrentUploads: parsed.ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS,
    maxConcurrentReads: parsed.ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_READS,
    maxConcurrentSourceWrites: parsed.ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES,
  };
}
