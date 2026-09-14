// Explicit bounded development proof of a fresh national COPY installation.
// The source is the owned fixture; the destination is a separate disposable
// PostGIS instance. No production connection or alternate classifier is used.
import {spawn} from "node:child_process";
import {createHash,randomBytes} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {isAbsolute,join,resolve} from "node:path";
import pg from "pg";
import {GeographicCopyReceiptSchema,installGeographicSnapshot} from "../geographic-snapshot-copy.ts";

const directory=process.env.ROCKDEV_GEOGRAPHIC_COPY_DIRECTORY;
const sourceFile=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const artifactRoot=process.env.ROCKDEV_MAP_BROWSER_ARTIFACTS;
if(!directory||!isAbsolute(directory)||!sourceFile||!artifactRoot||!isAbsolute(artifactRoot))throw Error("Set absolute owned COPY, source credential, and artifact paths");
const original=new URL((await readFile(sourceFile,"utf8")).trim());
if(original.hostname!=="127.0.0.1"||original.port!=="55487"||original.pathname!=="/rockdev"||original.username!=="rockdev_owner")throw Error("Only the owned source fixture is allowed");
const receipt=GeographicCopyReceiptSchema.parse(JSON.parse(await readFile(join(directory,"geographic-copy.receipt.json"),"utf8")));
const suffix=Date.now().toString(36),name=`rockdev-copy-validation-${suffix}`,volume=`${name}-data`;
const output=join(resolve(artifactRoot),name);await mkdir(output,{mode:0o700});
const password=randomBytes(32).toString("hex"),envFile=join(output,"postgres.env");
await writeFile(envFile,`POSTGRES_USER=rockdev_owner\nPOSTGRES_PASSWORD=${password}\nPOSTGRES_DB=rockdev\n`,{mode:0o600,flag:"wx"});
const destination=new URL("postgresql://rockdev_owner@127.0.0.1:55488/rockdev");destination.password=password;
await writeFile(join(output,"database-url"),destination.toString()+"\n",{mode:0o600,flag:"wx"});
const image="docker.io/postgis/postgis@sha256:08f4b1e1f4a571008c60272ceb9e0d1f9f8f643792d006b74a35b1bec44c2218";
let started=false,pool,stage="SCHEMA_EXPORT";
async function command(args,maximum=8*1024**2){
  return new Promise((resolve,reject)=>{
    const child=spawn("podman",args,{stdio:["ignore","pipe","pipe"]});let stdout="",stderr="",size=0;
    const timer=setTimeout(()=>child.kill("SIGKILL"),120000);
    child.stdout.on("data",chunk=>{size+=chunk.length;if(size>maximum)child.kill("SIGKILL");else stdout+=chunk;});
    child.stderr.on("data",chunk=>{if(stderr.length<4096)stderr+=chunk;});
    child.once("error",error=>{clearTimeout(timer);reject(error);});
    child.once("exit",code=>{clearTimeout(timer);if(code===0&&size<=maximum)resolve(stdout);else reject(Object.assign(Error("Owned validation container command failed"),{code:`PODMAN_${code}`}));});
  });
}
try{
  const dump=await command(["exec","rockdev-discovery-test-20260914","pg_dump","--username=rockdev_owner","--dbname=rockdev","--schema-only","--schema=rockdev","--no-owner","--no-privileges","--no-security-labels","--no-comments"]);
  // pg_dump 18's psql-only restrict markers are not SQL. All remaining bytes
  // are the actual owned schema, including indexes and activation triggers.
  const schema=dump.split("\n").filter(line=>!/^\\(?:un)?restrict [A-Za-z0-9]+$/u.test(line)).join("\n");
  if(schema.split("\n").some(line=>line.startsWith("\\")))throw Error("Unexpected psql command in owned schema dump");
  await writeFile(join(output,"owned-rockdev-schema.sql"),schema,{mode:0o600,flag:"wx"});
  stage="START_DATABASE";
  await command(["run","--detach","--rm","--name",name,"--memory=512m","--memory-swap=512m","--cpus=1",
    "--publish","127.0.0.1:55488:5432","--env-file",envFile,"--volume",`${volume}:/var/lib/postgresql:Z`,image,
    "postgres","-c","shared_buffers=64MB","-c","max_connections=10","-c","work_mem=4MB","-c","maintenance_work_mem=64MB"]);started=true;
  pool=new pg.Pool({connectionString:destination.toString(),max:1,statement_timeout:600000});
  for(let attempt=0;;attempt++){
    try{await pool.query("SELECT 1");break;}catch{if(attempt>=120)throw Error("Owned validation database did not become ready");await new Promise(resolve=>setTimeout(resolve,500));}
  }
  stage="APPLY_OWNED_SCHEMA";
  await pool.query("CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS pg_trgm");
  await pool.query(schema);
  const versions=(await pool.query("SELECT current_setting('server_version_num') postgres,postgis_lib_version() postgis")).rows[0];
  stage="FRESH_INSTALL";const freshStart=performance.now();
  const fresh=await installGeographicSnapshot(pool,directory,receipt),freshSeconds=(performance.now()-freshStart)/1000;
  if(fresh.replayed)throw Error("Fresh validation unexpectedly found an existing snapshot");
  console.log(JSON.stringify({stage,freshSeconds,snapshotId:fresh.snapshotId}));
  stage="EXACT_REPLAY";const replayStart=performance.now();
  const replay=await installGeographicSnapshot(pool,directory,receipt),replaySeconds=(performance.now()-replayStart)/1000;
  if(!replay.replayed)throw Error("Exact validation replay created a new snapshot");
  const counts=(await pool.query("SELECT territory,count(*)::text count FROM rockdev.geographic_search_entries GROUP BY territory ORDER BY territory")).rows;
  const active=(await pool.query("SELECT snapshot_id,entry_count,coverage->>'state' state FROM rockdev.geographic_search_snapshots WHERE active")).rows;
  const result={contract:"topomare.rockdev.geographic-copy-development-proof.v1",passed:true,snapshotId:fresh.snapshotId,
    scope:"Fresh exact snapshot import and replay in an isolated owned PostGIS instance; production credential and UID checks are separate",
    freshSeconds,replaySeconds,poolStatementTimeoutSeconds:600,effectiveCopyStatementTimeoutSeconds:1800,
    databaseMemoryLimitMiB:512,postgresImage:image,versions,schemaSha256:createHash("sha256").update(schema).digest("hex"),counts,active,
    sourceReceiptSha256:createHash("sha256").update(await readFile(join(directory,"geographic-copy.receipt.json"))).digest("hex")};
  await writeFile(join(output,"receipt.json"),JSON.stringify(result,null,2)+"\n",{mode:0o600,flag:"wx"});
  console.log(JSON.stringify({passed:true,output,freshSeconds,replaySeconds}));
}catch(error){console.error(JSON.stringify({passed:false,stage,code:error&&typeof error==="object"&&"code" in error?String(error.code).slice(0,40):"VALIDATION_FAILED"}));process.exitCode=1;}
finally{await pool?.end();if(started)await command(["stop","--time=15",name]).catch(()=>{});await command(["volume","rm",volume]).catch(()=>{});}
