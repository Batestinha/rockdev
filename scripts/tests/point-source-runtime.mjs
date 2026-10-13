// Invoked by the headed-browser acceptance fixture in the exact worker image.
// Uses generated LAS 1.4 data in container tmpfs; no production service is needed.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chmod, mkdtemp, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {verifyRawFile} from '../../packages/contracts/dist/native-file.js';
import {nativeEnvironment} from '../../services/terrain-detector-worker/dist/native-environment.js';
import {DiscoverySourceReceiptSchema, DiscoveryNativeRunSchema, DiscoveryPointMeasurementSchema} from '../../packages/contracts/dist/index.js';

const scratch=await mkdtemp('/tmp/point-source-runtime-');
const checks=[],record=name=>checks.push({name,passed:true});
delete process.env.HOME;
const environment=nativeEnvironment();
assert.equal(environment.HOME,'/tmp');
record('numeric worker UID receives a bounded home directory without a passwd entry');
function run(command,args,input){
  const r=spawnSync(command,args,{input,encoding:'utf8',env:environment,timeout:90000,maxBuffer:4*1024**2});
  assert.equal(r.status,0,`${command}: ${String(r.stderr).slice(-2000)}`);
  return r.stdout;
}
try{
  const generated=join(scratch,'fixture.laz');
  run('pdal',['pipeline','--stdin'],JSON.stringify([
    {type:'readers.faux',bounds:'([-90000,-89984],[-140000,-139984],[10,10])',count:1024,mode:'ramp'},
    {type:'writers.las',filename:generated,a_srs:'EPSG:3763',minor_version:4,dataformat_id:8,compression:'laszip',scale_x:.001,scale_y:.001,scale_z:.001},
  ]));
  const bytes=await readFile(generated),sha=createHash('sha256').update(bytes).digest('hex'),key=`sha256/${sha.slice(0,2)}/${sha}`;
  await mkdir(join(scratch,'sha256',sha.slice(0,2)),{recursive:true});
  await rename(generated,join(scratch,key));
  await chmod(join(scratch,key),0o400);
  let readBytes=0;const verificationDirectory=join(scratch,'verification');
  const verified=await verifyRawFile(join(scratch,key),{sha256:sha,byteSize:bytes.length},{recordDirectories:[verificationDirectory],writeDirectory:verificationDirectory,onRead:n=>{readBytes+=n;}});
  assert.equal(readBytes,bytes.length);readBytes=0;
  const reused=await verifyRawFile(join(scratch,key),{sha256:sha,byteSize:bytes.length},{recordDirectories:[verificationDirectory],writeDirectory:verificationDirectory,onRead:n=>{readBytes+=n;}});
  assert.equal(readBytes,0);assert.deepEqual(reused.record,verified.record);assert.equal(reused.reused,true);record('unchanged verified source is not read again');
  const object={objectKey:key,sha256:sha,byteSize:bytes.length,gdalProfile:'DGT_LAZ_14_V1'};
  const work={verifiedInputs:[verified.record],cellId:'00000000-0000-4000-8000-000000000001',geography:{type:'Polygon',coordinates:[[[-9.1,38.4],[-9,38.4],[-9,38.5],[-9.1,38.4]]]},
    receipt:{jobId:'00000000-0000-4000-8000-000000000002',receiptSha256:'a'.repeat(64),completedAt:'2026-10-13T00:00:00.000Z',objects:[object]}};
  const input=join(scratch,'work.json'),output=join(scratch,'receipt.json');await writeFile(input,JSON.stringify(work));
  run('/opt/geospatial/bin/python',['/workspace/scripts/inspect-discovery-source.py','--input',input,'--output',output,'--acquisition-root',scratch,'--image-digest','sha256:'+'f'.repeat(64)]);
  const receipt=DiscoverySourceReceiptSchema.parse(JSON.parse(await readFile(output,'utf8')));
  const source=receipt.sources[0].source;
  assert.equal(source.format,'LAS_LAZ');assert.equal(source.pointCloud.pointCount,1024);assert.equal(source.assets[0].acquisitionObjectKey,key);
  record('content-addressed LAZ registers through the production inspector and receipt schema');
  const pointWork={terrain:{source,sourceManifestSha256:'b'.repeat(64),cell:{bounds:[-90000,-140000,-89984,-139984],haloMetres:0},
    scanPolicyMask:{version:'mandatory-exclusion-v2',waterSnapshotId:'isolated-fixture-water',sha256:'c'.repeat(64)}},
    configuration:{engine:'POINT_CLOUD_V1'},models:{},workerImageDigest:'sha256:'+'f'.repeat(64),workSha256:'d'.repeat(64)};
  await writeFile(input,JSON.stringify(pointWork));
  run('/opt/geospatial/bin/python',['/workspace/scripts/discover-point-cloud.py','--input',input,'--output',output,'--source-root',scratch,'--acquisition-root',scratch,'--time-budget','120']);
  const result=JSON.parse(await readFile(output,'utf8'));
  assert.equal(result.status,'COMPLETED');DiscoveryNativeRunSchema.parse(result.run);DiscoveryPointMeasurementSchema.parse(result.measurement);assert.equal(result.measurement.coverage.contract,'topomare.rockdev.point-coverage.v1');
  record('installed scanner emits the spatial coverage required for publication');
  record('production point decoder completes with the same native environment');
  work.receipt.objects[0].sha256='0'.repeat(64);await writeFile(input,JSON.stringify(work));
  const bad=spawnSync('/opt/geospatial/bin/python',['/workspace/scripts/inspect-discovery-source.py','--input',input,'--output',output,'--acquisition-root',scratch,'--image-digest','sha256:'+'f'.repeat(64)],{env:environment,encoding:'utf8',timeout:30000});
  assert.notEqual(bad.status,0);assert(bad.stderr.includes('object key differs from its checksum'));
  record('source checksum binding remains enforced');
  assert.deepEqual(await readFile(join(scratch,key)),bytes);record('source bytes remain unchanged');
  console.log(JSON.stringify({passed:true,checks}));
}finally{await rm(scratch,{recursive:true,force:true});}
