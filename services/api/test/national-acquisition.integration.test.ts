import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {describe,it,expect} from 'vitest';
import {CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION} from '@topomare/rockdev-contracts';
import {nationalDigest} from '../src/rockdev/national-detector-service.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';
import {NationalRawAssetsService} from '../src/rockdev/national-raw-assets-service.js';
import {RockdevDgtAcquisitionService} from '../src/rockdev/dgt-acquisition-service.js';
const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)('national acquisition and evictable raw bytes',()=>{
  it('binds registration atomically, pauses work, limits backlog and recovers lost eviction acknowledgements',async()=>{
    const url=new URL((await readFile(file!,'utf8')).trim());if(url.hostname!=='127.0.0.1'||url.port!=='55437'||url.pathname!=='/rockdev')throw Error('isolated database required');
    const owner=new pg.Pool({connectionString:url.toString(),max:1}),api=new pg.Pool({connectionString:url.toString(),max:3,options:'-c role=rockdev_api'});
    const service=new NationalAcquisitionService(api),raw=new NationalRawAssetsService(api),actor=randomUUID(),boundary=randomUUID(),fake=nationalDigest(randomUUID()),now=new Date().toISOString();let planId:string|undefined;
    try{
      await owner.query('UPDATE rockdev.national_processing_control SET paused=true');
      const polygon=(await owner.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(-79999,-135999,-64001,-128001,3763),4326))::jsonb g')).rows[0].g;
      await owner.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at) VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,$5)`,[boundary,JSON.stringify(polygon),fake,actor,now]);
      const configuration={algorithmSha256:fake,configuration:CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION,maximumQueuedCells:1,maximumDownloadBytes:1024**3};
      const plan=await service.start(actor,{boundaryId:boundary,configuration});planId=plan.planId;expect(plan.cells).toBe(2);expect((await service.start(actor,{boundaryId:boundary,configuration})).replayed).toBe(true);
      await expect(service.start(randomUUID(),{boundaryId:boundary,configuration})).rejects.toMatchObject({code:'acquisition_plan_active'});
      const cell=(await owner.query('SELECT id,cell_x,cell_y FROM rockdev.national_acquisition_cells WHERE plan_id=$1 ORDER BY cell_x LIMIT 1',[planId])).rows[0];
      const coverage=(await owner.query('SELECT ST_AsGeoJSON(ST_Envelope(ST_Transform(ST_Segmentize(ST_MakeEnvelope(-80512,-136512,-71488,-127488,3763),1000),4326)))::jsonb g')).rows[0].g;
      const catalog=randomUUID(),preview=randomUUID(),job=randomUUID(),policyId=randomUUID(),policy={schemaVersion:1 as const,collectionKey:'MDT_50CM' as const,collectionId:'MDT-50cm',providerCatalogSha256:fake,allowedAssetKeys:['data'],allowedOrigins:['https://cdd.dgterritorio.gov.pt'],allowedPathPrefixes:['/dgt-be/v1/download/'],gdalProfile:'DGT_MDT_50CM_GEOTIFF_V1' as const,licenseSha256:fake,attribution:'Synthetic fixture',agentImageDigest:`sha256:${fake}`};
      await new RockdevDgtAcquisitionService(owner).addCollectionPolicy(actor,{mutationId:policyId,policyId,policy,policySha256:nationalDigest(policy)});
      const object={collectionId:'MDT-50cm',itemId:'synthetic-tile',assetKey:'data',sourceMetadataSha256:fake,byteSize:100,sha256:fake,objectKey:`sha256/${fake.slice(0,2)}/${fake}`,gdalProfile:'DGT_MDT_50CM_GEOTIFF_V1',validatedAt:now};
      const unsigned={schemaVersion:2,contract:'topomare.rockdev.dgt-cdd-acquisition.v2',jobId:job,previewId:preview,inventorySha256:fake,catalogSha256:fake,policySetSha256:fake,credentialVersion:1,agentImageDigest:`sha256:${fake}`,objects:[object],totalBytes:100,completedAt:now};
      const receipt={...unsigned,receiptSha256:nationalDigest(unsigned)},g=JSON.stringify(coverage);
      // Synthetic provider evidence is confined to this owned fixture database.
      const c=await owner.connect();try{await c.query('BEGIN');
        await c.query(`INSERT INTO rockdev.dgt_catalog_snapshots(id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service) VALUES($1,$1,$2,$3,$2,'{}','rockdev.dgt.worker')`,[catalog,fake,now]);
        await c.query(`INSERT INTO rockdev.dgt_collection_snapshots(id,catalog_snapshot_id,provider_collection_id,title,normalized_sha256,review_status,matched_policy_id,observed_at) VALUES($1,$2,'MDT-50cm','Synthetic fixture',$3,'DOWNLOADABLE',$4,$5)`,[randomUUID(),catalog,fake,policyId,now]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys) VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),'["MDT_50CM"]')`,[preview,actor,fake,g]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_previews(id,mutation_id,actor_user_id,request_sha256,geometry,polygon_area_square_metres,envelope_area_square_metres,collection_keys,catalog_snapshot_id,catalog_sha256,policy_set_sha256,inventory_sha256,estimated_bytes,created_at,expires_at) VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),80000000,80000000,'["MDT_50CM"]',$5,$3,$3,$3,100,$6::timestamptz,$6::timestamptz+interval '60 minutes')`,[preview,actor,fake,g,catalog,now]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_inventory(preview_id,ordinal,collection_id,item_id,footprint,asset_key,stable_metadata,stable_metadata_sha256,estimated_bytes) VALUES($1,0,'MDT-50cm','synthetic-tile',ST_GeomFromGeoJSON($2),'data','{}',$3,100)`,[preview,g,fake]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_jobs(id,preview_id,confirmation_mutation_id,actor_user_id,request_sha256,inventory_sha256,credential_version,policy_set_sha256,agent_image_digest) VALUES($1,$2,$1,$3,$4,$4,1,$4,$5)`,[job,preview,actor,fake,`sha256:${fake}`]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_item_validation_evidence(id,job_id,item_ordinal,refreshed_metadata_sha256,validator_kind,validator_sha256,gdal_profile,gdal_evidence_sha256,byte_size,content_sha256,validation_sha256,validated_at) VALUES($1,$2,0,$3,'ETAG',$3,'DGT_MDT_50CM_GEOTIFF_V1',$3,100,$3,$3,$4)`,[randomUUID(),job,fake,now]);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_receipts(id,job_id,schema_version,contract,receipt,receipt_sha256,total_bytes,completed_at) VALUES($1,$2,2,'topomare.rockdev.dgt-cdd-acquisition.v2',$3,$4,100,$5)`,[randomUUID(),job,receipt,receipt.receiptSha256,now]);
        await c.query("UPDATE rockdev.national_acquisition_cells SET state='REGISTER',preview_id=$2,acquisition_job_id=$3 WHERE id=$1",[cell.id,preview,job]);await c.query('COMMIT');
      }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
      expect(await service.pending(true)).toBe(false);expect(await service.claim()).toBeUndefined();
      await owner.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      const work=(await service.claim())!;expect(work.cellId).toBe(cell.id);
      const source={schemaVersion:1,contract:'topomare.rockdev.national-detector-source.v1',sourceId:`acquisition-fixture-${randomUUID()}`,sourceVersion:'v1',territory:'MAINLAND',title:'Synthetic native receipt',acquiredAt:now,product:'DTM',nativeCrs:'EPSG:3763',verticalDatum:'Cascais height datum',resolutionMetres:.5,coverage:work.coverage,license:'CC BY 4.0',attribution:'Fixture',metadataUrl:'https://example.org/fixture',analysisAllowed:true,sampleVerifiedAt:now,
        assets:[{fileName:fake+'.tif',sha256:fake,byteSize:100,metricBounds:[-80000,-136000,-72000,-128000],downloadUrl:null,acquisitionObjectKey:object.objectKey}],access:{fileName:'access.geojson',sha256:fake,byteSize:100,snapshotAt:now,crs:'EPSG:4326'}};
      const profile={profileId:cell.id,sourceManifestSha256:nationalDigest(source),geography:work.geography,algorithm:'CLIFF_TOE_APRON_GRID_V2',algorithmSha256:fake,configuration:configuration.configuration,configurationSha256:nationalDigest(configuration.configuration)},submission={cellId:cell.id,leaseId:work.leaseId,source,profile};
      await expect(service.publish({...submission,leaseId:randomUUID()})).rejects.toMatchObject({code:'lease_conflict'});
      await owner.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");await expect(service.publish(submission)).rejects.toMatchObject({code:'lease_conflict'});
      await owner.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      await expect(service.publish({...submission,source:{...source,license:'unreviewed'}})).rejects.toMatchObject({code:'source_binding'});
      expect((await api.query('SELECT source_id FROM rockdev.national_source_releases WHERE source_id=$1',[source.sourceId])).rowCount).toBe(0);
      expect((await service.publish(submission)).replayed).toBe(false);expect((await service.publish(submission)).replayed).toBe(true);expect(await service.pending()).toBe(false);
      const detectorJob=(await owner.query('SELECT id FROM rockdev.national_detector_jobs WHERE profile_id=$1 LIMIT 1',[profile.profileId])).rows[0].id;
      await owner.query("UPDATE rockdev.national_detector_jobs SET lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[detectorJob,randomUUID()]);expect((await raw.evict()).objects.some(o=>o.sha256===fake)).toBe(false);
      await owner.query('UPDATE rockdev.national_detector_jobs SET lease_id=NULL,lease_until=NULL WHERE id=$1',[detectorJob]);
      const eviction=(await raw.evict()).objects.find(o=>o.sha256===fake)!;expect(eviction).toBeDefined();expect((await raw.evict(true)).objects).toContainEqual(eviction);
      await raw.missing(profile.sourceManifestSha256,fake+'.tif');await raw.missing(profile.sourceManifestSha256,fake+'.tif');
      expect((await api.query("SELECT id FROM rockdev.national_raw_events WHERE sha256=$1 AND event='REMOVED'",[fake])).rowCount).toBe(1);
      await raw.removed(eviction);await expect(raw.removed({...eviction,byteSize:101})).rejects.toMatchObject({code:'raw_event_conflict'});
      await owner.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");expect(await raw.claim()).toBeUndefined();
      await owner.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");const reacquire=(await raw.claim())!;expect(reacquire.sha256).toBe(fake);expect(reacquire.policy.policyId).toBe(policyId);
      const result={operationId:reacquire.operationId,sha256:fake,byteSize:100,objectKey:object.objectKey};await raw.reacquired(result);await raw.reacquired(result);
      expect((await api.query('SELECT present FROM rockdev.national_raw_cache WHERE sha256=$1',[fake])).rows[0].present).toBe(true);
      await expect(owner.query('DELETE FROM rockdev.national_raw_events WHERE sha256=$1',[fake])).rejects.toThrow('immutable');
      await owner.query("UPDATE rockdev.national_acquisition_cells SET state='FAILED',failure_code='synthetic' WHERE plan_id=$1 AND state='QUEUED'",[planId]);expect((await service.retry(actor,planId)).queued).toBe(1);
    }finally{await owner.query('UPDATE rockdev.national_processing_control SET paused=true');if(planId)await owner.query("UPDATE rockdev.national_acquisition_cells SET state='EMPTY' WHERE plan_id=$1 AND state<>'COMPLETED'",[planId]);await api.end();await owner.end();}
  },60000);
});
