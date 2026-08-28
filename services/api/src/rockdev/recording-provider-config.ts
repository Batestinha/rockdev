import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

const AbsolutePathSchema = z.string().refine(
  (value) => isAbsolute(value) && resolve(value) === value && value !== "/",
);
const OriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.origin !== value || url.pathname !== "/" ||
      url.username || url.password || url.search || url.hash) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "expected canonical HTTPS origin" });
  }
});
const EnvironmentSchema = z.object({
  ROCKDEV_RECORDING_PROVIDER_DATABASE_URL_FILE: AbsolutePathSchema,
  ROCKDEV_RECORDING_PROVIDER_SERVICE_TOKEN_FILE: AbsolutePathSchema,
  ROCKDEV_RECORDING_PROVIDER_CAPABILITY_HMAC_FILE: AbsolutePathSchema,
  ROCKDEV_RECORDING_PROVIDER_TLS_KEY_FILE: AbsolutePathSchema,
  ROCKDEV_RECORDING_PROVIDER_TLS_CERTIFICATE_FILE: AbsolutePathSchema,
  ROCKDEV_RECORDING_PROVIDER_PUBLIC_ORIGIN: OriginSchema,
  ROCKDEV_RECORDING_PROVIDER_HOST: z.string().default("0.0.0.0"),
  ROCKDEV_RECORDING_PROVIDER_PORT: z.coerce.number().int().min(1).max(65_535).default(59643),
}).strict();

export interface RecordingProviderConfig {
  databaseUrl: string;
  serviceToken: string;
  capabilityHmac: Buffer;
  tlsKey: Buffer;
  tlsCertificate: Buffer;
  publicOrigin: string;
  host: string;
  port: number;
}

export async function loadRecordingProviderConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<RecordingProviderConfig> {
  if (typeof process.getuid !== "function") {
    throw new Error("recording-provider requires a POSIX runtime identity");
  }
  const expectedUid = process.getuid();
  const parsed = EnvironmentSchema.parse({
    ROCKDEV_RECORDING_PROVIDER_DATABASE_URL_FILE:
      environment.ROCKDEV_RECORDING_PROVIDER_DATABASE_URL_FILE,
    ROCKDEV_RECORDING_PROVIDER_SERVICE_TOKEN_FILE:
      environment.ROCKDEV_RECORDING_PROVIDER_SERVICE_TOKEN_FILE,
    ROCKDEV_RECORDING_PROVIDER_CAPABILITY_HMAC_FILE:
      environment.ROCKDEV_RECORDING_PROVIDER_CAPABILITY_HMAC_FILE,
    ROCKDEV_RECORDING_PROVIDER_TLS_KEY_FILE: environment.ROCKDEV_RECORDING_PROVIDER_TLS_KEY_FILE,
    ROCKDEV_RECORDING_PROVIDER_TLS_CERTIFICATE_FILE:
      environment.ROCKDEV_RECORDING_PROVIDER_TLS_CERTIFICATE_FILE,
    ROCKDEV_RECORDING_PROVIDER_PUBLIC_ORIGIN:
      environment.ROCKDEV_RECORDING_PROVIDER_PUBLIC_ORIGIN,
    ROCKDEV_RECORDING_PROVIDER_HOST: environment.ROCKDEV_RECORDING_PROVIDER_HOST,
    ROCKDEV_RECORDING_PROVIDER_PORT: environment.ROCKDEV_RECORDING_PROVIDER_PORT,
  });
  const paths = [
    parsed.ROCKDEV_RECORDING_PROVIDER_DATABASE_URL_FILE,
    parsed.ROCKDEV_RECORDING_PROVIDER_SERVICE_TOKEN_FILE,
    parsed.ROCKDEV_RECORDING_PROVIDER_CAPABILITY_HMAC_FILE,
    parsed.ROCKDEV_RECORDING_PROVIDER_TLS_KEY_FILE,
    parsed.ROCKDEV_RECORDING_PROVIDER_TLS_CERTIFICATE_FILE,
  ];
  if (new Set(paths).size !== paths.length) throw new Error("recording-provider secrets overlap");
  const privateFiles = await Promise.all([
    readPrivate(paths[0]!, 4_096, expectedUid),
    readPrivate(paths[1]!, 4_096, expectedUid),
    readPrivate(paths[2]!, 128, expectedUid),
    readPrivate(paths[3]!, 65_536, expectedUid),
    readPrivate(paths[4]!, 65_536, expectedUid),
  ]);
  if (new Set(privateFiles.map((file) => `${file.device}:${file.inode}`)).size !== paths.length) {
    throw new Error("recording-provider secrets must use distinct inodes");
  }
  const [database, token, hmac, tlsKey, tlsCertificate] = privateFiles.map((file) => file.bytes) as
    [Buffer, Buffer, Buffer, Buffer, Buffer];
  const databaseUrl = oneLine(database);
  const url = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      url.username !== "rockdev_recording_provider" || url.hostname !== "database" ||
      url.port !== "5432" || url.pathname !== "/rockdev" ||
      !url.password || url.search || url.hash) {
    throw new Error("recording-provider database credential shape is invalid");
  }
  const serviceToken = oneLine(token);
  if (serviceToken.length < 32 || serviceToken.length > 4_096) {
    throw new Error("recording-provider service token is invalid");
  }
  const capabilityHmac = Buffer.from(oneLine(hmac), "base64url");
  if (capabilityHmac.length !== 32) throw new Error("recording capability key is invalid");
  hmac.fill(0);
  if (!tlsKey.includes(Buffer.from("BEGIN PRIVATE KEY", "ascii")) ||
      !tlsCertificate.includes(Buffer.from("BEGIN CERTIFICATE", "ascii"))) {
    throw new Error("recording-provider TLS material is invalid");
  }
  return {
    databaseUrl, serviceToken, capabilityHmac, tlsKey, tlsCertificate,
    publicOrigin: parsed.ROCKDEV_RECORDING_PROVIDER_PUBLIC_ORIGIN,
    host: parsed.ROCKDEV_RECORDING_PROVIDER_HOST,
    port: parsed.ROCKDEV_RECORDING_PROVIDER_PORT,
  };
}

async function readPrivate(
  path: string,
  maximum: number,
  expectedUid: number,
): Promise<{ bytes: Buffer; device: bigint; inode: bigint }> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.size < 1n || stat.size > BigInt(maximum) ||
        (stat.mode & 0o077n) !== 0n || stat.uid !== BigInt(expectedUid)) {
      throw new Error("recording-provider secret boundary is invalid");
    }
    const bytes = Buffer.alloc(Number(stat.size));
    const result = await handle.read(bytes, 0, bytes.length, 0);
    if (result.bytesRead !== bytes.length) throw new Error("recording-provider secret is truncated");
    const after = await handle.stat({ bigint: true });
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size ||
        after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs) {
      bytes.fill(0);
      throw new Error("recording-provider secret changed while being read");
    }
    return { bytes, device: stat.dev, inode: stat.ino };
  } finally {
    await handle.close();
  }
}

function oneLine(bytes: Buffer): string {
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  bytes.fill(0);
  const value = decoded.endsWith("\n") ? decoded.slice(0, -1) : decoded;
  if (!value || value !== value.trim() || /[\r\n\0]/u.test(value)) {
    throw new Error("recording-provider secret must be one canonical line");
  }
  return value;
}
