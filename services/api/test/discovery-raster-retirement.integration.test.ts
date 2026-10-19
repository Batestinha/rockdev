import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {describe,expect,it,vi} from 'vitest';
import type {PoolClient} from 'pg';
import type {DiscoveryArtifact} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {DiscoveryLearningService} from '../src/rockdev/discovery-learning-service.js';
import {temporaryArtifactWork,authorizeTemporaryArtifact,recordTemporaryArtifactRemoval} from '../src/rockdev/discovery-storage-service.js';
import {queueNativeFixture} from './native-scanner-fixture.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;

async function completedRaster(c:PoolClient,artifact:DiscoveryArtifact){
 const job=randomUUID();
 await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
  VALUES($1,$2,'SCAN','{"terrain":{},"configuration":{}}',$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,discoveryDigest(job)]);
 await c.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed)
  VALUES($1,$2,$3,$4,true)`,[randomUUID(),job,discoveryDigest(artifact),JSON.stringify({status:'COMPLETED',artifacts:[artifact]})]);
 return job;
}

describe.skipIf(!file)('Temporary LiDAR raster retirement',()=>{
 it('registers verified regenerated scene bytes after removal while blocking every unfinished removal',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rockdev-raster-regeneration-'));
  vi.stubEnv('ROCKDEV_DISCOVERY_DATA_ROOT',root);
  try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
   await c.query('SET LOCAL ROLE rockdev_api');
   const bytes=Buffer.from('regenerated native scene fixture'),sha256=createHash('sha256').update(bytes).digest('hex');
   const artifact={key:`discovery/artifacts/sha256/${sha256.slice(0,2)}/${sha256}`,sha256,byteSize:bytes.length,mediaType:'image/tiff'};
   const path=join(root,artifact.key);await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);
   await completedRaster(c,artifact);
   const sourceSha=discoveryDigest(randomUUID()),sourceId=`regeneration-${randomUUID()}`;
   const bounds=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,128,128,3763),4326))::jsonb g')).rows[0].g;
   await c.query(`INSERT INTO rockdev.discovery_sources(manifest_sha256,source_id,source_version,modality,territory,manifest,geography)
    VALUES($1,$2,'fixture','LIDAR','MAINLAND',$3,ST_GeomFromGeoJSON($4))`,[sourceSha,sourceId,
    JSON.stringify({nativeCrs:'EPSG:3763',resolutionMetres:.5}),JSON.stringify(bounds)]);
   const empty={fullyReviewed:false,reviewedRegions:[],annotations:[]};
   const registration={scene:{sceneId:`scene-${randomUUID()}`,areaId:'assigned',spatialGroup:'assigned',partition:'TRAIN',
    modality:'LIDAR',sourceId,sourceSha256:sourceSha,annotationSha256:discoveryDigest(empty),raster:artifact,
    window:{column:0,row:0,width:256,height:256},...empty},nativeCrs:'EPSG:3763',transform:[.5,0,0,0,-.5,128],bounds};
   const learning=new DiscoveryLearningService(pool),authorization=await authorizeTemporaryArtifact(pool,{artifact});
   await expect(learning.registerScene(registration)).rejects.toMatchObject({code:'scene_raster_retired'});
   // Another operation's acknowledgement must not clear the live authorization.
   await c.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
    VALUES($1,'REMOVED','TEMPORARY_SCAN_ARTIFACT',$2,'{}',$3)`,[randomUUID(),artifact.key,discoveryDigest({})]);
   await expect(learning.registerScene(registration)).rejects.toMatchObject({code:'scene_raster_retired'});
   await rm(path);
   await recordTemporaryArtifactRemoval(pool,{...authorization,artifact,missing:false});
   await expect(learning.registerScene(registration)).rejects.toMatchObject({code:'ENOENT'});
   await writeFile(path,Buffer.alloc(bytes.length));
   await expect(learning.registerScene(registration)).rejects.toMatchObject({code:'artifact_digest'});
   await writeFile(path,bytes);
   await expect(learning.registerScene(registration)).resolves.toMatchObject({sceneId:registration.scene.sceneId});
   await completedRaster(c,artifact);
   expect((await temporaryArtifactWork(pool)).objects).toEqual([]);
   await expect(authorizeTemporaryArtifact(pool,{artifact})).rejects.toMatchObject({code:'retention_pinned'});
   expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_storage_retention_events WHERE operation_id=$1',
    [authorization.operationId])).rows[0].n).toBe(2);
  });}finally{vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
 });
 it('retires regenerated unneeded rasters in fresh cycles without replaying old deletion authority',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
  const sha256=discoveryDigest(randomUUID()),artifact={key:`discovery/artifacts/sha256/${sha256.slice(0,2)}/${sha256}`,sha256,byteSize:200,mediaType:'image/tiff'};
  const operations:string[]=[];
  for(let cycle=0;cycle<3;cycle++){
   const job=await completedRaster(c,artifact);
   if(cycle)await recordTemporaryArtifactRemoval(pool,{operationId:operations[0],artifact,missing:true});
   expect((await temporaryArtifactWork(pool)).objects).toEqual([{artifact,jobId:job}]);
   const authorization=await authorizeTemporaryArtifact(pool,{artifact});
   expect(operations).not.toContain(authorization.operationId);operations.push(authorization.operationId);
   expect(await authorizeTemporaryArtifact(pool,{artifact})).toEqual(authorization);
   await recordTemporaryArtifactRemoval(pool,{...authorization,artifact,missing:false});
   expect((await temporaryArtifactWork(pool)).objects).toEqual([]);
  }
  expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_storage_retention_events WHERE object_key=$1',
   [artifact.key])).rows[0].n).toBe(6);
 }));
 it('rejects new map publication and admits a qualified native scan',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
  const {jobs}=await queueNativeFixture(c,pool);
  expect(jobs).toHaveLength(1);
  expect((await c.query('SELECT state,failure_code FROM rockdev.discovery_jobs WHERE id=$1',[jobs[0]!.id])).rows[0])
    .toEqual({state:'QUEUED',failure_code:null});
  const id=randomUUID(),hash=discoveryDigest(id);
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory)
    VALUES($1,$2,'PUBLISH_MAP_LAYERS','{"modality":"LIDAR"}',$2,'MAINLAND')`,[id,hash]);
  expect((await c.query('SELECT state,failure_code FROM rockdev.discovery_jobs WHERE id=$1',[id])).rows[0])
    .toEqual({state:'CANCELLED',failure_code:'SCANNER_POLICY_REPLACED'});
 }));
 it('retains active scan inputs and recovers duplicate removal acknowledgements',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
  const job=randomUUID(),hash=discoveryDigest(job),artifact={key:`discovery/artifacts/sha256/ab/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:200,mediaType:'image/tiff'};
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
   VALUES($1,$2,'SCAN','{"terrain":{},"configuration":{}}',$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,hash]);
  await c.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed)
   VALUES($1,$2,$3,$4,true)`,[randomUUID(),job,discoveryDigest(artifact),JSON.stringify({status:'COMPLETED',artifacts:[artifact]})]);
  expect((await temporaryArtifactWork(pool)).objects.some(x=>x.artifact.sha256===artifact.sha256)).toBe(true);
  const active=randomUUID();await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND')`,[active,discoveryDigest(active),JSON.stringify({terrain:{scanPolicyMask:{sha256:hash,fullyExcluded:false}},configuration:{raster:artifact}})]);
  expect((await temporaryArtifactWork(pool)).objects).toEqual([]);
  await expect(authorizeTemporaryArtifact(pool,{artifact})).rejects.toThrow('remains needed');
  await c.query("UPDATE rockdev.discovery_jobs SET state='CANCELLED',finished_at=clock_timestamp() WHERE id=$1",[active]);
  const authorization=await authorizeTemporaryArtifact(pool,{artifact});
  expect(await authorizeTemporaryArtifact(pool,{artifact})).toEqual(authorization);
  await recordTemporaryArtifactRemoval(pool,{...authorization,artifact,missing:false});
  await recordTemporaryArtifactRemoval(pool,{...authorization,artifact,missing:true});
  expect((await temporaryArtifactWork(pool)).objects).toEqual([]);
  expect((await c.query("SELECT action FROM rockdev.discovery_storage_retention_events WHERE operation_id=$1 ORDER BY action",[authorization.operationId])).rows)
   .toEqual([{action:'AUTHORIZED'},{action:'REMOVED'}]);
 }));
 it('keeps scene rasters and training snapshot dependencies out of physical retirement',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
  const job=randomUUID(),artifacts=['b','c','d'].map(hex=>({key:`discovery/artifacts/sha256/${hex+hex}/${hex.repeat(64)}`,
   sha256:hex.repeat(64),byteSize:200,mediaType:'image/tiff'}));
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
   VALUES($1,$2,'SCAN','{"terrain":{},"configuration":{}}',$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,discoveryDigest(job)]);
  await c.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed)
   VALUES($1,$2,$3,$4,true)`,[randomUUID(),job,discoveryDigest(artifacts),JSON.stringify({status:'COMPLETED',artifacts})]);
  await c.query(`INSERT INTO rockdev.discovery_scenes(id,source_sha256,modality,spatial_group,partition,registration,registration_sha256,bounds)
   VALUES($1,$2,'LIDAR','fixture','TRAIN',$3,$4,ST_MakeEnvelope(-9,38,-8,39,4326))`,[randomUUID(),'e'.repeat(64),
    JSON.stringify({scene:{raster:artifacts[0]}}),discoveryDigest(artifacts[0])]);
  await c.query(`INSERT INTO rockdev.discovery_training_snapshots(id,modality,snapshot_sha256,snapshot)
   VALUES($1,'LIDAR',$2,$3)`,[randomUUID(),discoveryDigest(artifacts[1]),JSON.stringify({scenes:[{raster:artifacts[1]}]})]);
  expect((await temporaryArtifactWork(pool)).objects.map(object=>object.artifact.sha256)).toEqual([artifacts[2]!.sha256]);
  for(const artifact of artifacts.slice(0,2))await expect(authorizeTemporaryArtifact(pool,{artifact})).rejects.toThrow('remains needed');
 }));
 it('reports usable and empty completed analysis without any human raster publication',async()=>discoveryDatabaseFixture(file!,async c=>{
  for(const [x,status,valid] of [[0,'COMPLETED',20],[1,'NO_DATA',0]] as const){
   const job=randomUUID(),sourceId=randomUUID(),sourceSha=discoveryDigest(sourceId),bounds=[x*512,0,(x+1)*512,512];
   const geometry=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,0,$2,512,3763),4326))::jsonb g',[bounds[0],bounds[2]])).rows[0].g;
   const source={sourceId,nativeCrs:'EPSG:3763',sourceVersion:'fixture',assets:[{
    fileName:'fixture.tif',sha256:sourceSha,byteSize:100,metricBounds:bounds}]};
   await c.query(`INSERT INTO rockdev.discovery_sources(manifest_sha256,source_id,source_version,modality,territory,manifest,geography)
    VALUES($1,$2,'fixture','LIDAR','MAINLAND',$3,ST_GeomFromGeoJSON($4))`,[sourceSha,sourceId,JSON.stringify(source),JSON.stringify(geometry)]);
   await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND',$4,CASE WHEN $4='COMPLETED' THEN clock_timestamp() END)`,
    [job,discoveryDigest(job),JSON.stringify({terrain:{source,sourceManifestSha256:sourceSha,cell:{bounds,haloMetres:256}},configuration:{}}),status]);
   await c.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed)
    VALUES($1,$2,$3,$4,true)`,[randomUUID(),job,discoveryDigest(status),JSON.stringify({status,artifacts:[]})]);
   await c.query(`INSERT INTO rockdev.discovery_scan_metrics(scan_job_id,source_sha256,native_crs,cell_x,cell_y,native_resolution,
    valid_core_pixels,total_core_pixels,geography,evidence,evidence_sha256)
    VALUES($1,$2,3763,$3,0,.5,$4,1048576,ST_Multi(ST_GeomFromGeoJSON($5)),$6,$7)`,
    [job,sourceSha,x,valid,JSON.stringify(geometry),JSON.stringify({validCorePixels:valid}),discoveryDigest({valid})]);
   expect((await c.query('SELECT rockdev.discovery_cell_status($1,0) status',[x])).rows[0].status)
    .toMatchObject({state:valid?'READY':'NO_DATA',published:1});
  }
  expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_map_publications')).rows[0].n).toBe(0);
 }));
});
