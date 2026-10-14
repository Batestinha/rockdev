// Real-source replay supplied by the browser fixture; every database write rolls back.
import assert from 'node:assert/strict';
import {readFile,mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {DiscoveryService} from '../../services/api/src/rockdev/discovery-service.ts';
import {DiscoveryArtifactStore} from '../../services/api/src/rockdev/discovery-artifact-store.ts';
import {DiscoveryScanReceiptSchema} from '@topomare/rockdev-contracts';
import {validateDiscoveryScanReceipt} from '../../services/api/src/rockdev/discovery-scan-validation.ts';
import {discoveryDigest} from '../../services/api/src/rockdev/discovery-support.ts';
export async function pointPresencePublicationChecks(db,pool,fixture){
 assert.equal(resolve(fixture),fixture);
 const source=JSON.parse(await readFile(join(fixture,'praia-evidence.json'),'utf8'));
 const native=JSON.parse(await readFile(join(fixture,'fullcell-result.json'),'utf8'));
 const checks=[],check=(name,value)=>{checks.push({name,passed:Boolean(value)});assert(value,name);};
 const scratch=await mkdtemp(join(fixture,'publication-'));
 const sha=b=>createHash('sha256').update(b).digest('hex');
 await db.query('SAVEPOINT real_source_publication');
 try{
  const artifacts=[],retain=async(bytes,mediaType='application/json')=>{
   const digest=sha(bytes),key=`discovery/artifacts/sha256/${digest.slice(0,2)}/${digest}`;
   await mkdir(dirname(join(scratch,key)),{recursive:true});await writeFile(join(scratch,key),bytes);
   const artifact={key,sha256:digest,byteSize:bytes.length,mediaType};artifacts.push(artifact);return artifact;
  };
  await retain(Buffer.from(JSON.stringify(native.run)));
  const artifact=await retain(Buffer.from(JSON.stringify(native.measurement))),pointExcerpts=[];
  for(const {path,...metadata} of native.excerpts){
   assert.equal(dirname(path),join(fixture,'fullcell-runtime'));
   pointExcerpts.push({...metadata,artifact:await retain(await readFile(path),'application/vnd.topomare.point-cloud+json+gzip')});
  }
  const receipt=DiscoveryScanReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.discovery-scan-receipt.v1',status:'COMPLETED',
   runs:[native.run],artifacts,pointMeasurement:{evidence:native.measurement,artifact},pointExcerpts,omittedPointExcerpts:native.omitted,
   imageDigest:'sha256:'+sha('isolated replay image binding'),resources:native.resources});
  const payload=structuredClone(source.work.payload??source.work);
  payload.configuration={...payload.configuration,pointPolicy:'point-prominence-faces-v2',scannerRevision:(await db.query('SELECT rockdev.discovery_current_scanner_revision() id')).rows[0].id};
  validateDiscoveryScanReceipt(payload,receipt);check('complete-real-cell-passes-production-receipt-validation',true);
  const unknown=receipt.runs[0].candidates.filter(c=>c.base===null);
  check('real-cell-retains-rocks-with-unobserved-bases',unknown.some(c=>c.kind==='BOULDER')&&unknown.some(c=>c.kind==='LOW_CLIFF'));
  const changed=structuredClone(receipt);delete changed.runs[0].candidates[0].measurementStatus;
  assert.throws(()=>validateDiscoveryScanReceipt(payload,changed));check('new-policy-requires-explicit-measurement-status',true);
  const id=randomUUID(),lease=randomUUID(),workSha=sha(JSON.stringify(payload));
  // Seed a selected cell with the captured immutable mask. Production admission
  // guards remain enabled; this fixture has no production queue connection.
  const batch=randomUUID(),selection=randomUUID(),actor=randomUUID();
  const retainedSource=JSON.parse(await readFile(join(fixture,'source-binding.json'),'utf8'));
  assert.equal(discoveryDigest(retainedSource.manifest),payload.terrain.sourceManifestSha256);
  await db.query(`INSERT INTO rockdev.discovery_sources(manifest_sha256,source_id,source_version,modality,territory,manifest,geography)
   VALUES($1,$2,$3,'LIDAR','MAINLAND',$4,ST_GeomFromGeoJSON($5))`,[retainedSource.manifest_sha256,retainedSource.source_id,retainedSource.source_version,retainedSource.manifest,JSON.stringify(retainedSource.geography)]);
  const binding=JSON.parse(await readFile(join(fixture,'water-binding.json'),'utf8')),water=binding.water,sourceSnapshot=binding.source;
  assert.equal(water.snapshot_id,payload.terrain.scanPolicyMask.waterSnapshotId);
  assert.equal(water.source_sha256,sourceSnapshot.source_sha256);
  await db.query('UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active');
  await db.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,true)`,[sourceSnapshot.snapshot_id,sourceSnapshot.source_url,sourceSnapshot.source_sha256,sourceSnapshot.snapshot_at,sourceSnapshot.license,sourceSnapshot.attribution,sourceSnapshot.coverage,sourceSnapshot.entry_count]);
  await db.query('INSERT INTO rockdev.discovery_water_snapshots(snapshot_id,source_sha256,receipt,territories) VALUES($1,$2,$3,$4)',[water.snapshot_id,water.source_sha256,water.receipt,water.territories]);
  const inputs={engine:'POINT_CLOUD_V1',configuration:payload.configuration,models:{LIDAR:payload.models},sourceManifestSha256s:[payload.terrain.sourceManifestSha256]};
  await db.query("UPDATE rockdev.scanning_selections SET state='PAUSED' WHERE state='QUEUED'");
  await db.query('UPDATE rockdev.scanning_selection_control SET paused=false');
  await db.query('UPDATE rockdev.scanning_control SET paused=false');
  await db.query("INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,queue_position) VALUES($1,$2,'Isolated real-source publication','FRESH','QUEUED',0)",[selection,actor]);
  await db.query('INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin) VALUES($1,$2,$3,\'FREE\')',[selection,payload.terrain.cell.bounds[0]/512,payload.terrain.cell.bounds[1]/512]);
  await db.query('INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,pause_after_completion,inputs) VALUES($1,$2,$3,false,$4)',[batch,actor,sha(batch),inputs]);
  await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[batch]);
  await db.query('INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,prepared,selection_revision) VALUES($1,$2,true,true,1)',[selection,batch]);
  await db.query("INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask,state,detail) VALUES($1,$2,$3,$4,'PENDING','{}')",[batch,payload.terrain.cell.bounds[0]/512,payload.terrain.cell.bounds[1]/512,payload.terrain.scanPolicyMask]);
  await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,lease_id,lease_until)
   VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','RUNNING',$4,clock_timestamp()+interval '10 minutes')`,[id,workSha,payload,lease]);
  const service=new DiscoveryService(pool,{imageDigest:receipt.imageDigest});service.learning.artifacts=new DiscoveryArtifactStore(scratch);
  await db.query('SET LOCAL ROLE rockdev_api');
  const request={jobId:id,leaseId:lease,workSha256:(await db.query('SELECT work_sha256 FROM rockdev.discovery_jobs WHERE id=$1',[id])).rows[0].work_sha256,receipt};
  await service.publish(request);
  check('real-cell-publication-is-idempotent',(await service.publish(request)).replayed===true);
  const candidates=(await db.query('SELECT id,kind,payload,excluded FROM rockdev.discovery_candidates WHERE job_id=$1',[id])).rows;
  check('all-real-native-proposals-survive-publication',candidates.length===native.run.candidates.length);
  for(const kind of ['BOULDER','LOW_CLIFF','CLIFF_TO_APRON']){
   const example=candidates.find(c=>c.kind===kind&&(!c.payload.base||kind==='CLIFF_TO_APRON'));assert(example);
   const detail=await service.candidate(example.id,true);
   check('optional-base-visible-through-candidate-api-'+kind,detail&&!detail.excluded&&detail.measurementStatus&&detail.pointExcerpt);
  }
  const [w,s,e,n]=(await db.query('SELECT ST_XMin(g) w,ST_YMin(g) s,ST_XMax(g) e,ST_YMax(g) n FROM (SELECT ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326) g)q',payload.terrain.cell.bounds)).rows.map(r=>[r.w,r.s,r.e,r.n])[0];
  const map=await service.map({west:w,south:s,east:e,north:n,limit:1000,minimumScore:0,includeExcluded:'false'});
  check('uncertain-proposals-are-visible-by-default',map.candidates.some(c=>c.measurementStatus?.base==='UNRESOLVED'));
  check('publication-completes-one-real-cell',(await db.query('SELECT state FROM rockdev.discovery_jobs WHERE id=$1',[id])).rows[0].state==='COMPLETED');
  await db.query('RESET ROLE');return checks;
 }finally{await db.query('ROLLBACK TO SAVEPOINT real_source_publication');await rm(scratch,{recursive:true,force:true});}
}
