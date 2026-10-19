// Current-schema database owner/role boundary is supplied by with-database.mjs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
const [build,outputArgument]=process.argv.slice(2),output=resolve(outputArgument??'');
assert(build&&outputArgument&&process.env.ROCKDEV_DATABASE_URL_FILE);
await mkdir(output,{mode:0o700});
const results=[];
for(const [name,args] of [
  ['notification-links',['node_modules/vitest/vitest.mjs','run','--maxWorkers=1',
    'services/api/test/scanning-selections.integration.test.ts','--testNamePattern','reorders with stale-state protection']],
  ['browser-api',['--import','tsx','scripts/ui-qualification/real-api.mjs',build,join(output,'browser-api')]],
]){
  const code=await new Promise((done,reject)=>{
    const child=spawn(process.execPath,args,{stdio:'inherit',env:{...process.env,
      ROCKDEV_DISCOVERY_TEST_DATABASE_FILE:process.env.ROCKDEV_DATABASE_URL_FILE}});
    child.once('error',reject);child.once('exit',done);
  });
  results.push({name,code});
}
await writeFile(join(output,'summary.json'),JSON.stringify({results},null,2)+'\n');
if(results.some(r=>r.code!==0))process.exitCode=1;
