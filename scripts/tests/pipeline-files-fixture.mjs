import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {pointDownloadPlan,pointCellFrontier,registerReadyPointCells} from '../../services/api/src/rockdev/incremental-source-service.ts';
import {reconcileScanningProgress} from '../../services/api/src/rockdev/scanning-progress-service.ts';
import {NationalRawAssetsService} from '../../services/api/src/rockdev/national-raw-assets-service.ts';
const sha=x=>createHash('sha256').update(String(x)).digest('hex');
export async function pipelineFilesFixture({db,pool,actor,acquisition,create,service,check}){
 await db.query('SAVEPOINT pipeline_files');
 try{
  const selection=await create('Incremental frontier fixture',[1,2,3,4,5,6]);
  const catalog=randomUUID(),catalogSha=sha(catalog);
  await db.query(`INSERT INTO rockdev.dgt_catalog_snapshots(id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service)
   VALUES($1,$1,$2,clock_timestamp(),$2,'{}','rockdev.dgt.worker')`,[catalog,catalogSha]);
  const previews=[],jobs=[];
  for(const [index,bounds] of [[0,[-512,-512,1024,4096]],[1,[1024,-512,4096,4096]]]){
   const p=randomUUID(),j=randomUUID();previews.push(p);jobs.push(j);
   await db.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
    VALUES($1,$1,$2,$3,ST_Transform(ST_MakeEnvelope($4,$5,$6,$7,3763),4326),'["LIDAR_LAZ"]')`,[p,actor,sha(p),...bounds]);
   await db.query(`INSERT INTO rockdev.dgt_acquisition_previews(id,mutation_id,actor_user_id,request_sha256,geometry,polygon_area_square_metres,envelope_area_square_metres,collection_keys,catalog_snapshot_id,catalog_sha256,policy_set_sha256,inventory_sha256,estimated_bytes,created_at,expires_at)
    SELECT id,id,actor_user_id,request_sha256,geometry,80000000,80000000,collection_keys,$2,$3,$3,$4,1000000,transaction_timestamp(),transaction_timestamp()+interval '60 minutes'
    FROM rockdev.dgt_acquisition_preview_requests WHERE id=$1`,[p,catalog,catalogSha,sha(p+'inventory')]);
   await db.query(`INSERT INTO rockdev.dgt_acquisition_jobs(id,preview_id,confirmation_mutation_id,actor_user_id,request_sha256,inventory_sha256,credential_version,policy_set_sha256,agent_image_digest)
    VALUES($1,$2,$1,$3,$4,$4,1,$4,$5)`,[j,p,actor,sha(j),'sha256:'+sha('image')]);
   if(index===0)await db.query(`UPDATE rockdev.national_acquisition_cells SET state='DOWNLOAD',preview_id=$2,acquisition_job_id=$3 WHERE plan_id=$1 AND cell_x=0 AND cell_y=0`,[acquisition,p,j]);
   else await db.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state,preview_id,acquisition_job_id) VALUES($1,$2,1,0,'DOWNLOAD',$3,$4)`,[randomUUID(),acquisition,p,j]);
  }
  const items=[];
  for(const [ordinal,bounds,preview] of [[0,[-512,-512,768,768],0],[1,[768,-512,1280,768],0],[2,[1280,-512,2048,768],1],[3,[3000,3000,3500,3500],1],[4,[2048,-512,3072,768],1]]){
   const id='fixture-laz-'+ordinal,hash=sha(id),size=ordinal===4?9*1024**3:100,metadata=sha(id+'metadata');items.push({ordinal,bounds,preview,hash,size,metadata});
   await db.query(`INSERT INTO rockdev.dgt_acquisition_inventory(preview_id,ordinal,collection_id,item_id,footprint,asset_key,stable_metadata_sha256,stable_metadata,estimated_bytes)
    VALUES($1,$2,'lidar',$3,ST_Transform(ST_MakeEnvelope($4,$5,$6,$7,3763),4326),'laz',$8,'{}',$9)`,[previews[preview],ordinal,id,...bounds,metadata,size]);
  }
  const frontier=await pointCellFrontier(db);check('one-current-plus-four-following-cells',frontier.length===5&&frontier[0].cell_x===1);
  const initial=await pointDownloadPlan(db);
  check('downloads-are-bounded-to-selected-dependencies',[...initial.orders.values()].flat().length===3&&![...initial.orders.values()].flat().includes(3));
  check('global-eight-gib-prefetch-cap-crosses-area-boundaries',![...initial.orders.values()].flat().includes(4));
  let registered=0;check('incomplete-dependencies-do-not-admit-scans',await registerReadyPointCells(pool,async()=>{registered++;return {queued:1};})===0&&registered===0);
  const raw=new NationalRawAssetsService(pool),ready=[];
  for(const item of items.slice(0,3)){
   const validation=randomUUID(),intent=randomUUID(),j=jobs[item.preview],metadataSha=sha(item.hash+'native');
   const reserve=await raw.reserveFile({contract:'topomare.rockdev.raw-storage.v1',jobId:j,itemOrdinal:item.ordinal});
   check('file-storage-reservation-'+item.ordinal,reserve.admitted);
   await db.query(`INSERT INTO rockdev.dgt_acquisition_item_validation_evidence(id,job_id,item_ordinal,refreshed_metadata_sha256,validator_kind,validator_sha256,gdal_profile,gdal_evidence_sha256,byte_size,content_sha256,validation_sha256,validated_at)
    VALUES($1,$2,$3,$4,'ETAG',$4,'DGT_LAZ_14_V1',$5,$6,$7,$8,clock_timestamp())`,[validation,j,item.ordinal,item.metadata,metadataSha,item.size,item.hash,sha(validation)]);
   await db.query(`INSERT INTO rockdev.dgt_acquisition_publication_intents(id,job_id,item_ordinal,validation_evidence_id,object_key,content_sha256,byte_size,intent_sha256)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[intent,j,item.ordinal,validation,`sha256/${item.hash.slice(0,2)}/${item.hash}`,item.hash,item.size,sha(intent)]);
   await db.query(`INSERT INTO rockdev.dgt_acquisition_job_events(id,job_id,state,item_ordinal,evidence_sha256,actor_service,occurred_at)
    VALUES($1,$2,'PUBLISHING',$3,$4,'rockdev.dgt.worker',clock_timestamp())`,[randomUUID(),j,item.ordinal,sha(intent+'event')]);
   const record={contract:'topomare.rockdev.verified-raw-file.v1',sha256:item.hash,byteSize:item.size,
    identity:{device:'1',inode:String(item.ordinal+1),size:String(item.size),mtimeNs:'1',ctimeNs:'1',uid:1000,mode:33024},chunkBytes:64*1024**2,chunks:[item.hash],verifiedAt:new Date().toISOString(),
    native:{profile:'DGT_LAZ_14_V1',metadataSha256:metadataSha,pointCount:100000,metricBounds:item.bounds,nativeCrs:'EPSG:3763',pointFormat:8,lasVersion:'1.4',compressed:true}};
   const input={contract:'topomare.rockdev.raw-file-ready.v1',jobId:j,itemOrdinal:item.ordinal,publicationIntentId:intent,record};ready.push(input);
   const receipt=await raw.fileReady(input);check('file-publication-retry-is-idempotent-'+item.ordinal,(await raw.fileReady(input)).receiptSha256===receipt.receiptSha256);
  }
  check('file-readiness-requires-no-complete-area-receipt',!(await db.query('SELECT 1 FROM rockdev.dgt_acquisition_receipts WHERE job_id=ANY($1::uuid[])',[jobs])).rowCount);
  check('published-files-release-staging-reservations',!(await db.query('SELECT 1 FROM rockdev.dgt_staging_reservations WHERE job_id=ANY($1::uuid[])',[jobs])).rowCount);
  const remaining=await pointDownloadPlan(db);check('ready-files-are-not-downloaded-again',remaining.orders.size===0&&remaining.missing.length===0);
  check('frontier-inputs-cannot-be-evicted',(await raw.evict(false,100000)).objects.length===0);
  const admitted=await service.registerReadyCells();check('complete-union-of-frozen-searches-admits-real-cell-jobs',admitted>0);
  check('incremental-registration-is-idempotent',await service.registerReadyCells()===0);
  const job=(await db.query(`SELECT j.* FROM rockdev.discovery_scan_source_aliases a JOIN rockdev.discovery_jobs j ON j.id=a.job_id WHERE a.cell_x=1 AND a.cell_y=0 LIMIT 1`)).rows[0];assert(job);
  const inputs=(await db.query('SELECT b.inputs FROM rockdev.scanning_manual_batches b WHERE b.id=$1',[selection.activeBatchId])).rows[0].inputs;
  const resolution=(await db.query('SELECT rockdev.scanning_cell_resolution(1,0,$1,$2,NULL) value',[inputs,job.payload.terrain.scanPolicyMask])).rows[0].value;
  check('queued-cell-is-reported-as-ready-to-scan',resolution.reason==='SCAN_QUEUED');
  const bounds=job.payload.terrain.cell.bounds,[w,south,east,north]=bounds,sourceSha=job.payload.terrain.sourceManifestSha256;
  const measurement={contract:'topomare.rockdev.point-cloud-measurement.v1',sourceId:job.payload.terrain.source.sourceId,sourceSha256:sourceSha,
    crs:'EPSG:3763',coreBounds:bounds,maskSha256:job.payload.terrain.scanPolicyMask.sha256,totalCorePoints:1000,eligibleCorePoints:1000,excludedCorePoints:0,
    sourceSha256s:[sourceSha],meanPointSpacingMetres:.5,windowsCompleted:64,windowsTotal:64,
    coverage:{contract:'topomare.rockdev.point-coverage.v1',maximumSupportEdgeMetres:2,minimumSupportPoints:10,supportRadiusMetres:1.5,contextMarginMetres:4,
      assessed:{type:'MultiPolygon',coordinates:[[[[w+4,south+4],[east-4,south+4],[east-4,north-4],[w+4,north-4],[w+4,south+4]]]]},assessedSquareMetres:504*504}};
  await db.query(`INSERT INTO rockdev.discovery_scan_metrics(scan_job_id,source_sha256,native_crs,cell_x,cell_y,native_resolution,valid_core_pixels,total_core_pixels,geography,evidence,evidence_sha256,measurement_kind)
    VALUES($1,$2,3763,1,0,.5,1000,1000,ST_Multi(ST_Transform(ST_MakeEnvelope($3,$4,$5,$6,3763),4326)),$7,$8,'POINTS')`,
    [job.id,sourceSha,...bounds,JSON.stringify(measurement),sha(JSON.stringify(measurement))]);
  await db.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,'{"status":"COMPLETED","synthetic":true}',true)`,[randomUUID(),job.id,sha(job.id+'complete')]);
  await db.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp() WHERE id=$1",[job.id]);
  check('incremental-completion-resolves-the-request-cell',(await db.query('SELECT rockdev.scanning_cell_resolution(1,0,$1,$2,NULL) value',[inputs,job.payload.terrain.scanPolicyMask])).rows[0].value.state==='SCANNED');
  await db.query('DELETE FROM rockdev.scanning_dirty_cells WHERE cell_x=1 AND cell_y=0');
  const geography=(await db.query('SELECT ST_AsGeoJSON(geography)::jsonb geometry FROM rockdev.discovery_sources WHERE manifest_sha256=$1',[sourceSha])).rows[0].geometry;
  const rebound=await service.register({source:{...job.payload.terrain.source,sourceVersion:'fixture-repackaged'},modality:'LIDAR',territory:'MAINLAND',geography,priority:0},actor,db,undefined,{x:1,y:0,planId:acquisition,proof:{fixture:'repackaged'}});
  check('completed-work-rebinding-does-not-rescan',rebound.queued===0);
  check('completed-work-rebinding-notifies-progress',!!(await db.query('SELECT 1 FROM rockdev.scanning_dirty_cells WHERE cell_x=1 AND cell_y=0')).rowCount);
  await reconcileScanningProgress(db);
  check('rebound-completion-updates-visible-request-counts',(await db.query('SELECT state FROM rockdev.scanning_manual_cells WHERE request_id=$1 AND cell_x=1 AND cell_y=0',[selection.activeBatchId])).rows[0].state==='SCANNED');

 }finally{await db.query('ROLLBACK TO SAVEPOINT pipeline_files');await db.query('RELEASE SAVEPOINT pipeline_files');}
}
