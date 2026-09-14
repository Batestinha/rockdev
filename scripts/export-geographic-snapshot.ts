import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {open,readFile} from "node:fs/promises";
import {isAbsolute,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import pg from "pg";
import {exportGeographicSnapshot} from "./geographic-snapshot-copy.js";

async function main() {
  const args=process.argv.slice(2),credential=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(args.length!==4||args[0]!=="--snapshot"||!args[1]||args[1].length>255||args[2]!=="--output"||!isAbsolute(args[3]!)||!credential||!isAbsolute(credential))
    throw new Error("Use --snapshot <active snapshot ID> --output <absolute directory> and a private ROCKDEV_DATABASE_URL_FILE");
  const secret=await open(credential,constants.O_RDONLY|constants.O_NOFOLLOW);let connectionString:string;
  try {
    const before=await secret.stat();
    if(!before.isFile()||before.size<32||before.size>4096||(before.mode&0o077)!==0)throw new Error("Geographic export requires a bounded private database credential");
    connectionString=(await secret.readFile("utf8")).trim();
  }finally{await secret.close();}
  const database=new URL(connectionString);
  if(database.pathname!=="/rockdev")throw new Error("Geographic export may access only the Rockdev database");
  const implementationSha256=createHash("sha256").update(await readFile(new URL("./geographic-snapshot-copy.ts",import.meta.url))).digest("hex");
  const pool=new pg.Pool({connectionString,max:1,statement_timeout:1800000});
  try {console.log(JSON.stringify(await exportGeographicSnapshot(pool,args[1],resolve(args[3]!),implementationSha256)));}
  finally{await pool.end();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{
  console.error(error instanceof Error?error.message:"Geographic snapshot export failed");process.exitCode=1;
});
