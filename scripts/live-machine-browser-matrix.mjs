// Run only with an explicitly commissioned machine cohort and a private,
// operator-owned pre-case hook that renews its lease. Never uses human sessions.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdir,readFile,stat,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {cesiumAcceptanceCases,summarizeCesiumMatrix,validateCesiumCase} from './tests/cesium-acceptance-matrix.mjs';
import {googleAcceptanceCases,summarizeGoogleMatrix,validateGoogleCase} from './lib/google-acceptance-matrix.mjs';

process.umask(0o077);const args={};
assert.equal((process.argv.length-2)%2,0);
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/u,'');
  assert(['credentials','output','before-case','source-commit','provider'].includes(key)&&!args[key]);args[key]=process.argv[i+1];}
const provider=args.provider??'cesium-ion';assert(['cesium-ion','google-maps'].includes(provider));
const cases=provider==='google-maps'?googleAcceptanceCases:cesiumAcceptanceCases;
const validate=provider==='google-maps'?validateGoogleCase:validateCesiumCase;
const summarize=provider==='google-maps'?summarizeGoogleMatrix:summarizeCesiumMatrix;
const runner=provider==='google-maps'?'scripts/live-google-browser-acceptance.mjs':'scripts/live-machine-browser-smoke.mjs';
for(const key of ['credentials','output','before-case'])assert(args[key]===resolve(args[key]));
assert(/^[a-f0-9]{40}$/u.test(args['source-commit']));
const runnerCommit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim(),'',
  'Acceptance requires a frozen, clean test-runner commit');
const hook=await stat(args['before-case']);assert(hook.isFile()&&hook.uid===process.getuid()&&(hook.mode&0o022)===0);
await mkdir(args.output,{mode:0o700});
const reports={},attempted=[];
const run=(command,argv,log)=>new Promise((resolve,reject)=>{
  const output=createWriteStream(log,{flags:'wx',mode:0o600}),child=spawn(command,argv,{stdio:['ignore','pipe','pipe'],
    env:{...process.env,ROCKDEV_ACCEPTANCE_COMMIT:args['source-commit'],ROCKDEV_TEST_GPU:'hardware',ROCKDEV_BROWSER_HEADED:'1'}});
  child.stdout.pipe(output,{end:false});child.stderr.pipe(output,{end:false});
  const deadline=setTimeout(()=>child.kill('SIGTERM'),12*60*1000);
  child.once('error',error=>{clearTimeout(deadline);output.end();reject(error);});
  child.once('close',code=>{clearTimeout(deadline);output.end();resolve(code);});
});
try{
  for(const item of cases()){
    assert(attempted.length<24);console.log(JSON.stringify({starting:item.id,suite:item.suite,maximumAdmissions:24}));
    const hookCode=await run(args['before-case'],[item.id],join(args.output,item.id+'-lease.log'));
    assert.equal(hookCode,0,'Machine lease preflight failed; no browser admitted');
    attempted.push(item.id);await writeFile(join(args.output,'attempts.json'),JSON.stringify(attempted,null,2)+'\n');
    const folder=join(args.output,item.id);
    await run(process.execPath,[runner,'--credentials',args.credentials,'--output',folder,
      '--browser',item.browser,'--role',item.role,'--mobile',String(item.mobile),'--camera',item.camera,'--suite',item.suite],join(args.output,item.id+'.log'));
    reports[item.id]=JSON.parse(await readFile(join(folder,'report.json'),'utf8'));
    // Stop on the first red candidate rather than spending the remaining live
    // budget on a build already known not to qualify. Missing cases remain red.
    validate(item,reports[item.id],args['source-commit'],runnerCommit);
  }
}catch(error){console.log(JSON.stringify({stopped:true,error:error.message.slice(0,500)}));process.exitCode=1;}
finally{const summary=summarize(reports,args['source-commit'],runnerCommit);
  await writeFile(join(args.output,'matrix.json'),JSON.stringify({...summary,attempted},null,2)+'\n');
  console.log(JSON.stringify(summary));if(!summary.accepted)process.exitCode=1;}
