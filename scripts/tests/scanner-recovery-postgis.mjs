// Invoked only by the real-browser fixture, in an unpublished disposable DB.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import pg from 'pg';
import {DiscoveryService} from '../../services/api/src/rockdev/discovery-service.ts';
import {commandScanningSelection,prepareScanningSelectionBatch,orderScanningSelections,listScanningSelections} from '../../services/api/src/rockdev/scanning-selection-service.ts';
import {reconcileScanningProgress} from '../../services/api/src/rockdev/scanning-progress-service.ts';
import {pointPresencePublicationChecks} from './point-presence-publication.mjs';
import {pointCommunityChecks} from './point-community-fixture.mjs';
import {capturePointFeedback} from '../../services/api/src/rockdev/discovery-point-learning.ts';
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
 const small=await create('Earlier beach',[0]),park=await create('Overlapping park',[0,1]);
 const orderId=randomUUID();await orderScanningSelections(pool,actor,{requestId:orderId,expectedGeneration:(await listScanningSelections(db,{})).queueGeneration,selectionIds:[small.id,park.id]});
 check('earlier-request-admits-only-its-cell',(await service.register(registration,actor)).queued===1);
 const original=await jobs();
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
 const historicalRevision=sha('historical known positive'),historicalJob=randomUUID(),historicalObject=randomUUID(),historicalCandidate=randomUUID();
 await db.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance) VALUES($1,'POINT_CLOUD_V1','Earlier scanner',$1,clock_timestamp(),'{}')`,[historicalRevision]);
 const historicalPayload={...original[0].payload,configuration:{...original[0].payload.configuration,scannerRevision:historicalRevision,resultGeneration:0}};
 await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at) VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[historicalJob,sha(historicalJob),historicalPayload]);
 const historicalFootprint=await geo([100,100,102,102]);
 await db.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,'BOULDER',ST_Centroid(ST_GeomFromGeoJSON($2)),ST_GeomFromGeoJSON($2))`,[historicalObject,JSON.stringify(historicalFootprint)]);
 await db.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
  SELECT $1,$2,$3,$1::uuid::text,'BOULDER','LIDAR','POINT_CLOUD_V1',$4,$5,location,footprint,.7,$6,false FROM rockdev.discovery_objects WHERE id=$2`,
  [historicalCandidate,historicalObject,historicalJob,registration.source.sourceId,original[0].payload.terrain.sourceManifestSha256,
   {score:.7,metrics:{heightMetres:3,areaSquareMetres:4},base:null,geology:{},geologicalGate:{decision:'NO_VETO'},exclusionReasons:[],reasonCodes:[],reviewFlags:[]}]);
 await finish(original[0]);await reconcileScanningProgress(db);
 const missedObject=randomUUID(),observation=randomUUID(),placeLocation=await geo([100,100,102,102]);
 await db.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,'BOULDER',ST_Centroid(ST_GeomFromGeoJSON($2)),ST_GeomFromGeoJSON($2))`,[missedObject,JSON.stringify(placeLocation)]);
 const location=(await db.query('SELECT ST_AsGeoJSON(location)::jsonb g FROM rockdev.discovery_objects WHERE id=$1',[missedObject])).rows[0].g;
 await db.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
 VALUES($1,$2,1,$3,$4,$5,'PRESENT','PLACE_STAGE',clock_timestamp())`,[observation,missedObject,actor,sha('independent positive'),JSON.stringify({kind:'BOULDER',location,method:'PLACE_STAGE',placeId:randomUUID(),lifecycle:'DEVELOPMENT_STARTED'})]);
 await db.query('SET LOCAL ROLE rockdev_api');const missed=await capturePointFeedback(db,missedObject,observation);await capturePointFeedback(db,missedObject,observation);await db.query('RESET ROLE');
 check('independent-positive-is-retained-without-a-candidate',missed.state==='HELD_OUT'&&(await db.query('SELECT count(*)::int n FROM rockdev.discovery_point_proposal_examples WHERE object_id=$1',[missedObject])).rows[0].n===1);
 check('missed-positive-does-not-invent-ranker-features',!(await db.query('SELECT 1 FROM rockdev.discovery_point_examples WHERE object_id=$1',[missedObject])).rowCount);
 check('faulty-completion-superseded-earlier-positive',(await db.query('SELECT rockdev.discovery_candidate_is_superseded($1) value',[historicalCandidate])).rows[0].value);
 check('first-request-completed-before-recovery',(await rows()).find(s=>s.id===small.id).state==='COMPLETED');
 check('overlap-has-old-completion-credit',(await rows()).find(s=>s.id===park.id).resolvedCount===1);
 // Preserve an unrelated draft and a cancelled selection.
 const draftId=randomUUID();await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId:draftId,name:'Unrelated draft',kind:'FRESH',filters:{geology:true,settlements:true},pauseAfterCompletion:false});
 await service.register(registration,actor);
 const oldQueued=(await jobs()).filter(j=>j.state==='QUEUED');check('unfinished-faulty-work-exists',oldQueued.length===1);
 const oldReceipts=sha((await db.query('SELECT * FROM rockdev.discovery_receipts ORDER BY id')).rows);
 const oldBatches=sha((await db.query('SELECT * FROM rockdev.scanning_manual_batches ORDER BY id')).rows);
 const oldCompletions=sha((await db.query('SELECT * FROM rockdev.scanning_completion_events ORDER BY id')).rows);
 await db.query('UPDATE rockdev.scanning_selection_control SET paused=true,queue_generation=queue_generation+1');
 await db.query('UPDATE rockdev.scanning_control SET paused=true');
 const replacement=sha('corrected presence proposals');
 await db.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance)
 VALUES($1,'POINT_CLOUD_V1','Corrected point cloud',$1,clock_timestamp(),'{}')`,[replacement]);
 const current=await rows();
 const request={contract:'topomare.rockdev.scanner-recovery.v1',requestId:randomUUID(),snapshotSha256:sha('retained-fixture-snapshot'),faultyRevision:scanner,replacementRevision:replacement,
  expectedQueueGeneration:(await listScanningSelections(db,{})).queueGeneration,orderRequestId:orderId,reason:'Synthetic recovery regression',
  selections:[small.id,park.id].map(selectionId=>({selectionId,revision:current.find(s=>s.id===selectionId).revision}))};
 const recover=async(value=request,apply=false)=>(await db.query('SELECT rockdev.recover_scanner_revision($1,$2) r',[JSON.stringify(value),apply])).rows[0].r;
 const reject=async(name,value,apply)=>{await db.query('SAVEPOINT rejected_recovery');let rejected=false;try{await recover(value,apply);}catch{rejected=true;}await db.query('ROLLBACK TO SAVEPOINT rejected_recovery');check(name,rejected);};
 await db.query('SET LOCAL ROLE rockdev_api');await reject('ordinary-api-cannot-invoke-administrator-recovery',request,false);await db.query('RESET ROLE');
 const preview=await recover();check('dry-run-preserves-completed-request',!preview.applied&&(await rows()).find(s=>s.id===small.id).state==='COMPLETED');
 await reject('generation-conflict-prevents-recovery',{...request,expectedQueueGeneration:request.expectedQueueGeneration-1},true);
 await reject('altered-order-is-rejected',{...request,selections:[...request.selections].reverse()},false);
 await reject('replacement-must-be-active',request,true);
 await db.query('UPDATE rockdev.discovery_processing_policy SET activation_receipt=$1',[JSON.stringify({scannerRevision:replacement})]);
 await db.query('SET LOCAL ROLE rockdev_operator');const recovered=await recover(request,true),replayed=await recover(request,true);await db.query('RESET ROLE');
 check('recovery-is-idempotent',recovered.applied&&replayed.replayed&&recovered.queueGeneration===replayed.queueGeneration);
 await reject('request-id-cannot-be-reused-for-other-content',{...request,reason:'different'},true);
 const restored=await rows();check('completed-request-reopens-in-original-position',restored.find(s=>s.id===small.id).state==='QUEUED'&&restored.filter(s=>s.state==='QUEUED').map(s=>s.id).join()===small.id+','+park.id);
 check('withdrawal-restores-historical-candidate-actionability',!(await db.query('SELECT rockdev.discovery_candidate_is_superseded($1) value',[historicalCandidate])).rows[0].value);
 check('queue-stays-paused',(await listScanningSelections(db,{})).queuePaused===true);
 check('unrelated-draft-is-preserved',restored.find(s=>s.id===draftId).state==='DRAFT');
 check('old-receipts-and-completions-are-immutable',oldReceipts===sha((await db.query('SELECT * FROM rockdev.discovery_receipts ORDER BY id')).rows)&&oldCompletions===sha((await db.query('SELECT * FROM rockdev.scanning_completion_events ORDER BY id')).rows));
 check('replacement-batches-do-not-copy-terminal-cells',(await db.query(`SELECT count(*)::int n FROM rockdev.scanning_manual_cells m JOIN rockdev.scanning_selection_batches l ON l.batch_id=m.request_id WHERE l.active AND l.selection_id=ANY($1::uuid[])`,[[small.id,park.id]])).rows[0].n===0);
 check('unfinished-old-jobs-retired',(await jobs()).filter(j=>oldQueued.some(q=>q.id===j.id)).every(j=>j.state==='CANCELLED'));
 check('withdrawn-revision-cannot-provide-compatible-credit',!(await compatible(original[0],await inputs(small.id))));
 await prepareScanningSelectionBatch(db);await prepareScanningSelectionBatch(db);await reconcileScanningProgress(db);
 const prepared=await rows();check('all-overlapping-credit-is-reset',prepared.filter(s=>[small.id,park.id].includes(s.id)).every(s=>s.resolvedCount===0));
 check('paused-queue-admits-no-jobs',(await service.register(registration,actor)).queued===0);
 // Isolated fixture explicitly resumes to exercise shared work. Production
 // recovery never executes these two lines.
 await db.query('UPDATE rockdev.scanning_selection_control SET paused=false');await db.query('UPDATE rockdev.scanning_control SET paused=false');
 check('recovered-earliest-request-admits-one-scan',(await service.register(registration,actor)).queued===1);
 const next=(await jobs()).find(j=>j.state==='QUEUED'&&j.payload.configuration.scannerRevision===replacement);await finish(next);await reconcileScanningProgress(db);
 check('corrected-result-is-shared-with-later-overlap',(await rows()).find(s=>s.id===park.id).resolvedCount===1);
 check('park-admits-only-remainder',(await service.register(registration,actor)).queued===1);
 check('no-duplicate-corrected-cell-jobs',(await jobs()).filter(j=>j.payload.configuration.scannerRevision===replacement).length===2);
 const newest=sha('subsequent revision');
 await db.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance) VALUES($1,'POINT_CLOUD_V1','Next revision',$1,clock_timestamp(),'{}')`,[newest]);
 await db.query('UPDATE rockdev.discovery_processing_policy SET activation_receipt=$1',[JSON.stringify({scannerRevision:newest})]);
 await prepareScanningSelectionBatch(db);await reconcileScanningProgress(db);
 check('ordinary-revision-change-does-not-copy-scanned-credit',(await rows()).find(s=>s.id===park.id).resolvedCount===0);
 checks.push(...await pointCommunityChecks(db));
 if(process.env.POINT_PRESENCE_FIXTURE)checks.push(...await pointPresencePublicationChecks(db,pool,process.env.POINT_PRESENCE_FIXTURE));
 console.log(JSON.stringify({passed:true,checks,recovery:recovered,synthetic:true}));
}catch(error){console.log(JSON.stringify({passed:false,checks,diagnostic,error:String(error.stack)}));process.exitCode=1;}
finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
process.exit(process.exitCode??0);
