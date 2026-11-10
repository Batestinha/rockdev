import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

const ServiceTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const EnvironmentSchema = z
  .object({
    ROCKDEV_DEPLOYMENT_MODE: z.enum(["development", "production"]).default("production"),
    ROCKDEV_DRAWPILE_EXPORT_DATABASE_URL_FILE: z.string().min(1),
    ROCKDEV_DRAWPILE_EXPORT_COMMAND_AGENT_ORIGIN: z.string().url(),
    ROCKDEV_DRAWPILE_EXPORT_COMMAND_AGENT_TOKEN_FILE: z.string().min(1),
    ROCKDEV_DRAWPILE_EXPORT_PRODUCER_ORIGIN: z.string().url(),
    ROCKDEV_DRAWPILE_EXPORT_PRODUCER_TOKEN_FILE: z.string().min(1),
    ROCKDEV_DRAWPILE_EXPORT_ARTIFACT_ROOT: z.string().min(1),
  ROCKDEV_DRAWPILE_EXPORT_STAGING_ROOT: z.string().min(1).optional(),
    ROCKDEV_DRAWPILE_RECORDING_ROOT: z.string().min(1),
    ROCKDEV_DRAWPILE_EXPORT_NATIVE_EXECUTABLE: z.string().min(1)
      .default("/app/services/drawpile-export-worker/dist/native-verifier-cli.js"),
    ROCKDEV_DRAWPILE_EXPORT_NATIVE_SHA256: Sha256Schema,
    ROCKDEV_DRAWPILE_EXPORT_PROTOCOL_SHA256: Sha256Schema,
    ROCKDEV_DRAWPILE_EXPORT_SIGNING_KEY_FILE: z.string().min(1),
    ROCKDEV_DRAWPILE_EXPORT_SIGNING_KEY_ID: z.string().regex(/^[A-Za-z0-9._:-]{1,255}$/u),
    ROCKDEV_DRAWPILE_EXPORT_WORKER_INSTANCE_ID: z.string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
    ROCKDEV_DRAWPILE_EXPORT_LEASE_SECONDS: z.coerce.number().int().min(30).max(3600)
      .default(300),
    ROCKDEV_DRAWPILE_EXPORT_POLL_MS: z.coerce.number().int().min(100).max(60_000)
      .default(2_000),
    ROCKDEV_DRAWPILE_EXPORT_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(250).max(120_000)
      .default(60_000),
    ROCKDEV_DRAWPILE_EXPORT_MAX_RECORDING_BYTES: z.coerce.number().int()
      .min(1_024).max(536_870_912).default(536_870_912),
    ROCKDEV_DRAWPILE_EXPORT_MAX_ARTIFACT_BYTES: z.coerce.number().int()
      .min(1_024).max(2_147_483_648).default(536_870_912),
  })
  .strict();

export interface DrawpileExportWorkerConfig {
  databaseUrl: string;
  commandAgentOrigin: string;
  commandAgentToken: string;
  producerOrigin: string;
  producerToken: string;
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
  leaseSeconds: number;
  pollMs: number;
  requestTimeoutMs: number;
  maximumRecordingBytes: number;
  maximumArtifactBytes: number;
}

async function readPrivate(path: string, label: string, maximumBytes = 16_384): Promise<Buffer> {
  let handle;
  try {
    if (!isAbsolute(path) || resolve(path) !== path) throw new Error("path");
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > maximumBytes || (stat.mode & 0o077) !== 0) {
      throw new Error("metadata");
    }
    return await handle.readFile();
  } catch {
    throw new Error(`${label} private file could not be read`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readPrivateText(path: string, label: string): Promise<string> {
  const bytes = await readPrivate(path, label);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value = text.endsWith("\r\n") ? text.slice(0, -2)
      : text.endsWith("\n") ? text.slice(0, -1) : text;
    if (value !== value.trim() || /[\r\n\0]/u.test(value)) throw new Error("text");
    return value;
  } finally {
    bytes.fill(0);
  }
}

function exactOrigin(value: string, label: string, allowPrivateHttp: boolean): string {
  const url = new URL(value);
  const privateHttp = allowPrivateHttp && url.protocol === "http:" &&
    /^[a-z][a-z0-9-]{0,62}$/u.test(url.hostname);
  if (
    (url.protocol !== "https:" && !privateHttp) || url.origin !== value ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash
  ) {
    throw new Error(`${label} must be one exact credential-free origin`);
  }
  return value;
}

export async function loadDrawpileExportWorkerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<DrawpileExportWorkerConfig> {
  const parsed = EnvironmentSchema.parse(Object.fromEntries(
    Object.keys(EnvironmentSchema.shape).map((key) => [key, environment[key]]),
  ));
  for (const [label, path] of [
    ["artifact root", parsed.ROCKDEV_DRAWPILE_EXPORT_ARTIFACT_ROOT],
    ["recording root", parsed.ROCKDEV_DRAWPILE_RECORDING_ROOT],
    ["native executable", parsed.ROCKDEV_DRAWPILE_EXPORT_NATIVE_EXECUTABLE],
  ] as const) {
    if (!isAbsolute(path) || resolve(path) !== path) {
      throw new Error(`Drawpile export ${label} must be an absolute normalized path`);
    }
  }
  if (parsed.ROCKDEV_DRAWPILE_EXPORT_ARTIFACT_ROOT === parsed.ROCKDEV_DRAWPILE_RECORDING_ROOT) {
    throw new Error("Drawpile recording and export artifact roots must be distinct");
  }
  const [databaseUrl, commandAgentToken, producerToken, signingKey] = await Promise.all([
    readPrivateText(parsed.ROCKDEV_DRAWPILE_EXPORT_DATABASE_URL_FILE, "database URL"),
    readPrivateText(parsed.ROCKDEV_DRAWPILE_EXPORT_COMMAND_AGENT_TOKEN_FILE, "command-agent token")
      .then((value) => ServiceTokenSchema.parse(value)),
    readPrivateText(parsed.ROCKDEV_DRAWPILE_EXPORT_PRODUCER_TOKEN_FILE, "source producer token")
      .then((value) => ServiceTokenSchema.parse(value)),
    readPrivate(parsed.ROCKDEV_DRAWPILE_EXPORT_SIGNING_KEY_FILE, "verifier signing key"),
  ]);
  const database = new URL(databaseUrl);
  if (database.protocol !== "postgresql:" || !database.username || !database.password) {
    signingKey.fill(0);
    throw new Error("Drawpile export worker database URL is incomplete");
  }
  if (
    parsed.ROCKDEV_DEPLOYMENT_MODE === "production" &&
    (database.username !== "rockdev_drawpile_export_worker" ||
      database.hostname !== "database" || database.port !== "5432" ||
      database.pathname !== "/rockdev" || database.search || database.hash)
  ) {
    signingKey.fill(0);
    throw new Error("production Drawpile export worker database identity is invalid");
  }
  if (commandAgentToken === producerToken) {
    signingKey.fill(0);
    throw new Error("Drawpile command and export-publication credentials must be distinct");
  }
  return {
    databaseUrl,
    commandAgentOrigin: exactOrigin(
      parsed.ROCKDEV_DRAWPILE_EXPORT_COMMAND_AGENT_ORIGIN,
      "Drawpile command-agent origin",
      false,
    ),
    producerOrigin: exactOrigin(
      parsed.ROCKDEV_DRAWPILE_EXPORT_PRODUCER_ORIGIN,
      "Drawpile export producer origin",
      true,
    ),
    commandAgentToken,
    producerToken,
    artifactRoot: parsed.ROCKDEV_DRAWPILE_EXPORT_ARTIFACT_ROOT,
    ...(parsed.ROCKDEV_DRAWPILE_EXPORT_STAGING_ROOT ? { stagingRoot: parsed.ROCKDEV_DRAWPILE_EXPORT_STAGING_ROOT } : {}),
    recordingRoot: parsed.ROCKDEV_DRAWPILE_RECORDING_ROOT,
    nativeExecutable: parsed.ROCKDEV_DRAWPILE_EXPORT_NATIVE_EXECUTABLE,
    nativeSha256: parsed.ROCKDEV_DRAWPILE_EXPORT_NATIVE_SHA256,
    protocolSha256: parsed.ROCKDEV_DRAWPILE_EXPORT_PROTOCOL_SHA256,
    signingKey,
    signingKeyId: parsed.ROCKDEV_DRAWPILE_EXPORT_SIGNING_KEY_ID,
    workerInstanceId: parsed.ROCKDEV_DRAWPILE_EXPORT_WORKER_INSTANCE_ID,
    leaseSeconds: parsed.ROCKDEV_DRAWPILE_EXPORT_LEASE_SECONDS,
    pollMs: parsed.ROCKDEV_DRAWPILE_EXPORT_POLL_MS,
    requestTimeoutMs: parsed.ROCKDEV_DRAWPILE_EXPORT_REQUEST_TIMEOUT_MS,
    maximumRecordingBytes: parsed.ROCKDEV_DRAWPILE_EXPORT_MAX_RECORDING_BYTES,
    maximumArtifactBytes: parsed.ROCKDEV_DRAWPILE_EXPORT_MAX_ARTIFACT_BYTES,
  };
}
