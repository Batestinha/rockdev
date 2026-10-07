import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {discoveryDigest,discoveryUuid} from '../src/rockdev/discovery-support.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';
import {nationalCoverageStatus} from '../src/rockdev/national-coverage-status.js';
import {NationalRawAssetsService} from '../src/rockdev/national-raw-assets-service.js';
import {RockdevDgtAcquisitionService} from '../src/rockdev/dgt-acquisition-service.js';
import {requestManualDiscoveryScans} from '../src/rockdev/discovery-scan-controls.js';
import {previewScanningPlan,advanceScanningPreview,applyScanningPlan,scanningPlanStatus} from '../src/rockdev/scanning-plan-service.js';
import {requestScanningManualBatch} from '../src/rockdev/scanning-progress-service.js';
import {queueScanningRegistration} from '../src/rockdev/scanning-maintenance.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('national acquisition and evictable raw bytes',()=>{
  it.each([{initialState:'REGISTER',versioned:false,preexisting:false},{initialState:'COMPLETED',versioned:false,preexisting:false},
    {initialState:'COMPLETED',versioned:true,preexisting:false},{initialState:'COMPLETED',versioned:true,preexisting:true}])('registers $initialState acquisition evidence (versioned=$versioned, preexisting=$preexisting) atomically, with pause, backlog and raw recovery',async({initialState,versioned,preexisting})=>{
    await discoveryDatabaseFixture(file!,async(owner,api)=>{
    const discovery=new DiscoveryService(api),service=new NationalAcquisitionService(api),raw=new NationalRawAssetsService(api),actor=randomUUID(),boundary=randomUUID(),fake=discoveryDigest(randomUUID()),now=new Date().toISOString();let planId:string|undefined;
    {
      await owner.query('UPDATE rockdev.national_processing_control SET paused=true');
      const polygon=(await owner.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(-79999,-135999,-64001,-128001,3763),4326))::jsonb g')).rows[0].g;
      await owner.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at) VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,$5)`,[boundary,JSON.stringify(polygon),fake,actor,now]);
      const configuration={maximumQueuedCells:1,maximumDownloadBytes:1024**3};
      const plan=await service.start(actor,{boundaryId:boundary,configuration});planId=plan.planId;expect(plan.cells).toBe(2);expect((await service.start(actor,{boundaryId:boundary,configuration})).replayed).toBe(true);
      await expect(service.start(randomUUID(),{boundaryId:boundary,configuration})).rejects.toMatchObject({code:'acquisition_plan_active'});
      const cell=(await owner.query('SELECT id,cell_x,cell_y FROM rockdev.national_acquisition_cells WHERE plan_id=$1 ORDER BY cell_x LIMIT 1',[planId])).rows[0];
      const coverage=(await owner.query('SELECT ST_AsGeoJSON(ST_Envelope(ST_Transform(ST_Segmentize(ST_MakeEnvelope(-80512,-136512,-71488,-127488,3763),1000),4326)))::jsonb g')).rows[0].g;
      const catalog=randomUUID(),preview=randomUUID(),job=randomUUID(),policyId=randomUUID(),policy={schemaVersion:1 as const,collectionKey:'MDT_50CM' as const,collectionId:'MDT-50cm',providerCatalogSha256:fake,allowedAssetKeys:['data'],allowedOrigins:['https://cdd.dgterritorio.gov.pt'],allowedPathPrefixes:['/dgt-be/v1/download/'],gdalProfile:'DGT_MDT_50CM_GEOTIFF_V1' as const,licenseSha256:fake,attribution:'Synthetic fixture',agentImageDigest:`sha256:${fake}`};
      await new RockdevDgtAcquisitionService(owner).addCollectionPolicy(actor,{mutationId:policyId,policyId,policy,policySha256:discoveryDigest(policy)});
      const object={collectionId:'MDT-50cm',itemId:'synthetic-tile',assetKey:'data',sourceMetadataSha256:fake,byteSize:100,sha256:fake,objectKey:`sha256/${fake.slice(0,2)}/${fake}`,gdalProfile:'DGT_MDT_50CM_GEOTIFF_V1',validatedAt:now};
      const footprint=structuredClone(coverage);
      // Official imagery carries more than nine decimal places. Rounding these
      // on a database round trip falsely triggers the provider's drift guard.
      footprint.coordinates[0][0][0]=-9.052976416408342;
      footprint.coordinates[0][footprint.coordinates[0].length-1][0]=-9.052976416408342;
      const unsigned={schemaVersion:2,contract:'topomare.rockdev.dgt-cdd-acquisition.v2',jobId:job,previewId:preview,inventorySha256:fake,catalogSha256:fake,policySetSha256:fake,credentialVersion:1,agentImageDigest:`sha256:${fake}`,objects:[object],totalBytes:100,completedAt:now};
      const receipt={...unsigned,receiptSha256:discoveryDigest(unsigned)},g=JSON.stringify(coverage);
      // Synthetic provider evidence is confined to this owned fixture database.
      const c=await api.connect();try{await c.query('BEGIN');
        await c.query(`INSERT INTO rockdev.dgt_catalog_snapshots(id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service) VALUES($1,$1,$2,$3,$2,'{}','rockdev.dgt.worker')`,[catalog,fake,now]);
        await c.query(`INSERT INTO rockdev.dgt_collection_snapshots(id,catalog_snapshot_id,provider_collection_id,title,normalized_sha256,review_status,matched_policy_id,observed_at) VALUES($1,$2,'MDT-50cm','Synthetic fixture',$3,'DOWNLOADABLE',$4,$5)`,[randomUUID(),catalog,fake,policyId,now]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys) VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),'["MDT_50CM"]')`,[preview,actor,fake,g]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_previews(id,mutation_id,actor_user_id,request_sha256,geometry,polygon_area_square_metres,envelope_area_square_metres,collection_keys,catalog_snapshot_id,catalog_sha256,policy_set_sha256,inventory_sha256,estimated_bytes,created_at,expires_at) VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),80000000,80000000,'["MDT_50CM"]',$5,$3,$3,$3,100,$6::timestamptz,$6::timestamptz+interval '60 minutes')`,[preview,actor,fake,g,catalog,now]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_inventory(preview_id,ordinal,collection_id,item_id,footprint,asset_key,stable_metadata,stable_metadata_sha256,estimated_bytes) VALUES($1,0,'MDT-50cm','synthetic-tile',ST_GeomFromGeoJSON($2),'data','{}',$3,100)`,[preview,JSON.stringify(footprint),fake]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_jobs(id,preview_id,confirmation_mutation_id,actor_user_id,request_sha256,inventory_sha256,credential_version,policy_set_sha256,agent_image_digest) VALUES($1,$2,$1,$3,$4,$4,1,$4,$5)`,[job,preview,actor,fake,`sha256:${fake}`]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_item_validation_evidence(id,job_id,item_ordinal,refreshed_metadata_sha256,validator_kind,validator_sha256,gdal_profile,gdal_evidence_sha256,byte_size,content_sha256,validation_sha256,validated_at) VALUES($1,$2,0,$3,'ETAG',$3,'DGT_MDT_50CM_GEOTIFF_V1',$3,100,$3,$3,$4)`,[randomUUID(),job,fake,now]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_receipts(id,job_id,schema_version,contract,receipt,receipt_sha256,total_bytes,completed_at) VALUES($1,$2,2,'topomare.rockdev.dgt-cdd-acquisition.v2',$3,$4,100,$5)`,[randomUUID(),job,receipt,receipt.receiptSha256,now]);
        await c.query("UPDATE rockdev.national_acquisition_cells SET state=$4,preview_id=$2,acquisition_job_id=$3,source_manifest_sha256=$5 WHERE id=$1",[cell.id,preview,job,initialState,initialState==='COMPLETED'?fake:null]);await c.query('COMMIT');
      }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
      const originalCell=(await owner.query('SELECT * FROM rockdev.national_acquisition_cells WHERE id=$1',[cell.id])).rows[0];
      const frozenPreview=await new RockdevDgtAcquisitionService(api).preview(actor,preview);
      expect('inventory' in frozenPreview&&frozenPreview.inventory[0]?.footprint).toEqual(footprint);
      expect((await nationalCoverageStatus(api,'fixture')).acquisition.completed).toBe(0);
      expect(await service.pending(true)).toBe(false);expect(await discovery.claim()).toBeUndefined();
      await owner.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      // A selected cold cell must keep its request through registration and scan
      // admission despite a large, numerically higher-priority automatic backlog.
      const background=(await owner.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,8192,4096,3763),4326))::jsonb g')).rows[0].g;
      await discovery.register({source:{sourceId:randomUUID(),sourceVersion:'backlog',nativeCrs:'EPSG:3763',resolutionMetres:4,
        analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'backlog.tif',sha256:fake,byteSize:100,metricBounds:[0,0,8192,4096]}]},
        geography:background,modality:'LIDAR',territory:'MAINLAND',priority:100},null);
      expect(Number((await owner.query("SELECT count(*) n FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0].n)).toBeGreaterThanOrEqual(100);
      if(versioned){
        const origin=(await owner.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point(-150*512+256,-258*512+256),3763),4326))::jsonb->\'coordinates\' point')).rows[0].point;
        const preview=await previewScanningPlan(api,actor,{requestId:randomUUID(),expectedRevision:0,plan:{schemaVersion:1,name:'Register selected cold inputs',origin,
          manual:{pauseAfterCompletion:false},requiredModalities:['LIDAR'],stages:[{id:randomUUID(),parentId:null,name:'Automatic',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}}]}});
        for(let i=0;i<30;i++){await advanceScanningPreview(owner,256);if((await scanningPlanStatus(owner,preview.revision)).preview?.state==='READY')break;}
        const status=await scanningPlanStatus(owner,preview.revision);expect(status.preview?.state).toBe('READY');
        await applyScanningPlan(api,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:status.preview!.sha256});
        const batch=randomUUID();await requestScanningManualBatch(api,actor,{requestId:batch,cells:[{x:-150,y:-258}],pauseAfterCompletion:false});
        expect((await scanningPlanStatus(owner)).manualBatches.find(b=>b.id===batch)).toMatchObject({completedAt:null,unavailable:0});
      }else await requestManualDiscoveryScans(api,actor,{requestId:randomUUID(),cells:[{x:-150,y:-258}]});
      let existingJob:string|undefined;
      if(preexisting){
        const geography=(await owner.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1*8000,$2*8000,($1+1)*8000,($2+1)*8000,3763),4326))::jsonb g`,[cell.cell_x,cell.cell_y])).rows[0].g;
        const payload={cellId:cell.id,geography,receipt:{jobId:job,receiptSha256:receipt.receiptSha256,completedAt:now,
          objects:[{objectKey:object.objectKey,sha256:fake,byteSize:100,gdalProfile:object.gdalProfile}]}};
        const hash=discoveryDigest({kind:'REGISTER_SOURCE',payload});existingJob=discoveryUuid(hash);
        await owner.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority,attempts,failure_code)
          VALUES($1,$2,'REGISTER_SOURCE',$3,$2,'MAINLAND',95,4,'DISCOVERY_STAGE_FAILED')`,[existingJob,hash,payload]);
        await owner.query(`INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id,present) VALUES($1,100,$2,false)`,[fake,job]);
        expect((await owner.query('SELECT rockdev.scanning_job_allowed(j) allowed FROM rockdev.discovery_jobs j WHERE id=$1',[existingJob])).rows[0].allowed).toBe(false);
      }
      expect(await service.pending(true)).toBe(true);
      const {pendingHeavyWork}=await import(new URL('../../../ops/production/pending-heavy-work.mjs',import.meta.url).href);
      const admission=()=>pendingHeavyWork(api,{discoveryEnabled:true,dgtEnabled:false,discovery,
        nationalAcquisition:service,dgt:{}});
      if(preexisting)expect((await admission())['rockdev-detector'].foreground.queued).toBe(1);
      expect(await service.queueRegistration()).toBe(1);
      expect(await service.queueRegistration()).toBe(0);
      expect(await service.pending(true)).toBe(false);
      // Input preparation carries the user's priority, but a prepared job must
      // not repeatedly start detector workers while acquisition is still pending.
      expect((await admission())['rockdev-detector'].foreground.queued).toBe(0);
      // Input preflight belongs before registration, not in a failed scan retry.
      expect(await discovery.claim('foreground')).toBeUndefined();
      const inputCheck=await raw.claim();expect(inputCheck?.sha256).toBe(fake);
      await raw.reacquired({operationId:inputCheck!.operationId,sha256:fake,byteSize:100,objectKey:object.objectKey});
      expect(await service.queueRegistration()).toBe(0);
      expect(await raw.claim()).toBeUndefined();
      expect((await admission())['rockdev-detector'].foreground.queued).toBe(1);
      if(existingJob)expect((await owner.query('SELECT attempts,failure_code FROM rockdev.discovery_jobs WHERE id=$1',[existingJob])).rows[0])
        .toEqual({attempts:4,failure_code:'DISCOVERY_STAGE_FAILED'});
      const work=(await discovery.claim('foreground'))!;expect(work.kind).toBe('REGISTER_SOURCE');
      if(work.kind!=='REGISTER_SOURCE')throw new Error('fixture registration work required');
      expect(work.payload.cellId).toBe(cell.id);
      const source={sourceId:`acquisition-fixture-${randomUUID()}`,sourceVersion:'v1',acquiredAt:now,nativeCrs:'EPSG:3763',
        verticalDatum:'Cascais height datum',resolutionMetres:.5,license:'CC BY 4.0',attribution:'Fixture',analysisAllowed:true,
        assets:[{fileName:fake+'.tif',sha256:fake,byteSize:100,metricBounds:[-80000,-136000,-72000,-128000],acquisitionObjectKey:object.objectKey}]};
      const registration={source,modality:'LIDAR',territory:'MAINLAND',geography:work.payload.geography,priority:50};
      const submission={jobId:work.jobId,leaseId:work.leaseId,workSha256:work.workSha256,receipt:{schemaVersion:1,
        contract:'topomare.rockdev.discovery-source-receipt.v1',status:'COMPLETED',cellId:cell.id,receiptSha256:receipt.receiptSha256,
        sources:[registration],imageDigest:`sha256:${fake}`,resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}}};
      await expect(discovery.publish({...submission,leaseId:randomUUID()})).rejects.toMatchObject({code:'lease_lost'});
      await owner.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
      await expect(discovery.publish(submission)).rejects.toMatchObject({code:'lease_lost'});
      await owner.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      await expect(discovery.publish({...submission,receipt:{...submission.receipt,sources:[{...registration,source:{...source,license:'unreviewed'}}]}})).rejects.toMatchObject({code:'registration_metadata'});
      expect((await api.query('SELECT source_id FROM rockdev.discovery_sources WHERE source_id=$1',[source.sourceId])).rowCount).toBe(0);
      expect((await discovery.publish(submission)).replayed).toBe(false);expect((await discovery.publish(submission)).replayed).toBe(true);expect(await service.pending()).toBe(false);
      expect((await nationalCoverageStatus(api,'fixture')).acquisition.completed).toBe(1);
      if(initialState==='COMPLETED')expect((await owner.query('SELECT * FROM rockdev.national_acquisition_cells WHERE id=$1',[cell.id])).rows[0]).toEqual(originalCell);
      expect(await service.queueRegistration()).toBe(0);
      if(versioned)expect(await queueScanningRegistration(owner,input=>discovery.register(input,null,owner))).toBe(true);
      const selectedScan=await discovery.claim('foreground');expect(selectedScan?.kind).toBe('SCAN');
      if(selectedScan?.kind!=='SCAN'||!('terrain' in selectedScan.payload))throw Error('Selected LiDAR scan was not scheduled');
      expect(selectedScan.payload.terrain.cell.bounds.slice(0,2)).toEqual([-150*512,-258*512]);
      expect((await owner.query('SELECT rockdev.discovery_job_priority(j) p FROM rockdev.discovery_jobs j WHERE id=$1',[selectedScan.jobId])).rows[0].p.source).toBe('MANUAL');
      await discovery.failed(selectedScan.jobId,selectedScan.leaseId,'FIXTURE_RELEASE_LEASE');
      // Known missing input is queued before scan admission, with no rejected
      // detector attempt. Rechecking shared bytes must not cancel a live lease.
      await owner.query('UPDATE rockdev.national_raw_cache SET present=false WHERE sha256=$1',[fake]);
      await raw.prepareScan(selectedScan.jobId,[fake],owner);
      expect((await owner.query('SELECT rockdev.scanning_job_allowed(j) allowed FROM rockdev.discovery_jobs j WHERE id=$1',[selectedScan.jobId])).rows[0].allowed).toBe(false);
      await owner.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[selectedScan.jobId,randomUUID()]);
      expect((await owner.query('SELECT rockdev.scanning_job_allowed(j) allowed FROM rockdev.discovery_jobs j WHERE id=$1',[selectedScan.jobId])).rows[0].allowed).toBe(true);
      await owner.query("UPDATE rockdev.discovery_jobs SET state='QUEUED',lease_id=NULL,lease_until=NULL WHERE id=$1",[selectedScan.jobId]);
      const scanInput=await raw.claim();expect(scanInput?.sha256).toBe(fake);
      await raw.reacquired({operationId:scanInput!.operationId,sha256:fake,byteSize:100,objectKey:object.objectKey});
      expect((await owner.query('SELECT rockdev.scanning_job_allowed(j) allowed FROM rockdev.discovery_jobs j WHERE id=$1',[selectedScan.jobId])).rows[0].allowed).toBe(true);
      const sourceManifestSha256=discoveryDigest(source);
      const detectorJob=(await owner.query("SELECT id FROM rockdev.discovery_jobs WHERE kind='SCAN' AND payload->'terrain'->'source'->>'sourceId'=$1 LIMIT 1",[source.sourceId])).rows[0].id;
      await owner.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[detectorJob,randomUUID()]);expect((await raw.evict()).objects.some(o=>o.sha256===fake)).toBe(false);
      await owner.query("UPDATE rockdev.discovery_jobs SET state='QUEUED',lease_id=NULL,lease_until=NULL WHERE id=$1",[detectorJob]);
      expect((await raw.evict()).objects.some(o=>o.sha256===fake)).toBe(false);
      expect((await raw.evict(true)).objects.some(o=>o.sha256===fake)).toBe(false);
      // A queued or interrupted scan pins originals even under storage pressure.
      // After the last issued analysis has acknowledged completion, release the
      // raw DTM below the pressure threshold and retain its reacquisition identity.
      await owner.query("UPDATE rockdev.discovery_jobs SET state='SKIPPED',lease_id=NULL,lease_until=NULL WHERE kind='SCAN' AND state IN ('QUEUED','RUNNING') AND id<>$1",[detectorJob]);
      await owner.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed)
        VALUES($1,$2,$3,'{"status":"COMPLETED","artifacts":[]}',true)`,[randomUUID(),detectorJob,discoveryDigest(randomUUID())]);
      await owner.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp(),lease_id=NULL,lease_until=NULL WHERE id=$1",[detectorJob]);
      const eviction=(await raw.evict(true)).objects.find(o=>o.sha256===fake)!;expect(eviction).toBeDefined();expect((await raw.evict(true)).objects).toContainEqual(eviction);
      await raw.missing(sourceManifestSha256,fake+'.tif');await raw.missing(sourceManifestSha256,fake+'.tif');
      expect((await api.query("SELECT id FROM rockdev.national_raw_events WHERE sha256=$1 AND event='REMOVED'",[fake])).rowCount).toBe(1);
      await raw.removed(eviction);await expect(raw.removed({...eviction,byteSize:101})).rejects.toMatchObject({code:'raw_event_conflict'});
      await owner.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");expect(await raw.claim()).toBeUndefined();
      await owner.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");const reacquire=(await raw.claim())!;expect(reacquire.sha256).toBe(fake);expect(reacquire.inventory.footprint).toEqual(footprint);expect(reacquire.policy.policyId).toBe(policyId);
      const result={operationId:reacquire.operationId,sha256:fake,byteSize:100,objectKey:object.objectKey};await raw.reacquired(result);await raw.reacquired(result);
      expect((await api.query('SELECT present FROM rockdev.national_raw_cache WHERE sha256=$1',[fake])).rows[0].present).toBe(true);
      // A shared checksum stays while any second LiDAR source still needs it.
      await discovery.register({...registration,source:{...source,sourceId:`shared-${randomUUID()}`}},null);
      const sharedJob=randomUUID();await owner.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory) VALUES($1,$2,'SCAN',$3,$2,'MAINLAND')`,[sharedJob,discoveryDigest(sharedJob),JSON.stringify({terrain:{source:{assets:[{sha256:fake}]},scanPolicyMask:{sha256:fake,fullyExcluded:false}},configuration:{}})]);
      expect((await raw.evict(true)).objects.some(o=>o.sha256===fake)).toBe(false);
      await owner.query("UPDATE rockdev.discovery_jobs SET state='SKIPPED',lease_id=NULL,lease_until=NULL WHERE kind='SCAN' AND state IN ('QUEUED','RUNNING')");
      expect(await raw.pending()).toBe(true);
      const expired=(await raw.evict(true)).objects.find(o=>o.sha256===fake);expect(expired).toBeDefined();
      await owner.query('SAVEPOINT immutable_raw_event');
      await expect(owner.query('DELETE FROM rockdev.national_raw_events WHERE sha256=$1',[fake])).rejects.toThrow('immutable');
      await owner.query('ROLLBACK TO SAVEPOINT immutable_raw_event');
      await owner.query("UPDATE rockdev.national_acquisition_cells SET state='FAILED',failure_code='synthetic' WHERE plan_id=$1 AND state='QUEUED'",[planId]);
      const retryActor=initialState==='COMPLETED'?{kind:'RELEASE_OPERATOR' as const,releaseId:'mainland-test-release'}:actor;
      expect((await service.retry(retryActor,planId)).queued).toBe(1);
      expect((await owner.query("SELECT evidence->'actor' actor FROM rockdev.national_acquisition_events WHERE event='EXPLICIT_RETRY' ORDER BY recorded_at DESC LIMIT 1")).rows[0].actor).toEqual(retryActor);
    }
    });
  },60000);
});
