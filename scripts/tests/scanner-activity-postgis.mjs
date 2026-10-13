// Invoked only by the real-browser fixture, in an unpublished disposable DB.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import pg from 'pg';
import Fastify from 'fastify';
import {registerDiscoveryRoutes} from '../../services/api/src/rockdev/discovery-routes.ts';
import {platformOperationId} from '../../services/api/src/platform-operation.ts';
import {RockdevPlaceService} from '../../services/api/src/rockdev/place-service.ts';
import {DiscoveryService} from '../../services/api/src/rockdev/discovery-service.ts';
import {discoveryProgress} from '../../services/api/src/rockdev/discovery-progress-service.ts';
import {DiscoveryProgressSchema,DiscoveryProgressV7Schema} from '@topomare/rockdev-contracts';
import {readMigrationFiles} from '../migration-files.ts';
const db=new pg.Client({host:'127.0.0.1',user:'rockdev_owner',database:'rockdev',connectionTimeoutMillis:5000});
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
 const actor=randomUUID(),sourceSha=sha('synthetic sources'),water='rescan-browser-water';
 await db.query(`INSERT INTO rockdev.hierarchy_epoch_cutovers(id,epoch,protected_backup_sha256,drained_legacy_offline_evidence_sha256,drained_mergin_evidence_sha256,mergin_version,catalog_reader_versions,workspace_reader_versions,activated_by)
  VALUES($1,2,$2,$2,$2,'isolated-fixture',ARRAY['map-catalog.v1','map-catalog.v2','map-catalog.v3'],ARRAY[1,2,3,4]::smallint[],$3)`,[randomUUID(),sourceSha,actor]);
 await db.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
  VALUES($1,'https://fixture.invalid/water',$2,clock_timestamp(),'ODbL-1.0','Synthetic rollback fixture','{"state":"READY"}',0,true)`,[water,sourceSha]);
 await db.query(`INSERT INTO rockdev.discovery_water_snapshots(snapshot_id,source_sha256,receipt,territories)
  VALUES($1,$2,'{"contract":"topomare.rockdev.osm-geographic-extraction.v6","counts":{"invalidWaterGeometry":0,"waterAreas":0}}',ARRAY['MAINLAND'])`,[water,sourceSha]);
 await db.query(`INSERT INTO rockdev.discovery_sources(manifest_sha256,source_id,source_version,modality,territory,manifest,geography)
  VALUES($1,'synthetic-registered-source','fixture','LIDAR','MAINLAND','{"format":"LAS_LAZ"}',ST_MakeEnvelope(-20,20,0,60,4326))`,[sourceSha]);
 await db.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
  VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(-1024,-1024,4096,4096,3763),4326)),$2,$2,$3,clock_timestamp())`,[randomUUID(),sourceSha,actor]);
 const geo=async(bounds)=> (await db.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326),15)::jsonb g',bounds)).rows[0].g;
 const polygon=b=>({type:'MultiPolygon',coordinates:[[[[b[0],b[1]],[b[2],b[1]],[b[2],b[3]],[b[0],b[3]],[b[0],b[1]]]]]});
 const masks=async geometry=>({version:'mandatory-exclusion-v2',waterSnapshotId:water,sha256:sha(geometry??'empty'),
  geologySnapshotIds:[],settlementSnapshotId:water,components:[],coreSquareMetres:512*512,excludedCoreSquareMetres:geometry?512*512:0,fullyExcluded:Boolean(geometry),diagnostics:[],...(geometry?{geometry}:{})});
 let ordinal=0;
 const job=async({generation=0,source='source-'+ordinal++,bounds=[0,0,512,512],mask=undefined,revision=undefined}={})=>{
  const id=randomUUID();mask??=await masks(null);
  const payload={terrain:{source:{sourceId:source,nativeCrs:'EPSG:3763',format:'LAS_LAZ',assets:[{fileName:'synthetic.laz',metricBounds:bounds}],resolutionMetres:.5},cell:{bounds,haloMetres:256},sourceManifestSha256:sourceSha,scanPolicyMask:mask},
   configuration:{engine:'POINT_CLOUD_V1',...(revision?{scannerRevision:revision}:{}),...(generation?{coverageVersion:'native-point-coverage-v1',resultGeneration:generation}:{})},models:{}};
  await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state)
   VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','QUEUED')`,[id,sha(id),JSON.stringify(payload)]);
  return {id,payload,generation,source,bounds,mask};
 };
 // Seed an already-admitted worker lease; this fixture exercises coverage, not queue admission.
 const runningLease=async j=>{
  await db.query("UPDATE rockdev.discovery_jobs SET lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '10 minutes' WHERE id=$1",[j.id]);
  await db.query("UPDATE rockdev.discovery_jobs SET state='RUNNING' WHERE id=$1",[j.id]);
 };
 const complete=async(j,assessed=null,eligible=assessed?1000:0)=>{
  if(j.generation){
   const area=assessed?(await db.query('SELECT ST_Area(ST_GeomFromGeoJSON($1)) a',[JSON.stringify(assessed)])).rows[0].a:0;
   const evidence={contract:'topomare.rockdev.point-cloud-measurement.v1',sourceId:j.source,sourceSha256:sourceSha,crs:'EPSG:3763',coreBounds:j.bounds,
    maskSha256:j.mask.sha256,totalCorePoints:eligible,eligibleCorePoints:eligible,excludedCorePoints:0,sourceSha256s:[sourceSha],meanPointSpacingMetres:.5,windowsCompleted:64,windowsTotal:64,
    coverage:{contract:'topomare.rockdev.point-coverage.v1',maximumSupportEdgeMetres:2,minimumSupportPoints:10,supportRadiusMetres:1.5,contextMarginMetres:4,assessed,assessedSquareMetres:area}};
   await db.query(`INSERT INTO rockdev.discovery_scan_metrics(scan_job_id,source_sha256,native_crs,cell_x,cell_y,native_resolution,valid_core_pixels,total_core_pixels,geography,evidence,evidence_sha256,measurement_kind)
    VALUES($1,$2,3763,$3,$4,.5,$5,$5,ST_Multi(ST_GeomFromGeoJSON($6)),$7,$8,'POINTS')`,[j.id,sourceSha,j.bounds[0]/512,j.bounds[1]/512,eligible,JSON.stringify(await geo(j.bounds)),JSON.stringify(evidence),sha(evidence)]);
  }
  await db.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,'{"status":"COMPLETED","synthetic":true}',true)`,[randomUUID(),j.id,sha(j.id+'receipt')]);
  await db.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',lease_id=NULL,lease_until=NULL,completed_at=clock_timestamp() WHERE id=$1",[j.id]);
 };


 const scannerA=sha('activity-scanner-A'),scannerB=sha('activity-scanner-B'),scannerC=sha('activity-scanner-C');
 for(const id of [scannerA,scannerB,scannerC])await db.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance) VALUES($1,'POINT_CLOUD_V1','Point cloud',$1,clock_timestamp(),'{}')`,[id]);
 const activate=async id=>db.query(`UPDATE rockdev.discovery_processing_policy SET engine='POINT_CLOUD_V1',activated_at=clock_timestamp(),activation_receipt=$1`,[JSON.stringify({scannerRevision:id,qualification:'PROVISIONAL_COMMUNITY_LEARNING'})]);
 const read=async()=>DiscoveryProgressV7Schema.parse(await discoveryProgress(pool,{detailContract:'7'}));
 const save=(name,progress)=>{snapshots[name]={progress};};
 await activate(scannerA);const empty=await read();save('empty',empty);
 check('new-scanner-has-zero-admitted-jobs',empty.scans.total===0&&empty.history.scans.total===0&&empty.recent.length===0);
 const old=[];for(let i=0;i<3;i++){const j=await job({generation:i+1,revision:scannerA});await complete(j);old.push(j);}
 const evidence=async()=>sha((await db.query('SELECT j.id,j.payload,j.state,r.receipt_sha256,r.receipt,m.evidence_sha256,m.evidence FROM rockdev.discovery_jobs j JOIN rockdev.discovery_receipts r ON r.job_id=j.id JOIN rockdev.discovery_scan_metrics m ON m.scan_job_id=j.id WHERE j.id=ANY($1::uuid[]) ORDER BY j.id',[old.map(j=>j.id)])).rows);
 const retained=await evidence(),original=await read();
 check('three-current-job-completions-count-without-candidates',original.scans.completed===3&&original.history.scans.total===0);
 check('repeated-scans-are-jobs-not-distinct-cells',(await db.query("SELECT count(DISTINCT payload#>'{terrain,cell,bounds}')::int n FROM rockdev.discovery_jobs WHERE id=ANY($1::uuid[])",[old.map(j=>j.id)])).rows[0].n===1);
 await activate(scannerB);const historical=await read();save('historical',historical);
 check('rollout-resets-current-progress-before-admission',historical.scannerRevision===scannerB&&historical.scans.total===0&&historical.lidar.completed===0&&historical.imagery.total===0);
 check('historical-completions-and-outcomes-retained',historical.history.scans.completed===3&&historical.history.recent.length===3&&historical.history.recent.every(j=>j.scannerRevision===scannerA));
 check('old-outcomes-and-last-completion-do-not-leak',historical.recent.length===0&&historical.lastProgressAt===null);
 check('results-refresh-token-changes-on-empty-rollout',historical.resultsRevision!==original.resultsRevision);
 check('download-accounting-survives-revision-change',JSON.stringify(historical.downloads)===JSON.stringify(original.downloads)&&JSON.stringify(historical.acquisition)===JSON.stringify(original.acquisition));
 await db.query("SELECT set_config('rockdev.scanner_revisions',$1,true),set_config('rockdev.scanner_history','true',true)",[JSON.stringify([scannerA])]);
 check('candidate-history-filter-cannot-change-current-progress',(await read()).scans.completed===0);
 await db.query("SELECT set_config('rockdev.scanner_revisions','',true),set_config('rockdev.scanner_history','false',true)");
 const current=await job({generation:4,revision:scannerB}),selection=randomUUID(),batch=randomUUID();
 const inputs={engine:'POINT_CLOUD_V1',sourceManifestSha256s:[sourceSha],configuration:current.payload.configuration,models:{LIDAR:{}}};
 await db.query(`INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,queue_position) VALUES($1,$2,'Isolated activity request','FRESH','QUEUED',0)`,[selection,actor]);
 await db.query(`INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin) VALUES($1,0,0,'FREE')`,[selection]);
 await db.query('INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs) VALUES($1,$2,$3,$4)',[batch,actor,sha(batch),JSON.stringify(inputs)]);
 await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[batch]);
 await db.query('INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,prepared,selection_revision) VALUES($1,$2,true,true,1)',[selection,batch]);
 await db.query('INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask) VALUES($1,0,0,$2)',[batch,JSON.stringify(current.mask)]);
 check('fixture-request-is-eligible-for-admission',(await db.query('SELECT rockdev.scanning_job_selected(j) allowed FROM rockdev.discovery_jobs j WHERE id=$1',[current.id])).rows[0].allowed===true);
 const queued=await read();save('queued',queued);
 check('current-queue-excludes-historical-completions',queued.scans.total===1&&queued.scans.queued===1&&queued.scans.completed===0&&queued.history.scans.completed===3);
 await db.query("UPDATE rockdev.discovery_jobs SET failure_code='fixture_retry' WHERE id=$1",[current.id]);
 const retrying=await read();save('retrying',retrying);
 check('current-retry-is-not-completion-or-ordinary-queue',retrying.scans.retrying===1&&retrying.scans.queued===0&&retrying.scans.completed===0&&retrying.problems[0].id===current.id);
 await runningLease(current);const running=await read();save('running',running);
 check('live-current-worker-counts-once',running.scans.running===1&&running.scans.retrying===0&&running.active[0].scannerRevision===scannerB);
 await complete(current);const completed=await read();save('completed',completed);
 check('completed-current-scan-with-no-candidates-is-complete',completed.scans.completed===1&&completed.scans.total===1&&completed.recent.length===1&&completed.recent[0].id===current.id&&(await db.query('SELECT count(*)::int n FROM rockdev.discovery_candidates WHERE job_id=$1',[current.id])).rows[0].n===0);
 const unavailable=await job({revision:scannerB}),skipped=await job({revision:scannerB});
 await db.query("UPDATE rockdev.discovery_jobs SET state='NO_DATA' WHERE id=$1",[unavailable.id]);
 await db.query("UPDATE rockdev.discovery_jobs SET state='SKIPPED',failure_code='POLICY_EXCLUDED_CORE' WHERE id=$1",[skipped.id]);
 const outcomes=await read();save('outcomes',outcomes);
 check('skipped-and-no-data-count-as-finished-not-scanned',outcomes.scans.total===3&&outcomes.scans.completed===1&&outcomes.scans.skipped===1&&outcomes.scans.unavailable===1);
 const cancelled=await job({generation:4,revision:scannerB});await db.query("UPDATE rockdev.discovery_jobs SET state='CANCELLED' WHERE id=$1",[cancelled.id]);
 check('cancelled-job-does-not-inflate-denominator',(await read()).scans.total===3);
 const late=await job({revision:scannerA});await runningLease(late);
 const oldRunning=await read();save('oldRunning',oldRunning);
 check('older-live-lease-visible-with-revision-label',oldRunning.scans.running===0&&oldRunning.history.scans.running===1&&oldRunning.active.some(j=>j.id===late.id&&j.scannerRevision===scannerA));
 await db.query("UPDATE rockdev.discovery_jobs SET failure_code='fixture_old_retry' WHERE id=$1",[late.id]);
 await db.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
 const oldRetry=await read();check('old-retry-does-not-pollute-current-problems',oldRetry.scans.retrying===0&&oldRetry.history.scans.retrying===1&&!oldRetry.problems.some(j=>j.id===late.id));
 await db.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
 await complete(late);const lateComplete=await read();
 check('late-old-completion-refreshes-history-without-current-completion',lateComplete.scans.completed===1&&lateComplete.history.scans.completed===4&&lateComplete.resultsRevision!==outcomes.resultsRevision);
 await db.query('SET LOCAL ROLE rockdev_api');check('api-role-can-read-revision-counts',(await read()).scans.completed===1);await db.query('RESET ROLE');
 const routes=Fastify(),service=new DiscoveryService(pool);
 registerDiscoveryRoutes({server:routes,pool,places:new RockdevPlaceService(pool,{check:async()=>({allowed:true})}),service,
  authorize:async(request,_reply,permission,operation)=>{assert.equal(permission,'rockdev.view');assert.notEqual(platformOperationId(request.method,request.url),'rockdev.unregistered');return operation({topomareUserId:actor},{});},domainError:(error,reply)=>reply.code(400).send({error:String(error)}),serviceAuthorized:()=>false,mediaGateway:undefined});
 try{
  for(const detailed of [false,true]){const reply=await routes.inject({url:'/v5/rockdev/detector/progress'+(detailed?'?detailContract=7':'')});diagnostic=reply.json();check('authorized-progress-contract-'+(detailed?'7':'6'),reply.statusCode===200&&DiscoveryProgressSchema.parse(reply.json()).schemaVersion===(detailed?7:6)&&reply.json().scans.completed===1);
   if(!detailed)check('strict-legacy-reader-keeps-original-shape',!('history' in reply.json())&&!('scannerRevision' in reply.json())&&!reply.json().recent.some(j=>'scannerRevision' in j));}
  const rejected=await routes.inject({url:'/v5/rockdev/detector/progress?detailContract=999'});check('unknown-progress-contract-rejected',rejected.statusCode===400);
 }finally{await routes.close();}
 await activate(scannerC);const rolled=await read();save('rolled',rolled);
 check('next-empty-rollout-resets-current-and-retains-both-predecessors',rolled.scans.total===0&&rolled.history.scans.completed===5&&rolled.history.scans.skipped===1&&rolled.history.scans.unavailable===1&&rolled.recent.length===0);
 check('next-empty-rollout-triggers-results-refresh',rolled.resultsRevision!==lateComplete.resultsRevision);
 check('historical-evidence-unchanged',await evidence()===retained);
 console.log(JSON.stringify({passed:true,checks,snapshots}));
}catch(error){console.log(JSON.stringify({passed:false,checks,diagnostic,error:String(error.stack)}));process.exitCode=1;}
finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
process.exit(process.exitCode??0);
