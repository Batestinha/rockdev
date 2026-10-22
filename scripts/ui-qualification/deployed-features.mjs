// Focused entry point for the deployed-feature journeys also run by real-api.mjs
// in the UI qualification matrix. Supply a production build and a NEW evidence directory.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {deployedFeatureSteps} from './deployed-feature-checks.mjs';

const [buildArg,outputArg]=process.argv.slice(2);
assert(buildArg&&outputArg,'Usage: npm run test:deployed-e2e -- /absolute/production-build /absolute/new-evidence-directory');
const build=resolve(buildArg),output=resolve(outputArg);
await readFile(join(build,'index.html'));
await mkdir(output,{mode:0o700});
const scratch=await mkdtemp(join(tmpdir(),'rockdev-deployed-e2e-'));
console.log(JSON.stringify({owner:'rockdev-deployed-e2e',scratch,removalCondition:'finally after test processes exit'}));
const results=[];
const run=async(name,args,env)=>{
  const code=await new Promise((done,reject)=>{
    const child=spawn(process.execPath,args,{stdio:'inherit',env});
    child.once('error',reject);child.once('exit',(code,signal)=>done(code??signal));
  });
  results.push({name,code});
};
try{
  const env={...process.env,UI_QUAL_STEPS:[...deployedFeatureSteps,'activity-opens-and-resumes-current-selection-queue'].join(',')};
  await run('production-browser-api-postgis',['scripts/ui-qualification/with-database.mjs',join(scratch,'database'),
    'scripts/ui-qualification/real-api.mjs',build,join(output,'app')],env);
  for(const engine of (env.UI_QUAL_ENGINES??'chromium,firefox,webkit').split(','))
    await run('startup-storage-'+engine,['apps/rockdev-web/test/startup-storage-browser.mjs'],
      {...env,ROCKDEV_PRODUCTION_BUILD:build,ROCKDEV_TEST_BROWSER:engine});
}finally{
  const receipt=join(scratch,'database','resources.json');
  const cleanup=JSON.parse(await readFile(receipt,'utf8').catch(()=>'{"containerCreated":false}'));
  if(cleanup.containerCreated&&!cleanup.containerRemoved)
    await run('database-cleanup',['scripts/ui-qualification/cleanup-database.mjs',receipt],process.env);
  const finalCleanup=JSON.parse(await readFile(receipt,'utf8').catch(()=>JSON.stringify(cleanup)));
  await writeFile(join(output,'summary.json'),JSON.stringify({passed:results.length>0&&results.every(r=>r.code===0),
    results,database:finalCleanup,evidenceRemovalCondition:'Remove this evidence directory after review'},null,2)+'\n');
  // Keep a failed cleanup receipt so the exact resource can still be recovered.
  if(!finalCleanup.containerCreated||finalCleanup.containerRemoved)await rm(scratch,{recursive:true,force:true});
  else {console.error('Database cleanup incomplete; retained exact receipt: '+receipt);process.exitCode=1;}
}
if(results.some(r=>r.code!==0))process.exitCode=1;
