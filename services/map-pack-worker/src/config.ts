import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

const AbsolutePathSchema = z.string().min(1).refine(
  (path) => isAbsolute(path) && resolve(path) === path && path !== "/",
  "worker paths must be absolute, normalized, and scoped",
);

const EnvironmentSchema = z.object({
  ROCKDEV_MAP_PACK_DATABASE_URL_FILE: AbsolutePathSchema,
  ROCKDEV_MAP_PACK_PMTILES_EXECUTABLE: AbsolutePathSchema,
  ROCKDEV_MAP_PACK_ARCHIVE_ROOT: AbsolutePathSchema,
  ROCKDEV_MAP_PACK_DATA_ROOT: AbsolutePathSchema,
  ROCKDEV_DISCOVERY_DATA_ROOT: AbsolutePathSchema,
  ROCKDEV_MAP_PACK_POLL_MILLISECONDS: z.coerce.number().int().min(1_000).max(60_000).default(5_000),
}).passthrough();

export interface MapPackWorkerConfig {
  /** Fraction of the data filesystem that must stay free after each write (default 0.2). */
  diskReserveFraction?: number;
  geography?:{origin:string;token:string};
  discoveryRoot?: string;
  nationalPython?: string;
  nationalImageryScript?: string;
  databaseUrl: string;
  pmtilesExecutable: string;
  archiveRoot: string;
  dataRoot: string;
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
    regular(parsed.ROCKDEV_MAP_PACK_ARCHIVE_ROOT, true),
    regular(parsed.ROCKDEV_MAP_PACK_DATA_ROOT, true),
    regular(parsed.ROCKDEV_DISCOVERY_DATA_ROOT, true),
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
  let geography:MapPackWorkerConfig['geography'];
  if(environment.ROCKEXPLORER_PROVIDER_ORIGIN||environment.ROCKEXPLORER_PROVIDER_TOKEN_FILE){
    const origin=environment.ROCKEXPLORER_PROVIDER_ORIGIN!,url=new URL(origin);
    if(url.origin!==origin||url.protocol!=='https:'||url.username||url.password)throw Error('Private geography HTTPS origin required');
    const secret=await open(AbsolutePathSchema.parse(environment.ROCKEXPLORER_PROVIDER_TOKEN_FILE),constants.O_RDONLY|constants.O_NOFOLLOW);
    try{const stat=await secret.stat();if(!stat.isFile()||stat.size>4096||(stat.mode&0o077)!==0)throw Error('Private geography capability required');
      const token=(await secret.readFile('utf8')).trim();if(!/^[A-Za-z0-9_-]{43,256}$/u.test(token))throw Error('Invalid geography capability');geography={origin,token};
    }finally{await secret.close();}
  }
  return {
    ...(geography?{geography}:{}),
    databaseUrl,
    discoveryRoot:parsed.ROCKDEV_DISCOVERY_DATA_ROOT,
    pmtilesExecutable: parsed.ROCKDEV_MAP_PACK_PMTILES_EXECUTABLE,
    archiveRoot: parsed.ROCKDEV_MAP_PACK_ARCHIVE_ROOT,
    dataRoot: parsed.ROCKDEV_MAP_PACK_DATA_ROOT,
    pollMilliseconds: parsed.ROCKDEV_MAP_PACK_POLL_MILLISECONDS,
  };
}
