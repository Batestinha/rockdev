import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

const AbsolutePathSchema = z.string().min(1).refine(
  (path) => isAbsolute(path) && resolve(path) === path && path !== "/",
  "detector paths must be absolute, normalized, and scoped",
);

const EnvironmentSchema = z.object({
  ROCKDEV_TERRAIN_DETECTOR_DATA_ROOT: AbsolutePathSchema,
  ROCKDEV_TERRAIN_DETECTOR_TSX_EXECUTABLE: AbsolutePathSchema,
  ROCKDEV_TERRAIN_DETECTOR_BUILD_SCRIPT: AbsolutePathSchema,
  ROCKDEV_TERRAIN_DETECTOR_PYTHON_EXECUTABLE: AbsolutePathSchema,
  ROCKDEV_TERRAIN_DETECTOR_GENERATOR_SCRIPT: AbsolutePathSchema,
  ROCKDEV_TERRAIN_DETECTOR_CLIFF_GENERATOR_SCRIPT: AbsolutePathSchema,
  ROCKDEV_TERRAIN_DETECTOR_MANUAL_EXTRACTOR_SCRIPT: AbsolutePathSchema,
  ROCKDEV_TERRAIN_DETECTOR_EXTRACTOR_IMAGE_DIGEST: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  ROCKDEV_TERRAIN_DETECTOR_API_ORIGIN: z.string().url().refine((value) =>
    value === "http://api:3300", "detector worker may submit only to the internal Rockdev API"),
  ROCKDEV_TERRAIN_DETECTOR_IMPORT_TOKEN_FILE: AbsolutePathSchema,
  ROCKDEV_TERRAIN_DETECTOR_POLL_MILLISECONDS: z.coerce.number().int()
    .min(60_000).max(86_400_000).default(3_600_000),
  ROCKDEV_DETECTOR_GENERATION_ENABLED: z.enum(["true", "false"]).default("false")
    .transform((value) => value === "true"),
}).passthrough();

export interface TerrainDetectorWorkerConfig {
  dataRoot: string;
  tsxExecutable: string;
  buildScript: string;
  pythonExecutable: string;
  generatorScript: string;
  cliffGeneratorScript: string;
  manualExtractorScript: string;
  extractorImageDigest: string;
  apiOrigin: string;
  importToken: string;
  pollMilliseconds: number;
  detectorGenerationEnabled: boolean;
}

async function requirePath(path: string, directory: boolean): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW |
    (directory ? constants.O_DIRECTORY : 0));
  try {
    const metadata = await handle.stat();
    if (directory ? !metadata.isDirectory() : !metadata.isFile()) {
      throw new Error(`${path} has the wrong filesystem type`);
    }
  } finally { await handle.close(); }
}

export async function loadConfig(
  environment: NodeJS.ProcessEnv,
): Promise<TerrainDetectorWorkerConfig> {
  const parsed = EnvironmentSchema.parse(environment);
  await Promise.all([
    requirePath(parsed.ROCKDEV_TERRAIN_DETECTOR_DATA_ROOT, true),
    requirePath(parsed.ROCKDEV_TERRAIN_DETECTOR_TSX_EXECUTABLE, false),
    requirePath(parsed.ROCKDEV_TERRAIN_DETECTOR_BUILD_SCRIPT, false),
    requirePath(parsed.ROCKDEV_TERRAIN_DETECTOR_PYTHON_EXECUTABLE, false),
    requirePath(parsed.ROCKDEV_TERRAIN_DETECTOR_GENERATOR_SCRIPT, false),
    requirePath(parsed.ROCKDEV_TERRAIN_DETECTOR_CLIFF_GENERATOR_SCRIPT, false),
    requirePath(parsed.ROCKDEV_TERRAIN_DETECTOR_MANUAL_EXTRACTOR_SCRIPT, false),
  ]);
  const secret = await open(parsed.ROCKDEV_TERRAIN_DETECTOR_IMPORT_TOKEN_FILE,
    constants.O_RDONLY | constants.O_NOFOLLOW);
  let importToken: string;
  try {
    const metadata = await secret.stat();
    if (!metadata.isFile() || metadata.size < 32 || metadata.size > 4_096 ||
        (metadata.mode & 0o077) !== 0) {
      throw new Error("detector import credential is not one owner-only bounded file");
    }
    importToken = (await secret.readFile("utf8")).trim();
    if (importToken.length < 32) throw new Error("detector import credential is invalid");
  } finally { await secret.close(); }
  return {
    dataRoot: parsed.ROCKDEV_TERRAIN_DETECTOR_DATA_ROOT,
    tsxExecutable: parsed.ROCKDEV_TERRAIN_DETECTOR_TSX_EXECUTABLE,
    buildScript: parsed.ROCKDEV_TERRAIN_DETECTOR_BUILD_SCRIPT,
    pythonExecutable: parsed.ROCKDEV_TERRAIN_DETECTOR_PYTHON_EXECUTABLE,
    generatorScript: parsed.ROCKDEV_TERRAIN_DETECTOR_GENERATOR_SCRIPT,
    cliffGeneratorScript: parsed.ROCKDEV_TERRAIN_DETECTOR_CLIFF_GENERATOR_SCRIPT,
    manualExtractorScript: parsed.ROCKDEV_TERRAIN_DETECTOR_MANUAL_EXTRACTOR_SCRIPT,
    extractorImageDigest: parsed.ROCKDEV_TERRAIN_DETECTOR_EXTRACTOR_IMAGE_DIGEST,
    apiOrigin: parsed.ROCKDEV_TERRAIN_DETECTOR_API_ORIGIN,
    importToken,
    pollMilliseconds: parsed.ROCKDEV_TERRAIN_DETECTOR_POLL_MILLISECONDS,
    detectorGenerationEnabled: parsed.ROCKDEV_DETECTOR_GENERATION_ENABLED,
  };
}
