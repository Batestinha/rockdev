import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, isAbsolute, resolve } from "node:path";
import { z } from "zod";

const AbsolutePathSchema = z.string().min(1).refine(
  (path) => isAbsolute(path) && resolve(path) === path && path !== "/",
  "worker paths must be absolute, normalized, and scoped",
);

const EnvironmentSchema = z.object({
  ROCKDEV_MAP_PACK_DATABASE_URL_FILE: AbsolutePathSchema,
  ROCKDEV_MAP_PACK_PMTILES_EXECUTABLE: AbsolutePathSchema,
  ROCKDEV_MAP_PACK_MASTER_ARCHIVE: AbsolutePathSchema,
  ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_ID: z.literal("arrabida-ortofotos-2025"),
  ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION: z.enum([
    "dgt-ortofotos-2025-webp95-v1",
    "dgt-ortofotos-2025-webp95-z8-19-v2",
  ]),
  ROCKDEV_MAP_PACK_MINIMUM_ZOOM: z.coerce.number().int().min(0).max(19),
  ROCKDEV_MAP_PACK_DATA_ROOT: AbsolutePathSchema,
  ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE: z.preprocess(
    (value) => value === "" ? undefined : value,
    AbsolutePathSchema.optional(),
  ),
  ROCKDEV_MAP_PACK_POLL_MILLISECONDS: z.coerce.number().int().min(1_000).max(60_000).default(5_000),
}).passthrough().superRefine((environment, context) => {
  const legacy = environment.ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION ===
      "dgt-ortofotos-2025-webp95-v1" &&
    environment.ROCKDEV_MAP_PACK_MINIMUM_ZOOM === 14 &&
    basename(environment.ROCKDEV_MAP_PACK_MASTER_ARCHIVE) ===
      "arrabida-ortofotos-2025-v1.pmtiles";
  const overview = environment.ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION ===
      "dgt-ortofotos-2025-webp95-z8-19-v2" &&
    environment.ROCKDEV_MAP_PACK_MINIMUM_ZOOM === 8 &&
    basename(environment.ROCKDEV_MAP_PACK_MASTER_ARCHIVE) ===
      "arrabida-ortofotos-2025-v2.pmtiles";
  if (!legacy && !overview) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION"],
      message: "map-pack imagery filename, version, and minimum zoom must be one coherent release",
    });
  }
  if (environment.ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE &&
      basename(environment.ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE) !==
        "arrabida-lneg-cgp50k-38b-v1.pmtiles") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE"],
      message: "portable v2 geology must use the reviewed LNEG 38-B archive",
    });
  }
});

export interface MapPackWorkerConfig {
  databaseUrl: string;
  pmtilesExecutable: string;
  masterArchive: string;
  expectedImagerySourceId: "arrabida-ortofotos-2025";
  expectedImagerySourceVersion: string;
  minimumZoom: number;
  dataRoot: string;
  geologyArchive?: string;
  pollMilliseconds: number;
}

async function regular(path: string, directory: boolean): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW |
    (directory ? constants.O_DIRECTORY : 0));
  try {
    const metadata = await handle.stat();
    if (directory ? !metadata.isDirectory() : !metadata.isFile()) {
      throw new Error(`${path} has the wrong filesystem type`);
    }
  } finally { await handle.close(); }
}

export async function loadConfig(environment: NodeJS.ProcessEnv): Promise<MapPackWorkerConfig> {
  const parsed = EnvironmentSchema.parse(environment);
  await Promise.all([
    regular(parsed.ROCKDEV_MAP_PACK_PMTILES_EXECUTABLE, false),
    regular(parsed.ROCKDEV_MAP_PACK_MASTER_ARCHIVE, false),
    regular(parsed.ROCKDEV_MAP_PACK_DATA_ROOT, true),
    ...(parsed.ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE
      ? [regular(parsed.ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE, false)] : []),
  ]);
  const secret = await open(parsed.ROCKDEV_MAP_PACK_DATABASE_URL_FILE,
    constants.O_RDONLY | constants.O_NOFOLLOW);
  let databaseUrl: string;
  try {
    const metadata = await secret.stat();
    if (!metadata.isFile() || metadata.size < 32 || metadata.size > 4_096 ||
        (metadata.mode & 0o077) !== 0) {
      throw new Error("map-pack database credential is not one owner-only bounded file");
    }
    databaseUrl = (await secret.readFile("utf8")).trim();
    const parsedUrl = new URL(databaseUrl);
    if (parsedUrl.protocol !== "postgresql:" || parsedUrl.username !== "rockdev_map_pack_worker" ||
        parsedUrl.hostname !== "database" || parsedUrl.port !== "5432" ||
        parsedUrl.pathname !== "/rockdev" || parsedUrl.search || parsedUrl.hash || !parsedUrl.password) {
      throw new Error("map-pack database URL must use only the dedicated production role and database");
    }
  } finally { await secret.close(); }
  return {
    databaseUrl,
    pmtilesExecutable: parsed.ROCKDEV_MAP_PACK_PMTILES_EXECUTABLE,
    masterArchive: parsed.ROCKDEV_MAP_PACK_MASTER_ARCHIVE,
    expectedImagerySourceId: parsed.ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_ID,
    expectedImagerySourceVersion: parsed.ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION,
    minimumZoom: parsed.ROCKDEV_MAP_PACK_MINIMUM_ZOOM,
    dataRoot: parsed.ROCKDEV_MAP_PACK_DATA_ROOT,
    ...(parsed.ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE
      ? { geologyArchive: parsed.ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE } : {}),
    pollMilliseconds: parsed.ROCKDEV_MAP_PACK_POLL_MILLISECONDS,
  };
}
