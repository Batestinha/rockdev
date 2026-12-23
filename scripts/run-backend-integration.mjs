import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import pg from 'pg';
import {discoverIntegrationFixtures,selectIntegrationFixtures,verifyIntegrationReport,isolatedDatabaseUrl} from './lib/backend-integration.mjs';

const root=resolve(import.meta.dirname,'..');
const startedAt=new Date().toISOString();
const sourceCommit=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).stdout?.trim();
const workingTreeDirty=Boolean(spawnSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).stdout?.trim());
const scripted=[
  'scripts/tests/path-network-postgres.ts', // includes the path/OSM lifecycle fixture
  'scripts/tests/osm-origin-postgres.ts',
  'scripts/tests/dataset-refresh-postgres.ts',
  'scripts/tests/dataset-refresh-geographic-postgres.ts',
  'services/api/test/catalog-source-import.postgres.ts',
];
const available=[...await discoverIntegrationFixtures(root),...scripted];
const selected=selectIntegrationFixtures(available,process.env.ROCKDEV_INTEGRATION_FIXTURE_FILTER,
  process.env.ROCKDEV_INTEGRATION_REQUIRE_FULL==='1');
const url=isolatedDatabaseUrl();
url.pathname='/postgres';
const admin=new pg.Client({connectionString:url.href});
const reports=await mkdtemp(join(tmpdir(),'rockdev-backend-reports-'));
console.info(JSON.stringify({owner:'backend-qualification',reports,removalCondition:'runner finally'}));
const results=[];
try {
  await admin.connect();
  for(const [index,file] of selected.entries()) {
    console.info(`\nBackend fixture ${index+1}/${selected.length}: ${file}`);
    // Every file gets committed isolation, including immutable worker receipts.
    await admin.query('DROP DATABASE rockdev WITH (FORCE)');
    // Queue admission constructs its own minimal durable schema. Never run
    // that fixture against the migrated database or an inherited test URL.
    const queue=file==='services/api/test/source-topo-queue.integration.test.ts';
    const template=queue?'template0':file.endsWith('scanning-selections-upgrade.integration.test.ts')?
      'rockdev_integration_upgrade_267':file.endsWith('legacy-sector-approaches.integration.test.ts')?
      'rockdev_integration_upgrade_247':'rockdev_integration_template';
    await admin.query(`CREATE DATABASE rockdev OWNER rockdev_owner TEMPLATE ${template}`);
    await admin.query("ALTER DATABASE rockdev SET statement_timeout='300s'");
    await admin.query('REVOKE CONNECT, CREATE, TEMPORARY ON DATABASE rockdev FROM PUBLIC');
    await admin.query(`GRANT CONNECT ON DATABASE rockdev TO rockdev_api,rockdev_operator,
      rockdev_media_retention_worker,rockdev_map_pack_worker,rockdev_mergin_worker,
      rockdev_mergin_attachment_worker,rockdev_drawpile_worker,rockdev_drawpile_export_worker,rockdev_recording_provider`);
    const report=join(reports,`${index}.json`);
    const isScript=scripted.includes(file);
    const cwd=isScript||file.startsWith('scripts/')?root:join(root,file.split('/').slice(0,2).join('/'));
    const relative=file.startsWith('scripts/')?file:file.split('/').slice(2).join('/');
    const args=isScript?['--import','tsx',file]:[
      join(root,'node_modules/vitest/vitest.mjs'),'run','--no-file-parallelism','--allowOnly=false',
      '--reporter=default','--reporter=json',`--outputFile.json=${report}`,relative,
    ];
    const env=queue?{...process.env,ROCKDEV_TOPO_QUEUE_TEST_DATABASE_URL:isolatedDatabaseUrl().href}:process.env;
    const run=spawnSync(process.execPath,args,{cwd,env,stdio:'inherit',timeout:15*60_000});
    let tests=0,passedTests=0,failedTests=0,skippedTests=0,error,failures=[];
    try {
      if(!isScript) {
        const parsed=JSON.parse(await readFile(report,'utf8'));
        tests=parsed.numTotalTests;passedTests=parsed.numPassedTests;failedTests=parsed.numFailedTests;
        skippedTests=(parsed.numPendingTests??0)+(parsed.numTodoTests??0);
        failures=parsed.testResults.flatMap(suite=>suite.assertionResults??[])
          .filter(test=>test.status!=='passed').map(test=>({name:test.fullName,status:test.status,
            messages:(test.failureMessages??[]).map(message=>message.slice(0,4000))}));
        verifyIntegrationReport(parsed);
      }
      if(run.error||run.status!==0) throw Error(run.error?.message??`Exit ${run.status}, signal ${run.signal}`);
    } catch(cause) {error=String(cause);console.error(`${file}: ${error}`);}
    results.push({file,status:error?'failed':'passed',...(isScript?{kind:'assertion-script'}:
      {tests,passedTests,failedTests,skippedTests}),...(error?{error,failures}:{})});
  }
} finally {
  await admin.end();
  await rm(reports,{recursive:true,force:true});
  const receipt={schemaVersion:1,startedAt,completedAt:new Date().toISOString(),sourceCommit,workingTreeDirty,
    nodeVersion:process.version,postgresImage:process.env.ROCKDEV_TEST_POSTGRES_IMAGE,
    scope:process.env.ROCKDEV_INTEGRATION_FIXTURE_FILTER?'filtered':'full',
    qualified:!process.env.ROCKDEV_INTEGRATION_FIXTURE_FILTER&&results.length===available.length&&results.every(r=>r.status==='passed'),
    discovered:available.length,executed:results.length,passed:results.filter(r=>r.status==='passed').length,
    tests:results.reduce((sum,r)=>sum+(r.tests??0),0),
    passedTests:results.reduce((sum,r)=>sum+(r.passedTests??0),0),
    failedTests:results.reduce((sum,r)=>sum+(r.failedTests??0),0),
    skippedTests:results.reduce((sum,r)=>sum+(r.skippedTests??0),0),results};
  console.info(JSON.stringify(receipt,null,2));
  if(process.env.ROCKDEV_INTEGRATION_REPORT_FILE) await writeFile(process.env.ROCKDEV_INTEGRATION_REPORT_FILE,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
}
if(results.length!==selected.length||results.some(result=>result.status!=='passed')) process.exitCode=1;
