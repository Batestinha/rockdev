import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,writeFile,chmod,stat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {PipelineIoGate} from '../../packages/contracts/src/pipeline-io.ts';
import {RawFileHasher,verifyRawFile,saveRawRecord} from '../../packages/contracts/src/native-file.ts';
import {scrubRaw} from '../../services/dgt-acquisition-agent/src/raw-scrub.ts';
const checks=[],check=(name,passed)=>{checks.push({name,passed:!!passed});assert(passed,name);};
const root=await mkdtemp(join(tmpdir(),'rockdev-pipeline-fixture-'));
try{
 let now=10000,pressure=0,missing=false;
 const gate=new PipelineIoGate(undefined,()=>now,()=>{if(missing)throw Error('Telemetry missing');return 'full avg10='+pressure+' avg60=0 avg300=0 total=0';});
 const sample=n=>{pressure=n;now+=5000;return [gate.allowed('download'),gate.allowed('bulk')];};
 check('download-yields-before-decoder',JSON.stringify(sample(6))==='[false,true]');
 check('decoder-yields-at-bulk-pressure',JSON.stringify(sample(11))==='[false,false]');
 for(let i=0;i<3;i++)check('recovery-needs-sustained-low-pressure-'+i,!sample(1)[0]);
 check('sustained-recovery-resumes-both',sample(1).every(Boolean));
 missing=true;check('missing-telemetry-fails-closed',sample(0).every(v=>!v));
 let expires=now+12000;
 const controlled=new PipelineIoGate('/fixture/control',()=>now,()=>JSON.stringify({expiresAtMs:expires,downloadAllowed:true,bulkAllowed:true}));
 check('fresh-controller-allows-work',controlled.allowed('download'));now+=13000;
 check('stale-controller-stops-work',!controlled.allowed('bulk'));
 const data=Buffer.alloc(131072,37),h=new RawFileHasher();h.update(data.subarray(0,512));h.update(data.subarray(512));const hash=h.finish();
 check('streaming-hash-is-exact',hash.sha256===createHash('sha256').update(data).digest('hex'));
 const dir=join(root,'objects','sha256',hash.sha256.slice(0,2));await mkdir(dir,{recursive:true,mode:0o700});
 const file=join(dir,hash.sha256),records=join(root,'objects','verification');await writeFile(file,data,{mode:0o400});
 let bytes=0;const first=await verifyRawFile(file,hash,{recordDirectories:[],writeDirectory:records,onRead:n=>bytes+=n});
 check('legacy-input-is-verified-once',!first.reused&&bytes===data.length);
 const second=await verifyRawFile(file,hash,{recordDirectories:[records],onRead:()=>{throw Error('Unexpected reread');}});
 check('unchanged-inode-needs-no-content-reread',second.reused);
 const work={contract:'topomare.rockdev.raw-scrub.v1',leaseId:'82e28a13-7993-4d5f-8c46-5c0834e41d89',record:first.record,nextChunk:0};
 const paused=await scrubRaw(root,work,()=>true);check('scrub-yield-preserves-exact-cursor',paused.outcome==='CHECKPOINT'&&paused.nextChunk===0);
 const verified=await scrubRaw(root,work,()=>false);check('scrub-validates-chunks',verified.outcome==='VERIFIED'&&verified.nextChunk===1);
 await chmod(file,0o600);await writeFile(file,Buffer.alloc(data.length,38));await chmod(file,0o400);
 const corrupt=await scrubRaw(root,work,()=>false);check('changed-file-is-quarantined',corrupt.outcome==='CORRUPT'&&
  await stat(join(root,'quarantine',hash.sha256+'.'+work.leaseId)).then(()=>true));
 if(process.env.TOPOMARE_PIPELINE_PLATFORM_ROOT){
  const base=process.env.TOPOMARE_PIPELINE_PLATFORM_ROOT;
  const {PipelinePressure}=await import(base+'/ops/host-portability/work-pipeline.mjs');
  const {inspectRockdevHotSource}=await import(base+'/ops/host-portability/work-execution-readiness.mjs');
  const c=new PipelinePressure();check('host-controller-throttles-download-first',!c.sample(5).downloadAllowed&&c.bulkAllowed);
  check('host-controller-fails-closed',!c.sample(NaN).bulkAllowed);
  for(let i=0;i<4;i++)c.sample(1);check('host-controller-recovers-with-hysteresis',c.bulkAllowed&&c.downloadAllowed);
  const name='topomare-rockdev-dgt-acquisition-data-v3',profile={storage:{hot:{filesystemUuid:'ssd-uuid'}}};
  const service={volumes:[{type:'volume',source:'raw',target:'/var/lib/rockdev-dgt-acquisition'}]},volumes={raw:{name}};
  const execute=uuid=>(bin,args)=>({status:0,stdout:bin.endsWith('findmnt')?uuid:JSON.stringify([{Name:name,Driver:'local',Options:{type:'none',o:'bind',device:'/srv/topomare-hot/apps/rockdev/dgt-acquisition-data-v3'}}])});
  check('ssd-backed-raw-input-admitted',inspectRockdevHotSource(profile,service,volumes,execute('ssd-uuid')).ready);
  check('hdd-backed-or-unmounted-hot-path-refused',!inspectRockdevHotSource(profile,service,volumes,execute('hdd-uuid')).ready);
 }
 console.log(JSON.stringify({passed:true,checks}));
}catch(e){console.log(JSON.stringify({passed:false,checks,error:String(e.stack)}));process.exitCode=1;}
finally{await rm(root,{recursive:true,force:true});}
