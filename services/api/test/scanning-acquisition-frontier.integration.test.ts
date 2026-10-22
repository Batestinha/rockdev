import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {selectFixtureCells} from './scanning-selection-fixture.js';
import {scanningEligibleAcquisitionIdsCtes} from '../src/rockdev/scanning-acquisition-frontier.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {commandScanningSelection} from '../src/rockdev/scanning-selection-service.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';

import {prepareNativeScanner} from './native-scanner-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('bounded acquisition frontier',()=>{
  it.each(['LEGACY','POINT_CLOUD_V1'])('matches %s admission across negative coordinates, crossing/exact edges, plan identity and pauses',async engine=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      if(engine==='POINT_CLOUD_V1')await prepareNativeScanner(c,pool);
      const actor=randomUUID(),boundary=randomUUID(),sha=discoveryDigest(boundary);
      await c.query('DELETE FROM rockdev.scanning_selected_cell_lineage');
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(-80000,-80000,80000,80000,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,sha,actor]);
      const plan=randomUUID(),other=randomUUID();
      for(const id of [other,plan])await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
        VALUES($1,$2,$3,$4,'{"maximumQueuedCells":25,"maximumDownloadBytes":1073741824}')`,[id,boundary,actor,discoveryDigest(id)]);
      for(const id of [plan,other])await c.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y)
        SELECT gen_random_uuid(),$1,x,y FROM generate_series(-9,8) x CROSS JOIN generate_series(-9,8) y`,[id]);
      const selected=await selectFixtureCells(c,pool,actor,[-126,-125,-16,-1,0,15,124,125].map(x=>({x,y:x})));
      const read=async()=>(await c.query(`${scanningEligibleAcquisitionIdsCtes} SELECT cell.id,cell.plan_id,cell.cell_x,cell.cell_y
        FROM eligible_ids e JOIN rockdev.national_acquisition_cells cell ON cell.id=e.id ORDER BY cell.id`)).rows;
      const actual=await read();
      const expected=(await c.query(`SELECT id,plan_id,cell_x,cell_y FROM rockdev.national_acquisition_cells
        WHERE rockdev.scanning_acquisition_allowed(cell_x,cell_y,plan_id) ORDER BY id`)).rows;
      expect(actual).toEqual(expected);expect(actual.length).toBeGreaterThan(8);
      expect(actual.every(row=>row.plan_id===plan)).toBe(true);
      expect(actual.some(row=>row.cell_x===-9)).toBe(true);
      expect(actual.some(row=>row.cell_x===8)).toBe(true);
      await c.query('SET LOCAL ROLE rockdev_api');
      expect(await read()).toEqual(actual);
      expect(await new NationalAcquisitionService(pool).pending()).toBe(true);
      await c.query('RESET ROLE');
      const service=new NationalAcquisitionService(pool),cell=actual[0]!;
      // A retained cell from a different plan cannot block the selected plan.
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='DOWNLOAD' WHERE plan_id=$1",[other]);
      expect(await service.pending()).toBe(true);
      for(const state of ['PREVIEW','DOWNLOAD']){
        await c.query('UPDATE rockdev.national_acquisition_cells SET state=$2 WHERE id=$1',[cell.id,state]);
        expect(await service.pending()).toBe(true);
      }
      await c.query("UPDATE rockdev.national_acquisition_cells SET lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '1 hour' WHERE id=$1",[cell.id]);
      expect(await service.pending()).toBe(false);
      await c.query("UPDATE rockdev.national_acquisition_cells SET lease_id=NULL,lease_until=NULL,retry_after=clock_timestamp()+interval '1 hour' WHERE id=$1",[cell.id]);
      expect(await service.pending()).toBe(false);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='REGISTER',retry_after='epoch' WHERE id=$1",[cell.id]);
      expect(await service.pending()).toBe(false);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='QUEUED' WHERE id=$1",[cell.id]);
      expect(await service.pending()).toBe(true);
      await c.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");

      expect(await read()).toEqual([]);
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      await commandScanningSelection(pool,actor,{action:'PAUSE',requestId:randomUUID(),selectionId:selected.id,expectedRevision:selected.revision});
      expect(await read()).toEqual([]);
      expect(await new NationalAcquisitionService(pool).pending()).toBe(false);
    });
  },60000);
});
