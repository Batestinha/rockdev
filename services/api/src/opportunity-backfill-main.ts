import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import pg from 'pg';
import {CreationSnapshotSchema,planOpportunityBackfill,applyOpportunityBackfill,backfillProvenance} from './rockdev/opportunity-backfill.js';

async function privateFile(path:string,maximum:number){
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const st=await fd.stat();if(!st.isFile()||st.size>maximum||(st.mode&0o077))throw Error('Invalid private input');
    return await fd.readFile('utf8');}finally{await fd.close();}
}
const {values}=parseArgs({options:{mode:{type:'string',default:'preview'},input:{type:'string'},sha256:{type:'string'},'plan-sha256':{type:'string'}}});
if(!['preview','apply','provenance'].includes(values.mode!))throw Error('--mode preview|apply|provenance required');
const bytes=await privateFile(values.input!,32*1024*1024),sha256=createHash('sha256').update(bytes).digest('hex');
if(sha256!==values.sha256)throw Error('Creation export digest mismatch');
const snapshot=CreationSnapshotSchema.parse(JSON.parse(bytes));
const pool=new pg.Pool({connectionString:(await privateFile(process.env.ROCKDEV_DATABASE_URL_FILE!,4096)).trim(),
  max:1,connectionTimeoutMillis:5000,options:'-c jit=off',application_name:'opportunity-backfill'});
try{
  const c=await pool.connect();let plan;
  try{
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await c.query("SET LOCAL statement_timeout='10s'");await c.query("SET LOCAL lock_timeout='1s'");
    plan=await planOpportunityBackfill(c,snapshot,sha256);
    if(values.mode==='provenance'){
      const result=await backfillProvenance(c,plan);if(result.pending)throw Error(`Provenance delivery still pending for ${result.pending} links`);
      console.info(JSON.stringify(result.manifest));
    }
    await c.query('COMMIT');
  }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
  if(values.mode==='preview')console.info(JSON.stringify(plan));
  if(values.mode==='apply')console.info(JSON.stringify(await applyOpportunityBackfill(pool,snapshot,plan,values['plan-sha256']??'')));
}finally{await pool.end();}
