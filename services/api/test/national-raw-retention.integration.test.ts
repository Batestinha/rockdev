import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {NationalRawAssetsService} from '../src/rockdev/national-raw-assets-service.js';
import {RockdevDgtAcquisitionService} from '../src/rockdev/dgt-acquisition-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('shared DGT acquisition originals',()=>{
  it('pins unfinished acquisitions across worker yields, resumes and storage pressure until an immutable completion receipt',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,api)=>{
      const raw=new NationalRawAssetsService(api),actor=randomUUID(),fake=discoveryDigest(randomUUID()),now=new Date().toISOString();
      const coverage=(await owner.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(-80000,-136000,-72000,-128000,3763),4326))::jsonb g')).rows[0].g;
      const catalog=randomUUID(),preview=randomUUID(),job=randomUUID(),policyId=randomUUID(),policy={schemaVersion:1 as const,collectionKey:'MDT_50CM' as const,collectionId:'MDT-50cm',providerCatalogSha256:fake,allowedAssetKeys:['data'],allowedOrigins:['https://cdd.dgterritorio.gov.pt'],allowedPathPrefixes:['/dgt-be/v1/download/'],gdalProfile:'DGT_MDT_50CM_GEOTIFF_V1' as const,licenseSha256:fake,attribution:'Synthetic fixture',agentImageDigest:`sha256:${fake}`};
      await new RockdevDgtAcquisitionService(owner).addCollectionPolicy(actor,{mutationId:policyId,policyId,policy,policySha256:discoveryDigest(policy)});
      const object={collectionId:'MDT-50cm',itemId:'synthetic-tile',assetKey:'data',sourceMetadataSha256:fake,byteSize:100,sha256:fake,objectKey:`sha256/${fake.slice(0,2)}/${fake}`,gdalProfile:'DGT_MDT_50CM_GEOTIFF_V1',validatedAt:now};
      const footprint=structuredClone(coverage);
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
        await c.query('COMMIT');
      }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
      const source={sourceId:randomUUID(),sourceVersion:'fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,
        analysisAllowed:true,license:'CC BY 4.0',attribution:'Fixture',assets:[{fileName:fake+'.tif',sha256:fake,byteSize:100,
          metricBounds:[-80000,-136000,-72000,-128000],acquisitionObjectKey:object.objectKey}]};
      const sourceSha=discoveryDigest(source),scan=randomUUID(),payload={terrain:{source,sourceManifestSha256:sourceSha,
        cell:{bounds:[-79872,-135680,-79360,-135168],haloMetres:256}}};
      await owner.query(`INSERT INTO rockdev.discovery_sources(manifest_sha256,source_id,source_version,modality,territory,manifest,geography)
        VALUES($1,$2,'fixture','LIDAR','MAINLAND',$3,ST_GeomFromGeoJSON($4))`,[sourceSha,source.sourceId,source,JSON.stringify(coverage)]);
      await owner.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
        VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[scan,discoveryDigest(payload),payload]);
      await owner.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed)
        VALUES($1,$2,$3,'{"status":"COMPLETED","artifacts":[]}',true)`,[randomUUID(),scan,discoveryDigest(scan)]);
      expect((await owner.query('SELECT 1 FROM rockdev.discovery_scan_footprints WHERE job_id=$1',[scan])).rowCount).toBe(1);
      await owner.query('INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id) VALUES($1,100,$2)',[fake,job]);
      expect(await raw.pending()).toBe(false);
      expect((await raw.evict()).objects).toEqual([]);
      // The completed scan shares its original with a second DGT acquisition.
      // A normal quantum yield has no live claim, but the next worker must still
      // find every validated/published file before it can finish that acquisition.
      const sharingPreview=randomUUID(),sharingJob=randomUUID(),sharingValidation=randomUUID();
      await owner.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests
        (id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
        SELECT $1,$1,actor_user_id,$2,geometry,collection_keys FROM rockdev.dgt_acquisition_preview_requests WHERE id=$3`,
        [sharingPreview,discoveryDigest(sharingPreview),preview]);
      await owner.query(`INSERT INTO rockdev.dgt_acquisition_previews
        (id,mutation_id,actor_user_id,request_sha256,geometry,polygon_area_square_metres,envelope_area_square_metres,
         collection_keys,catalog_snapshot_id,catalog_sha256,policy_set_sha256,inventory_sha256,estimated_bytes,created_at,expires_at)
        SELECT $1,$1,actor_user_id,$2,geometry,polygon_area_square_metres,envelope_area_square_metres,
         collection_keys,catalog_snapshot_id,catalog_sha256,policy_set_sha256,inventory_sha256,estimated_bytes,created_at,expires_at
        FROM rockdev.dgt_acquisition_previews WHERE id=$3`,[sharingPreview,discoveryDigest(sharingPreview),preview]);
      await owner.query(`INSERT INTO rockdev.dgt_acquisition_inventory(preview_id,ordinal,collection_id,item_id,footprint,asset_key,stable_metadata,stable_metadata_sha256,estimated_bytes)
        SELECT $1,ordinal,collection_id,item_id,footprint,asset_key,stable_metadata,stable_metadata_sha256,estimated_bytes
        FROM rockdev.dgt_acquisition_inventory WHERE preview_id=$2`,[sharingPreview,preview]);
      await owner.query(`INSERT INTO rockdev.dgt_acquisition_jobs
        (id,preview_id,confirmation_mutation_id,actor_user_id,request_sha256,inventory_sha256,credential_version,policy_set_sha256,agent_image_digest)
        SELECT $1,$2,$1,actor_user_id,$3,inventory_sha256,credential_version,policy_set_sha256,agent_image_digest
        FROM rockdev.dgt_acquisition_jobs WHERE id=$4`,[sharingJob,sharingPreview,discoveryDigest(sharingJob),job]);
      await owner.query(`INSERT INTO rockdev.dgt_acquisition_item_validation_evidence
        (id,job_id,item_ordinal,refreshed_metadata_sha256,validator_kind,validator_sha256,gdal_profile,gdal_evidence_sha256,
         byte_size,content_sha256,validation_sha256,validated_at)
        SELECT $1,$2,item_ordinal,refreshed_metadata_sha256,validator_kind,validator_sha256,gdal_profile,gdal_evidence_sha256,
         byte_size,content_sha256,$3,validated_at FROM rockdev.dgt_acquisition_item_validation_evidence WHERE job_id=$4`,
        [sharingValidation,sharingJob,discoveryDigest(sharingValidation),job]);
      const acquisitionState=async(state:string)=>owner.query(`INSERT INTO rockdev.dgt_acquisition_job_events
        (id,job_id,state,evidence_sha256,actor_service,failure_code,occurred_at)
        VALUES($1,$2,$3,$4,'rockdev.dgt.worker',$5,clock_timestamp())`,
        [randomUUID(),sharingJob,state,discoveryDigest({sharingJob,state}),state==='FAILED'?'fixture_failure':null]);
      await owner.query('SET LOCAL ROLE rockdev_api');
      for(const state of ['QUEUED','DOWNLOADING','VALIDATING','PUBLISHING','CANCEL_REQUESTED']){
        await acquisitionState(state);
        expect((await raw.evict(true)).objects.some(o=>o.sha256===fake),state+' retention').toBe(false);
        expect((await raw.evict(false,100)).objects.some(o=>o.sha256===fake),state+' pressure eviction').toBe(false);
        expect(await raw.pending(),state+' must not advertise pinned retention').toBe(false);
      }
      // Terminal history does not retain bytes forever or prevent a later resume
      // from restoring protection. Roll back the test eviction authorization.
      await acquisitionState('FAILED');await owner.query('SAVEPOINT terminal_retention');
      const interruptedEviction=(await raw.evict(false,100)).objects.find(o=>o.sha256===fake)!;
      expect(interruptedEviction).toBeDefined();
      await acquisitionState('QUEUED');await raw.removed(interruptedEviction);
      // A pin acquired after deletion was authorized must schedule recovery.
      expect((await owner.query('SELECT present,reacquisition_id FROM rockdev.national_raw_cache WHERE sha256=$1',[fake])).rows[0])
        .toEqual({present:false,reacquisition_id:expect.any(String)});
      await owner.query('ROLLBACK TO SAVEPOINT terminal_retention');
      await acquisitionState('CANCELLED');await owner.query('SAVEPOINT cancelled_retention');
      expect((await raw.evict(false,100)).objects.some(o=>o.sha256===fake)).toBe(true);
      await owner.query('ROLLBACK TO SAVEPOINT cancelled_retention');
      await acquisitionState('QUEUED');
      expect((await raw.evict(true)).objects.some(o=>o.sha256===fake)).toBe(false);
      await owner.query('RESET ROLE');
      // Completion transfers protection to registration/scans. Its immutable
      // receipt remains authoritative even before the final state event arrives.
      const sharingUnsigned={...unsigned,jobId:sharingJob,previewId:sharingPreview};
      await owner.query(`INSERT INTO rockdev.dgt_acquisition_receipts(id,job_id,schema_version,contract,receipt,receipt_sha256,total_bytes,completed_at)
        VALUES($1,$2,2,'topomare.rockdev.dgt-cdd-acquisition.v2',$3,$4,100,$5)`,
        [randomUUID(),sharingJob,{...sharingUnsigned,receiptSha256:discoveryDigest(sharingUnsigned)},discoveryDigest(sharingUnsigned),now]);
      // The retained provider receipt is followed by its terminal event; a
      // QUEUED acquisition remains a consumer until that transition is recorded.
      await acquisitionState('COMPLETED');
      const eviction=(await raw.evict(false,100)).objects.find(o=>o.sha256===fake)!;expect(eviction).toBeDefined();
      await raw.removed(eviction);
      expect((await owner.query('SELECT present,reacquisition_id FROM rockdev.national_raw_cache WHERE sha256=$1',[fake])).rows[0])
        .toEqual({present:false,reacquisition_id:null});
    });
  });
});
