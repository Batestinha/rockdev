// Invoked only by the real-browser fixture, in an unpublished disposable DB.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import pg from 'pg';
import Fastify from 'fastify';
import {registerDiscoveryRoutes} from '../../services/api/src/rockdev/discovery-routes.ts';
import {platformOperationId} from '../../services/api/src/platform-operation.ts';
import {RockdevPlaceService} from '../../services/api/src/rockdev/place-service.ts';
import {DiscoveryService} from '../../services/api/src/rockdev/discovery-service.ts';
import {prepareScanningSelectionBatch} from '../../services/api/src/rockdev/scanning-selection-service.ts';
import {captureScanningInputs} from '../../services/api/src/rockdev/scanning-plan-service.ts';
import {recordPhysicalStage,reconcilePhysicalPlaceMatches} from '../../services/api/src/rockdev/physical-place-stage.ts';
import {associatePhysicalPlace} from '../../services/api/src/rockdev/discovery-place-matching.ts';
import {capturePointFeedback} from '../../services/api/src/rockdev/discovery-point-learning.ts';
import {readMigrationFiles} from '../migration-files.ts';
const db=new pg.Client({host:'127.0.0.1',user:'rockdev_owner',database:'rockdev',connectionTimeoutMillis:5000});
const sha=s=>createHash('sha256').update(typeof s==='string'?s:JSON.stringify(s)).digest('hex');
const checks=[],snapshots={},check=(name,passed)=>{checks.push({name,passed:Boolean(passed)});assert(passed,name);};
let transaction=0;
const pool={query:(...args)=>db.query(...args),connect:async()=>{
 const name='browser_command_'+(++transaction),keys=['rockdev.scanner_revisions','rockdev.scanner_history','rockdev.scanner_candidate'];
 const prior=[];for(const key of keys)prior.push((await db.query('SELECT current_setting($1,true) value',[key])).rows[0].value??'');
 return {query:async(sql,params)=>{if(sql==='COMMIT'){for(let i=0;i<keys.length;i++)await db.query('SELECT set_config($1,$2,true)',[keys[i],prior[i]]);return db.query('RELEASE SAVEPOINT '+name);}
  return db.query(sql==='BEGIN'?'SAVEPOINT '+name:sql==='ROLLBACK'?'ROLLBACK TO SAVEPOINT '+name:sql,params);},release(){}};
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
  const payload={terrain:{source:{sourceId:source,nativeCrs:'EPSG:3763',format:'LAS_LAZ',assets:[],resolutionMetres:.5},cell:{bounds,haloMetres:256},sourceManifestSha256:sourceSha,scanPolicyMask:mask},
   configuration:{engine:'POINT_CLOUD_V1',...(revision?{scannerRevision:revision}:{}),...(generation?{coverageVersion:'native-point-coverage-v1',resultGeneration:generation}:{})},models:{}};
  await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state)
   VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','QUEUED')`,[id,sha(id),JSON.stringify(payload)]);
  return {id,payload,generation,source,bounds,mask};
 };
 const candidate=async(j,x,y,{object=randomUUID(),score=.8,review=undefined,half=1}={})=>{
  const id=randomUUID(),footprint=await geo([x-half,y-half,x+half,y+half]);
  const point=(await db.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1,$2),3763),4326),15)::jsonb g',[x,y])).rows[0].g;
  await db.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,'BOULDER',ST_GeomFromGeoJSON($2),ST_GeomFromGeoJSON($3)) ON CONFLICT DO NOTHING`,[object,JSON.stringify(point),JSON.stringify(footprint)]);
  const payload={score,pointEvidence:{supportedProfiles:5,competingClassFraction:0,multipleReturnFraction:0,medianPlanarity:.5,medianScattering:.05,elongation:1},base:footprint,sourceFace:null,reasonCodes:[],reviewFlags:[],metrics:{heightMetres:3,heightUncertaintyMetres:null,faceSlopeDegrees:60,baseMeanSlopeDegrees:3,baseP90SlopeDegrees:4,baseMaxStepMetres:.1,prominenceMetres:3,areaSquareMetres:4},
   geology:{lithologies:[],contexts:[],behavior:[],coverage:'MISSING',composition:'UNSPECIFIED',conflictingObjectEvidence:false},geologicalGate:{decision:'NO_VETO',scoreContribution:0,reasonCodes:[],evidenceIds:[]},exclusionReasons:[]};
  await db.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
   VALUES($1::uuid,$2,$3,$1::uuid::text,'BOULDER','LIDAR',$4,$5,$6,ST_GeomFromGeoJSON($7),ST_GeomFromGeoJSON($8),$9,$10,false)`,
   [id,object,j.id,j.generation?'POINT_CLOUD_V1':'GEOMETRY',j.source,sourceSha,JSON.stringify(point),JSON.stringify(footprint),score,JSON.stringify(payload)]);
  if(review){
   const place=randomUUID(),observation=randomUUID();
   await db.query(`INSERT INTO rockdev.boulders(id,name,created_by,source_kind,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind)
    VALUES($1,'Reviewed fixture',$2,'DIRECT',2,ST_GeomFromGeoJSON($3),'MANUAL','DIRECT',$4,'BOULDER')`,[place,actor,JSON.stringify(point),review==='PRESENT'?'POTENTIAL_UNVISITED':'BUSTED']);
   await db.query('INSERT INTO rockdev.discovery_boulder_links(boulder_id,object_id,actor_user_id) VALUES($1,$2,$3)',[place,object,actor]);
   await db.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
    VALUES($1,$2,1,$3,$4,$5,$6,'PLACE_STAGE',clock_timestamp())`,[observation,object,actor,sha(id),JSON.stringify({requestId:observation,objectId:object,expectedRevision:0,kind:'BOULDER',location:point,method:'PLACE_STAGE',presence:review,placeId:place,lifecycle:review==='PRESENT'?'POTENTIAL_UNVISITED':'BUSTED',observedAt:new Date().toISOString()}),review]);
  }
  return {id,object};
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
  await db.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp() WHERE id=$1",[j.id]);
 };
 const visible=async(c)=>(await db.query('SELECT * FROM rockdev.discovery_effective_candidate_read($1)',[[c.object]])).rows;
 const old=await job({source:'old-raster-acquisition'}),a=await candidate(old,30,30),gap=await candidate(old,300,300),reviewed=await candidate(old,40,40,{review:'PRESENT'}),busted=await candidate(old,50,50,{review:'ABSENT'});
 await complete(old);
 const history=sha((await db.query('SELECT id,payload,score FROM rockdev.discovery_candidates ORDER BY id')).rows);
 const receipts=sha((await db.query('SELECT * FROM rockdev.discovery_receipts ORDER BY id')).rows);
 check('legacy-results-visible-before-rescan',(await visible(a)).length===1);
 const fresh=await job({generation:1,source:'new-laz-acquisition'});
 check('queued-rescan-keeps-prior-result',(await visible(a))[0]?.payload.scanFreshness==='STALE');
 snapshots.stale=await new DiscoveryService(pool).candidate(a.id);
 await complete(fresh,polygon([0,0,100,100]));
 check('changed-source-id-retires-covered-false-positive',(await visible(a)).length===0);
 check('partial-cell-preserves-gap',(await visible(gap))[0]?.payload.scanFreshness==='STALE');
 check('reviewed-object-survives-empty-result',(await visible(reviewed))[0]?.payload.scanFreshness==='NOT_REDETECTED');
 check('superseded-score-does-not-rank-reviewed-fallback',(await visible(reviewed))[0]?.score===0);
 check('explicit-absence-stays-excluded',(await visible(busted))[0]?.excluded===true);
 snapshots.reviewed=await new DiscoveryService(pool).candidate(reviewed.id);
 check('old-native-evidence-unchanged',history===sha((await db.query('SELECT id,payload,score FROM rockdev.discovery_candidates WHERE job_id=$1 ORDER BY id',[old.id])).rows));
 check('old-receipts-unchanged',receipts===sha((await db.query('SELECT * FROM rockdev.discovery_receipts WHERE job_id=$1 ORDER BY id',[old.id])).rows));
 const empty=await job({generation:2,source:'no-usable-points'});await complete(empty);
 check('zero-points-does-not-mean-zero-rocks',(await visible(gap)).length===1);
 const failed=await job({generation:3,source:'failed-rescan'});await db.query("UPDATE rockdev.discovery_jobs SET state='CANCELLED',failure_code='fixture_failure' WHERE id=$1",[failed.id]);
 check('failed-rescan-retains-results',(await visible(gap)).length===1);
 const retry=await job({generation:4,source:'old-raster-acquisition'});await complete(retry,polygon([0,0,100,100]));
 check('same-source-partial-scan-preserves-gap',(await visible(gap)).length===1);
 const delayed=await job({generation:5,source:'older-request'}),late=await candidate(delayed,200,200);
 const latest=await job({generation:6,source:'newer-request'});await complete(latest,polygon([190,190,210,210]));
 await complete(delayed,polygon([190,190,210,210]));
 check('older-job-finishing-late-cannot-restore-result',(await visible(late)).length===0);
 const objectOld=await job({source:'old-score'}),scoreOld=await candidate(objectOld,400,100,{score:.99});await complete(objectOld);
 const scored=await job({generation:7,source:'new-score'}),scoreNew=await candidate(scored,400,100,{object:scoreOld.object,score:.25});await complete(scored,polygon([390,90,410,110]));
 check('new-result-does-not-inherit-obsolete-score',(await visible(scoreNew))[0]?.score===.25);
 const spanOld=await job({source:'span-source'}),span=await candidate(spanOld,200,400,{half:5});await complete(spanOld);
 const left=await job({generation:8,source:'left-part'});await complete(left,polygon([190,390,200,410]));
 check('partial-object-is-not-superseded',(await visible(span)).length===1);
 const right=await job({generation:8,source:'right-part'});await complete(right,polygon([200,390,210,410]));
 check('same-request-sources-combine-coverage',(await visible(span)).length===0);
 const holeOld=await job({source:'hole-old'}),hole=await candidate(holeOld,256,256);await complete(holeOld);
 const donut=polygon([220,220,290,290]);donut.coordinates[0].push([[250,250],[250,265],[265,265],[265,250],[250,250]]);
 const holeScan=await job({generation:9,source:'hole-new'});await complete(holeScan,donut);
 check('unobserved-hole-is-preserved',(await visible(hole)).length===1);
 const batch=randomUUID(),mask=await masks(await geo([280,280,320,320]));
 await db.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs) VALUES($1,$2,$3,$4)`,[batch,actor,sha(batch),JSON.stringify({configuration:{coverageVersion:'native-point-coverage-v1',resultGeneration:10}})]);
 await db.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask) VALUES($1,0,0,$2)`,[batch,JSON.stringify(mask)]);
 check('verified-exclusion-needs-no-detector-job',(await visible(gap))[0]?.excluded===true);
 check('excluded-result-has-explanation',(await visible(gap))[0]?.exclusion_reasons.includes('LATEST_SCAN_POLICY_EXCLUSION'));
 snapshots.excluded=await new DiscoveryService(pool).candidate(gap.id);
 const bypassBatch=randomUUID();await db.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs) VALUES($1,$2,$3,$4)`,[bypassBatch,actor,sha(bypassBatch),JSON.stringify({configuration:{coverageVersion:'native-point-coverage-v1',resultGeneration:11}})]);
 await db.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask,state,reason) VALUES($1,0,0,$2,'SKIPPED','administrative')`,[bypassBatch,JSON.stringify(await masks(await geo([220,220,290,290])))]);
 check('administrative-skip-does-not-retire',(await visible(hole))[0]?.excluded===false);
 const shoreline=JSON.parse(await readFile(new URL('./rescan-shoreline-mask.json',import.meta.url),'utf8'));
 const shorelineMask=await masks(shoreline.geometry),shorelineBatch=randomUUID();
 await db.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs) VALUES($1,$2,$3,$4)`,[shorelineBatch,actor,sha(shorelineBatch),JSON.stringify({configuration:{coverageVersion:'native-point-coverage-v1',resultGeneration:11}})]);
 await db.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask) VALUES($1,$2,$3,$4)`,[shorelineBatch,shoreline.cellX,shoreline.cellY,JSON.stringify(shorelineMask)]);
 check('rounded-shoreline-policy-mask-remains-valid',(await db.query('SELECT ST_IsValid(excluded) AND NOT ST_IsEmpty(excluded) ok FROM rockdev.discovery_scan_resolutions WHERE batch_id=$1',[shorelineBatch])).rows[0]?.ok);
 check('shoreline-normalization-preserves-immutable-mask',(await db.query("SELECT provenance->'mask'=$2::jsonb ok FROM rockdev.discovery_scan_resolutions WHERE batch_id=$1",[shorelineBatch,JSON.stringify(shorelineMask)])).rows[0]?.ok);
 // Move the real shoreline to the isolated fixture's reviewed mainland; job
 // admission correctly refuses scans outside that deliberately small boundary.
 const localShoreline=(await db.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_Translate(
   ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1),4326),3763),$2,$3),4326),15)::jsonb geometry`,
   [JSON.stringify(shoreline.geometry),-shoreline.cellX*512,-shoreline.cellY*512])).rows[0].geometry;
 // This source mask is partial: its excluded geometry lies in the halo. The
 // fixture helper's usual fullyExcluded flag would correctly skip the scan.
 const shorelineJob=await job({generation:11,mask:{...await masks(localShoreline),fullyExcluded:false,excludedCoreSquareMetres:0}});
 check('partial-shoreline-scan-is-admitted',(await db.query('SELECT state FROM rockdev.discovery_jobs WHERE id=$1',[shorelineJob.id])).rows[0]?.state==='QUEUED');
 check('rounded-shoreline-issued-scan-mask-remains-valid',(await db.query('SELECT ST_IsValid(excluded) ok FROM rockdev.discovery_scan_resolutions WHERE job_id=$1',[shorelineJob.id])).rows[0]?.ok);
 await db.query('SAVEPOINT invalid');let rejected=false;
 try{const invalid=await job({generation:12});await complete(invalid,polygon([-10,0,100,100]));}catch{rejected=true;}finally{await db.query('ROLLBACK TO SAVEPOINT invalid');}
 check('out-of-cell-coverage-rejected',rejected);
 await db.query('SAVEPOINT invalid');rejected=false;
 try{const invalid=await job({generation:12});await complete(invalid,polygon([0,0,100,100]),0);}catch{rejected=true;}finally{await db.query('ROLLBACK TO SAVEPOINT invalid');}
 check('invented-coverage-without-points-rejected',rejected);
 const before=(await db.query('SELECT count(*)::int n FROM rockdev.discovery_scan_resolutions')).rows[0].n;
 await db.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED' WHERE id=$1",[fresh.id]);
 check('completion-retry-idempotent',(await db.query('SELECT count(*)::int n FROM rockdev.discovery_scan_resolutions')).rows[0].n===before);
 const ids=[a.object,gap.object,reviewed.object,busted.object,scoreNew.object,hole.object,span.object,late.object];
 for(const role of ['rockdev_api','rockdev_map_pack_worker','rockdev_operator']){
  await db.query('SET LOCAL ROLE '+role);
  const local=(await db.query('SELECT id,excluded,score,payload->>\'scanFreshness\' freshness FROM rockdev.discovery_effective_candidate_read($1) ORDER BY id',[ids])).rows;
  const full=(await db.query('SELECT id,excluded,score,payload->>\'scanFreshness\' freshness FROM rockdev.discovery_effective_candidate_read(NULL) WHERE object_id=ANY($1) ORDER BY id',[ids])).rows;
  check(role+'-map-list-count-and-offline-readers-agree',sha(local)===sha(full));
  await db.query('RESET ROLE');
 }
 check('all-decision-history-remains-readable',(await db.query('SELECT count(*)::int n FROM rockdev.discovery_receipts')).rows[0].n>=10);
 await db.query('SAVEPOINT immutable');rejected=false;
 try{await db.query('DELETE FROM rockdev.discovery_scan_resolutions');}catch{rejected=true;}finally{await db.query('ROLLBACK TO SAVEPOINT immutable');}
 check('replacement-decisions-are-immutable',rejected);
 // Both ordinary creation orders use the same bounded association service.
 const createPlace=async(x,y,{stage=true,lifecycle='POTENTIAL_UNVISITED'}={})=>{
  const id=randomUUID(),mutation=randomUUID(),point=(await db.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1,$2),3763),4326),15)::jsonb g',[x,y])).rows[0].g;
  await db.query(`INSERT INTO rockdev.boulders(id,name,created_by,source_kind,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind)
   VALUES($1,'Independent fixture',$2,'DIRECT',2,ST_GeomFromGeoJSON($3),'MANUAL','DIRECT',$4,'BOULDER')`,[id,actor,JSON.stringify(point),lifecycle]);
  if(stage)await recordPhysicalStage(db,pool,actor,id,mutation);return {id,mutation,point};
 };
 const association=async c=>(await db.query('SELECT place_id FROM rockdev.discovery_reviewed_objects WHERE object_id=$1',[c.object])).rows[0]?.place_id;
 const first=await job({generation:20,bounds:[512,512,1024,1024]}),firstCandidate=await candidate(first,800,800);await complete(first,polygon([780,780,820,820]));
 const independent=await createPlace(800,800);
 check('independent-place-attaches-existing-candidate',await association(firstCandidate)===independent.id);
 const firstObservation=(await db.query('SELECT * FROM rockdev.discovery_effective_observations WHERE object_id=$1',[firstCandidate.object])).rows[0];
 check('ordinary-place-is-positive-evidence',firstObservation.presence==='PRESENT'&&firstObservation.observation.sourceStageDecisionId);
 check('candidate-opens-the-existing-place',(await new DiscoveryService(pool).candidate(firstCandidate.id)).reviewedPlaceId===independent.id);
 await capturePointFeedback(db,firstCandidate.object,firstObservation.id);
 check('positive-feedback-retains-point-source',(await db.query('SELECT presence,candidate_id FROM rockdev.discovery_point_examples WHERE object_id=$1',[firstCandidate.object])).rows[0]?.presence===true);
 const beforeCount=(await db.query('SELECT count(*)::int n FROM rockdev.discovery_observations WHERE object_id=$1',[firstCandidate.object])).rows[0].n;
 await recordPhysicalStage(db,pool,actor,independent.id,independent.mutation);
 check('association-retry-does-not-repeat-positive-evidence',(await db.query('SELECT count(*)::int n FROM rockdev.discovery_observations WHERE object_id=$1',[firstCandidate.object])).rows[0].n===beforeCount);
 const earlierPlace=await createPlace(850,850);
 const later=await job({generation:21,bounds:[512,512,1024,1024]}),laterCandidate=await candidate(later,850,850);await complete(later,polygon([835,835,865,865]));
 await reconcilePhysicalPlaceMatches(db,pool,32);
 check('later-scan-attaches-existing-independent-place',await association(laterCandidate)===earlierPlace.id);
 check('later-scan-reuses-human-stage-provenance',(await db.query('SELECT observation FROM rockdev.discovery_effective_observations WHERE object_id=$1',[laterCandidate.object])).rows[0].observation.sourceStageDecisionId);
 const conflict=await job({generation:22,bounds:[512,512,1024,1024]}),ambiguous=await candidate(conflict,900,900,{half:5});await complete(conflict,polygon([880,880,920,920]));
 const leftPlace=await createPlace(899,900,{stage:false}),rightPlace=await createPlace(901,900,{stage:false});
 await recordPhysicalStage(db,pool,actor,leftPlace.id,leftPlace.mutation);await recordPhysicalStage(db,pool,actor,rightPlace.id,rightPlace.mutation);
 check('two-places-in-one-footprint-are-not-auto-attached',!await association(ambiguous));
 const neighbor=await createPlace(805,800);
 check('nearby-distinct-boulder-is-not-merged',!((await db.query('SELECT 1 FROM rockdev.discovery_reviewed_objects WHERE place_id=$1',[neighbor.id])).rowCount));
 await db.query("UPDATE rockdev.boulders SET standalone_lifecycle='BUSTED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[independent.id]);
 await recordPhysicalStage(db,pool,actor,independent.id,randomUUID());
 check('later-absence-corrects-attached-positive',(await db.query('SELECT presence FROM rockdev.discovery_effective_observations WHERE object_id=$1',[firstCandidate.object])).rows[0].presence==='ABSENT');
 await createPlace(850.5,850);
 check('new-overlap-retires-ambiguous-automatic-match',!await association(laterCandidate));
 check('retired-match-stops-contributing-positive-evidence',(await db.query('SELECT 1 FROM rockdev.discovery_effective_observations WHERE object_id=$1',[laterCandidate.object])).rowCount===0);
 // An implementation rollout hides old results without destroying them.
 const scannerA=sha('scanner-A'),scannerB=sha('scanner-B');
 for(const [id,label] of [[scannerA,'Point cloud'],[scannerB,'Point cloud']])await db.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance) VALUES($1,'POINT_CLOUD_V1',$2,$1,clock_timestamp(),'{}')`,[id,label]);
 await db.query(`UPDATE rockdev.discovery_processing_policy SET engine='POINT_CLOUD_V1',activated_at=clock_timestamp(),activation_receipt=$1`,[JSON.stringify({scannerRevision:scannerA,qualification:'PROVISIONAL_COMMUNITY_LEARNING'})]);
 const versioned=await job({generation:30,bounds:[1024,1024,1536,1536],revision:scannerA}),versionedCandidate=await candidate(versioned,1200,1200);await complete(versioned,polygon([1180,1180,1220,1220]));
 check('active-scanner-results-visible',(await visible(versionedCandidate)).length===1);
 await db.query(`UPDATE rockdev.discovery_processing_policy SET activation_receipt=activation_receipt||jsonb_build_object('scannerRevision',$1::text)`,[scannerB]);
 check('new-revision-hides-previous-results-without-rescan',(await visible(versionedCandidate)).length===0);
 const oldDetail=await new DiscoveryService(pool).candidate(versionedCandidate.id);
 check('previous-revision-remains-actionable-before-supersession',oldDetail&&!oldDetail.scannerRevision.current&&!oldDetail.superseded);
 snapshots.older=oldDetail;
 const [lng,lat]=oldDetail.location.coordinates,mapBounds={west:lng-.02,east:lng+.02,south:lat-.02,north:lat+.02};
 const service=new DiscoveryService(pool);
 const routes=Fastify();
 registerDiscoveryRoutes({server:routes,pool,places:new RockdevPlaceService(pool,{check:async()=>({allowed:true})}),service,
   authorize:async(request,_reply,permission,operation)=>{assert.equal(permission,'rockdev.view');assert.notEqual(platformOperationId(request.method,request.url),'rockdev.unregistered');return operation({topomareUserId:actor},{});},
   domainError:(error,reply)=>reply.code(400).send({error:String(error)}),serviceAuthorized:()=>false,mediaGateway:undefined});
 try{
   const historyReply=await routes.inject({url:'/v5/rockdev/detector/status?detail=scanner-revisions'});
   check('history-uses-existing-authorized-status-operation',historyReply.statusCode===200&&historyReply.json().currentRevision===scannerB);
   const query=new URLSearchParams({...mapBounds,scannerRevisions:scannerA,detailContract:'8'});
   const mapReply=await routes.inject({url:'/v6/rockdev/detector/candidates/map?'+query});
   check('revision-map-uses-existing-authorized-map-operation',mapReply.statusCode===200&&mapReply.json().candidates.some(c=>c.candidateId===versionedCandidate.id&&c.scannerRevision.id===scannerA));
   const detailReply=await routes.inject({url:'/v6/rockdev/detector/candidates/'+versionedCandidate.id+'?detailContract=8'});
   check('revision-detail-uses-existing-authorized-detail-operation',detailReply.statusCode===200&&detailReply.json().candidateId===versionedCandidate.id&&detailReply.json().scannerRevision.id===scannerA);
   const legacyReply=await routes.inject({url:'/v6/rockdev/detector/candidates/'+versionedCandidate.id});
   check('unversioned-detail-keeps-legacy-response',legacyReply.statusCode===200&&!('scannerRevision' in legacyReply.json()));
   check('point-excerpt-uses-authorized-candidate-read',platformOperationId('GET','/v6/rockdev/detector/candidates/'+versionedCandidate.id+'?detail=point-excerpt&sha256='+sha('excerpt'))!=='rockdev.unregistered');
 }finally{await routes.close();}
 check('default-map-hides-the-old-revision',!(await service.map(mapBounds)).candidates.some(c=>c.candidateId===versionedCandidate.id));
 check('history-map-shows-selected-revision',(await service.map({...mapBounds,scannerRevisions:scannerA,currentRevision:scannerB})).candidates.some(c=>c.candidateId===versionedCandidate.id));
 check('empty-revision-selection-hides-everything',(await service.map({...mapBounds,scannerRevisions:'none'})).candidates.length===0);
 await db.query('SAVEPOINT actionable_old');
 const oldReview=await new RockdevPlaceService(pool,{check:async()=>({allowed:true})}).reviewDiscoveryCandidate(actor,versionedCandidate.id,
   {requestId:randomUUID(),expectedObservationRevision:0,lifecycle:'POTENTIAL_UNVISITED',name:'Old revision reviewed intentionally'});
 check('server-accepts-unsuperseded-older-candidate',oldReview.place.kind==='BOULDER');
 await db.query('ROLLBACK TO SAVEPOINT actionable_old');
 await db.query("SELECT set_config('rockdev.scanner_revisions',$1,true),set_config('rockdev.scanner_history','true',true)",[JSON.stringify([scannerA])]);
 check('history-toggle-reveals-older-revision',(await visible(versionedCandidate)).length===1);
 await db.query("SELECT set_config('rockdev.scanner_revisions','',true),set_config('rockdev.scanner_history','false',true)");
 const superseding=await job({generation:31,bounds:[1024,1024,1536,1536],revision:scannerB});const newerCandidate=await candidate(superseding,1200,1200,{object:versionedCandidate.object,score:.35});await complete(superseding,polygon([1180,1180,1220,1220]));
 const superseded=await new DiscoveryService(pool).candidate(versionedCandidate.id);
 check('superseded-old-revision-remains-readable-but-not-actionable',superseded?.superseded===true);snapshots.superseded=superseded;
 const both=(await service.map({...mapBounds,scannerRevisions:[scannerA,scannerB].join(',')})).candidates;
 check('history-can-compare-two-revisions-of-one-object',both.some(c=>c.candidateId===versionedCandidate.id)&&both.some(c=>c.candidateId===newerCandidate.id));
 check('current-result-keeps-its-own-ranking',both.find(c=>c.candidateId===newerCandidate.id).score===.35);
 snapshots.history=await new DiscoveryService(pool).scannerHistory();
 check('scanner-history-retains-both-revisions',snapshots.history.revisions.some(r=>r.id===scannerA&&!r.current)&&snapshots.history.revisions.some(r=>r.id===scannerB&&r.current));
 const placeService=new RockdevPlaceService(pool,{check:async()=>({allowed:true})});
 let denied;
 try{await placeService.reviewDiscoveryCandidate(actor,versionedCandidate.id,{requestId:randomUUID(),expectedObservationRevision:0,lifecycle:'POTENTIAL_UNVISITED',name:'Superseded must not create'});}catch(error){denied=error;}
 check('server-refuses-superseded-candidate-mutation',denied?.message.includes('superseded'));
 check('history-read-does-not-leak-into-default-map',(await visible(versionedCandidate)).every(c=>c.id!==versionedCandidate.id));
 const inputs1=await captureScanningInputs(db,['LIDAR']),inputs2=await captureScanningInputs(db,['LIDAR']);
 check('rescans-share-scanner-revision-but-have-distinct-generations',inputs1.configuration.scannerRevision===scannerB&&inputs2.configuration.scannerRevision===scannerB&&inputs1.configuration.resultGeneration!==inputs2.configuration.resultGeneration);
 const pendingSelection=randomUUID(),pendingBatch=randomUUID();
 await db.query(`INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,queue_position) VALUES($1,$2,'Revision B pending request','FRESH','QUEUED',0)`,[pendingSelection,actor]);
 await db.query(`INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin) VALUES($1,2,3,'MIGRATED'),($1,3,3,'MIGRATED')`,[pendingSelection]);
 await db.query('INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs) VALUES($1,$2,$3,$4)',[pendingBatch,actor,sha(pendingBatch),JSON.stringify(inputs1)]);
 await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[pendingBatch]);
 await db.query('INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,prepared,selection_revision) VALUES($1,$2,true,true,1)',[pendingSelection,pendingBatch]);
 await db.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask,state,detail) VALUES($1,2,3,$2,'SCANNED','{"receipt":"preserved"}'),($1,3,3,$2,'PENDING','{}')`,[pendingBatch,JSON.stringify(await masks(null))]);
 const pendingHistory=sha((await db.query('SELECT * FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x',[pendingBatch])).rows);
 const worker='sha256:'+sha('worker'),implementation=sha('scanner-C'),previousSha=sha('predecessor');
 const bootstrap={contract:'topomare.rockdev.point-cloud-bootstrap.v1',engine:'POINT_CLOUD_V1',workerImageDigest:worker,
   implementationSha256:implementation,accuracy:'NOT_ESTABLISHED',coverageVersion:'native-point-coverage-v1'};
 const bootstrapSha=sha(bootstrap);
 await db.query('INSERT INTO rockdev.discovery_point_bootstrap_receipts(sha256,receipt) VALUES($1,$2)',[bootstrapSha,JSON.stringify(bootstrap)]);
 await db.query(`UPDATE rockdev.discovery_processing_policy SET activation_receipt=activation_receipt||jsonb_build_object('qualitySha256',$1::text)`,[previousSha]);
 const rejectActivation=async(name,args)=>{await db.query('SAVEPOINT activation_rejection');let rejected=false;
  try{await db.query('SELECT rockdev.activate_point_cloud_revision($1,$2,$3,$4)',args);}catch{rejected=true;}
  await db.query('ROLLBACK TO SAVEPOINT activation_rejection');check(name,rejected);};
 await db.query('UPDATE rockdev.scanning_control SET paused=false');
 await rejectActivation('revision-activation-requires-paused-boundary',[bootstrapSha,worker,water,previousSha]);
 await db.query('UPDATE rockdev.scanning_control SET paused=true');
 await rejectActivation('revision-activation-rejects-wrong-predecessor',[bootstrapSha,worker,water,sha('wrong')]);
 await rejectActivation('revision-activation-requires-water',[bootstrapSha,worker,'missing',previousSha]);
 const receiptBefore=sha((await db.query('SELECT * FROM rockdev.discovery_receipts ORDER BY id')).rows);
 await db.query('SELECT rockdev.activate_point_cloud_revision($1,$2,$3,$4)',[bootstrapSha,worker,water,previousSha]);
 await db.query('SELECT rockdev.activate_point_cloud_revision($1,$2,$3,$4)',[bootstrapSha,worker,water,previousSha]);
 check('revision-activation-is-idempotent',(await db.query('SELECT count(*)::int n FROM rockdev.discovery_point_policy_revisions')).rows[0].n===1);
 check('revision-activation-keeps-completed-receipts',receiptBefore===sha((await db.query('SELECT * FROM rockdev.discovery_receipts ORDER BY id')).rows));
 check('revision-activation-does-not-invent-ground-truth',(await db.query('SELECT count(*)::int n FROM rockdev.discovery_point_quality_receipts')).rows[0].n===0);
 check('revision-activation-publishes-current-generation',(await db.query('SELECT rockdev.discovery_current_scanner_revision() id')).rows[0].id===implementation);
 await prepareScanningSelectionBatch(db);
 const replacement=(await db.query('SELECT b.id,b.inputs FROM rockdev.scanning_selection_batches l JOIN rockdev.scanning_manual_batches b ON b.id=l.batch_id WHERE l.selection_id=$1 AND l.active',[pendingSelection])).rows[0];
 check('outstanding-old-revision-request-is-reprepared',replacement.id!==pendingBatch&&replacement.inputs.configuration.scannerRevision===implementation);
 const preserved=(await db.query('SELECT * FROM rockdev.scanning_manual_cells WHERE request_id=$1 AND cell_x=2',[replacement.id])).rows[0];
 check('repreparation-keeps-completed-cell-and-provenance',preserved.state==='SCANNED'&&preserved.detail.preservedFromBatch===pendingBatch);
 check('repreparation-does-not-rewrite-old-cells',pendingHistory===sha((await db.query('SELECT * FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x',[pendingBatch])).rows));
 console.log(JSON.stringify({passed:true,checks,snapshots}));
}catch(error){console.log(JSON.stringify({passed:false,checks,error:String(error.stack)}));process.exitCode=1;}
finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
// Imported route services own periodic caches. The disposable browser job is
// complete after its transaction is rolled back and the connection is closed.
process.exit(process.exitCode??0);
