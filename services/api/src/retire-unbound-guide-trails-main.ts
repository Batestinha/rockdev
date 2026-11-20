import {readFileSync} from 'node:fs';
import {createDatabasePool} from './database.js';
import {lockPathNetwork} from './rockdev/path-network-service.js';
import {reconcileGuideTrails} from './rockdev/guide-trail-bindings.js';

/** Operator step for the guide trail reconciliation the replica pass also runs (11-20: a guide-made trail stays only while a
 * shown walk uses it; a retired one's section gets a new guide trail when its walk is shown again).
 *   node dist/retire-unbound-guide-trails-main.js preview
 *   node dist/retire-unbound-guide-trails-main.js apply <expected retire count>
 * Preview reads in a transaction that is rolled back. Apply commits only when it retires exactly the expected count;
 * otherwise nothing changes. Each retirement is an ordinary audited trail revision; every section is kept. */
const [mode,expected]=process.argv.slice(2);
if(mode!=='preview'&&!(mode==='apply'&&/^\d+$/u.test(expected??'')))throw Error('usage: preview | apply <expected count>');
const pool=createDatabasePool(readFileSync(process.env.ROCKDEV_DATABASE_URL_FILE!,'utf8').trim());
const client=await pool.connect();
try{
  await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='60s'");
  await lockPathNetwork(client);
  const {retire,restore}=await reconcileGuideTrails(client,mode==='apply');
  if(mode==='apply'&&retire.length!==Number(expected))throw Error(`Expected ${expected} trails, found ${retire.length}; nothing retired`);
  await client.query(mode==='apply'?'COMMIT':'ROLLBACK');
  console.log(JSON.stringify({mode,count:retire.length,metres:retire.reduce((sum,t)=>sum+t.metres,0),trails:retire,restore}));
}catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
finally{client.release();await pool.end();}
