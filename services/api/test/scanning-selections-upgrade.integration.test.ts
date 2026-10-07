import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

// Run against a disposable database at migration 267. The complete upgrade and
// all fixture records are rolled back, including schema and trigger changes.
const file=process.env.ROCKDEV_SCANNING_UPGRADE_TEST_DATABASE_FILE;
describe.skipIf(!file)('manual selections upgrade from 267',()=>{
  it('preserves withdrawals, completed history, receipts and source geometries without automatic admission',async()=>{
    await discoveryDatabaseFixture(file!,async(c)=>{
      expect((await c.query("SELECT to_regclass('rockdev.scanning_selections') present")).rows[0].present).toBeNull();
      const actor=randomUUID(),queued=randomUUID(),done=randomUUID(),withdrawn=randomUUID(),command=randomUUID();
      for(const [index,id] of [queued,done,withdrawn].entries()){
        await c.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,inputs)
          VALUES($1,$2,repeat('a',64),'{}')`,[id,actor]);
        await c.query(`INSERT INTO rockdev.scanning_manual_progress(request_id,completed_at)
          VALUES($1,CASE WHEN $2 THEN clock_timestamp() END)`,[id,id!==queued]);
        await c.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask,state)
          VALUES($1,$2,0,'{"fullyExcluded":false}',$3)`,[id,index,id===done?'SCANNED':id===withdrawn?'SKIPPED':'PENDING']);
      }
      await c.query(`INSERT INTO rockdev.scanning_commands(id,kind,actor_user_id,request_sha256,response)
        VALUES($1,'REMOVE_MANUAL',$2,repeat('b',64),'{"originalReceipt":true}')`,[command,actor]);
      await c.query('INSERT INTO rockdev.scanning_manual_amendments(request_id,command_id) VALUES($1,$2)',[withdrawn,command]);
      const legacyDone=randomUUID(),legacyDraft=randomUUID();
      for(const [index,id] of [legacyDone,legacyDraft].entries()){
        await c.query(`INSERT INTO rockdev.discovery_manual_scan_commands(id,actor_user_id,request_sha256,request,response)
          VALUES($1,$2,repeat('c',64),'{}','{"legacyReceipt":true}')`,[id,actor]);
        await c.query(`INSERT INTO rockdev.discovery_manual_scan_cells(cell_x,cell_y,request_id,state)
          VALUES($1,1,$2,$3)`,[index,id,id===legacyDone?'READY':'WAITING_DATA']);
      }
      const batches=(await c.query('SELECT row_to_json(b) data FROM rockdev.scanning_manual_batches b ORDER BY id')).rows;
      for(const name of ['268_manual_scanning_selections.sql','269_scanning_source_snapshot_provenance.sql'])
        await c.query(await readFile(new URL(`../../../db/migrations/${name}`,import.meta.url),'utf8'));
      const rows=(await c.query('SELECT id,state,completed_at FROM rockdev.scanning_selections')).rows;
      expect(rows.find(r=>r.id===queued)).toMatchObject({state:'QUEUED',completed_at:null});
      expect(rows.find(r=>r.id===done)).toMatchObject({state:'COMPLETED'});
      expect(rows.find(r=>r.id===withdrawn)).toMatchObject({state:'CANCELLED',completed_at:null});
      expect(rows.find(r=>r.id===legacyDone)).toMatchObject({state:'COMPLETED'});
      expect(rows.find(r=>r.id===legacyDraft)).toMatchObject({state:'DRAFT',completed_at:null});
      expect((await c.query('SELECT row_to_json(b) data FROM rockdev.scanning_manual_batches b ORDER BY id')).rows).toEqual(batches);
      expect((await c.query('SELECT response FROM rockdev.scanning_commands WHERE id=$1',[command])).rows[0].response).toEqual({originalReceipt:true});
      expect((await c.query(`SELECT bool_and(ST_Equals(old.geometry,new.geometry)) same
        FROM rockdev.discovery_boundary_features old JOIN rockdev.scanning_source_features new
          ON new.snapshot_id=old.import_id AND new.feature_key=old.feature_id`)).rows[0].same).toBe(true);
      await c.query('SET LOCAL ROLE rockdev_api');
      expect((await c.query(`SELECT rockdev.discovery_automatic_scanning() automatic,
        rockdev.scanning_manual_ready($1) queued,rockdev.scanning_manual_ready($2) withdrawn,
        rockdev.scanning_cell_allowed(300,300) outside,rockdev.discovery_manual_acquisition(19,19) legacy_outside`,[queued,withdrawn])).rows[0])
        .toEqual({automatic:false,queued:true,withdrawn:false,outside:false,legacy_outside:false});
    });
  });
});
