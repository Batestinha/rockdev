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
const ownedStatic=[],reports=[],failures=[];
const workers=Number(process.env.ROCKDEV_UI_WORKERS??2);assert([1,2].includes(workers),'Use one or two workspace browser workers');
const environment={...process.env,NODE_ENV:'production',NODE_OPTIONS:'--max-old-space-size=3072',ROCKDEV_FIXTURE_ROLE:'full',ROCKDEV_TEST_REQUIRE_FROZEN:'1',
  VITE_ROCKDEV_SHARED_APPROACHES_ENABLED:'true',VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED:'true'};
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
  await run(['node_modules/vitest/vitest.mjs','run','--config','apps/rockdev-web/vite.config.ts','--maxWorkers=1',
    'apps/rockdev-web/test/map-chrome.test.ts','apps/rockdev-web/test/workspace-map-layers.test.ts',
    'apps/rockdev-web/test/place-feed-updates.test.ts',
    'apps/rockdev-web/test/problem-characteristics.test.ts','apps/rockdev-web/test/scanning-plan-order.test.ts',
    'apps/rockdev-web/test/map-presentation.test.ts','apps/rockdev-web/test/map-control-preferences.test.ts',
    'apps/rockdev-web/test/map-hierarchy-context.test.ts','apps/rockdev-web/test/map-hits.test.ts',
    'apps/rockdev-web/test/map-hit-spatial.test.ts','apps/rockdev-web/test/maplibre-map-hits.test.ts',
    'apps/rockdev-web/test/maplibre-raster-recovery.test.ts','apps/rockdev-web/test/visible-tile-recovery.test.ts']);
  for(const enabled of [false,true]){
    const attempt=join(output,`offline-${enabled}`);await mkdir(attempt,{mode:0o700});
    const staticRoot=join(attempt,'static');ownedStatic.push(staticRoot);
    await writeFile(join(output,'owned-resources.json'),JSON.stringify({owner:'workspace-ui-regressions',transient:ownedStatic},null,2)+'\n');
    const env={...environment,VITE_ROCKDEV_OFFLINE_FIELD_ENABLED:String(enabled)};
    await run(['--import','tsx','scripts/tests/workspace-discovery-browser.mjs','build',attempt],env);
    const phases=[];
    const add=(mode,role='full')=>phases.push({mode,role,env:{...env,ROCKDEV_FIXTURE_ROLE:role}});
    // Every process owns its API fixture and browser profile. Share only the
    // frozen static build, with at most two browsers active on an 8 GiB host.
    // Finish all phases so one stale assertion cannot hide other regressions.
    for(const mode of enabled?['navigation','presentation']:['run','navigation','smoke','presentation','coverage','layout'])add(mode);
    add('regressions');
    // Coordinate details, land overlays and place creation rotted while outside the suite; run them once per suite.
    if(!enabled){add('role','admin');add('coordinates');add('creation');}
    add('phone','admin');
    for(const role of ['viewer','operator','admin'])add('journey',role);
    for(const role of ['viewer','operator','admin']){
      for(const mode of enabled?['phone']:['role','phone']){
        if(role==='admin')continue; // Both admin modes are already included.
        add(mode,role);
      }
    }
    for(let index=0;index<phases.length;index+=workers){
      const batch=phases.slice(index,index+workers);
      const results=await Promise.allSettled(batch.map(phase=>run(
        ['--import','tsx','scripts/tests/workspace-discovery-browser.mjs',phase.mode,attempt],phase.env)));
      for(let offset=0;offset<results.length;offset++)if(results[offset].status==='rejected')
        failures.push({offlineFieldEnabled:enabled,mode:batch[offset].mode,role:batch[offset].role,error:String(results[offset].reason)});
    }
    for(const name of await readdir(attempt))if(name.startsWith('browser-')){
      const path=join(attempt,name,'report.json'),report=JSON.parse(await readFile(path,'utf8'));
      assert(report.frozenSources&&!report.diagnosticOnly);
      reports.push({path,mode:report.mode,passed:report.passed,offlineFieldEnabled:enabled,role:report.fixtureRole,frozenSources:true,checks:report.checks.map(c=>c.name)});
    }
    await rm(staticRoot,{recursive:true,force:true});
  }
  await run(['--import','tsx','scripts/tests/scanning-plan-browser.mjs',join(output,'scanning-plan')]);
  const plan=JSON.parse(await readFile(join(output,'scanning-plan','proof.json'),'utf8'));
  assert(plan.checks.length>0);assert.deepEqual(plan.errors,[]);reports.push({path:join(output,'scanning-plan','proof.json'),
    scope:'Legacy scanning-plan component compatibility only; current manual-selection UI is covered by workspace regressions and phone checks.',checks:plan.checks});
  await run(['scripts/tests/search-area-overlays-browser.mjs']);
  await run(['scripts/tests/cesium-browser.mjs'],{...environment,CESIUM_AREA_OVERLAYS_ONLY:'1'});
  passed=failures.length===0;
}finally{
  for(const path of ownedStatic)await rm(path,{recursive:true,force:true});
  await writeFile(join(output,'summary.json'),JSON.stringify({passed,reports,failures,externalServices:false,staticBuildsRemoved:true},null,2)+'\n');
  console.log(JSON.stringify({passed,evidence:join(output,'summary.json')}));
}
if(!passed)process.exitCode=1;
