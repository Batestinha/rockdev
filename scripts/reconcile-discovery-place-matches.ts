/** Run from a digest-qualified operator image at a paused worker boundary. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import pg from 'pg';
import {reconcilePhysicalPlaceMatches} from '../services/api/src/rockdev/physical-place-stage.js';
const path=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!path||!isAbsolute(path)||process.argv.length!==2)throw Error('Use the operator database file and no arguments');
const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let connectionString:string;
try{const stat=await file.stat();if(!stat.isFile()||(stat.mode&0o077)!==0||stat.size>4096)throw Error('Unsafe operator credential file');
 connectionString=(await file.readFile('utf8')).trim();}finally{await file.close();}
const pool=new pg.Pool({connectionString,max:1,connectionTimeoutMillis:5000});
let total=0;
try{
 for(let batch=0;batch<100;batch++){
  const client=await pool.connect();let count:number;
  try{
   await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='10s'");await client.query("SET LOCAL statement_timeout='60s'");
   if(!(await client.query('SELECT paused FROM rockdev.scanning_control WHERE singleton')).rows[0]?.paused)
    throw Error('Pause scan admission before operator reconciliation');
   count=await reconcilePhysicalPlaceMatches(client,pool,16);await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
  total+=count;if(count===0)break;
 }
 const states=(await pool.query('SELECT state,count(*)::int count FROM rockdev.discovery_place_match_queue GROUP BY state ORDER BY state')).rows;
 console.log(JSON.stringify({processed:total,states,remaining:states.find(r=>r.state==='QUEUED')?.count??0}));
}finally{await pool.end();}
