import { constants } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { z } from "zod";
import { RockdevTuningImageDigestSchema } from "@topomare/rockdev-contracts";

const Environment = z.object({
  ROCKDEV_DETECTOR_TUNING_ENABLED: z.enum(["true", "false"]).default("false"),
  ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST: RockdevTuningImageDigestSchema,
  ROCKDEV_DETECTOR_TUNING_API_ORIGIN: z.literal("http://api:3300").default("http://api:3300"),
  ROCKDEV_DETECTOR_TUNING_SOURCE_ROOT: z.literal("/var/lib/rockdev-detector").default("/var/lib/rockdev-detector"),
  ROCKDEV_DETECTOR_TUNING_TEMP_ROOT: z.literal("/tmp/rockdev-detector-tuning").default("/tmp/rockdev-detector-tuning"),
  ROCKDEV_DETECTOR_TUNING_TOKEN_FILE: z.literal("/run/secrets/detector_tuning_token"),
  ROCKDEV_DETECTOR_TUNING_POLL_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(60_000),
  ROCKDEV_DETECTOR_TUNING_NATIVE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(1_800_000).default(900_000),
}).strict();
export interface DetectorTuningWorkerConfig {
  enabled: boolean; imageDigest: string; apiOrigin: string; sourceRoot: string; temporaryRoot: string;
  token: string; pollMilliseconds: number; nativeTimeoutMilliseconds: number; pythonExecutable: string; terrainScript: string;
}
export function parseTuningEnvironment(environment: NodeJS.ProcessEnv) {
  const allowed = new Set(Object.keys(Environment.shape));
  for (const key of Object.keys(environment)) {
    if (!allowed.has(key) && (key.startsWith("ROCKDEV_") ||
        /(?:^|_)(?:TOKEN|SECRET|PASSWORD|CREDENTIALS?|DATABASE|API_KEY|PRIVATE_KEY)(?:_|$)/u.test(key) ||
        /^(PG(?:HOST|PORT|DATABASE|USER|PASSWORD|PASSFILE|SERVICE|SERVICEFILE|SSLCERT|SSLKEY)|DATABASE_URL(?:_FILE)?|AWS_.*|AZURE_.*|OPENAI_.*|ANTHROPIC_.*)$/u.test(key))) {
      throw new Error("tuning worker environment contains an unrelated setting or credential");
    }
  }
  return Environment.parse(Object.fromEntries([...allowed].map(key => [key, environment[key]])));
}
export async function loadTuningConfig(environment: NodeJS.ProcessEnv): Promise<DetectorTuningWorkerConfig> {
  const parsed = parseTuningEnvironment(environment);
  if (!process.getuid || process.getuid() === 0) throw new Error("tuning worker must run without root privileges");
  const secret = await open(parsed.ROCKDEV_DETECTOR_TUNING_TOKEN_FILE, constants.O_RDONLY | constants.O_NOFOLLOW);
  let token: string;
  try {
    const metadata = await secret.stat();
    if (!metadata.isFile() || metadata.size < 32 || metadata.size > 1_024 || (metadata.mode & 0o077) !== 0) throw new Error("tuning token must be one private bounded regular file");
    token = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u).parse((await secret.readFile("utf8")).trim());
  } finally { await secret.close(); }
  await mkdir(parsed.ROCKDEV_DETECTOR_TUNING_TEMP_ROOT, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const temporary = await lstat(parsed.ROCKDEV_DETECTOR_TUNING_TEMP_ROOT);
  if (!temporary.isDirectory() || temporary.uid !== process.getuid() || (temporary.mode & 0o077) !== 0 ||
      await realpath(parsed.ROCKDEV_DETECTOR_TUNING_TEMP_ROOT) !== parsed.ROCKDEV_DETECTOR_TUNING_TEMP_ROOT ||
      await realpath(parsed.ROCKDEV_DETECTOR_TUNING_SOURCE_ROOT) !== parsed.ROCKDEV_DETECTOR_TUNING_SOURCE_ROOT) {
    throw new Error("tuning source or temporary directory is invalid");
  }
  return { enabled: parsed.ROCKDEV_DETECTOR_TUNING_ENABLED === "true", imageDigest: parsed.ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST,
    apiOrigin: parsed.ROCKDEV_DETECTOR_TUNING_API_ORIGIN, sourceRoot: parsed.ROCKDEV_DETECTOR_TUNING_SOURCE_ROOT,
    temporaryRoot: parsed.ROCKDEV_DETECTOR_TUNING_TEMP_ROOT, token, pollMilliseconds: parsed.ROCKDEV_DETECTOR_TUNING_POLL_MS,
    nativeTimeoutMilliseconds: parsed.ROCKDEV_DETECTOR_TUNING_NATIVE_TIMEOUT_MS,
    pythonExecutable: "/opt/geospatial/bin/python", terrainScript: "/workspace/scripts/detector-tuning-terrain.py" };
}
