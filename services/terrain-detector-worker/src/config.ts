import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";

const AbsolutePath=z.string().min(1).refine(path=>isAbsolute(path)&&resolve(path)===path&&path!=="/","worker paths must be absolute and scoped");
const EnvironmentSchema=z.object({
  ROCKDEV_DISCOVERY_DATA_ROOT:AbsolutePath,
  ROCKDEV_DISCOVERY_PYTHON_EXECUTABLE:AbsolutePath.default("/opt/geospatial/bin/python"),
  ROCKDEV_DISCOVERY_NATIVE_DIRECTORY:AbsolutePath.default("/workspace/scripts"),
  ROCKDEV_DISCOVERY_MODELS_ROOT:AbsolutePath.default("/opt/rockdev-models"),
  ROCKDEV_DISCOVERY_ACQUISITION_ROOT:AbsolutePath.default("/var/lib/rockdev-dgt-acquisition/objects"),
  ROCKDEV_DISCOVERY_IMAGE_DIGEST:z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  ROCKDEV_DISCOVERY_API_ORIGIN:z.literal("http://api:3300"),
  ROCKDEV_DISCOVERY_TOKEN_FILE:AbsolutePath,
  ROCKDEV_DISCOVERY_POLL_MILLISECONDS:z.coerce.number().int().min(60_000).max(86_400_000).default(3_600_000),
  TOPOMARE_WORK_CLASS:z.enum(["foreground","background"]).default("background"),
}).passthrough().superRefine((environment,context)=>{
  for(const key of Object.keys(environment))if(key.startsWith("ROCKDEV_TERRAIN_DETECTOR_")||key==="ROCKDEV_DETECTOR_GENERATION_ENABLED")
    context.addIssue({code:"custom",path:[key],message:"retired detector configuration must be removed"});
});
export interface DiscoveryWorkerConfig {
  dataRoot:string;pythonExecutable:string;nativeDirectory:string;modelsRoot:string;acquisitionRoot:string;
  imageDigest:string;apiOrigin:string;importToken:string;pollMilliseconds:number;
  workClass:"foreground"|"background";
}
async function requirePath(path:string,directory:boolean,imageExecutable=false) {
  // Python virtual environments intentionally use an image-owned executable
  // symlink. Mutable data and credential paths still forbid symlinks.
  const handle=await open(path,constants.O_RDONLY|(imageExecutable?0:constants.O_NOFOLLOW)|(directory?constants.O_DIRECTORY:0));
  try {const info=await handle.stat();if(directory?!info.isDirectory():!info.isFile())throw new Error("worker path has the wrong filesystem type");}
  finally {await handle.close();}
}
export async function loadConfig(environment:NodeJS.ProcessEnv):Promise<DiscoveryWorkerConfig> {
  const parsed=EnvironmentSchema.parse(environment);
  await Promise.all([requirePath(parsed.ROCKDEV_DISCOVERY_DATA_ROOT,true),requirePath(parsed.ROCKDEV_DISCOVERY_PYTHON_EXECUTABLE,false,true),
    requirePath(parsed.ROCKDEV_DISCOVERY_NATIVE_DIRECTORY,true),requirePath(parsed.ROCKDEV_DISCOVERY_MODELS_ROOT,true)]);
  const secret=await open(parsed.ROCKDEV_DISCOVERY_TOKEN_FILE,constants.O_RDONLY|constants.O_NOFOLLOW);let importToken:string;
  try {const info=await secret.stat();
    if(!info.isFile()||info.size<32||info.size>4096||(info.mode&0o077)!==0)throw new Error("worker credential must be one owner-private bounded file");
    importToken=(await secret.readFile("utf8")).trim();if(importToken.length<32||/[\r\n\0]/u.test(importToken))throw new Error("invalid worker credential");
  } finally {await secret.close();}
  return {dataRoot:parsed.ROCKDEV_DISCOVERY_DATA_ROOT,pythonExecutable:parsed.ROCKDEV_DISCOVERY_PYTHON_EXECUTABLE,
    nativeDirectory:parsed.ROCKDEV_DISCOVERY_NATIVE_DIRECTORY,modelsRoot:parsed.ROCKDEV_DISCOVERY_MODELS_ROOT,
    acquisitionRoot:parsed.ROCKDEV_DISCOVERY_ACQUISITION_ROOT,imageDigest:parsed.ROCKDEV_DISCOVERY_IMAGE_DIGEST,
    apiOrigin:parsed.ROCKDEV_DISCOVERY_API_ORIGIN,importToken,pollMilliseconds:parsed.ROCKDEV_DISCOVERY_POLL_MILLISECONDS,
    workClass:parsed.TOPOMARE_WORK_CLASS};
}
