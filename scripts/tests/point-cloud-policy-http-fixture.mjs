import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {execFileSync,spawnSync} from 'node:child_process';
import {ScanningSelectionCommandSchema} from '@topomare/rockdev-contracts';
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
  return {checks,passed:checks.every(c=>c.passed===true)};
}
