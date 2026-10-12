import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {DiscoveryNativeRunSchema,DiscoveryPointMeasurementSchema} from '@topomare/rockdev-contracts';
const execute=promisify(execFile);
export async function nativePointChecks(){
  // This exact development container uses the retained worker runtime. Its
  // scratch directory is owned by this task; no service or source volume mounts.
  let stdout;const admissions=[];
  for(let attempt=0;attempt<3;attempt++)try{({stdout}=await execute('ssh',['strongsidecar',
    'sudo -n /usr/local/libexec/topomare-guarded-build run --profile /etc/topomare/host-profile.json --expected-growth-gib 1 --label rockdev-point-native-check-20261012 -- docker run --rm --name rockdev-point-native-check-20261012-fb3dec91 --label task.owner=discovery-pointcloud-labels-20261012 --network none --user 0 --cpus 1 --memory 1280m --memory-swap 1280m --mount type=bind,src=/srv/topomare-private/rockdev-discovery-pointcloud-labels-20261012,dst=/task --entrypoint /opt/geospatial/bin/python 169.254.74.1:5055/topomare/unified-maps-rockdev-terrain-detector-worker-image@sha256:204da26e48c08d2e6db600bfbd30ef2e265193c00a0f8908e4ff156fc11b7b10 /task/point-cloud-native-fixture.py'],
    {timeout:120000,maxBuffer:1024**2}));break;}catch(error){
    // These subprocesses contain only synthetic fixture inputs, never machine
    // credentials. Preserve the native failure/admission reason for diagnosis.
    const admission=String(error.stdout??'').slice(-2000);admissions.push(admission);
    if(attempt<2&&admission.includes('waiting for I/O pressure to recover')){await new Promise(resolve=>setTimeout(resolve,30000));continue;}
    return {passed:false,error:String(error.stderr??error.message).slice(-4000),admissions};
  }
  assert(stdout);
  const result=JSON.parse(stdout.trim().split('\n').at(-1));
  assert.equal(result.implementationSha256,createHash('sha256').update(await readFile(new URL('../discover-point-cloud.py',import.meta.url))).digest('hex'));
  const compatible=DiscoveryNativeRunSchema.safeParse(result.nativeRun).success&&DiscoveryPointMeasurementSchema.safeParse(result.pointMeasurement).success;
  result.checks.push({name:'native-results-match-production-contracts',passed:compatible});result.passed&&=compatible;
  return {...result,admissions};
}
