import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {execFileSync,spawnSync} from 'node:child_process';
import {ScanningSelectionCommandSchema} from '@topomare/rockdev-contracts';
import {fileURLToPath} from 'node:url';
export async function pointPolicyChecks(container){
  assert(/^rockdev-discovery-policy-[a-z0-9-]+$/u.test(container));
  const info=JSON.parse(execFileSync('docker',['inspect',container,'--format','{{json .}}'],{encoding:'utf8'}));
  assert.equal(info.Config.Labels['task.owner'],'discovery-pointcloud-labels-20261012');
  assert.equal(info.HostConfig.NetworkMode,'none','Tests require an isolated database');
  const checks=[];
  for(const file of ['point-cloud-policy-fixture.sql','raw-hold-fixture.sql']){
    const sql=await readFile(new URL('./'+file,import.meta.url),'utf8');
    const r=spawnSync('docker',['exec','-i',container,'psql','-X','-q','-t','-A','-v','ON_ERROR_STOP=1','-U','rockdev_owner','-d','rockdev'],{input:sql,encoding:'utf8',timeout:30000,maxBuffer:1024**2});
    assert.equal(r.status,0,r.stderr);checks.push(...JSON.parse(r.stdout.trim()));
  }
  const create={action:'CREATE',requestId:'22222222-2222-4222-8222-222222222222',selectionId:'22222222-2222-4222-8222-222222222223',name:'Browser policy fixture',kind:'FRESH'};
  for(const filters of [{geology:false,settlements:true},{geology:true,settlements:false}])
    checks.push({name:'mandatory-filter-'+JSON.stringify(filters),passed:!ScanningSelectionCommandSchema.safeParse({...create,filters}).success});
  checks.push({name:'omitted-legacy-flags-accepted',passed:ScanningSelectionCommandSchema.safeParse(create).success});
  // Join only this verified task container's network namespace. The database
  // stays unpublished and every mutation is rolled back inside the fixture.
  assert(Number.isSafeInteger(info.State.Pid)&&info.State.Pid>0);
  const reprepare=spawnSync('sudo',['-n','env','TSX_DISABLE_CACHE=1','nsenter','--target',String(info.State.Pid),'--net',process.execPath,
    '--import',fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs',import.meta.url)),
    fileURLToPath(new URL('./point-cloud-reprepare-fixture.mjs',import.meta.url))],{encoding:'utf8',timeout:45000,maxBuffer:1024**2});
  if(reprepare.status===0)checks.push(...JSON.parse(reprepare.stdout.trim()).checks);
  else checks.push({name:'policy-activation-and-reprepare',passed:false,detail:reprepare.stderr.slice(-3500)});
  return {checks,passed:checks.every(c=>c.passed===true)};
}
