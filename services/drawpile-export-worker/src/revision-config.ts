import { createPrivateKey } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

const TokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const EnvironmentSchema = z.object({
  ROCKDEV_DRAWPILE_REVISION_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
  ROCKDEV_DRAWPILE_REVISION_HTTP_PORT: z.coerce.number().int().min(1).max(65_535).default(3412),
  ROCKDEV_DRAWPILE_REVISION_PRODUCER_TOKEN_FILE: z.string().min(1),
  ROCKDEV_DRAWPILE_REVISION_COMMAND_AGENT_ORIGIN: z.string().url(),
  ROCKDEV_DRAWPILE_REVISION_COMMAND_AGENT_TOKEN_FILE: z.string().min(1),
  ROCKDEV_DRAWPILE_REVISION_MEDIA_CONTROL_ORIGIN: z.string().url(),
  ROCKDEV_DRAWPILE_REVISION_MEDIA_PUBLIC_ORIGIN: z.string().url(),
  ROCKDEV_DRAWPILE_REVISION_MEDIA_TOKEN_FILE: z.string().min(1),
  ROCKDEV_DRAWPILE_REVISION_ROCKDEV_ORIGIN: z.string().url(),
  ROCKDEV_DRAWPILE_REVISION_ARTIFACT_ROOT: z.string().min(1),
  ROCKDEV_DRAWPILE_REVISION_STAGING_ROOT: z.string().min(1).optional(),
  ROCKDEV_DRAWPILE_RECORDING_ROOT: z.string().min(1),
  ROCKDEV_DRAWPILE_REVISION_NATIVE_EXECUTABLE: z.string().min(1)
    .default("/app/services/drawpile-export-worker/dist/native-verifier-cli.js"),
  ROCKDEV_DRAWPILE_REVISION_NATIVE_SHA256: Sha256Schema,
  ROCKDEV_DRAWPILE_REVISION_PROTOCOL_SHA256: Sha256Schema,
  ROCKDEV_DRAWPILE_REVISION_SIGNING_KEY_FILE: z.string().min(1),
  ROCKDEV_DRAWPILE_REVISION_SIGNING_KEY_ID: z.string().regex(/^[A-Za-z0-9._:-]{1,255}$/u),
  ROCKDEV_DRAWPILE_REVISION_INSTANCE_ID: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
  ROCKDEV_DRAWPILE_REVISION_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(120_000),
  ROCKDEV_DRAWPILE_REVISION_MAX_RECORDING_BYTES: z.coerce.number().int().min(1_024).max(536_870_912).default(536_870_912),
  ROCKDEV_DRAWPILE_REVISION_MAX_ARTIFACT_BYTES: z.coerce.number().int().min(1_024).max(2_147_483_648).default(536_870_912),
}).strict();

export interface DrawingRevisionProducerConfig {
  httpHost: string;
  httpPort: number;
  serviceToken: string;
  commandAgentOrigin: string;
  commandAgentToken: string;
  mediaControlOrigin: string;
  mediaPublicOrigin: string;
  mediaToken: string;
  rockdevOrigin: string;
  artifactRoot: string;
  /** Scratch filesystem (tmpfs) for native output before it is stored; the artifact root when unset or full. */
  stagingRoot?: string;
  recordingRoot: string;
  nativeExecutable: string;
  nativeSha256: string;
  protocolSha256: string;
  signingKey: Buffer;
  signingKeyId: string;
  workerInstanceId: string;
  requestTimeoutMs: number;
  maximumRecordingBytes: number;
  maximumArtifactBytes: number;
}

export async function loadDrawingRevisionProducerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<DrawingRevisionProducerConfig> {
  const parsed = EnvironmentSchema.parse(Object.fromEntries(
    Object.keys(EnvironmentSchema.shape).map((key) => [key, environment[key]]),
  ));
  for (const path of [parsed.ROCKDEV_DRAWPILE_REVISION_ARTIFACT_ROOT,
    parsed.ROCKDEV_DRAWPILE_RECORDING_ROOT,
    parsed.ROCKDEV_DRAWPILE_REVISION_NATIVE_EXECUTABLE,
    ...(parsed.ROCKDEV_DRAWPILE_REVISION_STAGING_ROOT ? [parsed.ROCKDEV_DRAWPILE_REVISION_STAGING_ROOT] : [])]) {
    if (!isAbsolute(path) || resolve(path) !== path || path === "/") {
      throw new Error("drawing revision paths must be scoped normalized absolute paths");
    }
  }
  if (parsed.ROCKDEV_DRAWPILE_REVISION_ARTIFACT_ROOT === parsed.ROCKDEV_DRAWPILE_RECORDING_ROOT) {
    throw new Error("drawing revision recording and artifact roots must be distinct");
  }
  const [serviceToken, commandAgentToken, mediaToken, signingKey] = await Promise.all([
    readSecret(parsed.ROCKDEV_DRAWPILE_REVISION_PRODUCER_TOKEN_FILE, "revision producer token"),
    readSecret(parsed.ROCKDEV_DRAWPILE_REVISION_COMMAND_AGENT_TOKEN_FILE, "command-agent token"),
    readSecret(parsed.ROCKDEV_DRAWPILE_REVISION_MEDIA_TOKEN_FILE, "media-gateway token"),
    readPrivate(parsed.ROCKDEV_DRAWPILE_REVISION_SIGNING_KEY_FILE, "revision signing key"),
  ]);
  if (new Set([serviceToken, commandAgentToken, mediaToken]).size !== 3) {
    signingKey.fill(0);
    throw new Error("drawing revision service credentials must be distinct");
  }
  const key = createPrivateKey(signingKey);
  if (key.asymmetricKeyType !== "ed25519") {
    signingKey.fill(0);
    throw new Error("drawing revision signing key must be Ed25519 PKCS#8");
  }
  return {
    httpHost: parsed.ROCKDEV_DRAWPILE_REVISION_HTTP_HOST,
    httpPort: parsed.ROCKDEV_DRAWPILE_REVISION_HTTP_PORT,
    serviceToken,
    commandAgentOrigin: exactOrigin(parsed.ROCKDEV_DRAWPILE_REVISION_COMMAND_AGENT_ORIGIN, true),
    commandAgentToken,
    mediaControlOrigin: exactOrigin(parsed.ROCKDEV_DRAWPILE_REVISION_MEDIA_CONTROL_ORIGIN, true),
    mediaPublicOrigin: exactOrigin(parsed.ROCKDEV_DRAWPILE_REVISION_MEDIA_PUBLIC_ORIGIN, false),
    mediaToken,
    rockdevOrigin: exactOrigin(parsed.ROCKDEV_DRAWPILE_REVISION_ROCKDEV_ORIGIN, false),
    artifactRoot: parsed.ROCKDEV_DRAWPILE_REVISION_ARTIFACT_ROOT,
    ...(parsed.ROCKDEV_DRAWPILE_REVISION_STAGING_ROOT ? { stagingRoot: parsed.ROCKDEV_DRAWPILE_REVISION_STAGING_ROOT } : {}),
    recordingRoot: parsed.ROCKDEV_DRAWPILE_RECORDING_ROOT,
    nativeExecutable: parsed.ROCKDEV_DRAWPILE_REVISION_NATIVE_EXECUTABLE,
    nativeSha256: parsed.ROCKDEV_DRAWPILE_REVISION_NATIVE_SHA256,
    protocolSha256: parsed.ROCKDEV_DRAWPILE_REVISION_PROTOCOL_SHA256,
    signingKey,
    signingKeyId: parsed.ROCKDEV_DRAWPILE_REVISION_SIGNING_KEY_ID,
    workerInstanceId: parsed.ROCKDEV_DRAWPILE_REVISION_INSTANCE_ID,
    requestTimeoutMs: parsed.ROCKDEV_DRAWPILE_REVISION_REQUEST_TIMEOUT_MS,
    maximumRecordingBytes: parsed.ROCKDEV_DRAWPILE_REVISION_MAX_RECORDING_BYTES,
    maximumArtifactBytes: parsed.ROCKDEV_DRAWPILE_REVISION_MAX_ARTIFACT_BYTES,
  };
}

async function readPrivate(path: string, label: string): Promise<Buffer> {
  let handle;
  try {
    if (!isAbsolute(path) || resolve(path) !== path) throw new Error("path");
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > 16_384 || (stat.mode & 0o077) !== 0) {
      throw new Error("metadata");
    }
    return await handle.readFile();
  } catch {
    throw new Error(`${label} private file could not be read`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readSecret(path: string, label: string): Promise<string> {
  const bytes = await readPrivate(path, label);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value = text.endsWith("\n") ? text.slice(0, -1) : text;
    return TokenSchema.parse(value);
  } finally {
    bytes.fill(0);
  }
}

function exactOrigin(value: string, allowPrivateHttp: boolean): string {
  const url = new URL(value);
  const privateHttp = allowPrivateHttp && url.protocol === "http:" &&
    /^[a-z][a-z0-9-]{0,62}$/u.test(url.hostname);
  if ((url.protocol !== "https:" && !privateHttp) || value !== url.origin ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("drawing revision origin is invalid");
  }
  return value;
}
