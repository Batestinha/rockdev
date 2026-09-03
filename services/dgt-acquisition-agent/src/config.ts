import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

const AbsolutePathSchema = z.string().min(1).refine(
  (path) => isAbsolute(path) && resolve(path) === path && path !== "/",
  "agent paths must be absolute, normalized, and scoped",
);

const InternalOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const internalHttp = url.protocol === "http:" &&
    /^[a-z][a-z0-9-]{0,62}$/u.test(url.hostname);
  if ((!internalHttp && url.protocol !== "https:") || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || value !== url.origin) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "origin is not an exact trusted service origin" });
  }
});

const IssuerSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const internalHttp = url.protocol === "http:" &&
    /^[a-z][a-z0-9-]{0,62}$/u.test(url.hostname);
  if ((!internalHttp && url.protocol !== "https:") || url.username || url.password ||
      url.search || url.hash || url.pathname.endsWith("/") || value !== url.toString()) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "issuer is not an exact trusted URL" });
  }
});

const EnvironmentSchema = z.object({
  ROCKDEV_DGT_AGENT_ENABLED: z.enum(["true", "false"]).default("false"),
  ROCKDEV_DGT_AGENT_API_ORIGIN: InternalOriginSchema,
  ROCKDEV_DGT_AGENT_PLATFORM_ORIGIN: InternalOriginSchema,
  ROCKDEV_DGT_AGENT_PLATFORM_OIDC_ISSUER: IssuerSchema,
  ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_ID: z.string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/u),
  ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_SECRET_FILE: AbsolutePathSchema,
  ROCKDEV_DGT_AGENT_MACHINE_DELEGATION_FILE: AbsolutePathSchema,
  ROCKDEV_DGT_AGENT_STORAGE_ROOT: AbsolutePathSchema,
  ROCKDEV_DGT_AGENT_GDALINFO: AbsolutePathSchema,
  ROCKDEV_DGT_AGENT_IMAGE_DIGEST: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  ROCKDEV_DGT_AGENT_WORKER_INSTANCE_ID: z.string().uuid(),
  ROCKDEV_DGT_AGENT_POLL_MILLISECONDS: z.coerce.number().int()
    .min(1_000).max(300_000).default(5_000),
  ROCKDEV_DGT_AGENT_REQUEST_TIMEOUT_MILLISECONDS: z.coerce.number().int()
    .min(1_000).max(120_000).default(60_000),
}).strict();

export interface DgtAgentConfig {
  enabled: boolean;
  apiOrigin: string;
  platformOrigin: string;
  platformIssuer: string;
  platformClientId: string;
  platformClientSecretFile: string;
  machineDelegationFile: string;
  storageRoot: string;
  gdalinfo: string;
  imageDigest: string;
  workerInstanceId: string;
  pollMilliseconds: number;
  requestTimeoutMilliseconds: number;
}

async function validateRegular(path: string, executable = false): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW |
    (executable ? 0 : constants.O_DIRECTORY));
  try {
    const metadata = await handle.stat();
    if (executable ? !metadata.isFile() || (metadata.mode & 0o111) === 0 : !metadata.isDirectory()) {
      throw new Error(`${path} has the wrong filesystem type or mode`);
    }
  } finally {
    await handle.close();
  }
}

export async function readPrivateSecret(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 32 || metadata.size > 8_192 ||
        metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0) {
      throw new Error("agent secret must be one owner-only bounded regular file");
    }
    const value = (await handle.readFile("utf8")).trim();
    if (value.length < 32 || value.includes("\0")) throw new Error("agent secret is invalid");
    return value;
  } finally {
    await handle.close();
  }
}

export async function loadConfig(environment: NodeJS.ProcessEnv = process.env): Promise<DgtAgentConfig> {
  const parsed = EnvironmentSchema.parse({
    ROCKDEV_DGT_AGENT_ENABLED: environment.ROCKDEV_DGT_AGENT_ENABLED,
    ROCKDEV_DGT_AGENT_API_ORIGIN: environment.ROCKDEV_DGT_AGENT_API_ORIGIN,
    ROCKDEV_DGT_AGENT_PLATFORM_ORIGIN: environment.ROCKDEV_DGT_AGENT_PLATFORM_ORIGIN,
    ROCKDEV_DGT_AGENT_PLATFORM_OIDC_ISSUER: environment.ROCKDEV_DGT_AGENT_PLATFORM_OIDC_ISSUER,
    ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_ID: environment.ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_ID,
    ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_SECRET_FILE:
      environment.ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_SECRET_FILE,
    ROCKDEV_DGT_AGENT_MACHINE_DELEGATION_FILE:
      environment.ROCKDEV_DGT_AGENT_MACHINE_DELEGATION_FILE,
    ROCKDEV_DGT_AGENT_STORAGE_ROOT: environment.ROCKDEV_DGT_AGENT_STORAGE_ROOT,
    ROCKDEV_DGT_AGENT_GDALINFO: environment.ROCKDEV_DGT_AGENT_GDALINFO,
    ROCKDEV_DGT_AGENT_IMAGE_DIGEST: environment.ROCKDEV_DGT_AGENT_IMAGE_DIGEST,
    ROCKDEV_DGT_AGENT_WORKER_INSTANCE_ID: environment.ROCKDEV_DGT_AGENT_WORKER_INSTANCE_ID,
    ROCKDEV_DGT_AGENT_POLL_MILLISECONDS: environment.ROCKDEV_DGT_AGENT_POLL_MILLISECONDS,
    ROCKDEV_DGT_AGENT_REQUEST_TIMEOUT_MILLISECONDS:
      environment.ROCKDEV_DGT_AGENT_REQUEST_TIMEOUT_MILLISECONDS,
  });
  await Promise.all([
    validateRegular(parsed.ROCKDEV_DGT_AGENT_STORAGE_ROOT),
    validateRegular(parsed.ROCKDEV_DGT_AGENT_GDALINFO, true),
    readPrivateSecret(parsed.ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_SECRET_FILE),
    readPrivateSecret(parsed.ROCKDEV_DGT_AGENT_MACHINE_DELEGATION_FILE),
  ]);
  return {
    enabled: parsed.ROCKDEV_DGT_AGENT_ENABLED === "true",
    apiOrigin: parsed.ROCKDEV_DGT_AGENT_API_ORIGIN,
    platformOrigin: parsed.ROCKDEV_DGT_AGENT_PLATFORM_ORIGIN,
    platformIssuer: parsed.ROCKDEV_DGT_AGENT_PLATFORM_OIDC_ISSUER,
    platformClientId: parsed.ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_ID,
    platformClientSecretFile: parsed.ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_SECRET_FILE,
    machineDelegationFile: parsed.ROCKDEV_DGT_AGENT_MACHINE_DELEGATION_FILE,
    storageRoot: parsed.ROCKDEV_DGT_AGENT_STORAGE_ROOT,
    gdalinfo: parsed.ROCKDEV_DGT_AGENT_GDALINFO,
    imageDigest: parsed.ROCKDEV_DGT_AGENT_IMAGE_DIGEST,
    workerInstanceId: parsed.ROCKDEV_DGT_AGENT_WORKER_INSTANCE_ID,
    pollMilliseconds: parsed.ROCKDEV_DGT_AGENT_POLL_MILLISECONDS,
    requestTimeoutMilliseconds: parsed.ROCKDEV_DGT_AGENT_REQUEST_TIMEOUT_MILLISECONDS,
  };
}
