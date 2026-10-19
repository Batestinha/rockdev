import {spawnSync} from 'node:child_process';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {discoverUnitFixtures} from './lib/backend-integration.mjs';

const root=resolve(import.meta.dirname,'..'),reports=await mkdtemp(join(tmpdir(),'rockdev-backend-unit-'));
console.info(JSON.stringify({owner:'backend-unit',reports,removalCondition:'finally'}));
const results=[];
try {
  const directories=new Set((await discoverUnitFixtures(root)).map(file=>file.split('/').slice(0,2).join('/')));
  for(const category of ['packages','services']) for(const name of (await readdir(join(root,category))).sort()) {
    const cwd=join(root,category,name);
    let manifest;
    try {manifest=JSON.parse(await readFile(join(cwd,'package.json'),'utf8'));}
    catch(error) {if(error.code==='ENOENT')continue;throw error;}
    if(!directories.has(`${category}/${name}`)) {
      results.push({workspace:manifest.name,status:'no-unit-tests',tests:0,passed:0,failed:0,skipped:0});
      continue;
    }
    const report=join(reports,`${category}-${name}.json`);
    // Preserve workspace CWD: TLS fixtures and native runtime manifests depend on it.
    const options=['--exclude','**/*.integration.test.*','--exclude','**/*.postgis.test.*',
      '--maxWorkers=2','--allowOnly=false','--reporter=default','--reporter=json',`--outputFile.json=${report}`];
    const run=manifest.scripts?.test?spawnSync('npm',['run','test','--',...options],{cwd,stdio:'inherit',timeout:15*60_000}):
      spawnSync(process.execPath,[join(root,'node_modules/vitest/vitest.mjs'),'run',...options],{cwd,stdio:'inherit',timeout:15*60_000});
    let counts={};
    try {const r=JSON.parse(await readFile(report,'utf8'));counts={tests:r.numTotalTests,passed:r.numPassedTests,
      failed:r.numFailedTests,skipped:(r.numPendingTests??0)+(r.numTodoTests??0)};} catch {}
    results.push({workspace:manifest.name,status:run.status===0?'passed':'failed',...counts});
  }
} finally {
  await rm(reports,{recursive:true,force:true});
  console.info(JSON.stringify({scope:'backend-unit',results},null,2));
  if(process.env.ROCKDEV_BACKEND_UNIT_REPORT_FILE) await writeFile(process.env.ROCKDEV_BACKEND_UNIT_REPORT_FILE,
    JSON.stringify({scope:'backend-unit',results},null,2)+'\n',{flag:'wx'});
}
if(results.some(result=>result.status==='failed')) process.exitCode=1;
