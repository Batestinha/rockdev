import {readFileSync} from 'node:fs';
import {createDatabasePool} from './database.js';
import {lockPathNetwork} from './rockdev/path-network-service.js';
import {importedGuideTrails,reconcileGuideTrails,retireImportedGuideTrails} from './rockdev/guide-trail-bindings.js';

/** Operator steps for guide trails.
 * The reconciliation the replica pass also runs (11-20: a guide-made trail stays only while a shown walk uses it):
 *   node dist/retire-unbound-guide-trails-main.js preview
 *   node dist/retire-unbound-guide-trails-main.js apply <expected retire count>
 * The one-off clearing of every trail imports made (user 11-21: "clear out all invented trails from imports before
 * resending"), by exact ids: the preview prints the list, the apply takes that list back (a JSON file of {id,revision}).
 *   node dist/retire-unbound-guide-trails-main.js imported-preview
 *   node dist/retire-unbound-guide-trails-main.js imported-apply <file.json>
 * A preview reads in a transaction that is rolled back. An apply commits only when it retires exactly what it was given;
 * otherwise nothing changes. Each retirement is an ordinary audited trail revision; every section is kept, and a person's
 * trail, or one a person edited, is never in either list. */
const [mode,argument]=process.argv.slice(2);
if(!(mode==='preview'||mode==='imported-preview'||mode==='apply'&&/^\d+$/u.test(argument??'')||mode==='imported-apply'&&argument))
  throw Error('usage: preview | apply <expected count> | imported-preview | imported-apply <file.json>');
const listed=mode==='imported-apply'?(JSON.parse(readFileSync(argument!,'utf8')) as {id:string;revision:number}[]).map(t=>({id:String(t.id),revision:Number(t.revision)})):[];
const pool=createDatabasePool(readFileSync(process.env.ROCKDEV_DATABASE_URL_FILE!,'utf8').trim());
const client=await pool.connect();
try{
  await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='120s'");
  await lockPathNetwork(client);
  const apply=mode==='apply'||mode==='imported-apply';
  const retire=mode==='imported-preview'?await importedGuideTrails(client):mode==='imported-apply'?await retireImportedGuideTrails(client,listed,true)
    :(await reconcileGuideTrails(client,apply)).retire;
  if(mode==='apply'&&retire.length!==Number(argument))throw Error(`Expected ${argument} trails, found ${retire.length}; nothing retired`);
  if(mode==='imported-apply'&&retire.length!==listed.length)throw Error(`Expected ${listed.length} trails, found ${retire.length}; nothing retired`);
  await client.query(apply?'COMMIT':'ROLLBACK');
  console.log(JSON.stringify({mode,count:retire.length,metres:retire.reduce((sum,t)=>sum+t.metres,0),trails:retire}));
}catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
finally{client.release();await pool.end();}
