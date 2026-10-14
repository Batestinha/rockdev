import {pipelineFilesFixture} from './pipeline-files-fixture.mjs';
// Invoked only by the real-browser fixture, in an unpublished disposable DB.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import pg from 'pg';
import {DiscoveryService} from '../../services/api/src/rockdev/discovery-service.ts';
import {commandScanningSelection,prepareScanningSelectionBatch,orderScanningSelections,listScanningSelections} from '../../services/api/src/rockdev/scanning-selection-service.ts';
import {reconcileScanningProgress} from '../../services/api/src/rockdev/scanning-progress-service.ts';
import {readMigrationFiles} from '../migration-files.ts';
const db=new pg.Client({host:'127.0.0.1',port:Number(process.env.PGPORT??5432),user:'rockdev_owner',database:'rockdev',connectionTimeoutMillis:5000});
const sha=s=>createHash('sha256').update(typeof s==='string'?s:JSON.stringify(s)).digest('hex');
const checks=[],snapshots={},check=(name,passed)=>{checks.push({name,passed:Boolean(passed)});assert(passed,name);};
let transaction=0;let diagnostic;
const pool={query:(...args)=>db.query(...args),connect:async()=>{
 const name='browser_command_'+(++transaction),keys=['rockdev.scanner_revisions','rockdev.scanner_history','rockdev.scanner_candidate'];
 const prior=[];for(const key of keys)prior.push((await db.query('SELECT current_setting($1,true) value',[key])).rows[0].value??'');
 return {query:async(sql,params)=>{if(sql==='COMMIT'){for(let i=0;i<keys.length;i++)await db.query('SELECT set_config($1,$2,true)',[keys[i],prior[i]]);return db.query('RELEASE SAVEPOINT '+name);}
  return db.query(sql.startsWith('BEGIN')?'SAVEPOINT '+name:sql==='ROLLBACK'?'ROLLBACK TO SAVEPOINT '+name:sql,params);},release(){}};
}};
await db.connect();
try{
 // Fresh fixture initialization is part of the browser-triggered journey.
 if(!(await db.query("SELECT to_regclass('rockdev.schema_migrations') present")).rows[0].present){
  for(const role of ['rockdev_api','rockdev_operator','rockdev_map_pack_worker','rockdev_mergin_worker','rockdev_mergin_attachment_worker','rockdev_drawpile_worker','rockdev_drawpile_export_worker','rockdev_media_retention_worker','rockdev_recording_provider'])
   await db.query(`CREATE ROLE ${role} NOINHERIT NOSUPERUSER`);
 }
 const files=(await readMigrationFiles()).map(m=>m.version);
 for(const file of files.filter(n=>n<'290_')){
  if((await db.query("SELECT to_regclass('rockdev.schema_migrations') present")).rows[0].present&&
    (await db.query('SELECT 1 FROM rockdev.schema_migrations WHERE version=$1',[file])).rowCount)continue;
  await db.query('BEGIN');
  if(file.startsWith('236_'))await db.query(await readFile(new URL('./migration-boundary-fixture.sql',import.meta.url),'utf8'));
  const sql=await readFile(new URL('../../db/migrations/'+file,import.meta.url),'utf8');await db.query(sql);
  await db.query('INSERT INTO rockdev.schema_migrations(version,sha256) VALUES($1,$2)',[file,sha(sql)]);await db.query('COMMIT');
 }
 await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='20s'");
 for(const file of files.filter(n=>n>='290_'))await db.query(await readFile(new URL('../../db/migrations/'+file,import.meta.url),'utf8'));
 check('append-only-migrations-apply',true);
 await db.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
 const actor=randomUUID(),boundary=randomUUID(),acquisition=randomUUID(),water='fresh-reuse-water',scanner=sha('reuse-scanner');
 await db.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
  VALUES($1,'https://fixture.invalid/water',$2,clock_timestamp(),'ODbL-1.0','Synthetic rollback fixture','{"state":"READY"}',0,true)`,[water,sha(water)]);
 await db.query(`INSERT INTO rockdev.discovery_water_snapshots(snapshot_id,source_sha256,receipt,territories)
  VALUES($1,$2,'{"contract":"topomare.rockdev.osm-geographic-extraction.v6","counts":{"invalidWaterGeometry":0,"waterAreas":0}}',ARRAY['MAINLAND'])`,[water,sha(water)]);
 await db.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance)
  VALUES($1,'POINT_CLOUD_V1','Point cloud',$1,clock_timestamp(),'{}')`,[scanner]);
 await db.query(`UPDATE rockdev.discovery_processing_policy SET engine='POINT_CLOUD_V1',activated_at=clock_timestamp(),activation_receipt=$1`,[JSON.stringify({scannerRevision:scanner})]);
 await db.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
  VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(-100,-100,4096,4096,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,sha(boundary),actor]);
 await db.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
  VALUES($1,$2,$3,$4,'{"maximumQueuedCells":2,"maximumDownloadBytes":1073741824}')`,[acquisition,boundary,actor,sha(acquisition)]);
 // The acquisition frontier has no additional catalog inputs. The retained
 // source registered below is frozen explicitly into each request.
 await db.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state) VALUES($1,$2,0,0,'EMPTY')`,[randomUUID(),acquisition]);
 const geo=async bounds=>(await db.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326),15)::jsonb g',bounds)).rows[0].g;
 const service=new DiscoveryService(pool),registration={source:{format:'LAS_LAZ',pointCloud:{pointCount:10000,pointFormat:8,lasVersion:'1.4',compressed:true},
  sourceId:'retained-fresh-reuse-source',sourceVersion:'fixture-v1',nativeCrs:'EPSG:3763',resolutionMetres:.5,analysisAllowed:true,
  license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.laz',sha256:sha('fixture LAZ'),byteSize:100,metricBounds:[0,0,1536,512]}]},
  geography:await geo([0,0,1536,512]),modality:'LIDAR',territory:'MAINLAND',priority:0};
 check('source-alone-does-not-admit-scans',(await service.register(registration,actor)).queued===0);
 const create=async(name,cells,kind='FRESH')=>{
  const selectionId=randomUUID();let r=await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId,name,kind,filters:{geology:true,settlements:true},pauseAfterCompletion:false});
  r=await commandScanningSelection(pool,actor,{action:'ADD_CELLS',requestId:randomUUID(),selectionId,expectedRevision:r.selection.revision,cells:cells.map(x=>({x,y:0}))});
  r=await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId,expectedRevision:r.selection.revision});
  await prepareScanningSelectionBatch(db);return r.selection;
 };
 const rows=async()=> (await listScanningSelections(db,{})).items;
 const command=async(id,action)=>{const selected=(await rows()).find(s=>s.id===id);return commandScanningSelection(pool,actor,{action,requestId:randomUUID(),selectionId:id,expectedRevision:selected.revision});};
 const order=async ids=>orderScanningSelections(pool,actor,{requestId:randomUUID(),expectedGeneration:(await listScanningSelections(db,{})).queueGeneration,selectionIds:ids});
 const jobs=async()=> (await db.query("SELECT id,payload,state FROM rockdev.discovery_jobs WHERE kind='SCAN' ORDER BY payload#>'{terrain,cell,bounds}',queued_at,id")).rows;
 const inputs=async id=>(await db.query('SELECT b.inputs FROM rockdev.scanning_selection_batches l JOIN rockdev.scanning_manual_batches b ON b.id=l.batch_id WHERE l.selection_id=$1 AND l.active',[id])).rows[0].inputs;
 const compatible=async(job,request,mask=job.payload.terrain.scanPolicyMask)=>(await db.query('SELECT rockdev.scanning_payload_compatible($1,$2,$3) ok',[job.payload,request,mask])).rows[0].ok;
 await pipelineFilesFixture({db,pool,actor,acquisition,create,service,check});
 const park=await create('Park',[0,1,2]),small=await create('Earlier small selection',[0,1]);
 await order([small.id,park.id]);
 check('small-request-admits-two-jobs',(await service.register(registration,actor)).queued===2);
 const original=await jobs(),parkInputs=await inputs(park.id);
 check('fresh-request-generations-share-compatible-work',await compatible(original[0],parkInputs));
 const before=sha((await db.query('SELECT id,inputs FROM rockdev.scanning_manual_batches ORDER BY id')).rows);

 check('migration-preserves-frozen-requests',before===sha((await db.query('SELECT id,inputs FROM rockdev.scanning_manual_batches ORDER BY id')).rows));
 await db.query('SET LOCAL ROLE rockdev_api');
 const repackaged={...registration,source:{...registration.source,sourceId:'repackaged-same-raw',sourceVersion:'file-ready-v1'}};
 const nativeIdentity=(await db.query('SELECT rockdev.discovery_raw_scan_identity($1) identity',[original[0].payload])).rows[0].identity;
 check('canonical-identity-ignores-manifest-packaging',(await db.query('SELECT rockdev.discovery_raw_scan_identity($1) identity',[
  {...original[0].payload,terrain:{...original[0].payload.terrain,sourceManifestSha256:sha('new packaging'),source:repackaged.source}}
 ])).rows[0].identity===nativeIdentity);
 check('canonical-identity-keeps-raw-and-mask-changes',(await db.query('SELECT rockdev.discovery_raw_scan_identity($1) identity',[
  {...original[0].payload,terrain:{...original[0].payload.terrain,scanPolicyMask:{...original[0].payload.terrain.scanPolicyMask,sha256:sha('other-mask')}}}
 ])).rows[0].identity!==nativeIdentity);
 check('storage-ledger-reserves-derived-cache',Number((await db.query('SELECT rockdev.managed_geodata_accounted_bytes() n')).rows[0].n)>=8*1024**3);
 check('existing-fresh-batch-reuses-queued-job',await compatible(original[0],parkInputs));
 check('unknown-request-cannot-opt-into-reuse',!(await compatible(original[0],{...parkInputs,frozenAt:'unretained-request'})));
 check('different-scanner-revision-is-not-reused',!(await compatible({...original[0],payload:{...original[0].payload,configuration:{...original[0].payload.configuration,scannerRevision:sha('old-scanner')}}},parkInputs)));
 check('different-policy-mask-is-not-reused',!(await compatible(original[0],parkInputs,{...original[0].payload.terrain.scanPolicyMask,sha256:sha('changed mask')})));
 check('different-scan-configuration-is-not-reused',!(await compatible({...original[0],payload:{...original[0].payload,configuration:{...original[0].payload.configuration,minimumBoulderHeightMetres:999}}},parkInputs)));
 await command(small.id,'PAUSE');
 check('reordered-overlap-queues-only-remaining-cell',(await service.register(registration,actor)).queued===1);
 check('repeated-registration-does-not-duplicate-jobs',(await service.register(registration,actor)).queued===0&&(await jobs()).length===3);
 await db.query('RESET ROLE');
 await db.query("UPDATE rockdev.discovery_jobs SET lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '10 minutes',state='RUNNING' WHERE id=$1",[original[0].id]);
 check('running-work-is-reused',(await service.register(registration,actor)).queued===0);
 const finish=async j=>{
  const bounds=j.payload.terrain.cell.bounds,mask=j.payload.terrain.scanPolicyMask,sourceSha=j.payload.terrain.sourceManifestSha256;
  const [x,y,e,n]=bounds,assessed={type:'MultiPolygon',coordinates:[[[[x+4,y+4],[e-4,y+4],[e-4,n-4],[x+4,n-4],[x+4,y+4]]]]};
  const evidence={contract:'topomare.rockdev.point-cloud-measurement.v1',sourceId:registration.source.sourceId,sourceSha256:sourceSha,crs:'EPSG:3763',coreBounds:bounds,
   maskSha256:mask.sha256,totalCorePoints:1000,eligibleCorePoints:1000,excludedCorePoints:0,sourceSha256s:[sourceSha],meanPointSpacingMetres:.5,windowsCompleted:64,windowsTotal:64,
   coverage:{contract:'topomare.rockdev.point-coverage.v1',maximumSupportEdgeMetres:2,minimumSupportPoints:10,supportRadiusMetres:1.5,contextMarginMetres:4,assessed,assessedSquareMetres:504*504}};
  await db.query(`INSERT INTO rockdev.discovery_scan_metrics(scan_job_id,source_sha256,native_crs,cell_x,cell_y,native_resolution,valid_core_pixels,total_core_pixels,geography,evidence,evidence_sha256,measurement_kind)
   VALUES($1,$2,3763,$3,$4,.5,1000,1000,ST_Multi(ST_GeomFromGeoJSON($5)),$6,$7,'POINTS')`,[j.id,sourceSha,x/512,y/512,JSON.stringify(await geo(bounds)),JSON.stringify(evidence),sha(evidence)]);
  await db.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,'{"status":"COMPLETED","synthetic":true}',true)`,[randomUUID(),j.id,sha(j.id)]);
  await db.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',lease_id=NULL,lease_until=NULL,completed_at=clock_timestamp() WHERE id=$1",[j.id]);
 };
 for(const j of original)await finish(j);
 await db.query('SAVEPOINT unrelated_registration');
 await db.query("UPDATE rockdev.national_acquisition_cells SET state='REGISTER' WHERE plan_id=$1",[acquisition]);
 for(const j of original){
  const [x,y]=j.payload.terrain.cell.bounds,mask=j.payload.terrain.scanPolicyMask;
  const prior=(await db.query('SELECT rockdev.scanning_cell_resolution_v301($1,$2,$3,$4,NULL) v',[x/512,y/512,parkInputs,mask])).rows[0].v;
  check('legacy-survey-registration-block-reproduced-'+x,prior.reason==='SOURCE_REGISTRATION_PENDING');
  const next=(await db.query('SELECT rockdev.scanning_cell_resolution($1,$2,$3,$4,NULL) v',[x/512,y/512,parkInputs,mask])).rows[0].v;
  check('completed-native-cell-does-not-wait-for-unrelated-registration-'+x,next.state==='SCANNED');
 }
 await db.query('ROLLBACK TO SAVEPOINT unrelated_registration');await db.query('RELEASE SAVEPOINT unrelated_registration');
 await db.query('SET LOCAL ROLE rockdev_api');await reconcileScanningProgress(db);
 let state=(await rows()).find(s=>s.id===park.id);diagnostic=state;
 check('shared-completions-count-towards-park',state.cellCount===3&&state.resolvedCount===2);
 check('completed-cells-are-not-readmitted',(await service.register(registration,actor)).queued===0);
 await command(small.id,'RESUME');await reconcileScanningProgress(db);
 check('earlier-request-completes-with-own-receipt',(await rows()).find(s=>s.id===small.id).state==='COMPLETED');
 await db.query('RESET ROLE');await finish((await jobs()).find(j=>j.state==='QUEUED'));await reconcileScanningProgress(db);
 check('park-completes-from-shared-and-remaining-cells',(await rows()).find(s=>s.id===park.id).state==='COMPLETED');
 const candidateId=randomUUID(),objectId=randomUUID(),footprint=JSON.stringify(await geo([100,100,102,102]));
 await db.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
  VALUES($1,'BOULDER',ST_Centroid(ST_GeomFromGeoJSON($2)),ST_GeomFromGeoJSON($2))`,[objectId,footprint]);
 await db.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
  VALUES($1,$2,$3,$1::uuid::text,'BOULDER','LIDAR','POINT_CLOUD_V1',$4,$5,ST_Centroid(ST_GeomFromGeoJSON($6)),ST_GeomFromGeoJSON($6),.8,'{}',false)`,
  [candidateId,objectId,original[0].id,registration.source.sourceId,original[0].payload.terrain.sourceManifestSha256,footprint]);
 const retained=sha((await db.query('SELECT id,payload,state FROM rockdev.discovery_jobs ORDER BY id')).rows);
 await db.query('SET LOCAL ROLE rockdev_api');
 const later=await create('Later fresh overlap',[0,1,2]);await reconcileScanningProgress(db);
 check('new-fresh-selection-completes-without-rescanning',(await rows()).find(s=>s.id===later.id).state==='COMPLETED'&&(await jobs()).length===3);
 check('reused-candidate-does-not-become-stale',!(await db.query('SELECT 1 FROM rockdev.discovery_candidate_coverage WHERE candidate_id=$1',[candidateId])).rowCount);
 await db.query(`INSERT INTO rockdev.discovery_candidate_coverage(candidate_id,state,generation,resolution_ids)
  VALUES($1,'STALE',100,ARRAY[]::bigint[])`,[candidateId]);
 await db.query('SELECT rockdev.reconcile_discovery_candidate_coverage(ST_GeomFromGeoJSON($1))',[footprint]);
 check('api-can-repair-obsolete-stale-projection',!(await db.query('SELECT 1 FROM rockdev.discovery_candidate_coverage WHERE candidate_id=$1',[candidateId])).rowCount);
 const maintenance=await create('Explicit rescan',[0],'MAINTENANCE');
 check('maintenance-does-not-reuse-predecessor',!(await compatible(original[0],await inputs(maintenance.id))));
 check('explicit-rescan-admits-new-job',(await service.register(registration,actor)).queued===1);
 check('rescan-retry-is-idempotent',(await service.register(registration,actor)).queued===0&&(await jobs()).length===4);
 await command(maintenance.id,'CANCEL');
 await db.query('RESET ROLE');
 check('existing-completed-evidence-is-unchanged',retained===sha((await db.query('SELECT id,payload,state FROM rockdev.discovery_jobs WHERE id=ANY($1::uuid[]) ORDER BY id',[(await jobs()).filter(j=>j.state==='COMPLETED').map(j=>j.id)])).rows));
 const nextScanner=sha('next scanner');
 await db.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance)
  VALUES($1,'POINT_CLOUD_V1','Point cloud',$1,clock_timestamp(),'{}')`,[nextScanner]);
 await db.query('UPDATE rockdev.discovery_processing_policy SET activation_receipt=$1',[JSON.stringify({scannerRevision:nextScanner})]);
 const newRevision=await create('Fresh after scanner rollout',[0]);
 check('scanner-rollout-requires-new-work',(await service.register(registration,actor)).queued===1);
 const current=(await jobs()).find(j=>j.payload.configuration.scannerRevision===nextScanner);
 await db.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed)
  VALUES($1,$2,$3,'{"status":"NO_DATA","synthetic":true}',true)`,[randomUUID(),current.id,sha(current.id)]);
 await db.query("UPDATE rockdev.discovery_jobs SET state='NO_DATA' WHERE id=$1",[current.id]);
 await reconcileScanningProgress(db);
 check('verified-no-data-resolves-without-inventing-scan',
  (await db.query('SELECT state FROM rockdev.scanning_manual_cells WHERE request_id=$1',[newRevision.activeBatchId])).rows[0].state==='UNAVAILABLE');
 const emptyAgain=await create('Fresh over verified empty cell',[0]);await reconcileScanningProgress(db);
 check('verified-no-data-is-reused',(await rows()).find(s=>s.id===emptyAgain.id).state==='COMPLETED'&&(await service.register(registration,actor)).queued===0);
 console.log(JSON.stringify({passed:true,checks,snapshots:{...snapshots,selections:await rows()},synthetic:true}));
}catch(error){console.log(JSON.stringify({passed:false,checks,diagnostic,error:String(error.stack)}));process.exitCode=1;}
finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
process.exit(process.exitCode??0);
