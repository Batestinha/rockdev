// Invoked by a real browser against the task-owned unpublished PostGIS fixture.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {commandScanningSelection} from '../../services/api/src/rockdev/scanning-selection-service.ts';
import {readRockdevActivity} from '../../services/api/src/activity-provider.ts';
import {ActivityQuerySchema} from '../../services/api/src/activity-contract.ts';
import {reconcileScanningLifecycle,checkpointAcquisition,assertAcquisitionClaim} from '../../services/api/src/rockdev/scanning-work-lifecycle.ts';
import {maintainScanningQueue} from '../../services/api/src/rockdev/scanning-maintenance.ts';
import {pointDownloadPlan} from '../../services/api/src/rockdev/incremental-source-service.ts';
import {discoveryDownloadProgress} from '../../services/api/src/rockdev/discovery-download-progress.ts';
import {NationalRawAssetsService} from '../../services/api/src/rockdev/national-raw-assets-service.ts';
import {readMigrationFiles} from '../migration-files.ts';
import {RockdevDgtAcquisitionService} from '../../services/api/src/rockdev/dgt-acquisition-service.ts';
import {RockdevDgtReleasePolicyService} from '../../services/api/src/rockdev/dgt-release-policy-service.ts';
import {discoveryDigest as hash} from '../../services/api/src/rockdev/discovery-support.ts';
const db=new pg.Client({host:'127.0.0.1',user:'rockdev_owner',database:'rockdev',connectionTimeoutMillis:5000});
let transaction=0;
const pool={query:(...a)=>db.query(...a),connect:async()=>{const name='browser_'+(++transaction);return {query:(sql,p)=>db.query(sql.startsWith('BEGIN')?'SAVEPOINT '+name:sql==='COMMIT'?'RELEASE SAVEPOINT '+name:sql==='ROLLBACK'?'ROLLBACK TO SAVEPOINT '+name:sql,p),release(){}};}};
const checks=[],check=(name,value)=>{checks.push({name,passed:Boolean(value)});assert(value,name);};
await db.connect();
try{
 if(!(await db.query("SELECT to_regclass('rockdev.schema_migrations') present")).rows[0].present){
  for(const role of ['rockdev_api','rockdev_operator','rockdev_map_pack_worker','rockdev_mergin_worker','rockdev_mergin_attachment_worker','rockdev_drawpile_worker','rockdev_drawpile_export_worker','rockdev_media_retention_worker','rockdev_recording_provider'])await db.query(`CREATE ROLE ${role} NOINHERIT NOSUPERUSER`);
 }
 for(const file of (await readMigrationFiles()).filter(file=>file.version<'310_')){
  if((await db.query("SELECT to_regclass('rockdev.schema_migrations') present")).rows[0].present&&(await db.query('SELECT 1 FROM rockdev.schema_migrations WHERE version=$1',[file.version])).rowCount)continue;
  await db.query('BEGIN');
  if(file.version.startsWith('236_'))await db.query(await readFile(new URL('./migration-boundary-fixture.sql',import.meta.url),'utf8'));
  await db.query(file.sql);await db.query('INSERT INTO rockdev.schema_migrations(version,sha256) VALUES($1,$2)',[file.version,file.sha256]);await db.query('COMMIT');
 }
 await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='20s'");await db.query('SET LOCAL jit=off');
 for(const file of (await readMigrationFiles()).filter(file=>file.version>='310_'))await db.query(file.sql);
 const scannerRevision=hash('lifecycle-current'),previousRevision=hash('lifecycle-previous');
 const actor=randomUUID(),worker=randomUUID(),boundary=randomUUID(),oldPlan=randomUUID(),pointPlan=randomUUID(),image='sha256:'+hash('current agent');
 await db.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
 for(const id of [scannerRevision,previousRevision])await db.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,provenance,first_seen_at) VALUES($1,'POINT_CLOUD_V1','Fixture',$1,'{}',clock_timestamp())`,[id]);
 await db.query("UPDATE rockdev.discovery_processing_policy SET engine='POINT_CLOUD_V1',activated_at=clock_timestamp(),activation_receipt=$1",[{scannerRevision}]);
 const geometry=(await db.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(-512,-512,8512,8512,3763),4326))::jsonb geometry')).rows[0].geometry;
 await db.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at) VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,clock_timestamp())`,[boundary,JSON.stringify(geometry),hash(boundary),actor]);
 for(const [id,config] of [[oldPlan,{}],[pointPlan,{engine:'POINT_CLOUD_V1',predecessorPlanId:oldPlan}]])await db.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration) VALUES($1,$2,$3,$4,$5)`,[id,boundary,actor,hash(id),config]);
 const service=new RockdevDgtAcquisitionService(pool,image);
 const seededPolicies=new Map();
 async function seed(plan,engine,state='QUEUED',options={}){
  const id=randomUUID(),catalog=randomUUID(),policyId=randomUUID(),point=engine==='POINT_CLOUD_V1';
  const policy={schemaVersion:1,collectionKey:point?'LIDAR_LAZ':'MDT_50CM',collectionId:id,providerCatalogSha256:hash(catalog),allowedAssetKeys:['data'],allowedOrigins:['https://fixture.example.test'],allowedPathPrefixes:['/download/'],gdalProfile:point?'DGT_LAZ_14_V1':'DGT_MDT_50CM_GEOTIFF_V1',licenseSha256:hash('fixture license'),attribution:'Synthetic source',agentImageDigest:options.agentImageDigest??(point?image:'sha256:'+hash('retired agent'))};
  await service.addCollectionPolicy(actor,{mutationId:randomUUID(),policyId,policy,policySha256:hash(policy)});
  await db.query(`INSERT INTO rockdev.dgt_catalog_snapshots(id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service) VALUES($1,$1,$2,clock_timestamp(),$2,'{}','rockdev.dgt.worker')`,[catalog,hash(catalog)]);
  await db.query(`INSERT INTO rockdev.dgt_collection_snapshots(id,catalog_snapshot_id,provider_collection_id,title,normalized_sha256,review_status,matched_policy_id,observed_at) VALUES($1,$2,$3,'Fixture',$4,'DOWNLOADABLE',$5,clock_timestamp())`,[randomUUID(),catalog,id,hash(catalog),policyId]);
  const area=(await db.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys,requested_at) VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),$5,clock_timestamp()-interval '1 second') RETURNING ST_Area(geometry::geography) area,ST_Area(ST_Envelope(geometry)::geography) envelope`,[id,actor,hash(id),JSON.stringify(geometry),JSON.stringify([policy.collectionKey])])).rows[0];
  const assets=[{collectionId:id,itemId:'fixture-tile',footprint:geometry,assetKey:'data',stableMetadataSha256:hash(id),estimatedBytes:100}];
  const createdAtMs=Date.now();
  await service.completePreview({previewId:id,state:'READY',geometry,polygonAreaSquareMetres:area.area,envelopeAreaSquareMetres:area.envelope,collections:[policy.collectionKey],inventory:assets.map((a,ordinal)=>({ordinal,...a})),inventorySha256:hash(assets),estimatedBytes:100,catalogSha256:hash(catalog),policySetSha256:hash([hash(policy)]),attribution:[policy.attribution],licenseSha256:[policy.licenseSha256],createdAt:new Date(createdAtMs).toISOString(),expiresAt:new Date(createdAtMs+3600000).toISOString()});
  const job=(await service.confirm(actor,id,{mutationId:randomUUID(),inventorySha256:hash(assets)})).job;
  if(plan)await db.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state,preview_id,acquisition_job_id) VALUES($1,$2,0,0,'DOWNLOAD',$3,$4)`,[randomUUID(),plan,id,job.jobId]);
  if(state!=='QUEUED')await db.query(`INSERT INTO rockdev.dgt_acquisition_job_events(id,job_id,state,evidence_sha256,actor_service,occurred_at,failure_code) VALUES($1,$2,$3,$4,'rockdev.dgt.worker',clock_timestamp(),$5)`,[randomUUID(),job.jobId,state,hash(state),options.failureCode??null]);
  seededPolicies.set(job.jobId,policy);
  return job.jobId;
 }
 const old=await seed(oldPlan,'LEGACY','PUBLISHING');
 const current=await seed(pointPlan,'POINT_CLOUD_V1','PUBLISHING');
 const before=hash((await db.query('SELECT to_jsonb(j) job,(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM rockdev.dgt_acquisition_job_events e WHERE e.job_id=j.id) events FROM rockdev.dgt_acquisition_jobs j WHERE j.id=$1',[old])).rows);
 async function request(name,position,cells,state='QUEUED'){
  const id=randomUUID(),batch=randomUUID();
  await db.query(`INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,queue_position) VALUES($1,$2,$3,'FRESH',$4,$5)`,[id,actor,name,state,position]);
  await db.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs) VALUES($1,$2,$3,$4)`,[batch,actor,hash(batch),{engine:'POINT_CLOUD_V1',acquisitionPlanId:pointPlan,configuration:{scannerRevision},models:{}}]);
  await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[batch]);
  await db.query('INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,prepared,selection_revision) VALUES($1,$2,true,true,1)',[id,batch]);
  for(const x of cells){
   await db.query("INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin) VALUES($1,$2,0,'FREE')",[id,x]);
   await db.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask) VALUES($1,$2,0,'{"fullyExcluded":false}')`,[batch,x]);
  }return {id,batch};
 }
 const first=await request('Praia fixture',0,[0,1,2]),later=await request('Overlapping park fixture',1,[2,3],'PAUSED');
 await db.query('UPDATE rockdev.scanning_selection_control SET paused=true,queue_generation=queue_generation+1');
 check('paused-acquisition-still-owned', (await db.query('SELECT rockdev.dgt_acquisition_needed($1) needed',[current])).rows[0].needed);
 const pins=(await db.query('SELECT count(*)::int n FROM rockdev.dgt_frontier_pins')).rows[0].n;
 check('paused-network-admission-is-false',!await service.networkWorkPending());
 check('paused-read-only-plan-is-empty',(await pointDownloadPlan(db)).orders.size===0);
 check('admission-does-not-create-pins',(await db.query('SELECT count(*)::int n FROM rockdev.dgt_frontier_pins')).rows[0].n===pins);
 check('paused-worker-cannot-claim',await service.nextAcquisitionJob(worker,'incremental-files-v1')===undefined);
 const raw=new NationalRawAssetsService(pool,image);check('paused-raw-recovery-cannot-start',!await raw.pending()&&await raw.claim()===undefined);
 const batchesBefore=(await db.query('SELECT count(*)::int n FROM rockdev.scanning_manual_batches')).rows[0].n;
 const maintenance=await maintainScanningQueue(pool);
 check('paused-maintenance-retires-without-preparing-masks',maintenance.busy&&maintenance.paused&&
  (await db.query('SELECT count(*)::int n FROM rockdev.scanning_manual_batches')).rows[0].n===batchesBefore);
 check('obsolete-acquisition-retired',(await db.query("SELECT 1 FROM rockdev.scanning_work_retirements WHERE kind='ACQUISITION' AND job_id=$1",[old])).rowCount===1);
 check('needed-acquisition-is-not-retired',(await db.query("SELECT 1 FROM rockdev.scanning_work_retirements WHERE job_id=$1",[current])).rowCount===0);
 check('obsolete-staging-has-ledger-work',(await service.nextRetentionWork())?.jobId===old);
 await db.query('SAVEPOINT staging_retention');
 const retention=await service.nextRetentionWork(),purge={retentionEventId:randomUUID(),jobId:old,action:'PURGE_REQUESTED',objectKeySha256:retention.objectKeySha256,reasonCode:retention.reasonCode,eligibleAt:retention.eligibleAt};
 await service.recordRetentionEvent({...purge,evidenceSha256:hash(purge)});
 check('staging-purge-has-exclusive-bounded-lease',await service.nextRetentionWork()===undefined);
 const competing={...purge,retentionEventId:randomUUID()};await assert.rejects(()=>service.recordRetentionEvent({...competing,evidenceSha256:hash(competing)}));check('second-purge-cannot-steal-live-lease',true);
 await db.query("UPDATE rockdev.dgt_staging_purge_leases SET expires_at=clock_timestamp()-interval '1 second' WHERE job_id=$1",[old]);
 check('interrupted-purge-can-be-retried',(await service.nextRetentionWork())?.state==='PURGE_REQUESTED');
 await service.recordRetentionEvent({...competing,evidenceSha256:hash(competing)});
 const acknowledged={...purge,retentionEventId:randomUUID(),action:'PURGE_ACKNOWLEDGED',acknowledgedAt:new Date().toISOString()};
 await service.recordRetentionEvent({...acknowledged,evidenceSha256:hash(acknowledged)});
 check('acknowledged-purge-is-not-repeated',await service.nextRetentionWork()===undefined);
 await db.query('ROLLBACK TO SAVEPOINT staging_retention');await db.query('RELEASE SAVEPOINT staging_retention');

 const read=query=>readRockdevActivity(pool,ActivityQuerySchema.parse({view:'all',...query}));
 const paused=await read({view:'active'});
 check('only-named-requests-count-in-active-work',paused.tasks.length===2&&paused.counts.total===3&&paused.counts.running===0&&paused.counts.waiting===2&&paused.tasks.every(t=>t.id.startsWith('rockdev:scan-request:')&&t.state==='paused'));
 check('overlapping-requests-have-distinct-cell-counts',paused.tasks.find(t=>t.title==='Praia fixture').progress.total===3&&paused.tasks.find(t=>t.title==='Overlapping park fixture').progress.total===2);
 const oldDetail=(await read({id:'rockdev:acquisition:'+old})).tasks[0];
 check('old-deep-link-shows-retirement',oldDetail.state==='superseded'&&oldDetail.reason==='no_current_consumer');
 const currentDetail=(await read({id:'rockdev:acquisition:'+current})).tasks[0];
 check('publishing-event-with-no-live-worker-is-not-running',currentDetail.state==='paused');
 const downloadPaused=await discoveryDownloadProgress(db);
 check('discovery-downloads-use-pause-and-live-claims',downloadPaused.status==='PAUSED'&&downloadPaused.recent.every(a=>!a.workerAlive&&a.jobId!==old));
 check('request-has-stable-child-links',paused.tasks.find(t=>t.title==='Praia fixture').scanRequest.jobIds.includes('rockdev:acquisition:'+current));
 await db.query('UPDATE rockdev.scanning_selection_control SET paused=false,queue_generation=queue_generation+1');
 check('resume-admits-only-required-file',await service.networkWorkPending());
 const work=await service.nextAcquisitionJob(worker,'incremental-files-v1');
 check('claim-uses-the-same-plan',work?.job.jobId===current&&JSON.stringify(work.itemOrder)==='[0]');
 check('shared-file-does-not-run-later-paused-request',(await read({id:'rockdev:scan-request:'+later.id})).tasks[0].state==='paused');
 check('live-worker-is-visible-on-request',(await read({id:'rockdev:scan-request:'+first.id})).tasks[0].state==='running');
 check('discovery-downloads-show-live-worker',(await discoveryDownloadProgress(db)).recent.some(a=>a.jobId===current&&a.workerAlive));
 const checkpoint={jobId:current,claimId:work.claim.claimId,workerInstanceId:worker,outcome:'YIELDED',reason:'frontier_checkpoint'};
 check('checkpoint-ends-claim',(await checkpointAcquisition(pool,checkpoint)).recorded&&!(await db.query('SELECT rockdev.dgt_claim_live($1) live',[work.claim.claimId])).rows[0].live);
 check('checkpoint-replay-is-idempotent',(await checkpointAcquisition(pool,checkpoint)).replayed);
 let denied=false;try{await assertAcquisitionClaim(db,current,work.claim.claimId,worker);}catch{denied=true;}
 check('ended-worker-cannot-publish',denied);
 const hb={heartbeatId:randomUUID(),claimId:work.claim.claimId,jobId:current,workerInstanceId:worker,occurredAt:new Date().toISOString()};
 await assert.rejects(()=>service.heartbeatClaim({...hb,evidenceSha256:hash(hb)}));check('ended-claim-cannot-be-revived-by-heartbeat',true);
 await assert.rejects(()=>checkpointAcquisition(pool,{...checkpoint,outcome:'COMPLETED'}));check('conflicting-checkpoint-is-rejected',true);
 const resumed=await service.nextAcquisitionJob(worker,'incremental-files-v1');
 check('resume-keeps-job-inventory-with-new-claim',resumed?.job.jobId===current&&resumed.claim.claimId!==work.claim.claimId&&resumed.itemOrder[0]===0);
 await checkpointAcquisition(pool,{...checkpoint,claimId:resumed.claim.claimId});
 // Missing raw-cache rows are recovered from retained immutable evidence.
 await db.query('SAVEPOINT raw_lifecycle');
 const fileSha=hash('retained native file'),metadataSha=hash('retained native metadata'),validationId=randomUUID(),intentId=randomUUID();
 const metadata=(await db.query('SELECT i.stable_metadata_sha256 FROM rockdev.dgt_acquisition_jobs j JOIN rockdev.dgt_acquisition_inventory i ON i.preview_id=j.preview_id WHERE j.id=$1 AND i.ordinal=0',[current])).rows[0].stable_metadata_sha256;
 await db.query(`INSERT INTO rockdev.dgt_acquisition_item_validation_evidence(id,job_id,item_ordinal,refreshed_metadata_sha256,validator_kind,validator_sha256,gdal_profile,gdal_evidence_sha256,byte_size,content_sha256,validation_sha256,validated_at)
  VALUES($1,$2,0,$3,'ETAG',$3,'DGT_LAZ_14_V1',$4,100,$5,$6,clock_timestamp())`,[validationId,current,metadata,metadataSha,fileSha,hash(validationId)]);
 await db.query(`INSERT INTO rockdev.dgt_acquisition_publication_intents(id,job_id,item_ordinal,validation_evidence_id,object_key,content_sha256,byte_size,intent_sha256)
  VALUES($1,$2,0,$3,$4,$5,100,$6)`,[intentId,current,validationId,`sha256/${fileSha.slice(0,2)}/${fileSha}`,fileSha,hash(intentId)]);
 check('missing-cache-row-remains-in-download-plan',(await pointDownloadPlan(db)).missing.includes(fileSha));
 check('retained-file-recovery-admission-is-pure',await service.networkWorkPending()&&!(await db.query('SELECT 1 FROM rockdev.national_raw_cache WHERE sha256=$1',[fileSha])).rowCount);
 check('known-file-does-not-reclaim-whole-inventory',await service.nextAcquisitionJob(worker,'incremental-files-v1')===undefined);
 check('claim-prepares-only-missing-file',(await db.query('SELECT reacquisition_id FROM rockdev.national_raw_cache WHERE sha256=$1',[fileSha])).rows[0]?.reacquisition_id);
 const recovery=await raw.claim();check('recovery-keeps-frozen-file-and-policy',recovery?.sha256===fileSha&&recovery.inventory.ordinal===0&&recovery.publicationIntentId===intentId&&recovery.policy.agentImageDigest===image);
 check('raw-recovery-runs-only-its-admitting-request',(await read({id:'rockdev:scan-request:'+first.id})).tasks[0].state==='running'&&(await read({id:'rockdev:scan-request:'+later.id})).tasks[0].state==='paused');
 check('raw-recovery-visible-in-discovery',(await discoveryDownloadProgress(db)).status==='DOWNLOADING');
 await db.query('UPDATE rockdev.scanning_selection_control SET paused=true');
 check('pause-keeps-draining-raw-recovery-visible',(await read({id:'rockdev:scan-request:'+first.id})).tasks[0].state==='running');
 await raw.failed({sha256:fileSha,operationId:recovery.operationId,reason:'YIELD'});
 check('yielded-raw-recovery-leaves-running-state',(await read({id:'rockdev:scan-request:'+first.id})).tasks[0].state!=='running');
 await db.query('UPDATE rockdev.scanning_selection_control SET paused=false');
 check('yield-releases-recovery-lease',(await db.query('SELECT lease_until FROM rockdev.national_raw_cache WHERE sha256=$1',[fileSha])).rows[0].lease_until===null);
 const abandonedSha=hash('obsolete bytes'),holdSha=hash('held obsolete bytes'),operation=randomUUID(),hold=randomUUID();
 for(const sha of [abandonedSha,holdSha])await db.query('INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id,present,reacquisition_id) VALUES($1,100,$2,true,$3)',[sha,old,sha===abandonedSha?operation:null]);
 await db.query("INSERT INTO rockdev.national_raw_holds(id,sha256,owner,reason) VALUES($1,$2,'fixture','retention protection')",[hold,holdSha]);
 await db.query('UPDATE rockdev.scanning_selection_control SET paused=true');
 const eviction=await raw.evict();
 check('only-unowned-unheld-bytes-are-authorized',eviction.objects.length===1&&eviction.objects[0].sha256===abandonedSha);
 check('abandoned-recovery-is-retired-once',(await db.query("SELECT 1 FROM rockdev.national_raw_events WHERE operation_id=$1 AND event='REACQUISITION_RETIRED'",[operation])).rowCount===1);
 await raw.removed(eviction.objects[0]);check('retired-eviction-retry-is-idempotent',(await raw.removed(eviction.objects[0])).recorded&&(await raw.evict()).objects.length===0);
 check('later-paused-request-keeps-known-raw-input',(await db.query('SELECT reacquisition_id FROM rockdev.national_raw_cache WHERE sha256=$1',[fileSha])).rows[0].reacquisition_id===recovery.operationId);
 check('pause-does-not-start-file-recovery',await raw.claim()===undefined);
 await db.query('ROLLBACK TO SAVEPOINT raw_lifecycle');await db.query('RELEASE SAVEPOINT raw_lifecycle');
 await db.query('SAVEPOINT draining_acquisition');
 const drainingWork=await service.nextAcquisitionJob(worker,'incremental-files-v1');check('draining-fixture-has-an-admitted-worker',drainingWork?.job.jobId===current);
 for(const selection of [first,later])await commandScanningSelection(pool,actor,{action:'CANCEL',requestId:randomUUID(),selectionId:selection.id,expectedRevision:1});
 await reconcileScanningLifecycle(db);
 check('cancelled-request-stops-new-work-with-live-claim-retained',(await db.query("SELECT 1 FROM rockdev.scanning_work_retirements WHERE kind='ACQUISITION' AND job_id=$1",[current])).rowCount===1&&(await read({id:'rockdev:acquisition:'+current})).tasks[0].state==='running');
 check('live-retired-staging-is-protected',!(await db.query('SELECT rockdev.dgt_retired_staging_safe($1) safe',[current])).rows[0].safe);
 await checkpointAcquisition(pool,{...checkpoint,claimId:drainingWork.claim.claimId,outcome:'RETIRED',reason:'no_current_consumer'});
 check('retirement-checkpoint-leaves-running-list',(await read({id:'rockdev:acquisition:'+current})).tasks[0].state==='superseded');
 await db.query('ROLLBACK TO SAVEPOINT draining_acquisition');await db.query('RELEASE SAVEPOINT draining_acquisition');
 // A later paused request is a consumer even after the first request finishes.
 await db.query("UPDATE rockdev.scanning_manual_cells SET state='SCANNED' WHERE request_id=$1",[first.batch]);
 check('later-paused-request-protects-shared-input',(await db.query('SELECT rockdev.dgt_acquisition_needed($1,0) needed',[current])).rows[0].needed);
 const after=await read({id:'rockdev:scan-request:'+first.id});
 check('resolved-progress-shares-cell-projection',after.tasks[0].progress.completed===3&&after.tasks[0].scanRequest.cells.scanned===3);
 await db.query("UPDATE rockdev.scanning_manual_cells SET state=CASE cell_x WHEN 2 THEN 'SKIPPED' ELSE 'UNAVAILABLE' END WHERE request_id=$1",[later.batch]);
 const outcomes=(await read({id:'rockdev:scan-request:'+later.id})).tasks[0].scanRequest.cells;
 check('skipped-and-unavailable-are-distinct-from-scanned',outcomes.resolved===2&&outcomes.scanned===0&&outcomes.skipped===1&&outcomes.unavailable===1);
 check('old-evidence-unchanged',before===hash((await db.query('SELECT to_jsonb(j) job,(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM rockdev.dgt_acquisition_job_events e WHERE e.job_id=j.id) events FROM rockdev.dgt_acquisition_jobs j WHERE j.id=$1',[old])).rows));
 await db.query('SAVEPOINT obsolete_scans');
 const expiredScan=randomUUID(),completeScan=randomUUID();
 for(const [id,state,lease] of [[expiredScan,'QUEUED',false],[completeScan,'COMPLETED',false]]){
  const origin=51200+[expiredScan,completeScan].indexOf(id)*512;
  const payload={configuration:{engine:'POINT_CLOUD_V1',scannerRevision:previousRevision},models:{},terrain:{sourceManifestSha256:hash('historic source'),source:{format:'LAS_LAZ',nativeCrs:'EPSG:3763'},cell:{bounds:[origin,51200,origin+512,51712]},scanPolicyMask:{version:'mandatory-exclusion-v2',sha256:hash('historic mask'),fullyExcluded:false}}};
  await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,lease_id,lease_until,completed_at)
   VALUES($1,$2,'SCAN',$3,$2,'MAINLAND',$4,CASE WHEN $5 THEN gen_random_uuid() END,CASE WHEN $5 THEN clock_timestamp()+interval '5 minutes' END,CASE WHEN $4='COMPLETED' THEN clock_timestamp() END)`,[id,hash(id),payload,state,lease]);
 }
 await db.query("UPDATE rockdev.scanning_lifecycle_sweeps SET checked_at='epoch'");await reconcileScanningLifecycle(db);
 check('old-pending-scan-is-retired-and-cancelled',(await db.query("SELECT state='CANCELLED' valid FROM rockdev.discovery_jobs WHERE id=$1",[expiredScan])).rows[0].valid);
 check('old-scan-link-remains-in-history',(await read({id:'rockdev:discovery:'+expiredScan})).tasks[0].state==='superseded');
 check('completed-scan-evidence-is-never-retired',!(await db.query('SELECT 1 FROM rockdev.scanning_work_retirements WHERE job_id=$1',[completeScan])).rowCount);
 await db.query('ROLLBACK TO SAVEPOINT obsolete_scans');await db.query('RELEASE SAVEPOINT obsolete_scans');
 await db.query('SET LOCAL ROLE rockdev_api');check('api-can-read-new-projection',(await read({id:'rockdev:scan-request:'+first.id})).tasks.length===1);await db.query('RESET ROLE');
 await db.query("UPDATE rockdev.scanning_manual_cells SET state='PENDING' WHERE request_id=$1",[first.batch]);
 await db.query('SET LOCAL transaction_read_only=on');
 check('unpaused-work-plan-runs-in-read-only-transaction',(await pointDownloadPlan(db)).orders.get(current)?.[0]===0&&await service.networkWorkPending());
 console.log(JSON.stringify({passed:true,checks,snapshots:{paused,detail:after.tasks[0],retired:oldDetail,outcomes}}));
}catch(error){console.log(JSON.stringify({passed:false,checks,error:String(error.stack)}));process.exitCode=1;}
finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
process.exit(process.exitCode??0);
