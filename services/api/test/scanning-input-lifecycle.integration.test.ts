import {selectFixtureCells} from './scanning-selection-fixture.js';
import {reconcileScanningProgress} from '../src/rockdev/scanning-progress-service.js';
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
  return {actor,acquisition,cell,stage};
}

describe.skipIf(!file)('priority selections own their complete LiDAR input lifecycle',()=>{
  it.each(['QUEUED','PREVIEW','DOWNLOAD','REGISTER','COMPLETED'])('keeps %s inputs pending rather than producing a false no-data completion',async state=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,acquisition}=await fixture(c,pool,state);
      const batch=(await selectFixtureCells(c,pool,actor,[{x:0,y:0}])).activeBatchId!;await reconcileScanningProgress(c);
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
      const {actor,cell}=await fixture(c,pool,'QUEUED'),previewId=randomUUID();
      const batch=(await selectFixtureCells(c,pool,actor,[{x:0,y:0}])).activeBatchId!;await reconcileScanningProgress(c);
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
      const {actor}=await fixture(c,pool,'EMPTY');
      const batch=(await selectFixtureCells(c,pool,actor,[{x:0,y:0}])).activeBatchId!;await reconcileScanningProgress(c);
      expect((await scanningPlanStatus(c)).manualBatches[0]).toMatchObject({resolved:1,unavailable:1,scanned:0});
      await expect(recoverUnregisteredManualBatch(pool,actor,{requestId:randomUUID(),originalRequestId:batch,reason:'Do not override verified empty coverage'}))
        .rejects.toMatchObject({code:'manual_recovery_ineligible'});
    });
  });

  it('retains a historical false no-data verdict and recovers it without replacing current database functions',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,pool),batch=randomUUID();
      const selected=await selectFixtureCells(c,pool,actor,[{x:0,y:0},{x:1,y:0}]);await reconcileScanningProgress(c);
      // Explicit historical evidence, not a replacement of today's resolver.
      // The retained recovery command must preserve the original request bytes.
      await c.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,pause_after_completion,inputs)
        SELECT $1,actor_user_id,$2,false,inputs FROM rockdev.scanning_manual_batches WHERE id=$3`,[batch,discoveryDigest(batch),selected.activeBatchId]);
      await c.query('INSERT INTO rockdev.scanning_manual_progress(request_id,completed_at) VALUES($1,clock_timestamp())',[batch]);
      await c.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask,state,reason,detail)
        SELECT $1,cell_x,cell_y,mask,'UNAVAILABLE','VERIFIED_NO_USABLE_DATA','{"requiredScans":0}' FROM rockdev.scanning_manual_cells WHERE request_id=$2`,[batch,selected.activeBatchId]);
      await c.query(`INSERT INTO rockdev.scanning_completion_events(id,manual_request_id,name,counts,paused,pause_generation)
        VALUES($1,$2,'Retained pre-fix false completion','{"total":2,"resolved":2,"scanned":0,"unavailable":2,"skipped":0,"blocked":0,"partial":0,"excludedSquareMetres":0}',false,0)`,[randomUUID(),batch]);
      const history=async()=>(await c.query(`SELECT to_jsonb(b) batch,to_jsonb(p) progress,(SELECT jsonb_agg(to_jsonb(e)) FROM rockdev.scanning_completion_events e WHERE e.manual_request_id=b.id) completions
        FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_manual_progress p ON p.request_id=b.id WHERE b.id=$1`,[batch])).rows[0];
      const before=await history(),request={requestId:randomUUID(),originalRequestId:batch,reason:'Recover retained false no-data evidence without altering its history'};
      const response=await recoverUnregisteredManualBatch(pool,actor,request);expect(await recoverUnregisteredManualBatch(pool,actor,request)).toEqual(response);
      expect(await history()).toEqual(before);
      expect((await c.query('SELECT cell_x,cell_y,state FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x',[request.requestId])).rows).toEqual([{cell_x:0,cell_y:0,state:'PENDING'},{cell_x:1,cell_y:0,state:'PENDING'}]);
      await expect(recoverUnregisteredManualBatch(pool,actor,{...request,requestId:randomUUID()})).rejects.toMatchObject({code:'manual_recovery_exists'});
      // Current admission still belongs exclusively to the persistent selection.
      expect((await c.query('SELECT rockdev.scanning_manual_ready($1) historical,rockdev.scanning_manual_ready($2) current',[request.requestId,selected.activeBatchId])).rows[0]).toEqual({historical:false,current:true});
    });
  });
});
