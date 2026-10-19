import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {discoveryCoverageStage} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryProgress,discoveryScanCoverage} from '../src/rockdev/discovery-progress-service.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {selectFixtureCells} from './scanning-selection-fixture.js';
import {queueScanningRegistration} from '../src/rockdev/scanning-maintenance.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('download lifecycle and coverage',()=>{
  it('shows live transfers, expires stale activity, and follows verified files through registration',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const [actor,boundary,plan,cell,catalog,preview,job,claim,worker]=Array.from({length:9},()=>randomUUID());
      const sha=discoveryDigest(job);
      const g=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,8000,8000,3763),4326))::jsonb g')).rows[0].g;
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_Transform(ST_Expand(ST_Transform(ST_GeomFromGeoJSON($2),3763),16000),4326)),$3,$3,$4,clock_timestamp())`,[boundary,JSON.stringify(g),sha,actor]);
      await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
        VALUES($1,$2,$3,$4,'{"maximumQueuedCells":25,"maximumDownloadBytes":1073741824}')`,[plan,boundary,actor,sha]);
      await c.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y) VALUES($1,$2,0,0)`,[cell,plan]);
      await selectFixtureCells(c,pool,actor,[{x:0,y:0}]);
      await c.query(`INSERT INTO rockdev.dgt_catalog_snapshots(id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service)
        VALUES($1,$1,$2,clock_timestamp(),$2,'{}','rockdev.dgt.worker')`,[catalog,sha]);
      await c.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
        VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),'["MDT_50CM"]')`,[preview,actor,sha,JSON.stringify(g)]);
      await c.query(`INSERT INTO rockdev.dgt_acquisition_previews(id,mutation_id,actor_user_id,request_sha256,geometry,polygon_area_square_metres,envelope_area_square_metres,collection_keys,catalog_snapshot_id,catalog_sha256,policy_set_sha256,inventory_sha256,estimated_bytes,created_at,expires_at)
        VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),64000000,64000000,'["MDT_50CM"]',$5,$3,$3,$3,100,now(),now()+interval '60 minutes')`,[preview,actor,sha,JSON.stringify(g),catalog]);
      await c.query(`INSERT INTO rockdev.dgt_acquisition_inventory(preview_id,ordinal,collection_id,item_id,footprint,asset_key,stable_metadata,stable_metadata_sha256,estimated_bytes)
        VALUES($1,0,'MDT-50cm','fixture',ST_GeomFromGeoJSON($2),'data','{}',$3,100)`,[preview,JSON.stringify(g),sha]);
      await c.query(`INSERT INTO rockdev.dgt_acquisition_jobs(id,preview_id,confirmation_mutation_id,actor_user_id,request_sha256,inventory_sha256,policy_set_sha256,agent_image_digest)
        VALUES($1,$2,$1,$3,$4,$4,$4,$5)`,[job,preview,actor,sha,`sha256:${sha}`]);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='DOWNLOAD',preview_id=$2,acquisition_job_id=$3 WHERE id=$1",[cell,preview,job]);
      const event=async(state:string)=>c.query(`INSERT INTO rockdev.dgt_acquisition_job_events(id,job_id,state,item_ordinal,evidence_sha256,actor_service,occurred_at)
        VALUES($1,$2,$3,0,$4,'rockdev.dgt.worker',clock_timestamp())`,[randomUUID(),job,state,sha]);
      await event('DOWNLOADING');
      await c.query(`INSERT INTO rockdev.dgt_acquisition_claims(id,job_id,worker_instance_id,claimed_at,lease_expires_at,claim_sha256)
        VALUES($1,$2,$3,clock_timestamp()-interval '5 minutes',clock_timestamp()-interval '1 minute',$4)`,[claim,job,worker,sha]);
      const q={west:-8.132,south:39.669,east:-8.129,north:39.672,zoom:16};
      const read=async()=>{
        await c.query('SET LOCAL ROLE rockdev_api');
        try{return {progress:await discoveryProgress(pool),coverage:await discoveryScanCoverage(pool,q)};}
        finally{await c.query('RESET ROLE');}
      };
      let value=await read();
      expect(value.progress.acquisition.downloading).toBe(0);
      expect(value.progress.downloads?.recent[0]).toMatchObject({phase:'WAITING_FOR_WORKER',workerAlive:false,totalFiles:1,validatedFiles:0});
      expect(value.coverage.features.some(f=>f.properties.stage==='DOWNLOADING')).toBe(false);
      // An expired immutable claim cannot be revived by a heartbeat.
      await c.query('SAVEPOINT expired_heartbeat');
      await expect(c.query(`INSERT INTO rockdev.dgt_acquisition_claim_heartbeats(id,claim_id,job_id,worker_instance_id,occurred_at,lease_expires_at,evidence_sha256)
        VALUES($1,$2,$3,$4,clock_timestamp(),clock_timestamp()+interval '5 minutes',$5)`,[randomUUID(),claim,job,worker,sha])).rejects.toThrow();
      await c.query('ROLLBACK TO SAVEPOINT expired_heartbeat');
      const liveClaim=randomUUID();
      await c.query(`INSERT INTO rockdev.dgt_acquisition_claims(id,job_id,worker_instance_id,claimed_at,lease_expires_at,claim_sha256)
        VALUES($1,$2,$3,clock_timestamp(),clock_timestamp()+interval '5 minutes',$4)`,[liveClaim,job,worker,discoveryDigest(liveClaim)]);
      await c.query(`INSERT INTO rockdev.dgt_acquisition_claim_heartbeats(id,claim_id,job_id,worker_instance_id,occurred_at,lease_expires_at,evidence_sha256)
        VALUES($1,$2,$3,$4,clock_timestamp(),clock_timestamp()+interval '5 minutes',$5)`,[randomUUID(),liveClaim,job,worker,sha]);
      value=await read();
      expect(value.progress.acquisition.downloading).toBe(1);
      expect(value.progress.downloads).toMatchObject({status:'DOWNLOADING',recent:[{phase:'DOWNLOADING',workerAlive:true}]});
      expect(value.progress.downloads?.recent[0]?.currentFile).toEqual({ordinal:0,collection:'MDT-50cm',name:'fixture',expectedBytes:100,state:'DOWNLOADING'});
      expect(value.coverage.features.length).toBeGreaterThan(0);
      expect(value.coverage.features.every(f=>f.properties.stage==='DOWNLOADING')).toBe(true);
      for(const mode of ['COMBINED','LIDAR','VISUAL'] as const)expect(discoveryCoverageStage(value.coverage.features[0]!.properties,mode)).toBe('DOWNLOADING');
      await c.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
      // Pausing admission does not pretend an issued network lease has stopped.
      expect((await read()).progress.downloads?.status).toBe('DOWNLOADING');
      expect((await read()).progress.acquisition.downloading).toBe(1);
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      await c.query(`INSERT INTO rockdev.dgt_acquisition_item_validation_evidence(id,job_id,item_ordinal,refreshed_metadata_sha256,validator_kind,validator_sha256,gdal_profile,gdal_evidence_sha256,byte_size,content_sha256,validation_sha256,validated_at)
        VALUES($1,$2,0,$3,'ETAG',$3,'DGT_MDT_50CM_GEOTIFF_V1',$3,100,$3,$3,clock_timestamp())`,[randomUUID(),job,sha]);
      await event('VALIDATING');
      value=await read();
      expect(value.progress.downloads).toMatchObject({status:'VALIDATING',recent:[{validatedFiles:1,validatedBytes:100,publishedFiles:0}]});
      expect(value.coverage.summary?.stage).toBe('VALIDATING');
      await c.query('SAVEPOINT retained_download_failure');
      await c.query(`INSERT INTO rockdev.dgt_acquisition_job_events(id,job_id,state,evidence_sha256,actor_service,occurred_at,failure_code)
        VALUES($1,$2,'FAILED',$3,'rockdev.dgt.worker',clock_timestamp(),'dependency_identity_http_503')`,[randomUUID(),job,sha]);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='FAILED',failure_code='dgt_failed' WHERE id=$1",[cell]);
      expect((await read()).progress.downloads?.recent[0]).toMatchObject({phase:'NEEDS_ATTENTION',
        failureCode:'dependency_identity_http_503',validatedFiles:1,validatedBytes:100});
      await c.query('ROLLBACK TO SAVEPOINT retained_download_failure');
      await event('PUBLISHING');
      expect((await read()).progress.downloads?.recent[0]?.publishedFiles).toBe(1);
      await c.query(`INSERT INTO rockdev.dgt_acquisition_receipts(id,job_id,schema_version,contract,receipt,receipt_sha256,total_bytes,completed_at)
        VALUES($1,$2,2,'topomare.rockdev.dgt-cdd-acquisition.v2','{}',$3,100,clock_timestamp())`,[randomUUID(),job,sha]);
      await event('COMPLETED');
      value=await read();
      expect(value.progress.downloads).toMatchObject({status:'WAITING_FOR_REGISTRATION',recent:[{phase:'WAITING_FOR_REGISTRATION',workerAlive:false}]});
      expect(value.coverage.summary?.stage).toBe('PREPARING');
      const source=await new DiscoveryService(pool).register({source:{sourceId:randomUUID(),sourceVersion:'v1',nativeCrs:'EPSG:3763',resolutionMetres:0.5,
        analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:sha,byteSize:100,metricBounds:[0,0,512,512]}]},
        geography:g,modality:'LIDAR',territory:'MAINLAND',priority:0},null);
      await c.query(`INSERT INTO rockdev.discovery_source_acquisitions(manifest_sha256,acquisition_job_id,cell_id,receipt_sha256) VALUES($1,$2,$3,$4)`,[source.sourceManifestSha256,job,cell,sha]);
      expect(await queueScanningRegistration(c,input=>new DiscoveryService(pool).register(input,null,c))).toBe(true);
      value=await read();
      expect(value.progress.downloads?.recent[0]?.phase).toBe('READY');
      expect(value.progress.downloads?.recent[0]?.currentFile).toBeNull();
      expect(value.progress.acquisition.registered).toBe(1);
      expect(value.coverage.features.some(f=>f.properties.stage==='DOWNLOADING')).toBe(false);
      // Unselected historical areas do not imply new scanning permission or
      // runnable work. The admitted, registered area remains visible.
      const laterPlan=randomUUID(),olderCell=randomUUID();
      await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
        VALUES($1,$2,$3,$4,'{"maximumQueuedCells":1,"maximumDownloadBytes":1073741824}')`,[laterPlan,boundary,actor,discoveryDigest(laterPlan)]);
      await c.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state,updated_at)
        VALUES($1,$2,1,0,'COMPLETED',clock_timestamp()-interval '1 day')`,[olderCell,laterPlan]);
      await c.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y) VALUES($1,$2,2,0)`,[randomUUID(),laterPlan]);
      value=await read();
      expect(value.progress.downloads).toMatchObject({status:'DISABLED',queuedAreas:0,backlogLimit:1});
      expect(value.progress.downloads?.recent[0]?.cellId).toBe(cell);
      expect(value.progress.downloads?.recent.find(a=>a.cellId===olderCell)).toBeUndefined();
      const scan=(await c.query("SELECT id FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='QUEUED' LIMIT 1")).rows[0],lease=randomUUID();
      await c.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[scan.id,lease]);
      const activity={stage:'GEOMETRY' as const,completedSteps:1,totalSteps:4},service=new DiscoveryService(pool);
      await c.query('SET LOCAL ROLE rockdev_api');
      expect(await service.heartbeat(scan.id,randomUUID(),activity)).toBe(false);
      expect(await service.heartbeat(scan.id,lease,activity)).toBe(true);
      let live=(await discoveryProgress(pool)).active.find(w=>w.id===scan.id);
      expect(live?.activity).toMatchObject({progress:activity,files:['fixture.tif'],filesTruncated:false});
      expect(live?.activity?.reportedAt).toBeTruthy();
      await c.query('RESET ROLE');
      await c.query("UPDATE rockdev.discovery_jobs SET lease_until=clock_timestamp()-interval '1 minute' WHERE id=$1",[scan.id]);
      expect(await service.heartbeat(scan.id,lease,activity)).toBe(false);
      live=(await discoveryProgress(pool)).active.find(w=>w.id===scan.id);expect(live).toBeUndefined();
    });
  },60000);
});
