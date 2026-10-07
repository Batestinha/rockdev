// Run from the repository root with a NEW absolute evidence directory.
// All API/provider responses are local fixtures; no accounts or production services.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';

const output=process.argv[2];
assert(output&&isAbsolute(output),'Usage: npm run test:workspace-ui-regressions -- /absolute/new-proof-directory');
const repository=resolve(import.meta.dirname,'../..');
await mkdir(output,{mode:0o700}); // Do not adopt or overwrite another run's resources.
const ownedStatic=[],reports=[];
const environment={...process.env,NODE_ENV:'production',NODE_OPTIONS:'--max-old-space-size=1536',ROCKDEV_FIXTURE_ROLE:'full'};
const run=(args,env=environment)=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,args,{cwd:repository,env,stdio:'inherit'});
  child.once('error',reject);
  child.once('exit',(code,signal)=>code===0?resolve():reject(Error(`Regression phase failed (${code??signal}): ${args.join(' ')}`)));
});
let passed=false;
try{
  // Package exports point at dist/, including in the Node-side API fixtures.
  // Build these sequentially so a fresh npm ci is sufficient to run the suite.
  for(const name of ['contracts','web-ui'])await run(['node_modules/typescript/bin/tsc','-p',`packages/${name}/tsconfig.json`]);
  await run(['node_modules/vitest/vitest.mjs','run','--maxWorkers=1',
    'apps/rockdev-web/test/map-chrome.test.ts','apps/rockdev-web/test/workspace-map-layers.test.ts',
    'apps/rockdev-web/test/problem-characteristics.test.ts','apps/rockdev-web/test/scanning-plan-order.test.ts']);
  for(const enabled of [false,true]){
    const attempt=join(output,`offline-${enabled}`);await mkdir(attempt,{mode:0o700});
    const staticRoot=join(attempt,'static');ownedStatic.push(staticRoot);
    await writeFile(join(output,'owned-resources.json'),JSON.stringify({owner:'workspace-ui-regressions',transient:ownedStatic},null,2)+'\n');
    const env={...environment,VITE_ROCKDEV_OFFLINE_FIELD_ENABLED:String(enabled)};
    await run(['--import','tsx','scripts/tests/workspace-discovery-browser.mjs','build',attempt],env);
    await run(['--import','tsx','scripts/tests/workspace-discovery-browser.mjs','regressions',attempt],env);
    for(const name of await readdir(attempt))if(name.startsWith('browser-')){
      const path=join(attempt,name,'report.json'),report=JSON.parse(await readFile(path,'utf8'));
      assert(report.passed);reports.push({path,offlineFieldEnabled:enabled,checks:report.checks.map(c=>c.name)});
    }
    await rm(staticRoot,{recursive:true,force:true});
  }
  await run(['--import','tsx','scripts/tests/scanning-plan-browser.mjs',join(output,'scanning-plan')]);
  const plan=JSON.parse(await readFile(join(output,'scanning-plan','proof.json'),'utf8'));
  assert(plan.checks.length>0);assert.deepEqual(plan.errors,[]);reports.push({path:join(output,'scanning-plan','proof.json'),checks:plan.checks});
  passed=true;
}finally{
  for(const path of ownedStatic)await rm(path,{recursive:true,force:true});
  await writeFile(join(output,'summary.json'),JSON.stringify({passed,reports,externalServices:false,staticBuildsRemoved:true},null,2)+'\n');
  console.log(JSON.stringify({passed,evidence:join(output,'summary.json')}));
}
