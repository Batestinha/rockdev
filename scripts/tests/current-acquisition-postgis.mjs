// Invoked by a real browser against the task-owned unpublished PostGIS fixture.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {readMigrationFiles} from '../migration-files.ts';
import {RockdevDgtAcquisitionService} from '../../services/api/src/rockdev/dgt-acquisition-service.ts';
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
 for(const file of await readMigrationFiles()){
  if((await db.query("SELECT to_regclass('rockdev.schema_migrations') present")).rows[0].present&&(await db.query('SELECT 1 FROM rockdev.schema_migrations WHERE version=$1',[file.version])).rowCount)continue;
  await db.query('BEGIN');
  if(file.version.startsWith('236_'))await db.query(await readFile(new URL('./migration-boundary-fixture.sql',import.meta.url),'utf8'));
  await db.query(file.sql);await db.query('INSERT INTO rockdev.schema_migrations(version,sha256) VALUES($1,$2)',[file.version,file.sha256]);await db.query('COMMIT');
 }
 await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='20s'");
 const actor=randomUUID(),worker=randomUUID(),boundary=randomUUID(),oldPlan=randomUUID(),pointPlan=randomUUID(),image='sha256:'+hash('current agent');
 await db.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
 await db.query("UPDATE rockdev.discovery_processing_policy SET engine='POINT_CLOUD_V1',activated_at=clock_timestamp(),activation_receipt='{\"scannerRevision\":\"queue-fixture\"}'");
 const geometry={type:'Polygon',coordinates:[[[-9,38],[-8.99,38],[-8.99,38.01],[-9,38.01],[-9,38]]]};
 await db.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at) VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,clock_timestamp())`,[boundary,JSON.stringify(geometry),hash(boundary),actor]);
 for(const [id,config] of [[oldPlan,{}],[pointPlan,{engine:'POINT_CLOUD_V1',predecessorPlanId:oldPlan}]])await db.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration) VALUES($1,$2,$3,$4,$5)`,[id,boundary,actor,hash(id),config]);
 const service=new RockdevDgtAcquisitionService(pool,image);
 async function seed(plan,engine,state='QUEUED'){
  const id=randomUUID(),catalog=randomUUID(),policyId=randomUUID(),point=engine==='POINT_CLOUD_V1';
  const policy={schemaVersion:1,collectionKey:point?'LIDAR_LAZ':'MDT_50CM',collectionId:id,providerCatalogSha256:hash(catalog),allowedAssetKeys:['data'],allowedOrigins:['https://fixture.example.test'],allowedPathPrefixes:['/download/'],gdalProfile:point?'DGT_LAZ_14_V1':'DGT_MDT_50CM_GEOTIFF_V1',licenseSha256:hash('fixture license'),attribution:'Synthetic source',agentImageDigest:point?image:'sha256:'+hash('retired agent')};
  await service.addCollectionPolicy(actor,{mutationId:randomUUID(),policyId,policy,policySha256:hash(policy)});
  await db.query(`INSERT INTO rockdev.dgt_catalog_snapshots(id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service) VALUES($1,$1,$2,clock_timestamp(),$2,'{}','rockdev.dgt.worker')`,[catalog,hash(catalog)]);
  await db.query(`INSERT INTO rockdev.dgt_collection_snapshots(id,catalog_snapshot_id,provider_collection_id,title,normalized_sha256,review_status,matched_policy_id,observed_at) VALUES($1,$2,$3,'Fixture',$4,'DOWNLOADABLE',$5,clock_timestamp())`,[randomUUID(),catalog,id,hash(catalog),policyId]);
  const area=(await db.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys,requested_at) VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),$5,clock_timestamp()-interval '1 second') RETURNING ST_Area(geometry::geography) area,ST_Area(ST_Envelope(geometry)::geography) envelope`,[id,actor,hash(id),JSON.stringify(geometry),JSON.stringify([policy.collectionKey])])).rows[0];
  const assets=[{collectionId:id,itemId:'fixture-tile',footprint:geometry,assetKey:'data',stableMetadataSha256:hash(id),estimatedBytes:100}];
  await service.completePreview({previewId:id,state:'READY',geometry,polygonAreaSquareMetres:area.area,envelopeAreaSquareMetres:area.envelope,collections:[policy.collectionKey],inventory:assets.map((a,ordinal)=>({ordinal,...a})),inventorySha256:hash(assets),estimatedBytes:100,catalogSha256:hash(catalog),policySetSha256:hash([hash(policy)]),attribution:[policy.attribution],licenseSha256:[policy.licenseSha256],createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()});
  const job=(await service.confirm(actor,id,{mutationId:randomUUID(),inventorySha256:hash(assets)})).job;
  if(plan)await db.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state,preview_id,acquisition_job_id) VALUES($1,$2,0,0,'DOWNLOAD',$3,$4)`,[randomUUID(),plan,id,job.jobId]);
  if(state!=='QUEUED')await db.query(`INSERT INTO rockdev.dgt_acquisition_job_events(id,job_id,state,evidence_sha256,actor_service,occurred_at) VALUES($1,$2,$3,$4,'rockdev.dgt.worker',clock_timestamp())`,[randomUUID(),job.jobId,state,hash(state)]);
  return job.jobId;
 }
 const old=await seed(oldPlan,'LEGACY','PUBLISHING');
 const retained=async()=>hash((await db.query(`SELECT to_jsonb(j) job,(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM rockdev.dgt_acquisition_job_events e WHERE e.job_id=j.id) events,(SELECT to_jsonb(c) FROM rockdev.national_acquisition_cells c WHERE c.acquisition_job_id=j.id) cell FROM rockdev.dgt_acquisition_jobs j WHERE j.id=$1`,[old])).rows);
 const before=await retained();
 check('obsolete-raster-alone-does-not-keep-network-worker-pending',!await service.networkWorkPending());
 check('obsolete-raster-does-not-claim-or-fail-policy-check',await service.nextAcquisitionJob(worker)===undefined);
 const selection=randomUUID(),batch=randomUUID();
 await db.query(`INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,queue_position) VALUES($1,$2,'Queue regression fixture','FRESH','QUEUED',0)`,[selection,actor]);
 await db.query("INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin) VALUES($1,0,0,'FREE')",[selection]);
 await db.query('INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs) VALUES($1,$2,$3,$4)',[batch,actor,hash(batch),{engine:'POINT_CLOUD_V1',acquisitionPlanId:pointPlan,configuration:{},models:{}}]);
 await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[batch]);
 await db.query('INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,prepared,selection_revision) VALUES($1,$2,true,true,1)',[selection,batch]);
 await db.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask) VALUES($1,0,0,'{"fullyExcluded":false}')`,[batch]);
 const current=await seed(pointPlan,'POINT_CLOUD_V1');
 check('current-point-download-remains-pending',await service.networkWorkPending());
 const work=await service.nextAcquisitionJob(worker);
 check('current-point-job-passes-obsolete-raster-and-gets-slot',work?.job.jobId===current&&work.policies[0].collectionKey==='LIDAR_LAZ');
 check('another-worker-cannot-take-live-claim',await service.nextAcquisitionJob(randomUUID())===undefined);
 await db.query(`INSERT INTO rockdev.dgt_acquisition_job_events(id,job_id,state,evidence_sha256,actor_service,occurred_at) VALUES($1,$2,'COMPLETED',$3,'rockdev.dgt.worker',clock_timestamp())`,[randomUUID(),current,hash('completed')]);
 check('historical-raster-still-does-not-report-pending',!await service.networkWorkPending());
 const independent=await seed(null,'POINT_CLOUD_V1');
 check('independent-provider-downloads-remain-eligible',(await service.nextAcquisitionJob(worker))?.job.jobId===independent);
 check('old-job-cell-and-evidence-remain-byte-identical',await retained()===before);
 console.log(JSON.stringify({passed:true,checks}));
}catch(error){console.log(JSON.stringify({passed:false,checks,error:String(error.stack)}));process.exitCode=1;}
finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
process.exit(process.exitCode??0);
