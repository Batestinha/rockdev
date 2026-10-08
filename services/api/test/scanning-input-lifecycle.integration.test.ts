import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,expect,it,vi} from 'vitest';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {previewScanningPlan,advanceScanningPreview,applyScanningPlan,scanningPlanStatus} from '../src/rockdev/scanning-plan-service.js';
import {requestScanningManualBatch,recoverUnregisteredManualBatch} from '../src/rockdev/scanning-progress-service.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';
import {previewPrioritySelection} from '../src/rockdev/discovery-selection-service.js';
import type {RockdevDgtAcquisitionService} from '../src/rockdev/dgt-acquisition-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function fixture(c:PoolClient,pool:DatabasePool,state='COMPLETED'){
  const actor=randomUUID(),boundary=randomUUID(),acquisition=randomUUID(),cell=randomUUID(),stage=randomUUID();
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,1024,512,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,discoveryDigest(boundary),actor]);
  await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
    VALUES($1,$2,$3,$4,'{"maximumQueuedCells":2,"maximumDownloadBytes":1073741824}')`,[acquisition,boundary,actor,discoveryDigest(acquisition)]);
  await c.query('INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state) VALUES($1,$2,0,0,$3)',[cell,acquisition,state]);
  await c.query(`INSERT INTO rockdev.discovery_priority_grid(cell_x,cell_y,geometry)
    SELECT x,0,ST_Transform(ST_MakeEnvelope(x*512,0,(x+1)*512,512,3763),4326) FROM generate_series(0,1) x`);
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  const origin=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point(256,256),3763),4326))::jsonb->\'coordinates\' point')).rows[0].point;
  const preview=await previewScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,plan:{schemaVersion:1,name:'Input lifecycle',origin,
    manual:{pauseAfterCompletion:false},requiredModalities:['LIDAR'],stages:[{id:stage,parentId:null,name:'Automatic',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}}]}});
  for(let i=0;i<10;i++){await advanceScanningPreview(c,64);if((await scanningPlanStatus(c,preview.revision)).preview?.state==='READY')break;}
  const status=await scanningPlanStatus(c,preview.revision);expect(status.preview?.state).toBe('READY');
  await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:status.preview!.sha256});
  return {actor,acquisition,cell,stage};
}

describe.skipIf(!file)('priority selections own their complete LiDAR input lifecycle',()=>{
  it.each(['QUEUED','PREVIEW','DOWNLOAD','REGISTER','COMPLETED'])('keeps %s inputs pending rather than producing a false no-data completion',async state=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,acquisition}=await fixture(c,pool,state),batch=randomUUID();
      await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:0,y:0}],pauseAfterCompletion:false});
      const saved=(await scanningPlanStatus(c)).manualBatches.find(b=>b.id===batch)!;
      expect(saved).toMatchObject({completedAt:null,resolved:0,unavailable:0,scanned:0,queuePosition:0});
      expect(saved.cells).toEqual([{x:0,y:0,state:'PENDING',reason:'REQUIRED_INPUT_UNRESOLVED'}]);
      expect((await c.query('SELECT rockdev.scanning_acquisition_allowed(0,0,$1) allowed',[acquisition])).rows[0].allowed).toBe(true);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_completion_events WHERE manual_request_id=$1',[batch])).rows[0].n).toBe(0);
      expect((await previewPrioritySelection(c,[{x:0,y:0}])).cells[0]).toMatchObject({needs:'DOWNLOAD',status:{state:'WAITING_DATA'}});
    });
  });

  it('starts acquisition for a selected never-downloaded cell without requiring a rejected scan',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,cell}=await fixture(c,pool,'QUEUED'),batch=randomUUID(),previewId=randomUUID();
      await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:0,y:0}],pauseAfterCompletion:false});
      const requestPreview=vi.fn(async(subject:string,request:{geometry:unknown;collections:string[]})=>{
        expect(subject).toBe(actor);expect(request.collections).toEqual(['MDT_50CM']);
        await c.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
          VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),$5)`,[previewId,actor,discoveryDigest(previewId),JSON.stringify(request.geometry),JSON.stringify(request.collections)]);
        return {previewId};
      });
      const service=new NationalAcquisitionService(pool,{requestPreview} as unknown as RockdevDgtAcquisitionService);
      expect(await service.pending()).toBe(true);
      await service.advance();
      expect(requestPreview).toHaveBeenCalledOnce();
      expect((await c.query('SELECT state,preview_id FROM rockdev.national_acquisition_cells WHERE id=$1',[cell])).rows[0]).toEqual({state:'PREVIEW',preview_id:previewId});
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0].n).toBe(0);
      expect((await scanningPlanStatus(c)).manualBatches[0]).toMatchObject({completedAt:null,unavailable:0});
    });
  });

  it('preserves genuinely empty provider coverage as unavailable',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,pool,'EMPTY'),batch=randomUUID();
      await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:0,y:0}],pauseAfterCompletion:false});
      expect((await scanningPlanStatus(c)).manualBatches[0]).toMatchObject({resolved:1,unavailable:1,scanned:0});
      await expect(recoverUnregisteredManualBatch(pool,actor,{requestId:randomUUID(),originalRequestId:batch,reason:'Do not override verified empty coverage'}))
        .rejects.toMatchObject({code:'manual_recovery_ineligible'});
    });
  });

  it('reproduces the old false completion, then recovers exact cells and order without changing history',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,pool),batch=randomUUID();
      const old=await readFile(new URL('../../../db/migrations/232_temporary_lidar_inputs.sql',import.meta.url),'utf8');
      await c.query(old.slice(old.indexOf('CREATE OR REPLACE FUNCTION rockdev.scanning_cell_resolution'),old.indexOf('\nINSERT INTO rockdev.scanning_dirty_cells')));
      await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:0,y:0},{x:1,y:0}],pauseAfterCompletion:false});
      const snapshot=async()=>(await c.query(`SELECT to_jsonb(b) batch,to_jsonb(p) progress,to_jsonb(o) ordering,
        (SELECT jsonb_agg(to_jsonb(e)) FROM rockdev.scanning_completion_events e WHERE e.manual_request_id=b.id) completions
        FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_manual_progress p ON p.request_id=b.id
        JOIN rockdev.scanning_manual_order o ON o.request_id=b.id WHERE b.id=$1`,[batch])).rows[0];
      const before=await snapshot();expect(before.progress.completed_at).not.toBeNull();
      expect(before.completions[0].counts).toMatchObject({unavailable:2,scanned:0});
      await c.query(await readFile(new URL('../../../db/migrations/256_scanning_wait_for_lidar_registration.sql',import.meta.url),'utf8'));
      const request={requestId:randomUUID(),originalRequestId:batch,reason:'Correct false completion before LiDAR scanner registration'};
      const response=await recoverUnregisteredManualBatch(pool,actor,request);
      expect(await recoverUnregisteredManualBatch(pool,actor,request)).toEqual(response);
      expect(await snapshot()).toEqual(before);
      const next=(await scanningPlanStatus(c)).manualBatches.find(b=>b.id===request.requestId)!;
      expect(next).toMatchObject({completedAt:null,queuePosition:before.ordering.position,afterStageId:null,resolved:0,unavailable:0});
      expect(next.cells.map(c=>[c.x,c.y,c.state])).toEqual([[0,0,'PENDING'],[1,0,'PENDING']]);
      expect((await c.query(`SELECT b.inputs=original.inputs same_inputs,
        bool_and(m.mask=old.mask) same_masks FROM rockdev.scanning_manual_batches b
        JOIN rockdev.scanning_manual_batches original ON original.id=$2
        JOIN rockdev.scanning_manual_cells m ON m.request_id=b.id
        JOIN rockdev.scanning_manual_cells old ON old.request_id=original.id AND old.cell_x=m.cell_x AND old.cell_y=m.cell_y
        WHERE b.id=$1 GROUP BY b.inputs,original.inputs`,[request.requestId,batch])).rows[0]).toEqual({same_inputs:true,same_masks:true});
      await expect(recoverUnregisteredManualBatch(pool,actor,{...request,requestId:randomUUID()})).rejects.toMatchObject({code:'manual_recovery_exists'});
    });
  });
});
