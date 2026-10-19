import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {isAbsolute} from "node:path";
import pg from "pg";
import {z} from "zod";
import {completeCutover,pauseProjection,receiverStatus,requestCutover} from "../services/api/src/rockdev/catalog-projection-cutover.js";

// Operator cutover of the automatic RockDB projection from stage-based v1 to approval-based v2.
// Each step is idempotent and resumable: pause -> cutover (fence RockDB, backfill confirmed roots, supersede v1 backlog, switch to v2).
const action=process.argv[2];
if(!["status","pause","cutover"].includes(action??""))throw Error("Use status, pause, or cutover");
const privateText=async(variable:string)=>{const file=process.env[variable];
  if(!file||!isAbsolute(file))throw Error(`${variable} must be an absolute private file`);
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const stat=await handle.stat();if(!stat.isFile()||stat.size<32||stat.size>4096||(stat.mode&0o077)!==0)throw Error(`${variable} is not private and bounded`);
    return (await handle.readFile("utf8")).trim();}finally{await handle.close();}};
const pool=new pg.Pool({connectionString:await privateText("ROCKDEV_DATABASE_URL_FILE"),max:2});
const endpoint=async()=>({origin:z.string().url().parse(process.env.ROCKDEV_ROCKDB_ORIGIN),
  token:z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u).parse(await privateText("ROCKDEV_PROJECTION_TOKEN_FILE"))});
try{
  if(action==="status"){
    const local=(await pool.query(`SELECT contract_mode,cutover_id,confirmed_revision,confirmed_sha256,cutover_completed_at,
      (SELECT count(*) FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NULL AND superseded_at IS NULL)::int undelivered,
      (SELECT count(*) FROM rockdev.catalog_projection_outbox WHERE superseded_at IS NOT NULL)::int superseded,
      (SELECT count(*) FROM rockdev.place_publication_readiness WHERE state='APPROVED')::int approved
      FROM rockdev.catalog_projection_state WHERE singleton`)).rows[0];
    const sourceId:string=(await pool.query("SELECT source_id FROM rockdev.fact_producer_identity WHERE singleton")).rows[0].source_id;
    const receiver=process.env.ROCKDEV_ROCKDB_ORIGIN?await receiverStatus(await endpoint(),sourceId):null;
    process.stdout.write(`${JSON.stringify({local,receiver})}\n`);
  }else if(action==="pause"){
    process.stdout.write(`${JSON.stringify(await pauseProjection(pool))}\n`);
  }else{
    if(process.env.ROCKDEV_PROJECTION_CUTOVER_CONFIRMED!=="1")
      throw Error("Set ROCKDEV_PROJECTION_CUTOVER_CONFIRMED=1 after the projection is paused and the RockDB v2 receiver is deployed");
    const requested=await requestCutover(pool,await endpoint());
    process.stdout.write(`${JSON.stringify({step:"fenced",...requested})}\n`);
    process.stdout.write(`${JSON.stringify({step:"completed",...await completeCutover(pool)})}\n`);
  }
}finally{await pool.end();}
