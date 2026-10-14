// Invoked by the headed, machine-authenticated browser acceptance journey.
import {spawnSync} from 'node:child_process';
const checks=[];
for(const file of ['scripts/tests/fresh-scan-reuse-postgis.mjs','scripts/tests/pipeline-runtime.mjs']){
 const r=spawnSync(process.execPath,['--import','tsx',file],{encoding:'utf8',env:process.env,timeout:180000,maxBuffer:8*1024**2});
 let result;try{result=JSON.parse(r.stdout);}catch{result={error:r.stderr.slice(-4000)||r.stdout.slice(-4000)};}
 if(r.status!==0||!result.passed){console.log(JSON.stringify({passed:false,checks,error:result}));process.exit(1);}
 checks.push(...result.checks);
}
if(process.env.TOPOMARE_PIPELINE_PLATFORM_ROOT){
 const r=spawnSync('sudo',['-n',process.execPath,'--test','ops/host-portability/test/pipeline.test.mjs','ops/host-portability/test/work-scheduler.test.mjs','ops/host-portability/test/pressure-cleanup.test.mjs','ops/host-portability/test/pressure-suspension.test.mjs'],
  {cwd:process.env.TOPOMARE_PIPELINE_PLATFORM_ROOT,encoding:'utf8',timeout:120000,maxBuffer:8*1024**2});
 if(r.status!==0){console.log(JSON.stringify({passed:false,checks,error:r.stdout.split(/\n(?=# Subtest)/).filter(block=>/\nnot ok /.test(block)).join('\n')+r.stderr.slice(-2000)}));process.exit(1);}
 checks.push({name:'existing-host-scheduler-and-pressure-regressions',passed:true,detail:r.stdout.split('\n').filter(l=>/^# (tests|pass|fail)/.test(l)).join('; ')});
}
console.log(JSON.stringify({passed:true,checks}));
