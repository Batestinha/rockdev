import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { RockdbServiceOriginSchema } from "@topomare/rockdev-contracts";
import { z } from "zod";

const EnvironmentSchema = z.object({
  ROCKDEV_MERGIN_OFFLINE_DATABASE_URL_FILE: z.string().min(1).refine(isAbsolute),
  ROCKDEV_MERGIN_OFFLINE_ORIGIN: z.literal("http://mergin-server:5000"),
  ROCKDEV_MERGIN_OFFLINE_PLATFORM_ORIGIN: RockdbServiceOriginSchema,
  ROCKDEV_MERGIN_OFFLINE_PLATFORM_OIDC_ISSUER: z.string().url(),
  ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_ID: z.string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/u),
  ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_SECRET_FILE: z.string().min(1).refine(isAbsolute),
  ROCKDEV_MERGIN_OFFLINE_POLL_INTERVAL_MS: z.coerce.number().int()
    .min(1_000).max(300_000).default(5_000),
  ROCKDEV_MERGIN_OFFLINE_PUBLISH_INTERVAL_MS: z.coerce.number().int()
    .min(1_000).max(600_000).default(60_000),
  ROCKDEV_MERGIN_OFFLINE_RECOVERY_SECONDS: z.coerce.number().int()
    .min(30).max(3_600).default(300),
  ROCKDEV_MERGIN_OFFLINE_REQUEST_TIMEOUT_MS: z.coerce.number().int()
    .min(1_000).max(60_000).default(15_000),
  ROCKDEV_MERGIN_OFFLINE_WORKER_INSTANCE_ID: z.string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/u),
  // Host interactive-priority state; echo catch-up yields while someone uses the apps.
  ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_STATE_FILE: z.string().min(1).refine(isAbsolute).optional(),
  ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_ECHO_INTERVAL_MS: z.coerce.number().int()
    .min(5_000).max(600_000).default(60_000),
}).strict();

export interface MerginOfflinePublisherConfig {
  databaseUrl: string;
  merginOrigin: string;
  platformOrigin: string;
  platformIssuer: string;
  platformClientId: string;
  platformClientSecretFile: string;
  pollIntervalMs: number;
  publishIntervalMs: number;
  recoverySeconds: number;
  requestTimeoutMs: number;
  workerInstanceId: string;
  interactiveStateFile: string | undefined;
  interactiveEchoIntervalMs: number;
}

export async function loadMerginOfflinePublisherConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<MerginOfflinePublisherConfig> {
  const parsed = EnvironmentSchema.parse({
    ROCKDEV_MERGIN_OFFLINE_DATABASE_URL_FILE:
      environment.ROCKDEV_MERGIN_OFFLINE_DATABASE_URL_FILE,
    ROCKDEV_MERGIN_OFFLINE_ORIGIN: environment.ROCKDEV_MERGIN_OFFLINE_ORIGIN,
    ROCKDEV_MERGIN_OFFLINE_PLATFORM_ORIGIN:
      environment.ROCKDEV_MERGIN_OFFLINE_PLATFORM_ORIGIN,
    ROCKDEV_MERGIN_OFFLINE_PLATFORM_OIDC_ISSUER:
      environment.ROCKDEV_MERGIN_OFFLINE_PLATFORM_OIDC_ISSUER,
    ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_ID:
      environment.ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_ID,
    ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_SECRET_FILE:
      environment.ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_SECRET_FILE,
    ROCKDEV_MERGIN_OFFLINE_POLL_INTERVAL_MS:
      environment.ROCKDEV_MERGIN_OFFLINE_POLL_INTERVAL_MS,
    ROCKDEV_MERGIN_OFFLINE_PUBLISH_INTERVAL_MS:
      environment.ROCKDEV_MERGIN_OFFLINE_PUBLISH_INTERVAL_MS,
    ROCKDEV_MERGIN_OFFLINE_RECOVERY_SECONDS:
      environment.ROCKDEV_MERGIN_OFFLINE_RECOVERY_SECONDS,
    ROCKDEV_MERGIN_OFFLINE_REQUEST_TIMEOUT_MS:
      environment.ROCKDEV_MERGIN_OFFLINE_REQUEST_TIMEOUT_MS,
    ROCKDEV_MERGIN_OFFLINE_WORKER_INSTANCE_ID:
      environment.ROCKDEV_MERGIN_OFFLINE_WORKER_INSTANCE_ID ?? environment.HOSTNAME ??
      "rockdev-mergin-publisher",
    ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_STATE_FILE:
      environment.ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_STATE_FILE || undefined,
    ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_ECHO_INTERVAL_MS:
      environment.ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_ECHO_INTERVAL_MS,
  });
  const databaseUrl = (await readFile(
    parsed.ROCKDEV_MERGIN_OFFLINE_DATABASE_URL_FILE,
    "utf8",
  )).trim();
  if (databaseUrl.length > 16_384 || databaseUrl.includes("\0")) {
    throw new Error("Mergin offline publisher database secret is invalid");
  }
  const database = new URL(databaseUrl);
  if (database.protocol !== "postgresql:" || database.username !== "rockdev_mergin_worker" ||
      !database.password || database.hostname !== "database" || database.port !== "5432" ||
      database.pathname !== "/rockdev" || database.search || database.hash) {
    throw new Error("Mergin offline publisher must use only rockdev_mergin_worker@database");
  }
  return {
    databaseUrl,
    merginOrigin: parsed.ROCKDEV_MERGIN_OFFLINE_ORIGIN,
    platformOrigin: parsed.ROCKDEV_MERGIN_OFFLINE_PLATFORM_ORIGIN,
    platformIssuer: parsed.ROCKDEV_MERGIN_OFFLINE_PLATFORM_OIDC_ISSUER,
    platformClientId: parsed.ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_ID,
    platformClientSecretFile: parsed.ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_SECRET_FILE,
    pollIntervalMs: parsed.ROCKDEV_MERGIN_OFFLINE_POLL_INTERVAL_MS,
    publishIntervalMs: parsed.ROCKDEV_MERGIN_OFFLINE_PUBLISH_INTERVAL_MS,
    recoverySeconds: parsed.ROCKDEV_MERGIN_OFFLINE_RECOVERY_SECONDS,
    requestTimeoutMs: parsed.ROCKDEV_MERGIN_OFFLINE_REQUEST_TIMEOUT_MS,
    workerInstanceId: parsed.ROCKDEV_MERGIN_OFFLINE_WORKER_INSTANCE_ID,
    interactiveStateFile: parsed.ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_STATE_FILE,
    interactiveEchoIntervalMs: parsed.ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_ECHO_INTERVAL_MS,
  };
}
