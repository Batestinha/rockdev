import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {selectFixtureCells} from './scanning-selection-fixture.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('acquisition admission for a downloading cell',()=>{
  // 2026-11-09: a native job waiting for the detector's next file frontier kept its cell in
  // DOWNLOAD, the probe counted it as acquisition work, and a no-op run was admitted every ~6 s.
  it('admits the acquisition worker only when advance() would change the cell',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const [actor,boundary,plan,cell,catalog,preview,job]=Array.from({length:7},()=>randomUUID());
      const sha=discoveryDigest(job);
      const g=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,8000,8000,3763),4326))::jsonb g')).rows[0].g;
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_Transform(ST_Expand(ST_Transform(ST_GeomFromGeoJSON($2),3763),16000),4326)),$3,$3,$4,clock_timestamp())`,[boundary,JSON.stringify(g),sha,actor]);
      await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
        VALUES($1,$2,$3,$4,'{"maximumQueuedCells":25,"maximumDownloadBytes":1073741824}')`,[plan,boundary,actor,sha]);
      await c.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y) VALUES($1,$2,0,0)`,[cell,plan]);
      await selectFixtureCells(c,pool,actor,[{x:0,y:0}]);
      const service=new NationalAcquisitionService(pool);
      // A DOWNLOAD cell without its job is advanced (a retry is scheduled), as before.
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='DOWNLOAD' WHERE id=$1",[cell]);
      expect(await service.pending()).toBe(true);

      await c.query(`INSERT INTO rockdev.dgt_catalog_snapshots(id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service)
        VALUES($1,$1,$2,clock_timestamp(),$2,'{}','rockdev.dgt.worker')`,[catalog,sha]);
      await c.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
        VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),'["MDT_50CM"]')`,[preview,actor,sha,JSON.stringify(g)]);
      await c.query(`INSERT INTO rockdev.dgt_acquisition_previews(id,mutation_id,actor_user_id,request_sha256,geometry,polygon_area_square_metres,envelope_area_square_metres,collection_keys,catalog_snapshot_id,catalog_sha256,policy_set_sha256,inventory_sha256,estimated_bytes,created_at,expires_at)
        VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),64000000,64000000,'["MDT_50CM"]',$5,$3,$3,$3,100,now(),now()+interval '60 minutes')`,[preview,actor,sha,JSON.stringify(g),catalog]);
      await c.query(`INSERT INTO rockdev.dgt_acquisition_jobs(id,preview_id,confirmation_mutation_id,actor_user_id,request_sha256,inventory_sha256,policy_set_sha256,agent_image_digest)
        VALUES($1,$2,$1,$3,$4,$4,$4,$5)`,[job,preview,actor,sha,`sha256:${sha}`]);
      await c.query("UPDATE rockdev.national_acquisition_cells SET preview_id=$2,acquisition_job_id=$3 WHERE id=$1",[cell,preview,job]);
      const event=async(state:string)=>c.query(`INSERT INTO rockdev.dgt_acquisition_job_events(id,job_id,state,item_ordinal,evidence_sha256,actor_service,occurred_at)
        VALUES($1,$2,$3,0,$4,'rockdev.dgt.worker',clock_timestamp())`,[randomUUID(),job,state,sha]);

      // The download itself (or a native job waiting for its file frontier) is DGT network work.
      for(const state of ['QUEUED','DOWNLOADING','VALIDATING','PUBLISHING']){
        await event(state);
        expect(await service.pending()).toBe(false);
      }
      // A stopped job is advanced: advance() marks the cell FAILED.
      await c.query(`INSERT INTO rockdev.dgt_acquisition_job_events(id,job_id,state,evidence_sha256,actor_service,occurred_at,failure_code)
        VALUES($1,$2,'FAILED',$3,'rockdev.dgt.worker',clock_timestamp(),'dependency_identity_http_503')`,[randomUUID(),job,sha]);
      expect(await service.pending()).toBe(true);
      // A preview still needs advance() whatever its job holds.
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='PREVIEW' WHERE id=$1",[cell]);
      expect(await service.pending()).toBe(true);
    });
  },60000);
});
