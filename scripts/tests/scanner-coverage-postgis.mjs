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
import {discoveryScanCoverage} from '../../services/api/src/rockdev/discovery-progress-service.ts';
import {DiscoveryScanCoverageV7Schema,DiscoveryScanCoverageV8Schema} from '@topomare/rockdev-contracts';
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
  const payload={terrain:{source:{sourceId:source,nativeCrs:'EPSG:3763',format:'LAS_LAZ',assets:[{metricBounds:bounds}],resolutionMetres:.5},cell:{bounds,haloMetres:256},sourceManifestSha256:sourceSha,scanPolicyMask:mask},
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

 const scannerA=sha('coverage-scanner-A'),scannerB=sha('coverage-scanner-B'),scannerC=sha('coverage-scanner-C');
 for(const id of [scannerA,scannerB,scannerC])await db.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance) VALUES($1,'POINT_CLOUD_V1','Point cloud',$1,clock_timestamp(),'{}')`,[id]);
 const activate=async id=>db.query(`UPDATE rockdev.discovery_processing_policy SET engine='POINT_CLOUD_V1',activated_at=clock_timestamp(),activation_receipt=$1`,[JSON.stringify({scannerRevision:id,qualification:'PROVISIONAL_COMMUNITY_LEARNING'})]);
 await activate(scannerA);
 const old=await job({generation:1,source:'stable-coverage-source',revision:scannerA});await complete(old,polygon([4,4,508,508]));
 const other=await job({generation:2,bounds:[512,0,1024,512],revision:scannerA});await complete(other,polygon([516,4,1020,508]));
 const excluded=await job({generation:3,bounds:[1024,0,1536,512],revision:scannerA});await complete(excluded,polygon([1028,4,1532,508]));
 const historicRows=async()=>(await db.query('SELECT j.id,j.payload,j.state,r.receipt_sha256,r.receipt,m.evidence_sha256,m.evidence FROM rockdev.discovery_jobs j JOIN rockdev.discovery_receipts r ON r.job_id=j.id JOIN rockdev.discovery_scan_metrics m ON m.scan_job_id=j.id WHERE j.id=ANY($1::uuid[]) ORDER BY j.id',[[old.id,other.id,excluded.id]])).rows;
 const retained=sha(await historicRows());
 const box=(await db.query('SELECT ST_XMin(g) west,ST_YMin(g) south,ST_XMax(g) east,ST_YMax(g) north FROM (SELECT ST_Envelope(ST_Transform(ST_MakeEnvelope(1,1,1535,511,3763),4326)) g) q')).rows[0];
 const read=async(zoom=14,legacy=false)=>discoveryScanCoverage(pool,{...box,zoom,...(!legacy?{detailContract:'8'}:{})},db);
 const area=(coverage,id='512:0:0')=>coverage.features.find(f=>f.id===id)?.properties;
 const save=(name,coverage,id='512:0:0')=>{assert(area(coverage,id),name+' target cell must exist');snapshots[name]={coverage,targetId:id};};
 const original=await read();diagnostic=original;check('matching-revision-completion-is-scanned',area(original)?.stage==='SCANNED');save('original',original);
 await activate(scannerB);
 const historical=await read();DiscoveryScanCoverageV8Schema.parse(historical);
 check('revision-rollout-resets-cell-without-a-rescan',area(historical)?.stage==='NOT_SCANNED');
 check('revision-response-identifies-current-scanner',historical.scannerRevision===scannerB);
 check('old-completions-do-not-count',historical.summary.scans.completed===0&&historical.features.every(f=>f.properties.scans.total===0&&f.properties.lastCompletedAt===null));
 check('old-measurements-do-not-colour-new-coverage',historical.features.every(f=>f.properties.sourceCoverage.lidar.measuredAreaSquareMetres===0&&f.properties.sourceCoverage.lidar.sourceRevisions.length===0));
 check('historical-footprints-remain-selectable',historical.features.length===3&&historical.summary.areas===0);save('historical',historical);
 const legacy=await read(14,true);DiscoveryScanCoverageV7Schema.parse(legacy);check('old-clients-receive-compatible-unscanned-state',legacy.schemaVersion===7&&!('scannerRevision' in legacy)&&legacy.features.every(f=>f.properties.stage==='PREPARING'));
 await db.query("SELECT set_config('rockdev.scanner_revisions',$1,true),set_config('rockdev.scanner_history','true',true)",[JSON.stringify([scannerA])]);
 check('candidate-history-does-not-override-current-coverage',(await read()).features.every(f=>f.properties.scans.completed===0));
 await db.query("SELECT set_config('rockdev.scanner_revisions','',true),set_config('rockdev.scanner_history','false',true)");
 const current=await job({generation:4,source:'stable-coverage-source',revision:scannerB});
 const queued=await read();check('current-queued-work-does-not-inherit-old-completion',area(queued).stage==='QUEUED'&&area(queued).scans.completed===0&&!area(queued).updating&&area(queued).lastCompletedAt===null);save('queued',queued);
 await runningLease(current);
 const running=await read();diagnostic=running;check('current-live-lease-is-scanning',area(running).stage==='SCANNING'&&area(running).scans.running===1);save('running',running);
 await complete(current,polygon([4,4,508,508]));
 const completed=await read();check('zero-candidates-still-counts-as-completed-scan',area(completed).stage==='SCANNED'&&(await db.query('SELECT count(*)::int n FROM rockdev.discovery_candidates WHERE job_id=$1',[current.id])).rows[0].n===0);save('completed',completed);
 check('current-measurement-is-counted-once',area(completed).scans.completed===1&&area(completed).sourceCoverage.lidar.measuredAreaSquareMetres===512*512);
 check('native-neighbour-is-not-marked-scanned',area(completed,'512:1:0').stage==='NOT_SCANNED');
 const mixed=await read(10);check('coarse-cell-with-old-only-neighbours-is-partial',area(mixed,'2048:0:0').stage==='PARTIAL');save('aggregate',mixed,'2048:0:0');
 check('viewport-summary-does-not-hide-unscanned-cells',completed.summary.stage==='PARTIAL');
 const oldLease=await job({generation:5,source:'stable-coverage-source',revision:scannerA});await runningLease(oldLease);
 check('old-live-lease-does-not-mask-current-completion',area(await read()).stage==='SCANNED');
 const retry=await job({generation:6,bounds:[512,0,1024,512],revision:scannerB});await db.query("UPDATE rockdev.discovery_jobs SET failure_code='fixture_retry' WHERE id=$1",[retry.id]);
 const failed=await read();check('failed-current-attempt-does-not-restore-old-green-cell',area(failed,'512:1:0').stage==='QUEUED'&&area(failed,'512:1:0').retrying===1&&area(failed,'512:1:0').scans.completed===0);save('retrying',failed,'512:1:0');
 await db.query("UPDATE rockdev.discovery_jobs SET state='CANCELLED' WHERE id=$1",[retry.id]);check('cancelled-current-attempt-leaves-cell-unscanned',area(await read(),'512:1:0').stage==='NOT_SCANNED');
 const noData=await job({generation:7,bounds:[512,0,1024,512],revision:scannerB});await db.query("UPDATE rockdev.discovery_jobs SET state='NO_DATA' WHERE id=$1",[noData.id]);
 const unavailable=await read();check('current-no-data-remains-distinct-from-unscanned',area(unavailable,'512:1:0').stage==='NO_COVERAGE');save('unavailable',unavailable,'512:1:0');
 const skip=await job({generation:8,bounds:[1024,0,1536,512],revision:scannerB});await db.query("UPDATE rockdev.discovery_jobs SET state='SKIPPED',failure_code='POLICY_EXCLUDED_CORE' WHERE id=$1",[skip.id]);
 const skipped=await read();check('current-exclusion-is-not-reset-to-unscanned',area(skipped,'512:2:0').stage==='SKIPPED');save('skipped',skipped,'512:2:0');
 await db.query('SET LOCAL ROLE rockdev_api');check('api-role-can-read-current-coverage',(await read()).scannerRevision===scannerB);await db.query('RESET ROLE');
 // The API captures coverage in downloaded-pack snapshots, using its own role.
 await db.query('SET LOCAL ROLE rockdev_api');check('map-pack-snapshot-keeps-compatible-contract',(await read(14,true)).schemaVersion===7);await db.query('RESET ROLE');
 const service=new DiscoveryService(pool),routes=Fastify();
 registerDiscoveryRoutes({server:routes,pool,places:new RockdevPlaceService(pool,{check:async()=>({allowed:true})}),service,
   authorize:async(request,_reply,permission,operation)=>{assert.equal(permission,'rockdev.view');assert.notEqual(platformOperationId(request.method,request.url),'rockdev.unregistered');return operation({topomareUserId:actor},{});},
   domainError:(error,reply)=>reply.code(400).send({error:String(error)}),serviceAuthorized:()=>false,mediaGateway:undefined});
 try{
  for(const detailed of [false,true]){const query=new URLSearchParams({...box,zoom:'14',...(detailed?{detailContract:'8'}:{})});const reply=await routes.inject({url:'/v7/rockdev/detector/coverage?'+query});check('authorized-coverage-contract-'+(detailed?'8':'7'),reply.statusCode===200&&reply.json().schemaVersion===(detailed?8:7));}
  const rejected=await routes.inject({url:'/v7/rockdev/detector/coverage?'+new URLSearchParams({...box,zoom:'14',detailContract:'999'})});check('unknown-coverage-contract-is-rejected',rejected.statusCode>=400);
 }finally{await routes.close();}
 await activate(scannerC);const rolled=await read();check('next-rollout-resets-every-previous-revision',rolled.scannerRevision===scannerC&&rolled.features.every(f=>f.properties.stage==='NOT_SCANNED'&&f.properties.scans.total===0));save('rolled',rolled);
 check('old-scan-evidence-remains-unchanged',sha(await historicRows())===retained);
 const outside=await discoveryScanCoverage(pool,{west:1,south:1,east:2,north:2,zoom:14,detailContract:'8'},db);check('out-of-territory-query-is-bounded-and-versioned',outside.scannerRevision===scannerC&&outside.features.length===0);
 console.log(JSON.stringify({passed:true,checks,snapshots}));
}catch(error){console.log(JSON.stringify({passed:false,checks,diagnostic,error:String(error.stack)}));process.exitCode=1;}
finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
process.exit(process.exitCode??0);
