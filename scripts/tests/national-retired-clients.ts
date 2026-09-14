// Development regression: upgrade the actual retired-client state, then register
// field-v3 through the operator boundary. No production accounts or services.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {readMigrationFiles} from '../migration-files.js';
import {sqlForRunnerTransaction} from '../migration-transaction.js';
import {prepareActiveMerginLedgerFixture,finalizeMerginLedgerFixture} from '../../services/api/test/mergin-provisioning-ledger-fixture.js';
import type {DatabasePool} from '../../services/api/src/database.js';
import {MerginPollerService} from '../../services/api/src/rockdev/mergin-poller-service.js';
const {seedHistoricalEvidence,historicalEvidence,rejected}=await import(new URL('./current-place-workflows-fixture.mjs',import.meta.url).href);
const {verifyActiveClientRetirement}=await import(new URL('./active-client-retirement-fixture.mjs',import.meta.url).href);

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE,output=process.env.ROCKDEV_NATIONAL_TEST_REPORT;
if(!file||!output?.startsWith('/'))throw new Error('owned local fixture and absolute report required');
const url=new URL((await readFile(file,'utf8')).trim());
assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,'55437');assert.equal(url.pathname,'/rockdev');
const name='national_retired_'+Date.now().toString(36),admin=new pg.Client({connectionString:new URL('/postgres',url).toString()});
await admin.connect();await admin.query(`CREATE DATABASE ${name} OWNER rockdev_owner`);
const connect=async()=>{const c=new pg.Client({connectionString:new URL('/'+name,url).toString()});await c.connect();return c;};
// This regression reproduces the retired-client guard immediately before 080.
// Later append-only migrations must not move that reproduction boundary.
const c=await connect(),migrations=(await readMigrationFiles()).filter(m=>m.version<='080_national_active_client_guard.sql'),checks:string[]=[];
const pool={query:(...args:Parameters<typeof c.query>)=>c.query(...args),connect:async()=>({query:(...args:Parameters<typeof c.query>)=>c.query(...args),release(){}})} as unknown as DatabasePool;
async function migrate(selected:typeof migrations){for(const m of selected){await c.query('BEGIN');try{
  await c.query(sqlForRunnerTransaction(m.version,m.sql));await c.query('INSERT INTO rockdev.schema_migrations(version,sha256) VALUES($1,$2)',[m.version,m.sha256]);await c.query('COMMIT');
}catch(e){await c.query('ROLLBACK');throw e;}}}
try {
  await c.query('CREATE SCHEMA rockdev;CREATE TABLE rockdev.schema_migrations(version text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp())');
  const split=migrations.findIndex(m=>m.version.startsWith('048_')),national=migrations.findIndex(m=>m.version.startsWith('059_'));
  await migrate(migrations.slice(0,split));const fixture=await seedHistoricalEvidence(c);
  await migrate(migrations.slice(split,national));await verifyActiveClientRetirement(c,fixture,checks,connect);
  const fence=(await c.query('SELECT retirement_id FROM rockdev.active_client_retirement_fence')).rows;
  assert.ok(fence[0].retirement_id);
  await migrate(migrations.slice(national,-1));assert.equal(migrations.at(-1)!.version,'080_national_active_client_guard.sql');
  const ledger=(await c.query('SELECT version,sha256 FROM rockdev.schema_migrations ORDER BY version')).rows;
  const actor=fixture.actor,writer=randomUUID(),upstream=randomUUID(),project='rockdev-field-v3';
  await c.query('SET ROLE rockdev_operator');
  const intent=await prepareActiveMerginLedgerFixture(pool,{providerNamespace:'workflow-test',workspaceName:'topomare',actorUserId:actor,
    accounts:[{userId:writer,upstreamUserId:102,credentialSecretRef:'secret://workflow-test/national-account'}],
    projects:[{projectId:project,upstreamProjectId:upstream,projectPath:'topomare/rockdev-field-v3',fieldSchemaVersion:'rockdev-field-v3',creatorUpstreamUserId:102,memberships:[{userId:writer,upstreamUserId:102,role:'writer'}]}]});
  await c.query('RESET ROLE');const evidence=await historicalEvidence(c);
  await c.query('BEGIN');await c.query('SET LOCAL ROLE rockdev_operator');
  const registration="SELECT rockdev.register_mergin_project($1,'workflow-test',$2,'topomare/rockdev-field-v3','rockdev-field-v3',$3,$4,false)";
  const parameters=[project,upstream,actor,intent.projectCreateOperations.get(project)];
  await rejected(c,registration,parameters,/retired Rockdev client write/u);
  await c.query('RESET ROLE');await c.query(migrations.at(-1)!.sql);
  assert.deepEqual((await c.query('SELECT retirement_id FROM rockdev.active_client_retirement_fence')).rows,fence);
  assert.deepEqual((await c.query('SELECT version,sha256 FROM rockdev.schema_migrations ORDER BY version')).rows,ledger);
  // Isolate the upgrade's evidence check from the following legitimate writes.
  const beforeGuard=await historicalEvidence(c);
  await c.query(migrations.at(-1)!.sql);assert.deepEqual(await historicalEvidence(c),beforeGuard);
  await c.query('SET LOCAL ROLE rockdev_operator');
  await c.query("SELECT rockdev.apply_mergin_account_projection($1,'workflow-test',102,'secret://workflow-test/national-account',$2,$3)",[writer,actor,intent.accountCreateOperations.get(writer)]);
  await c.query(registration,parameters);
  await c.query("SELECT rockdev.apply_mergin_project_membership($1,$2,102,'writer',$3,$4)",[project,writer,actor,intent.membershipGrantOperations.get(`${project}:${writer}`)]);
  await c.query('SELECT rockdev.activate_mergin_project($1,$2)',[project,actor]);
  await finalizeMerginLedgerFixture(pool,intent.runId,actor);await c.query('RESET ROLE');
  checks.push('reproduced field-v3 rejection after real retirement; migration permits operator registration, membership and activation');
  await c.query('SET LOCAL ROLE rockdev_mergin_worker');
  const polled:string[]=[];
  const poller=new MerginPollerService(pool,{reconcileNext:async projectId=>{
    polled.push(projectId);
    const version=(await c.query('SELECT last_reconciled_version+1 AS next FROM rockdev.mergin_projects WHERE id=$1',[projectId])).rows[0].next;
    return {status:'UP_TO_DATE',projectId,projectVersion:Number(version),changeCount:0,appliedCount:0,quarantinedCount:0};
  }},{providerNamespace:'workflow-test',workerInstanceId:'national-retirement-test'});
  const cycle=await poller.runCycle();assert.equal(cycle.selectedProjects,2);
  assert.deepEqual(polled.sort(),['rockdev-field-v2','rockdev-field-v3']);
  assert.ok(cycle.projectResults.every(p=>p.status==='UP_TO_DATE'));
  await c.query('RESET ROLE');checks.push('restricted intake worker polls both enabled field-v2 and field-v3 projects after retirement');
  await c.query('CREATE TABLE rockdev.national_retirement_version_fixture(field_schema_version text,sync_schema_version integer,project_id text)');
  for(const [column,argument,accepted,denied] of [
    ['field_schema_version',"'FIELD_SCHEMA'",['rockdev-field-v2','rockdev-field-v3'],['rockdev-field-v1','unknown',null]],
    ['sync_schema_version',"'SYNC'",[3,4],[1,2,5,null]],
    ['project_id',"'PROJECT','project_id'",['rockdev-field-v2','rockdev-field-v3'],[]],
  ] as const){
    await c.query(`CREATE TRIGGER fixture_guard BEFORE INSERT OR UPDATE OR DELETE ON rockdev.national_retirement_version_fixture FOR EACH ROW EXECUTE FUNCTION rockdev.guard_active_client_write(${argument})`);
    for(const version of accepted)await c.query(`INSERT INTO rockdev.national_retirement_version_fixture(${column}) VALUES($1)`,[version]);
    for(const version of denied)await rejected(c,`INSERT INTO rockdev.national_retirement_version_fixture(${column}) VALUES($1)`,[version],/retired Rockdev client write/u);
    await c.query('DELETE FROM rockdev.national_retirement_version_fixture');await c.query('DROP TRIGGER fixture_guard ON rockdev.national_retirement_version_fixture');
  }
  await rejected(c,"INSERT INTO rockdev.intake_batches(field_schema_version) VALUES('rockdev-field-v1')",[],/retired Rockdev client write/u);
  await rejected(c,'UPDATE rockdev.active_client_retirement_fence SET retirement_id=NULL',[],/cannot be reset or removed/u);
  await rejected(c,'INSERT INTO rockdev.areas DEFAULT VALUES',[],/retired Rockdev client write/u);
  const acl=(await c.query("SELECT count(*)::int n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE n.nspname='rockdev' AND a.grantee=0 AND a.privilege_type='EXECUTE'")).rows[0];
  assert.equal(acl.n,0);await c.query('ROLLBACK');
  assert.deepEqual(await historicalEvidence(c),evidence);checks.push('field-v2/v3 and offline-v3/v4 allowed; legacy/unknown/null inputs, old Areas and fence reset remain blocked; rollback preserves history');
  const report={passed:true,database:name,target:migrations.at(-1)!.version,checks};
  await writeFile(output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify(report));
}finally{await c.query('ROLLBACK').catch(()=>{});await c.end();await admin.end();}
