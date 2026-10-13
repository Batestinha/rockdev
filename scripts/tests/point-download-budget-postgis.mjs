// Browser-triggered production acquisition logic in the task-owned disposable DB.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import pg from 'pg';
import {readMigrationFiles} from '../migration-files.ts';
import {NationalAcquisitionService} from '../../services/api/src/rockdev/national-acquisition-service.ts';
import {discoveryProgress} from '../../services/api/src/rockdev/discovery-progress-service.ts';
const db=new pg.Client({host:'127.0.0.1',user:'rockdev_owner',database:'rockdev',connectionTimeoutMillis:5000});
const sha=v=>createHash('sha256').update(typeof v==='string'?v:JSON.stringify(v)).digest('hex');
const checks=[],check=(name,passed)=>{checks.push({name,passed:Boolean(passed)});assert(passed,name);};
let tx=0;const pool={query:(...a)=>db.query(...a),connect:async()=>{const save='browser_'+(++tx);return {query:(sql,p)=>db.query(sql.startsWith('BEGIN')?'SAVEPOINT '+save:sql==='COMMIT'?'RELEASE SAVEPOINT '+save:sql==='ROLLBACK'?'ROLLBACK TO SAVEPOINT '+save:sql,p),release(){}};}};
const rejects=async(name,sql,params,pattern)=>{await db.query('SAVEPOINT rejected');let message;try{await db.query(sql,params);}catch(e){message=e.message;}await db.query('ROLLBACK TO SAVEPOINT rejected');await db.query('RELEASE SAVEPOINT rejected');check(name,pattern.test(message??''));};
await db.connect();
try{
 await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='20s'");
 for(const file of (await readMigrationFiles()).map(m=>m.version).filter(n=>n>='290_'))await db.query(await readFile(new URL('../../db/migrations/'+file,import.meta.url),'utf8'));
 check('append-only-migrations-apply',true);
 await db.query("UPDATE rockdev.discovery_processing_policy SET engine='POINT_CLOUD_V1',activated_at=clock_timestamp(),activation_receipt='{\"scannerRevision\":\"budget-fixture\"}'");
 const actor=randomUUID(),boundary=randomUUID(),plan=randomUUID(),raster=randomUUID(),cell=randomUUID(),other=randomUUID(),completed=randomUUID(),catalog=randomUUID(),sourceSha=sha('point budget source');
 await db.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
 await db.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
  VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,24000,24000,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,sourceSha,actor]);
 for(const [id,engine] of [[plan,'POINT_CLOUD_V1'],[raster,'LEGACY']])await db.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
  VALUES($1,$2,$3,$4,$5)`,[id,boundary,actor,sha(id),JSON.stringify({engine,maximumQueuedCells:25,maximumDownloadBytes:8*1024**3})]);
 await db.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state,failure_code)
  VALUES($1,$4,0,0,'PREVIEW',NULL),($2,$4,2,2,'QUEUED','download_budget'),($3,$4,1,1,'COMPLETED',NULL)`,[cell,other,completed,plan]);
 const retained=sha((await db.query('SELECT * FROM rockdev.national_acquisition_cells WHERE id=ANY($1)',[[other,completed]])).rows);
 const plansBefore=sha((await db.query('SELECT * FROM rockdev.national_acquisition_plans ORDER BY id')).rows);
 const selection=randomUUID(),batch=randomUUID();
 await db.query(`INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,queue_position) VALUES($1,$2,'Owned budget recovery fixture','FRESH','QUEUED',0)`,[selection,actor]);
 await db.query('INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin) VALUES($1,0,0,\'FREE\')',[selection]);
 await db.query('INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs) VALUES($1,$2,$3,$4)',[batch,actor,sha(batch),JSON.stringify({engine:'POINT_CLOUD_V1',acquisitionPlanId:plan,configuration:{},models:{}})]);
 await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[batch]);
 await db.query('INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,prepared,selection_revision) VALUES($1,$2,true,true,1)',[selection,batch]);
 await db.query('INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask) VALUES($1,0,0,\'{"fullyExcluded":false}\')',[batch]);
 const fake=sha('frozen LAZ inventory');let currentPreview,confirms=0;
 await db.query(`INSERT INTO rockdev.dgt_catalog_snapshots(id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service)
  VALUES($1,$1,$2,clock_timestamp(),$2,'{}','rockdev.dgt.worker')`,[catalog,fake]);
 async function preview(){
  const id=randomUUID(),job=randomUUID(),inventory=sha(id+'inventory'),now=new Date().toISOString();
  await db.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
   VALUES($1,$1,$2,$3,ST_Transform(ST_MakeEnvelope(-512,-512,8512,8512,3763),4326),'["LIDAR_LAZ"]')`,[id,actor,sha(id)]);
  await db.query(`INSERT INTO rockdev.dgt_acquisition_previews(id,mutation_id,actor_user_id,request_sha256,geometry,polygon_area_square_metres,envelope_area_square_metres,collection_keys,catalog_snapshot_id,catalog_sha256,policy_set_sha256,inventory_sha256,estimated_bytes,created_at,expires_at)
   SELECT id,id,actor_user_id,request_sha256,geometry,80000000,80000000,collection_keys,$2,$3,$3,$4,20492738443,$5::timestamptz,$5::timestamptz+interval '60 minutes'
   FROM rockdev.dgt_acquisition_preview_requests WHERE id=$1`,[id,catalog,fake,inventory,now]);
  await db.query(`INSERT INTO rockdev.dgt_acquisition_jobs(id,preview_id,confirmation_mutation_id,actor_user_id,request_sha256,inventory_sha256,credential_version,policy_set_sha256,agent_image_digest)
   VALUES($1,$2,$1,$3,$4,$4,1,$4,$5)`,[job,id,actor,sha(job),'sha256:'+fake]);
  currentPreview={previewId:id,inventory:[{file:'synthetic.laz'}],inventorySha256:inventory,estimatedBytes:20492738443,expiresAt:new Date(Date.now()+3600000).toISOString(),job};return currentPreview;
 }
 await preview();await db.query('UPDATE rockdev.national_acquisition_cells SET preview_id=$2 WHERE id=$1',[cell,currentPreview.previewId]);
 const dgt={preview:async(_actor,id)=>{assert.equal(id,currentPreview.previewId);return currentPreview;},confirm:async()=>{confirms++;return {job:{jobId:currentPreview.job}};},
  requestPreview:async(_actor,request)=>{check('fresh-recovery-requests-native-LAZ-only',JSON.stringify(request.collections)==='["LIDAR_LAZ"]');return preview();}};
 const service=new NationalAcquisitionService(pool,dgt);
 check('fixture-uses-real-manual-admission',(await db.query('SELECT rockdev.scanning_acquisition_allowed(0,0,$1) allowed',[plan])).rows[0].allowed);
 await service.advance();let state=(await db.query('SELECT state,failure_code,retry_after FROM rockdev.national_acquisition_cells WHERE id=$1',[cell])).rows[0];
 check('oversized-preview-becomes-actionable-failure',state.state==='FAILED'&&state.failure_code==='download_budget'&&confirms===0);
 check('deterministic-failure-does-not-spin-worker',await service.pending()===false);
 const progress=await discoveryProgress(pool,{detailContract:'7'});
 check('progress-exposes-download-budget-problem',progress.acquisition.needsAttention===1&&progress.problems.some(p=>p.failureCode==='download_budget'));
 const event=(await db.query("SELECT evidence FROM rockdev.national_acquisition_events WHERE cell_id=$1 AND event='DOWNLOAD_BUDGET_EXCEEDED'",[cell])).rows[0].evidence;
 check('failure-retains-real-estimate-and-original-budget',event.estimatedBytes===20492738443&&event.maximumDownloadBytes===8*1024**3&&event.budgetReceiptSha256===null);
 const amend='SELECT rockdev.amend_point_cloud_download_budget($1,$2,$3,$4) receipt',args=[plan,8*1024**3,32*1024**3,'owned-browser-fixture'];
 await db.query('SET LOCAL ROLE rockdev_api');await rejects('ordinary-api-cannot-increase-budget',amend,args,/permission denied/);await db.query('RESET ROLE');
 await rejects('raster-plan-cannot-inherit-point-allowance',amend,[raster,...args.slice(1)],/POINT_CLOUD_PLAN_REQUIRED/);
 await rejects('unbounded-allowance-rejected',amend,[plan,8*1024**3,129*1024**3,args[3]],/DOWNLOAD_BUDGET_INVALID/);
 await rejects('concurrent-budget-conflict-rejected',amend,[plan,7*1024**3,32*1024**3,args[3]],/DOWNLOAD_BUDGET_CONFLICT/);
 await db.query('SET LOCAL ROLE rockdev_operator');const receipt=(await db.query(amend,args)).rows[0].receipt;
 const replay=(await db.query(amend,args)).rows[0].receipt;await db.query('RESET ROLE');
 check('operator-amendment-is-idempotent-and-wakes-selected-cell',receipt.woken===1&&!receipt.replayed&&replay.replayed&&receipt.receiptSha256===replay.receiptSha256);
 check('immutable-plans-and-unselected-completed-cells-preserved',sha((await db.query('SELECT * FROM rockdev.national_acquisition_plans ORDER BY id')).rows)===plansBefore&&sha((await db.query('SELECT * FROM rockdev.national_acquisition_cells WHERE id=ANY($1)',[[other,completed]])).rows)===retained);
 await rejects('allowance-evidence-cannot-be-rewritten','UPDATE rockdev.national_acquisition_budget_amendments SET maximum_download_bytes=1',[],/immutable/);
 check('recovered-selection-wakes-worker',await service.pending()===true);
 await service.advance();await service.advance();state=(await db.query('SELECT state,failure_code FROM rockdev.national_acquisition_cells WHERE id=$1',[cell])).rows[0];
 check('native-point-download-advances-under-receipted-budget',state.state==='DOWNLOAD'&&state.failure_code===null&&confirms===1);
 const queued=(await db.query("SELECT evidence FROM rockdev.national_acquisition_events WHERE cell_id=$1 AND event='DOWNLOAD_QUEUED'",[cell])).rows[0].evidence;
 check('download-authorization-binds-inventory-estimate-and-amendment',queued.maximumDownloadBytes===32*1024**3&&queued.estimatedBytes===20492738443&&queued.budgetReceiptSha256===receipt.receiptSha256);
 console.log(JSON.stringify({passed:true,checks,progress,originalBytes:8*1024**3,requiredBytes:20492738443,authorizedBytes:32*1024**3,receipt}));
}catch(error){console.log(JSON.stringify({passed:false,checks,error:String(error.stack)}));process.exitCode=1;}
finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
process.exit(process.exitCode??0);
