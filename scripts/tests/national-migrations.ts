// Explicit development acceptance on the owned loopback PostgreSQL fixture.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import pg from 'pg';
import assert from 'node:assert/strict';
import {readMigrationFiles} from '../migration-files.js';
import {sqlForRunnerTransaction} from '../migration-transaction.js';
const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE,output=process.env.ROCKDEV_NATIONAL_TEST_REPORT;
if(!file||!output?.startsWith('/'))throw new Error('owned fixture database and absolute new report required');
const url=new URL((await readFile(file,'utf8')).trim());if(url.hostname!=='127.0.0.1'||url.port!=='55437'||url.pathname!=='/rockdev')throw new Error('isolated loopback fixture required');
const {seedHistoricalEvidence}=await import(new URL('./current-place-workflows-fixture.mjs',import.meta.url).href);
const suffix=Date.now().toString(36),names=[`national_fresh_${suffix}`,`national_upgrade_${suffix}`],clients:pg.Client[]=[];
const admin=new pg.Client({connectionString:new URL('/postgres',url).toString()});await admin.connect();
const migrations=await readMigrationFiles(),checks:string[]=[];
async function migrate(client:pg.Client,selected:typeof migrations){
  await client.query(`CREATE SCHEMA IF NOT EXISTS rockdev;CREATE TABLE IF NOT EXISTS rockdev.schema_migrations(version text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
  for(const m of selected){await client.query('BEGIN');try{await client.query(sqlForRunnerTransaction(m.version,m.sql));await client.query('INSERT INTO rockdev.schema_migrations(version,sha256) VALUES($1,$2)',[m.version,m.sha256]);await client.query('COMMIT');}catch(e){await client.query('ROLLBACK');throw e;}}
}
try{
  for(const name of names){await admin.query(`CREATE DATABASE ${name} OWNER rockdev_owner`);const c=new pg.Client({connectionString:new URL('/'+name,url).toString()});await c.connect();clients.push(c);}
  await migrate(clients[0]!,migrations);checks.push('all migrations apply to a fresh database');
  const split=migrations.findIndex(m=>m.version==='048_current_place_workflows.sql'),national=migrations.findIndex(m=>m.version==='059_national_coverage.sql');
  await migrate(clients[1]!,migrations.slice(0,split));await seedHistoricalEvidence(clients[1]);await migrate(clients[1]!,migrations.slice(split,national));
  const columns=new Map<string,string[]>();
  for(const table of ['detector_candidate_reviews_v4','detector_resolved_labels_v4','place_actions','media_blobs','detector_evidence_photos','intake_batches','audit_events','outbox']){
    const r=await clients[1]!.query<{column_name:string}>('SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position',['rockdev',table]);
    assert.ok(r.rows.every(r=>/^[a-z_][a-z0-9_]*$/.test(r.column_name)));columns.set(table,r.rows.map(r=>r.column_name));
  }
  const evidence=async()=>{const result:Record<string,string>={};for(const [table,names] of columns){
    const r=await clients[1]!.query(`SELECT COALESCE(jsonb_agg(to_jsonb(q) ORDER BY to_jsonb(q)::text),'[]')::text evidence FROM (SELECT ${names.join(',')} FROM rockdev.${table}) q`);
    result[table]=createHash('sha256').update(r.rows[0].evidence).digest('hex');}return result;};
  const before=await evidence();await migrate(clients[1]!,migrations.slice(national));assert.deepEqual(await evidence(),before);
  checks.push('populated production-058 upgrade retains historical reviews, media, native provenance, audit and outbox bytes');
  for(const c of clients){const ledger=await c.query('SELECT version,sha256 FROM rockdev.schema_migrations ORDER BY version');assert.deepEqual(new Map(ledger.rows.map(r=>[r.version,r.sha256])),new Map(migrations.map(m=>[m.version,m.sha256])));
    for(const role of ['rockdev_api','rockdev_operator','rockdev_map_pack_worker']) {
      assert.equal((await c.query('SELECT rolname FROM pg_roles WHERE rolname=$1',[role])).rowCount,1);
      const rows=await c.query("SELECT table_name,privilege_type FROM information_schema.role_table_grants WHERE grantee=$1 AND table_schema='rockdev' AND table_name LIKE 'national_%' AND privilege_type IN ('DELETE','TRUNCATE')",[role]);assert.deepEqual(rows.rows,role==='rockdev_api'?[{table_name:'national_tile_cache',privilege_type:'DELETE'}]:[]);
    }
  }
  checks.push('migration ledger digests match; runtime roles cannot delete national evidence');
  await writeFile(output,JSON.stringify({passed:true,databases:names,migrations:migrations.length,target:migrations.at(-1)!.version,historicalEvidenceSha256:createHash('sha256').update(JSON.stringify(before)).digest('hex'),checks},null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({passed:true,databases:names,migrations:migrations.length,checks}));
}finally{for(const c of clients)await c.end();await admin.end();}
