// Invoked only by the browser validation route inside the disposable database's
// network namespace. Synthetic activation inputs never leave this rollback.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {captureScanningInputs,policyMaskForCell} from '../../services/api/src/rockdev/scanning-plan-service.ts';
import {prepareScanningSelectionBatch,commandScanningSelection} from '../../services/api/src/rockdev/scanning-selection-service.ts';
import {DiscoveryLearningService} from '../../services/api/src/rockdev/discovery-learning-service.ts';
import {pointCommunityChecks} from './point-community-fixture.mjs';
import {discoveryDigest} from '../../services/api/src/rockdev/discovery-support.ts';
const db=new pg.Client({host:'127.0.0.1',port:5432,user:'rockdev_owner',database:'rockdev',connectionTimeoutMillis:5000});
const checks=[];const check=(name,passed)=>{checks.push({name,passed});assert(passed,name);};
await db.connect();
try{
  await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='10s'");
  assert.equal((await db.query('SELECT current_database() name')).rows[0].name,'rockdev');
  assert.equal((await db.query('SELECT engine FROM rockdev.discovery_processing_policy')).rows[0].engine,'LEGACY');
  check('legacy-history-keeps-strict-response-shape',!('pointEvaluations' in await new DiscoveryLearningService({query:(...args)=>db.query(...args)}).history()));
  const actor=randomUUID(),boundary=randomUUID(),plan=randomUUID(),oldBatch=randomUUID(),queued=randomUUID(),draft=randomUUID(),sha='7'.repeat(64);
  await db.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(-1024,-1024,4096,4096,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,sha,actor]);
  await db.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
    VALUES($1,$2,$3,$4,'{"engine":"LEGACY"}')`,[plan,boundary,actor,sha]);
  await db.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y) VALUES($1,$2,0,0)`,[randomUUID(),plan]);
  await db.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
    VALUES('browser-reprepare-water','https://fixture.invalid/water',$1,clock_timestamp(),'ODbL-1.0','Synthetic rollback fixture','{"state":"READY"}',1,true)`,[sha]);
  await db.query(`INSERT INTO rockdev.discovery_water_snapshots(snapshot_id,source_sha256,receipt,territories)
    VALUES('browser-reprepare-water',$1,'{"contract":"topomare.rockdev.osm-geographic-extraction.v6","counts":{"invalidWaterGeometry":0,"waterAreas":0}}',ARRAY['MAINLAND'])`,[sha]);
  const original=await captureScanningInputs(db,['LIDAR']),mask=await policyMaskForCell(db,[0,0,512,512],'EPSG:3763',256,original);
  await db.query(`INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,geology_filter,settlement_filter,queue_position)
    VALUES($1,$3,'Old queued request','FRESH','QUEUED',false,false,0),($2,$3,'Old draft','FRESH','DRAFT',false,false,NULL)`,[queued,draft,actor]);
  await db.query(`INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin)
    VALUES($1,0,0,'MIGRATED'),($1,1,0,'MIGRATED'),($2,2,0,'MIGRATED')`,[queued,draft]);
  await db.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs)
    VALUES($1,$2,$3,$4)`,[oldBatch,actor,sha,JSON.stringify(original)]);
  await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[oldBatch]);
  await db.query(`INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,prepared,selection_revision) VALUES($1,$2,true,true,1)`,[queued,oldBatch]);
  await db.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask,state,detail)
    VALUES($1,0,0,$2,'SCANNED','{"receipt":"historical-evidence"}'),($1,1,0,$2,'PENDING','{}')`,[oldBatch,JSON.stringify(mask)]);
  const historical=discoveryDigest((await db.query('SELECT inputs FROM rockdev.scanning_manual_batches WHERE id=$1',[oldBatch])).rows);
  const historicalCells=discoveryDigest((await db.query('SELECT * FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x',[oldBatch])).rows);
  await db.query(`INSERT INTO rockdev.dgt_collection_policies(id,mutation_id,collection_key,provider_collection_id,provider_catalog_sha256,
    allowed_asset_keys,allowed_origins,allowed_path_prefixes,gdal_profile,license_sha256,attribution,agent_image_digest,policy_document,policy_sha256,request_sha256,approved_by)
    VALUES($1,$1,'LIDAR_LAZ','synthetic-laz',$2,'["data"]','["https://fixture.invalid"]','["/"]','DGT_LAZ_14_V1',$2,'Synthetic fixture',$3,'{}',$2,$2,$4)`,[randomUUID(),sha,'sha256:'+sha,actor]);
  const bootstrapSha='8'.repeat(64),bootstrap={contract:'topomare.rockdev.point-cloud-bootstrap.v1',engine:'POINT_CLOUD_V1',
    workerImageDigest:'sha256:'+sha,implementationSha256:sha,accuracy:'NOT_ESTABLISHED'};
  await db.query('INSERT INTO rockdev.discovery_point_bootstrap_receipts(sha256,receipt) VALUES($1,$2)',[bootstrapSha,JSON.stringify(bootstrap)]);
  await db.query("SELECT rockdev.activate_point_cloud_policy($1,$2,'browser-reprepare-water')",[bootstrapSha,'sha256:'+sha]);
  check('bootstrap-needs-no-invented-ground-truth',(await db.query('SELECT activation_receipt FROM rockdev.discovery_processing_policy')).rows[0].activation_receipt.qualification==='PROVISIONAL_COMMUNITY_LEARNING'
    &&(await db.query('SELECT count(*)::int n FROM rockdev.discovery_point_quality_receipts')).rows[0].n===0);
  const receipt={contract:'topomare.rockdev.point-cloud-quality.v1',engine:'POINT_CLOUD_V1',workerImageDigest:'sha256:'+sha,
    accepted:true,geographicallyDisjoint:true,syntheticFixture:true,classes:Object.fromEntries(['BOULDER','LOW_CLIFF','CLIFF_TO_APRON'].map(kind=>[kind,
      {positives:100,negatives:50,positiveGroups:5,partitions:Object.fromEntries(['VALIDATION','TEST'].map(part=>[part,{positives:20,negatives:10,precision:.95,recall:.9}]))}]))};
  await db.query('INSERT INTO rockdev.discovery_point_quality_receipts(sha256,receipt) VALUES($1,$2)',[sha,JSON.stringify(receipt)]);
  await db.query("SELECT rockdev.activate_point_cloud_policy($1,$2,'browser-reprepare-water')",[sha,'sha256:'+sha]);
  const newPlan=(await db.query("SELECT id,configuration FROM rockdev.national_acquisition_plans WHERE configuration->>'engine'='POINT_CLOUD_V1'")).rows;
  check('activation-creates-new-laz-plan',newPlan.length===1&&newPlan[0].id!==plan&&newPlan[0].configuration.predecessorPlanId===plan);
  await prepareScanningSelectionBatch(db);
  const replacement=(await db.query('SELECT batch_id FROM rockdev.scanning_selection_batches WHERE selection_id=$1 AND active',[queued])).rows[0].batch_id;
  check('old-queued-request-reprepared',replacement!==oldBatch);
  const cells=(await db.query('SELECT * FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x',[replacement])).rows;
  check('completed-cell-keeps-historical-mask',cells[0].state==='SCANNED'&&discoveryDigest(cells[0].mask)===discoveryDigest(mask)&&cells[0].detail.preservedFromBatch===oldBatch);
  check('outstanding-cell-gets-mandatory-mask',cells[1].mask.version==='mandatory-exclusion-v2'&&cells[1].mask.waterSnapshotId==='browser-reprepare-water');
  check('historical-evidence-unchanged',historical===discoveryDigest((await db.query('SELECT inputs FROM rockdev.scanning_manual_batches WHERE id=$1',[oldBatch])).rows)
    &&historicalCells===discoveryDigest((await db.query('SELECT * FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x',[oldBatch])).rows));
  // Keep real service transactions inside this disposable outer rollback.
  const pool={connect:async()=>({query:(sql,params)=>db.query(sql==='BEGIN'?'SAVEPOINT browser_command':sql==='COMMIT'?'RELEASE SAVEPOINT browser_command':sql==='ROLLBACK'?'ROLLBACK TO SAVEPOINT browser_command':sql,params),release(){}})};
  const command={action:'QUEUE',requestId:randomUUID(),selectionId:draft,expectedRevision:1};
  const first=await commandScanningSelection(pool,actor,command),retry=await commandScanningSelection(pool,actor,command);
  check('queue-retry-retains-one-batch',discoveryDigest(first)===discoveryDigest(retry)&&(await db.query('SELECT count(*)::int n FROM rockdev.scanning_selection_batches WHERE selection_id=$1',[draft])).rows[0].n===1);
  const inputs=(await db.query('SELECT b.inputs FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_selection_batches l ON l.batch_id=b.id WHERE l.selection_id=$1',[draft])).rows[0].inputs;
  check('old-draft-cannot-disable-new-policy',inputs.engine==='POINT_CLOUD_V1'&&inputs.waterSnapshotId==='browser-reprepare-water');
  check('historical-flags-remain-accurate',first.selection.filters.geology===false&&first.selection.filters.settlements===false);
  checks.push(...await pointCommunityChecks(db));
  console.log(JSON.stringify({passed:true,synthetic:true,checks}));
}finally{await db.query('ROLLBACK');await db.end();}
