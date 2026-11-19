import {readFileSync} from 'node:fs';
import {createDatabasePool} from './database.js';
import {lockPathNetwork} from './rockdev/path-network-service.js';
import {retireUnboundGuideTrails} from './rockdev/guide-trail-bindings.js';

/** One-time operator step (2026-11-19): retire every guide-made trail no owner record binds any more.
 *   node dist/retire-unbound-guide-trails-main.js preview
 *   node dist/retire-unbound-guide-trails-main.js apply <expected count>
 * Preview reads in a transaction that is rolled back. Apply commits only when it retires exactly the expected count;
 * otherwise nothing changes. Each retirement is an ordinary audited trail revision and can be restored. */
const [mode,expected]=process.argv.slice(2);
if(mode!=='preview'&&!(mode==='apply'&&/^\d+$/u.test(expected??'')))throw Error('usage: preview | apply <expected count>');
const pool=createDatabasePool(readFileSync(process.env.ROCKDEV_DATABASE_URL_FILE!,'utf8').trim());
const client=await pool.connect();
try{
  await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='60s'");
  await lockPathNetwork(client);
  const trails=await retireUnboundGuideTrails(client,undefined,mode==='apply');
  if(mode==='apply'&&trails.length!==Number(expected))throw Error(`Expected ${expected} trails, found ${trails.length}; nothing retired`);
  await client.query(mode==='apply'?'COMMIT':'ROLLBACK');
  console.log(JSON.stringify({mode,count:trails.length,metres:trails.reduce((sum,t)=>sum+t.metres,0),trails}));
}catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
finally{client.release();await pool.end();}
