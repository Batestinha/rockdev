import {randomUUID,createHash} from "node:crypto";
import {constants} from "node:fs";
import {mkdir,open,realpath,link,unlink} from "node:fs/promises";
import {isAbsolute,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import pg from "pg";
import {z} from "zod";
import {DiscoverySourceRegistrationSchema} from "@topomare/rockdev-contracts";
import {DiscoveryService} from "../services/api/src/rockdev/discovery-service.js";
import {discoveryDigest} from "../services/api/src/rockdev/discovery-support.js";
import {installGeographicSnapshot} from "./geographic-snapshot-copy.js";

const FileName=z.string().min(1).max(180).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
export const DiscoveryInstallationSchema=z.object({schemaVersion:z.literal(1),contract:z.literal("topomare.rockdev.discovery-installation.v1"),
  sources:z.array(DiscoverySourceRegistrationSchema).max(100),
  geology:z.array(FileName).max(100),
  geographic:z.object({receipt:FileName}).strict().optional(),
}).strict();

type InstallationStage="STARTUP"|"CREDENTIAL"|"PRIVILEGE_DROP"|"SOURCE_FILES"|"SOURCE_REGISTRATION"|"GEOGRAPHIC_SNAPSHOT"|"GEOLOGY";
let installationStage:InstallationStage="STARTUP";
/** Never forward a driver's message, detail, SQL, connection string, or path. */
export function installationFailure(error:unknown,stage:InstallationStage) {
  const errorCode=error&&typeof error==="object"&&"code" in error?error.code:undefined;
  const code=errorCode==="57014"?"DATABASE_TIMEOUT":errorCode==="42501"?"DATABASE_PRIVILEGE":
    errorCode==="ENOENT"?"MISSING_FILE":errorCode==="EACCES"||errorCode==="EPERM"?"FILE_PERMISSION":
    errorCode==="ENOSPC"||errorCode==="EDQUOT"?"STORAGE_FULL":error instanceof z.ZodError?"INPUT_INVALID":"INSTALLATION_FAILED";
  const action=code==="DATABASE_TIMEOUT"?"A bounded database statement timed out. Retain the immutable bundle, check the owned database workload, and retry the same installation.":
    code==="DATABASE_PRIVILEGE"?"Run the one-time installer with the private Rockdev owner credential; geographic staging requires that operator's TEMP privilege.":
    code==="MISSING_FILE"?"Verify that the immutable bundle contains installation.json and every manifest-referenced source and context file.":
    code==="FILE_PERMISSION"?"Check the one-time operator's credential access and SETUID/SETGID capability; source and context files must be readable by UID 62004 after the privilege drop.":
    code==="STORAGE_FULL"?"Restore sufficient space in the owned source store and database volumes, then retry the same immutable bundle.":
    stage==="CREDENTIAL"||stage==="PRIVILEGE_DROP"?"Check the private owner credential boundary, production deployment mode, and the operator's privilege-drop configuration.":
    "Validate the current installation manifest and referenced source, context, size, and SHA-256 bindings, then retry the same immutable bundle.";
  return {contract:"topomare.rockdev.discovery-installation-failure.v1",stage,code,action};
}

async function boundedJson(path:string,maximumBytes:number,privateFile=false) {
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const before=await file.stat();
    if(!before.isFile()||before.size<1||before.size>maximumBytes||(privateFile&&(before.mode&0o077)!==0))throw new Error("Installation input must be a bounded regular file");
    const bytes=await file.readFile();const after=await file.stat();
    if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ino!==after.ino)throw new Error("Installation input changed during verification");
    return JSON.parse(bytes.toString("utf8")) as unknown;
  }finally{await file.close();}
}
async function verifiedFile(path:string,expected:{sha256:string;byteSize:number},destination?:string) {
  const source=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  let target:Awaited<ReturnType<typeof open>>|undefined;
  try {
    if(destination)target=await open(destination,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    const before=await source.stat();
    if(!before.isFile()||before.size!==expected.byteSize)throw new Error("Installation asset size differs from its source manifest");
    const hash=createHash("sha256");let read=0;
    for await(const chunk of source.createReadStream({autoClose:false,highWaterMark:1024**2})) {
      read+=chunk.length;if(read>expected.byteSize)throw new Error("Installation asset grew during verification");
      hash.update(chunk);if(target)await target.writeFile(chunk);
    }
    const after=await source.stat();
    if(read!==expected.byteSize||hash.digest("hex")!==expected.sha256||before.mtimeMs!==after.mtimeMs||before.size!==after.size)
      throw new Error("Installation asset bytes differ from their immutable source manifest");
    await target?.sync();
  }finally{await source.close();await target?.close();}
}
/** Seed bytes are copied into the current source layout; there is no fallback to a previous worker's directories. */
export async function installDiscoverySourceFiles(bundleDirectory:string,dataDirectory:string,raw:unknown) {
  const manifest=DiscoveryInstallationSchema.parse(raw),bundle=await realpath(bundleDirectory),root=await realpath(dataDirectory);
  let installed=0;
  for(const registration of manifest.sources) {
    const sha=discoveryDigest(registration.source),directory=join(root,"discovery","sources",sha);
    await mkdir(directory,{recursive:true,mode:0o700});
    if(await realpath(directory)!==directory)throw new Error("Installation source directory cannot contain symlinks");
    for(const asset of [...registration.source.assets,...(registration.source.access?[registration.source.access]:[])]) {
      const source=join(bundle,"sources",sha,asset.fileName),target=join(directory,asset.fileName);
      try {await verifiedFile(target,asset);continue;}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
      const staging=join(directory,`.install-${randomUUID()}`);
      try {
        await verifiedFile(source,asset,staging);
        try {await link(staging,target);installed++;}catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;await verifiedFile(target,asset);}
      }finally{await unlink(staging).catch(error=>{if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;});}
    }
    const directoryHandle=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try{await directoryHandle.sync();}finally{await directoryHandle.close();}
  }
  return {manifest,installed};
}

async function main() {
  const args=process.argv.slice(2);
  if(args.length!==2||args[0]!=="--bundle"||!isAbsolute(args[1]!))throw new Error("Use --bundle with the immutable data image's absolute bundle directory");
  const bundle=resolve(args[1]!),root=process.env.ROCKDEV_DISCOVERY_DATA_ROOT,credential=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(!root||!isAbsolute(root)||!credential||!isAbsolute(credential))throw new Error("Set the current discovery data root and private Rockdev database credential file");
  installationStage="CREDENTIAL";
  const secret=await open(credential,constants.O_RDONLY|constants.O_NOFOLLOW);let connectionString:string;
  try {const stat=await secret.stat();if(!stat.isFile()||stat.size<32||stat.size>4096||(stat.mode&0o077)!==0)throw new Error("Rockdev database credential must be private and bounded");connectionString=(await secret.readFile("utf8")).trim();}
  finally{await secret.close();}
  const deployment=process.env.ROCKDEV_DEPLOYMENT_MODE??"development",database=new URL(connectionString);
  if(deployment==="production") {
    if(database.protocol!=="postgresql:"||database.hostname!=="database"||database.port!=="5432"||database.pathname!=="/rockdev"||database.username!=="rockdev_owner")
      throw new Error("Production installation requires the private Rockdev owner database boundary");
    if(process.getuid?.()!==0)throw new Error("The one-time production operator must start as root to read its private credential");
  }else if(deployment!=="development"||database.hostname!=="127.0.0.1"||database.port!=="55487"||database.pathname!=="/rockdev")
    throw new Error("Development installation requires the dedicated isolated Rockdev database");
  // The owner credential is the only input read before dropping the operator's
  // OS privileges. Seed bytes and current source directories belong to62004.
  installationStage="PRIVILEGE_DROP";
  if(process.getuid?.()===0) {
    process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);
    if(process.getuid()!==62004||process.getgid!()!==62004)throw new Error("Discovery installer could not drop operator privileges");
  }
  installationStage="SOURCE_FILES";
  const input=await boundedJson(join(bundle,"installation.json"),32*1024**2);
  const {manifest,installed}=await installDiscoverySourceFiles(bundle,root,input);
  const pool=new pg.Pool({connectionString,max:1,statement_timeout:600000});
  try {
    installationStage="SOURCE_REGISTRATION";
    const sourceResults=[];const service=new DiscoveryService(pool);
    for(const registration of manifest.sources)sourceResults.push(await service.register(registration,null));
    installationStage="GEOGRAPHIC_SNAPSHOT";
    const geographic=manifest.geographic?await installGeographicSnapshot(pool,join(bundle,"context"),await boundedJson(join(bundle,"context",manifest.geographic.receipt),1024**2)):null;
    if(manifest.geology.length) {
      installationStage="GEOLOGY";
      const {importDiscoveryGeologySnapshot}=await import("../services/api/src/rockdev/discovery-geology-import.js");
      for(const file of manifest.geology)await importDiscoveryGeologySnapshot(pool,await boundedJson(join(bundle,"context",file),32*1024**2),null);
    }
    console.log(JSON.stringify({contract:"topomare.rockdev.discovery-installation-receipt.v1",installationSha256:discoveryDigest(manifest),
      installedFiles:installed,sources:sourceResults,geologicalSources:manifest.geology.length,geographicSnapshot:geographic}));
  }finally{await pool.end();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{console.error(JSON.stringify(installationFailure(error,installationStage)));process.exitCode=1;});
