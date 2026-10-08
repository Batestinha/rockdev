import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import type {PoolClient} from 'pg';
import {ScanningPlanSchema} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {previewScanningPlan,advanceScanningPreview,applyScanningPlan,scanningPlanStatus,captureScanningInputs,policyMaskForCell} from '../src/rockdev/scanning-plan-service.js';
import {reconcileScanningProgress,resumeScanningPlan,skipScanningCells,requestScanningManualBatch,orderScanningManualBatches,scanningNotifications,readScanningNotifications} from '../src/rockdev/scanning-progress-service.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';
import {previewPrioritySelection,resolvePrioritySelection} from '../src/rockdev/discovery-selection-service.js';
import {amendScanningManualBatch} from '../src/rockdev/scanning-manual-edit-service.js';
import {previewPriorityRules} from '../src/rockdev/discovery-priority-service.js';
import {requestManualDiscoveryScans,refreshManualDiscoveryCells} from '../src/rockdev/discovery-scan-controls.js';
import Fastify from 'fastify';
import {registerDiscoveryRoutes} from '../src/rockdev/discovery-routes.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function fixture(c:PoolClient,n=4){
  const actor=randomUUID(),boundary=randomUUID(),acquisition=randomUUID();
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,$4::int*512,512,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,discoveryDigest(boundary),actor,n]);
  await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
    VALUES($1,$2,$3,$4,'{"maximumQueuedCells":2,"maximumDownloadBytes":1073741824}')`,[acquisition,boundary,actor,discoveryDigest(acquisition)]);
  await c.query("INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state) VALUES($1,$2,0,0,'FAILED')",[randomUUID(),acquisition]);
  await c.query(`INSERT INTO rockdev.discovery_priority_grid(cell_x,cell_y,geometry)
    SELECT x,0,ST_Transform(ST_MakeEnvelope(x*512,0,(x+1)*512,512,3763),4326) FROM generate_series(0,$1::int-1) x`,[n]);
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  const origin=(await c.query("SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point(256,256),3763),4326))::jsonb->'coordinates' point")).rows[0]!.point;
  return {actor,acquisition,origin};
}
const area=async(c:PoolClient,w:number,e:number)=>(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,-512,$2,1024,3763),4326))::jsonb g',[w,e])).rows[0]!.g;
async function compile(pool:Parameters<typeof previewScanningPlan>[0],c:PoolClient,actor:string,plan:unknown,expectedRevision=0){
  const preview=await previewScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision,plan});
  for(let i=0;i<10;i++){await advanceScanningPreview(c,64);if((await scanningPlanStatus(c,preview.revision)).preview?.state==='READY')break;}
  const status=await scanningPlanStatus(c,preview.revision);
  expect(status.preview?.state).toBe('READY');
  return {revision:preview.revision,sha256:status.preview!.sha256 as string,status};
}
describe.skipIf(!file)('frozen scanning plans and partial policy masks',()=>{
  it('edits a manual selection in its original slot, reuses resolved work and withdraws only the old priority',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,4),stage=randomUUID(),batch=randomUUID(),other=randomUUID();
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Editable batches',origin,manual:{pauseAfterCompletion:false},requiredModalities:['LIDAR'],stages:[
        {id:stage,parentId:null,name:'Automatic',kind:'STAGE',enabled:true,pauseAfterCompletion:false,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);
      await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256});
      await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:0,y:0},{x:1,y:0}],pauseAfterCompletion:false});
      await requestScanningManualBatch(pool,actor,{requestId:other,cells:[{x:3,y:0}],pauseAfterCompletion:false});
      await skipScanningCells(pool,actor,{requestId:randomUUID(),manualRequestId:batch,cells:[{x:0,y:0}],reason:'Retained completed cell in edit fixture'});
      await c.query('UPDATE rockdev.scanning_control SET paused=true');
      const before=(await c.query('SELECT to_jsonb(b) evidence FROM rockdev.scanning_manual_batches b WHERE id=$1',[batch])).rows[0]!.evidence;
      const oldMask=(await c.query('SELECT mask FROM rockdev.scanning_manual_cells WHERE request_id=$1 AND cell_x=0',[batch])).rows[0]!.mask;
      const status=await scanningPlanStatus(c),request={action:'EDIT',requestId:randomUUID(),manualRequestId:batch,
        expectedRevision:status.revision,expectedGeneration:status.manualOrderGeneration!,cells:[{x:0,y:0},{x:2,y:0}],pauseAfterCompletion:false};
      const selection=await resolvePrioritySelection(c,{manualRequestId:batch});expect(selection.cells.map(v=>v.x)).toEqual([0,1]);expect(selection.cells[0]?.geometry.type).toBe('Polygon');
      const draft=await previewPrioritySelection(c,{manualRequestId:batch,cells:request.cells});expect(draft).toMatchObject({pending:1,additional:1,canSubmit:true});
      await c.query('SET LOCAL ROLE rockdev_api');
      const result=await amendScanningManualBatch(pool,actor,request);expect(await amendScanningManualBatch(pool,actor,request)).toEqual(result);
      expect((await c.query('SELECT to_jsonb(b) evidence FROM rockdev.scanning_manual_batches b WHERE id=$1',[batch])).rows[0]!.evidence).toEqual(before);
      expect((await c.query('SELECT mask,state FROM rockdev.scanning_manual_cells WHERE request_id=$1 AND cell_x=0',[request.requestId])).rows[0]).toEqual({mask:oldMask,state:'SKIPPED'});
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(1,0) removed,rockdev.scanning_cell_allowed(2,0) edited,rockdev.scanning_cell_allowed(3,0) later')).rows[0])
        .toEqual({removed:false,edited:true,later:false});
      const after=await scanningPlanStatus(c),replacement=after.manualBatches.find(b=>b.id===request.requestId)!;
      expect(replacement).toMatchObject({queuePosition:0,afterStageId:null,skipped:1,total:2,completedAt:null});
      expect(after.manualBatches.find(b=>b.id===batch)).toMatchObject({replacementRequestId:request.requestId,completedAt:expect.any(String),withdrawnAt:expect.any(String)});
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_completion_events WHERE manual_request_id=$1',[batch])).rows[0]!.n).toBe(0);
      expect((await c.query('SELECT detail FROM rockdev.scanning_manual_cells WHERE request_id=$1 AND cell_x=1',[batch])).rows[0]!.detail)
        .toMatchObject({withdrawn:true,commandId:request.requestId,previousState:'BLOCKED'});
      await expect(amendScanningManualBatch(pool,actor,{...request,cells:[{x:3,y:0}]})).rejects.toMatchObject({code:'scanning_command_conflict'});
      await expect(amendScanningManualBatch(pool,actor,{...request,requestId:randomUUID()})).rejects.toMatchObject({code:'manual_edit_conflict'});
      const remove={action:'REMOVE',requestId:randomUUID(),manualRequestId:request.requestId,expectedRevision:after.revision,expectedGeneration:after.manualOrderGeneration!};
      const removed=await amendScanningManualBatch(pool,actor,remove);expect(await amendScanningManualBatch(pool,actor,remove)).toEqual(removed);
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(2,0) removed,rockdev.scanning_cell_allowed(3,0) later')).rows[0]).toEqual({removed:false,later:true});
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_completion_events WHERE manual_request_id=$1',[request.requestId])).rows[0]!.n).toBe(0);
      expect((await c.query('SELECT paused,pause_generation::int generation FROM rockdev.scanning_control')).rows[0]).toEqual({paused:true,generation:0});
      await expect(resolvePrioritySelection(c,{manualRequestId:request.requestId})).rejects.toMatchObject({code:'manual_edit_conflict'});
    });
  });
  it('edits a full 100-cell queue without double-counting the old batch and rolls back duplicate cells',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,101),batch=randomUUID();
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Full manual queue',origin,manual:{pauseAfterCompletion:false},requiredModalities:['LIDAR'],stages:[
        {id:randomUUID(),parentId:null,name:'Automatic',kind:'STAGE',enabled:true,pauseAfterCompletion:false,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256});
      const cells=Array.from({length:100},(_,x)=>({x,y:0}));await requestScanningManualBatch(pool,actor,{requestId:batch,cells,pauseAfterCompletion:false});
      const status=await scanningPlanStatus(c),request={action:'EDIT',requestId:randomUUID(),manualRequestId:batch,
        expectedRevision:status.revision,expectedGeneration:status.manualOrderGeneration!,cells:[{x:0,y:0},{x:0,y:0}]};
      await expect(amendScanningManualBatch(pool,actor,request)).rejects.toMatchObject({code:'scan_cells_duplicate'});
      expect((await scanningPlanStatus(c)).manualBatches.find(b=>b.id===batch)?.completedAt).toBeNull();
      const next=[...cells.slice(1),{x:100,y:0}];
      expect(await previewPrioritySelection(c,{manualRequestId:batch,cells:next})).toMatchObject({pending:0,canSubmit:true});
      await amendScanningManualBatch(pool,actor,{...request,cells:next});
      expect((await c.query("SELECT count(*)::int n FROM rockdev.scanning_manual_cells WHERE state IN ('PENDING','BLOCKED')")).rows[0]!.n).toBe(100);
    });
  },20000);
  it('preserves original completion receipts when removing or editing finished selections',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,2),batch=randomUUID();
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Completed history',origin,manual:{pauseAfterCompletion:false},requiredModalities:['LIDAR'],stages:[
        {id:randomUUID(),parentId:null,name:'Automatic',kind:'STAGE',enabled:true,pauseAfterCompletion:false,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256});
      await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:0,y:0}],pauseAfterCompletion:false});
      await skipScanningCells(pool,actor,{requestId:randomUUID(),manualRequestId:batch,cells:[{x:0,y:0}],reason:'Terminal history fixture must be immutable'});
      const before=(await c.query('SELECT to_jsonb(e) evidence FROM rockdev.scanning_completion_events e WHERE manual_request_id=$1',[batch])).rows[0]!.evidence;
      const status=await scanningPlanStatus(c),edit=randomUUID();
      await amendScanningManualBatch(pool,actor,{action:'EDIT',requestId:edit,manualRequestId:batch,expectedRevision:status.revision,
        expectedGeneration:status.manualOrderGeneration!,cells:[{x:0,y:0},{x:1,y:0}]});
      expect((await c.query('SELECT to_jsonb(e) evidence FROM rockdev.scanning_completion_events e WHERE manual_request_id=$1',[batch])).rows[0]!.evidence).toEqual(before);
      expect((await scanningPlanStatus(c)).manualBatches.find(b=>b.id===edit)).toMatchObject({skipped:1,total:2,completedAt:null});
    });
  });
  it('withdraws unstarted manual scans without cancelling an existing lease or its publication',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,2),service=new DiscoveryService(pool),batch=randomUUID();
      await service.register({source:{sourceId:randomUUID(),sourceVersion:'edit-lease-fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,analysisAllowed:true,
        license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:'b'.repeat(64),byteSize:100,metricBounds:[0,0,1024,512]}]},
        geography:await area(c,0,1024),modality:'LIDAR',territory:'MAINLAND',priority:0},actor);
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Retained lease',origin,manual:{pauseAfterCompletion:false},requiredModalities:['LIDAR'],stages:[
        {id:randomUUID(),parentId:null,name:'Automatic',kind:'STAGE',enabled:true,pauseAfterCompletion:false,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256});
      await c.query('UPDATE rockdev.scanning_control SET paused=true');
      await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:0,y:0},{x:1,y:0}],pauseAfterCompletion:false});
      const work=await service.claim('foreground');expect(work?.kind).toBe('SCAN');
      const before=(await c.query('SELECT state,lease_id,lease_until,checkpoint FROM rockdev.discovery_jobs WHERE id=$1',[work!.jobId])).rows[0];
      const status=await scanningPlanStatus(c);
      await amendScanningManualBatch(pool,actor,{action:'REMOVE',requestId:randomUUID(),manualRequestId:batch,expectedRevision:status.revision,expectedGeneration:status.manualOrderGeneration!});
      expect((await c.query('SELECT state,lease_id,lease_until,checkpoint FROM rockdev.discovery_jobs WHERE id=$1',[work!.jobId])).rows[0]).toEqual(before);
      expect((await c.query('SELECT rockdev.scanning_publication_allowed(j) publication,rockdev.scanning_job_allowed(j) another_scan FROM rockdev.discovery_jobs j WHERE id=$1',[work!.jobId])).rows[0])
        .toEqual({publication:true,another_scan:false});
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs j WHERE kind='SCAN' AND state='QUEUED' AND rockdev.scanning_job_allowed(j)")).rows[0]!.n).toBe(0);
      expect(await service.heartbeat(work!.jobId,work!.leaseId)).toBeDefined();
    });
  });
  it('orders individual manual batches around stages, with idempotency and stale-tab protection',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,3),first=randomUUID(),later=randomUUID(),a=randomUUID(),b=randomUUID();
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Individual batches',origin,manual:{pauseAfterCompletion:false},requiredModalities:['LIDAR'],stages:[
        {id:first,parentId:null,name:'First cell',kind:'STAGE',enabled:true,pauseAfterCompletion:false,selector:{kind:'CONDITIONS',match:'ALL',conditions:[{kind:'AREA',name:'First',geometry:await area(c,0,500)}]}},
        {id:later,parentId:null,name:'Remaining',kind:'STAGE',enabled:true,pauseAfterCompletion:false,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);
      const execution=await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256}) as {executionId:string};
      await requestScanningManualBatch(pool,actor,{requestId:a,cells:[{x:1,y:0}],pauseAfterCompletion:false});
      await requestScanningManualBatch(pool,actor,{requestId:b,cells:[{x:2,y:0}],pauseAfterCompletion:false});
      const allowed=async()=> (await c.query('SELECT rockdev.scanning_cell_allowed(0,0) automatic,rockdev.scanning_cell_allowed(1,0) a,rockdev.scanning_cell_allowed(2,0) b')).rows[0];
      expect(await allowed()).toEqual({automatic:false,a:true,b:false});
      const status=await scanningPlanStatus(c),request={requestId:randomUUID(),expectedRevision:status.revision,expectedGeneration:status.manualOrderGeneration!,order:[
        {manualRequestId:b,afterStageId:null},{manualRequestId:a,afterStageId:first},
      ]};
      const saved=await orderScanningManualBatches(pool,actor,request);
      expect(await orderScanningManualBatches(pool,actor,request)).toEqual(saved);
      expect(await allowed()).toEqual({automatic:false,a:false,b:true});
      await expect(orderScanningManualBatches(pool,actor,{...request,requestId:randomUUID()})).rejects.toMatchObject({code:'manual_order_conflict'});
      const ordered=await scanningPlanStatus(c);
      expect(ordered.manualBatches.map(batch=>[batch.id,batch.afterStageId])).toEqual([[b,null],[a,first]]);
      expect(ordered.manualBatches[0]!.cells).toHaveLength(1);
      await skipScanningCells(pool,actor,{requestId:randomUUID(),manualRequestId:b,cells:[{x:2,y:0}],reason:'Resolve first ordered batch in isolated fixture'});
      expect(await allowed()).toEqual({automatic:true,a:false,b:false});
      await skipScanningCells(pool,actor,{requestId:randomUUID(),executionId:execution.executionId,cells:[{x:0,y:0}],reason:'Resolve intervening automatic stage in isolated fixture'});
      expect(await allowed()).toEqual({automatic:false,a:true,b:false});
      await expect(orderScanningManualBatches(pool,actor,{...request,requestId:randomUUID(),expectedGeneration:ordered.manualOrderGeneration!})).rejects.toMatchObject({code:'manual_order_conflict'});
      expect((await c.query("SELECT count(*)::int n FROM rockdev.scanning_commands WHERE kind='MANUAL_ORDER'")).rows[0].n).toBe(1);
    });
  });
  it('accepts an explicit initial batch slot and rejects unknown stages without losing the batch',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,2),stage=randomUUID(),batch=randomUUID();
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Placement',origin,manual:{pauseAfterCompletion:false},requiredModalities:['LIDAR'],stages:[
        {id:stage,parentId:null,name:'Automatic',kind:'STAGE',enabled:true,pauseAfterCompletion:false,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256});
      await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:1,y:0}],afterStageId:stage,pauseAfterCompletion:false});
      const s=await scanningPlanStatus(c);
      expect(s.manualBatches[0]!.afterStageId).toBe(stage);
      expect((await c.query('SELECT rockdev.scanning_manual_ready($1) ready',[batch])).rows[0].ready).toBe(false);
      await expect(orderScanningManualBatches(pool,actor,{requestId:randomUUID(),expectedRevision:s.revision,expectedGeneration:s.manualOrderGeneration!,
        order:[{manualRequestId:batch,afterStageId:randomUUID()}]})).rejects.toMatchObject({code:'manual_order_stage'});
      expect((await scanningPlanStatus(c)).manualBatches[0]!.afterStageId).toBe(stage);
      const before=(await c.query('SELECT count(*)::int n FROM rockdev.discovery_jobs')).rows[0].n;
      await orderScanningManualBatches(pool,actor,{requestId:randomUUID(),expectedRevision:s.revision,expectedGeneration:s.manualOrderGeneration!,order:[{manualRequestId:batch,afterStageId:null}]});
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_jobs')).rows[0].n).toBe(before);
    });
  });
  it('keeps omitted manual ordering first and resumes automatic work after the batch',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,2);
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Default manual slot',origin,manual:{pauseAfterCompletion:false},
        requiredModalities:['LIDAR'],stages:[{id:randomUUID(),parentId:null,name:'Automatic',kind:'STAGE',enabled:true,
          pauseAfterCompletion:false,selector:{kind:'REMAINING'}}]});
      const preview=await compile(pool,c,actor,plan);
      await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256});
      const batch=randomUUID();await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:1,y:0}],pauseAfterCompletion:false});
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(0,0) automatic,rockdev.scanning_cell_allowed(1,0) manual')).rows[0])
        .toEqual({automatic:false,manual:true});
      await skipScanningCells(pool,actor,{requestId:randomUUID(),manualRequestId:batch,cells:[{x:1,y:0}],reason:'Resolve the default first test batch'});
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(0,0) automatic')).rows[0].automatic).toBe(true);
    });
  });
  it('orders manual downloads and scans after a group and before the following stage',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin,acquisition}=await fixture(c,40),group=randomUUID(),first=randomUUID(),later=randomUUID();
      await c.query("INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state) VALUES($1,$2,2,0,'FAILED')",[randomUUID(),acquisition]);
      const service=new DiscoveryService(pool);
      await service.register({source:{sourceId:randomUUID(),sourceVersion:'fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,analysisAllowed:true,
        license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:'a'.repeat(64),byteSize:100,metricBounds:[0,0,40*512,512]}]},
        geography:await area(c,0,40*512),modality:'LIDAR',territory:'MAINLAND',priority:0},actor);
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Ordered manual slot',origin,
        manual:{afterStageId:group,pauseAfterCompletion:false},requiredModalities:['LIDAR'],stages:[
          {id:group,parentId:null,name:'First group',kind:'GROUP',enabled:true,pauseAfterCompletion:false},
          {id:first,parentId:group,name:'First cell',kind:'STAGE',enabled:true,pauseAfterCompletion:false,
            selector:{kind:'CONDITIONS',match:'ALL',conditions:[{kind:'AREA',name:'First',geometry:await area(c,0,500)}]}},
          {id:later,parentId:null,name:'Later cells',kind:'STAGE',enabled:true,pauseAfterCompletion:false,selector:{kind:'REMAINING'}},
        ]});
      expect(ScanningPlanSchema.safeParse({...plan,manual:{...plan.manual,afterStageId:first}}).success).toBe(false);
      const preview=await compile(pool,c,actor,plan);
      const execution=await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,
        previewRevision:preview.revision,previewSha256:preview.sha256}) as {executionId:string};
      const batch=randomUUID();await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:32,y:0}],pauseAfterCompletion:false});
      const state=async()=> (await c.query(`SELECT rockdev.scanning_cell_allowed(0,0) earlier,
        rockdev.scanning_cell_allowed(32,0) manual,rockdev.scanning_cell_allowed(1,0) later,
        rockdev.scanning_acquisition_allowed(2,0,$1) download,
        (SELECT rockdev.scanning_job_allowed(j) FROM rockdev.discovery_jobs j WHERE j.kind='SCAN'
          AND (j.payload->'terrain'->'cell'->'bounds'->>0)::int=32*512 LIMIT 1) scan`,[acquisition])).rows[0];
      expect(await state()).toEqual({earlier:true,manual:false,later:false,download:false,scan:false});
      expect((await scanningPlanStatus(c)).preview?.plan.manual.afterStageId).toBe(group);
      await skipScanningCells(pool,actor,{requestId:randomUUID(),executionId:execution.executionId,
        cells:[{x:0,y:0}],reason:'Resolve the preceding test group'});
      expect(await state()).toEqual({earlier:false,manual:true,later:false,download:true,scan:true});
      await skipScanningCells(pool,actor,{requestId:randomUUID(),manualRequestId:batch,
        cells:[{x:32,y:0}],reason:'Resolve the ordered manual test batch'});
      expect((await state()).later).toBe(true);
      expect((await c.query('SELECT state FROM rockdev.scanning_stage_progress WHERE stage_id=$1',[later])).rows[0].state).toBe('ACTIVE');
    });
  });
  it('rejects new imagery plans and preserves the historical plan read contract',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,1);
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Retired imagery',origin,manual:{},requiredModalities:['LIDAR','VISUAL'],stages:[
        {id:randomUUID(),parentId:null,name:'Current',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}}]});
      await expect(previewScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,plan})).rejects.toMatchObject({code:'scanner_retired'});
    });
  });

  it('freezes coverage before compilation and uses publication facts when a later revision is previewed',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin,acquisition}=await fixture(c,2),service=new DiscoveryService(pool);
      await service.register({source:{sourceId:randomUUID(),sourceVersion:'fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,analysisAllowed:true,
        license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:'a'.repeat(64),byteSize:100,metricBounds:[0,0,512,512]}]},
        geography:await area(c,0,512),modality:'LIDAR',territory:'MAINLAND',priority:0},actor);
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Frozen missing coverage',origin,manual:{},requiredModalities:['LIDAR'],stages:[
        {id:randomUUID(),parentId:null,name:'Missing coverage',kind:'STAGE',enabled:true,
          selector:{kind:'CONDITIONS',match:'ALL',conditions:[{kind:'COVERAGE',value:'MISSING'}]}}]});
      const before=await previewScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,plan});
      const job=(await c.query("SELECT * FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!;
      await c.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp() WHERE id=$1",[job.id]);
      // Completed scans require their retained terminal receipt before they
      // count as usable work in the current publication lifecycle.
      const receipt={status:'COMPLETED'};
      await c.query('INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,true)',
        [randomUUID(),job.id,discoveryDigest(receipt),receipt]);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='EMPTY' WHERE plan_id=$1",[acquisition]);
      await c.query(`INSERT INTO rockdev.discovery_map_publications(job_id,scan_job_id,source_sha256,modality,native_crs,cell_x,cell_y,
        native_resolution,valid_core_pixels,total_core_pixels,geography,receipt)
        VALUES($1,$1,$2,'LIDAR',3763,0,0,.5,100,100,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,512,512,3763),4326)),'{}')`,[job.id,job.payload.terrain.sourceManifestSha256]);
      await advanceScanningPreview(c,64);
      expect((await scanningPlanStatus(c,before.revision)).preview?.assigned).toBe(2);
      const after=await compile(pool,c,actor,plan);expect(after.status.preview?.assigned).toBe(1);
      expect((await c.query('SELECT facts FROM rockdev.scanning_plan_grid WHERE revision=$1 AND cell_x=0',[after.revision])).rows[0]!.facts)
        .toMatchObject({published:true,ready:true,outdated:false});
    });
  });
  it('continues pending legacy selections at first activation and preserves their immutable request evidence',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,2),request={requestId:randomUUID(),cells:[{x:1,y:0}]};
      await requestManualDiscoveryScans(pool,actor,request);
      const before=(await c.query('SELECT to_jsonb(c) evidence FROM rockdev.discovery_manual_scan_commands c WHERE id=$1',[request.requestId])).rows[0]!.evidence;
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Manual cutover',origin,manual:{},requiredModalities:['LIDAR'],stages:[
        {id:randomUUID(),parentId:null,name:'Empty first stage',kind:'STAGE',enabled:true,
          selector:{kind:'CONDITIONS',match:'ALL',conditions:[{kind:'AREA',name:'Outside',geometry:await area(c,4000,5000)}]}},
        {id:randomUUID(),parentId:null,name:'Later automatic cells',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);
      await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256});
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(0,0) automatic,rockdev.scanning_cell_allowed(1,0) manual')).rows[0])
        .toEqual({automatic:false,manual:true});
      expect((await c.query('SELECT id,legacy_request_id,pause_after_completion FROM rockdev.scanning_manual_batches')).rows)
        .toEqual([{id:request.requestId,legacy_request_id:request.requestId,pause_after_completion:true}]);
      await requestManualDiscoveryScans(pool,actor,request);await refreshManualDiscoveryCells(c);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_manual_batches')).rows[0]!.n).toBe(1);
      expect((await c.query('SELECT to_jsonb(c) evidence FROM rockdev.discovery_manual_scan_commands c WHERE id=$1',[request.requestId])).rows[0]!.evidence).toEqual(before);
      await skipScanningCells(pool,actor,{requestId:randomUUID(),manualRequestId:request.requestId,cells:[{x:1,y:0}],reason:'Continue finite request fixture'});
      expect((await scanningNotifications(c,actor,{})).items[0]).toMatchObject({name:'Continued manual selection',manualRequestId:request.requestId,counts:{total:1,skipped:1}});
    });
  });
  it('admits another captured acquisition during retries without consulting the retired geographic plan',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin,acquisition}=await fixture(c,4),service=new DiscoveryService(pool);
      await service.register({source:{sourceId:randomUUID(),sourceVersion:'fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,analysisAllowed:true,
        license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:'a'.repeat(64),byteSize:100,metricBounds:[0,0,1024,512]}]},
        geography:await area(c,0,1024),modality:'LIDAR',territory:'MAINLAND',priority:0},actor);
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Retry frontier',origin,manual:{},requiredModalities:['LIDAR'],stages:[
        {id:randomUUID(),parentId:null,name:'Current',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}}]});
      const preview=await compile(pool,c,actor,plan);
      await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256});
      await reconcileScanningProgress(c);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='QUEUED',retry_after='epoch' WHERE plan_id=$1",[acquisition]);
      const state=(await c.query(`SELECT rockdev.scanning_acquisition_allowed(0,0,$1) captured,
        rockdev.scanning_acquisition_allowed(0,0,$2) unrelated,rockdev.discovery_automatic_scanning() automatic`,[acquisition,randomUUID()])).rows[0];
      expect(state).toEqual({captured:true,unrelated:false,automatic:true});
      const acquisitions=new NationalAcquisitionService(pool);
      expect(await acquisitions.pending()).toBe(false);
      await c.query("UPDATE rockdev.discovery_jobs SET retry_after=clock_timestamp()+interval '1 hour' WHERE kind='SCAN'");
      expect(await acquisitions.pending()).toBe(true);
      await c.query('UPDATE rockdev.scanning_control SET paused=true');
      expect(await acquisitions.pending()).toBe(false);
    });
  });
  it('keeps partial geology, protects contacts and fine suitable overlaps, and unions urban area exactly once',async()=>{
    await discoveryDatabaseFixture(file!,async(c)=>{
      await fixture(c,1);const coarse=randomUUID(),fine=randomUUID();
      for(const [id,scale] of [[coarse,50000],[fine,25000]] as const)await c.query(`INSERT INTO rockdev.geology_snapshots(snapshot_id,source_id,source_version,source_sha256,metadata,active)
        VALUES($1,$1,'fixture',$2,jsonb_build_object('scaleDenominator',$3::int),true)`,[id,discoveryDigest(id),scale]);
      await c.query(`INSERT INTO rockdev.geology_units(snapshot_id,unit_id,geometry,properties) VALUES
        ($1,'sand',ST_Multi(ST_Transform(ST_MakeEnvelope(-1000,-1000,300,1500,3763),4326)),'{"normalized":{"unitName":"Areias soltas"}}'),
        ($2,'limestone',ST_Multi(ST_Transform(ST_MakeEnvelope(100,100,200,400,3763),4326)),'{"normalized":{"unitName":"Calcários"}}')`,[coarse,fine]);
      const inputs=await captureScanningInputs(c,['LIDAR']);
      const mask=await policyMaskForCell(c,[0,0,512,512],'EPSG:3763',256,inputs);
      expect(mask.fullyExcluded).toBe(false);expect(mask.excludedCoreSquareMetres).toBeGreaterThan(50_000);
      expect(mask.excludedCoreSquareMetres).toBeLessThan(275*512);
      const covered=await c.query(`SELECT ST_Covers(ST_GeomFromGeoJSON($1),ST_Transform(ST_SetSRID(ST_Point(x,y),3763),4326)) covered
        FROM (VALUES (50,250),(150,250),(290,250),(400,250)) p(x,y)`,[JSON.stringify(mask.geometry)]);
      expect(covered.rows.map(r=>r.covered)).toEqual([true,false,false,false]);
      const urban=randomUUID();
      await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_sha256,source_url,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,'https://example.test/osm','2026-09-20','Fixture','Fixture','{}',1,true)`,[urban,discoveryDigest(urban)]);
      await c.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
        VALUES($1,'urban','SETTLEMENT',ST_Multi(ST_Transform(ST_MakeEnvelope(0,-10,400,522,3763),4326)),'{"verifiedFootprint":true}')`,[urban]);
      const combined=await policyMaskForCell(c,[0,0,512,512],'EPSG:3763',256,{...inputs,settlementSnapshotId:urban});
      expect(combined.excludedCoreSquareMetres).toBeCloseTo(400*512,0);
      expect(combined.components.reduce((n,p)=>n+p.coreSquareMetres,0)).toBeGreaterThan(combined.excludedCoreSquareMetres);
      expect((await policyMaskForCell(c,[0,0,512,512],'EPSG:3763',256,inputs)).sha256).toBe(mask.sha256);
    });
  });
  it('assigns overlaps to the first leaf, orders from the center, blocks failures and atomically pauses child and parent completion',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c),group=randomUUID(),first=randomUUID(),second=randomUUID();
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Fixture',manual:{pauseAfterCompletion:true},origin,bandMetres:512,requiredModalities:['LIDAR'],stages:[
        {id:group,parentId:null,name:'Protected group',kind:'GROUP',enabled:true,outward:true},
        {id:first,parentId:group,name:'First area',kind:'STAGE',enabled:true,selector:{kind:'CONDITIONS',match:'ALL',conditions:[{kind:'AREA',name:'First',geometry:await area(c,-512,1000)}]}},
        {id:second,parentId:null,name:'Rest',kind:'STAGE',enabled:true,outward:true,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);
      const execution=await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256}) as {executionId:string};
      await reconcileScanningProgress(c);
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(0,0) first,rockdev.scanning_cell_allowed(3,0) later')).rows[0]).toEqual({first:true,later:false});
      expect((await c.query("SELECT state FROM rockdev.scanning_cell_progress WHERE cell_x=0")).rows[0]!.state).toBe('BLOCKED');
      await skipScanningCells(pool,actor,{requestId:randomUUID(),executionId:execution.executionId,cells:[{x:0,y:0},{x:1,y:0}],reason:'Explicit fixture administrative resolution'});
      expect((await c.query('SELECT state,total,resolved FROM rockdev.scanning_stage_progress WHERE stage_id=$1',[first])).rows[0]).toEqual({state:'COMPLETED',total:2,resolved:2});
      const notifications=await scanningNotifications(c,actor,{});
      expect(notifications.items.map(n=>n.name).sort()).toEqual(['First area','Protected group']);
      expect(new Set(notifications.items.map(n=>n.pauseGeneration)).size).toBe(1);
      expect((await c.query('SELECT paused FROM rockdev.scanning_control')).rows[0]!.paused).toBe(true);
      await reconcileScanningProgress(c);expect((await scanningNotifications(c,actor,{})).items).toHaveLength(2);
      await resumeScanningPlan(pool,actor,{requestId:randomUUID(),expectedGeneration:notifications.items[0]!.pauseGeneration});
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(3,0) allowed')).rows[0]!.allowed).toBe(true);
      const other=randomUUID();await readScanningNotifications(c,actor,{throughSequence:notifications.highWater});
      expect((await scanningNotifications(c,actor,{})).unread).toBe(0);
      expect((await scanningNotifications(c,other,{})).unread).toBe(2);
    });
  });
  it('keeps cells unassigned after an unresolved earlier selector, and keeps overlapping manual batches independent',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin,acquisition}=await fixture(c,2);
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Unknown',manual:{pauseAfterCompletion:true},origin,bandMetres:8000,requiredModalities:['LIDAR'],stages:[
        {id:randomUUID(),parentId:null,name:'Unresolved source',kind:'STAGE',enabled:true,selector:{kind:'CONDITIONS',match:'ALL',conditions:[{kind:'BOUNDARY',snapshotId:randomUUID(),name:'REN'}]}},
        {id:randomUUID(),parentId:null,name:'Remaining',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);
      expect(preview.status.preview!.assigned).toBe(0);expect(preview.status.preview!.unresolved).toBe(2);
      await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256});
      await reconcileScanningProgress(c);
      expect((await scanningPlanStatus(c)).stages[0]).toMatchObject({state:'ACTIVE',unresolved:2});
      const a=randomUUID(),b=randomUUID();
      for(const requestId of [a,b])await requestScanningManualBatch(pool,actor,{requestId,cells:[{x:0,y:0}]});
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(0,0) allowed')).rows[0]!.allowed).toBe(true);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='EMPTY' WHERE plan_id=$1",[acquisition]);
      await c.query('INSERT INTO rockdev.scanning_dirty_cells VALUES(0,0,clock_timestamp()) ON CONFLICT DO NOTHING');
      await reconcileScanningProgress(c);
      expect((await scanningNotifications(c,actor,{})).items.filter(n=>n.manualRequestId)).toHaveLength(2);
      await c.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(0,0) allowed')).rows[0]!.allowed).toBe(false);
    });
  });
  it('reuses compatible completed work, waits for its receipt and separates a manual override from its automatic pause',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin,acquisition}=await fixture(c,2),service=new DiscoveryService(pool);
      const registration={source:{sourceId:randomUUID(),sourceVersion:'fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,analysisAllowed:true,
        license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:'a'.repeat(64),byteSize:100,metricBounds:[0,0,512,512]}]},
        geography:await area(c,0,512),modality:'LIDAR',territory:'MAINLAND',priority:0};
      await service.register(registration,actor);
      const job=(await c.query("SELECT * FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!;
      await c.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp() WHERE id=$1",[job.id]);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='COMPLETED' WHERE plan_id=$1",[acquisition]);
      const stage=randomUUID(),plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Reuse',origin,manual:{pauseAfterCompletion:false},
        requiredModalities:['LIDAR'],stages:[{id:stage,parentId:null,name:'All',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}}]});
      const preview=await compile(pool,c,actor,plan);
      const execution=await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256}) as {executionId:string};
      await reconcileScanningProgress(c);
      await service.register(registration,actor);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!.n).toBe(1);
      expect((await scanningPlanStatus(c)).stages[0]?.state).toBe('ACTIVE');
      expect((await previewPrioritySelection(c,[{x:0,y:0}])).cells[0]).toMatchObject({needs:'SCAN',status:{reason:'SCAN_RECEIPT_PENDING'}});
      await c.query('UPDATE rockdev.scanning_control SET paused=true');
      const batch=randomUUID();await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:0,y:0}]});
      const orderStatus=await scanningPlanStatus(c);
      await orderScanningManualBatches(pool,actor,{requestId:randomUUID(),expectedRevision:orderStatus.revision,expectedGeneration:orderStatus.manualOrderGeneration!,
        order:[{manualRequestId:batch,afterStageId:null}]});
      expect((await c.query('SELECT pause_after_completion FROM rockdev.scanning_manual_batches WHERE id=$1',[batch])).rows[0]!.pause_after_completion).toBe(false);
      expect((await c.query('SELECT rockdev.scanning_job_allowed(j) allowed FROM rockdev.discovery_jobs j WHERE id=$1',[job.id])).rows[0]!.allowed).toBe(true);
      await c.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
      expect((await c.query('SELECT rockdev.scanning_job_allowed(j) allowed FROM rockdev.discovery_jobs j WHERE id=$1',[job.id])).rows[0]!.allowed).toBe(false);
      const edited=await compile(pool,c,actor,{...plan,name:'Renamed'},preview.revision);
      await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:preview.revision,previewRevision:edited.revision,previewSha256:edited.sha256});
      expect((await scanningPlanStatus(c)).paused).toBe(true);
      await expect(previewPriorityRules(pool,actor,{requestId:randomUUID(),expectedRevision:0,rules:[]})).rejects.toThrow(/Scanning plan/);
      expect(execution.executionId).toBeTruthy();
    });
  });
  it('pauses empty stages by default, preserves satisfied cells and rejects an obsolete resume token',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,2),empty=randomUUID(),rest=randomUUID();
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Empty first',origin,manual:{},requiredModalities:['LIDAR'],stages:[
        {id:empty,parentId:null,name:'Empty stage',kind:'STAGE',enabled:true,selector:{kind:'CONDITIONS',match:'ALL',conditions:[{kind:'AREA',name:'Elsewhere',geometry:await area(c,6000,7000)}]}},
        {id:rest,parentId:null,name:'Rest',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
      ]});
      const a=await compile(pool,c,actor,plan);
      const execution=await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:a.revision,previewSha256:a.sha256}) as {executionId:string};
      await reconcileScanningProgress(c);const notice=await scanningNotifications(c,actor,{limit:1});
      expect(notice.items[0]).toMatchObject({name:'Empty stage',paused:true,counts:{total:0}});
      await expect(resumeScanningPlan(pool,actor,{requestId:randomUUID(),expectedGeneration:0})).rejects.toThrow(/pause/);
      await skipScanningCells(pool,actor,{requestId:randomUUID(),executionId:execution.executionId,cells:[{x:0,y:0}],reason:'Fixture administrative skip'});
      const b=await compile(pool,c,actor,{...plan,name:'Preserved'},a.revision);
      await applyScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:a.revision,previewRevision:b.revision,previewSha256:b.sha256});
      const status=await scanningPlanStatus(c);expect(status.paused).toBe(true);
      expect(status.stages.find(s=>s.id===rest)).toMatchObject({resolved:1,skipped:1});
      const readThrough=notice.highWater;
      await readScanningNotifications(c,actor,{throughSequence:readThrough});
      expect((await scanningNotifications(c,actor,{})).unread).toBe(0);
      await reconcileScanningProgress(c);expect((await scanningNotifications(c,actor,{})).items).toHaveLength(1);
    });
  });

  it('applies through the API role, paginates persistent notices and preserves a new manual completion across mark-all-read',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,1),outside=await area(c,4000,5000);
      await c.query('SET LOCAL ROLE rockdev_api');
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Notification history',origin,manual:{},requiredModalities:['LIDAR'],stages:[
        ...Array.from({length:43},(_,i)=>({id:randomUUID(),parentId:null,name:`Empty stage ${i+1}`,kind:'STAGE',enabled:true,pauseAfterCompletion:false,
          selector:{kind:'CONDITIONS',match:'ALL',conditions:[{kind:'AREA',name:'Outside the fixture',geometry:outside}]}})),
        {id:randomUUID(),parentId:null,name:'Remaining fixture',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
      ]});
      const preview=await compile(pool,c,actor,plan);
      const command={requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:preview.sha256};
      await applyScanningPlan(pool,actor,command);await applyScanningPlan(pool,actor,command);
      for(let i=0;i<10;i++){
        const requestId=randomUUID();await requestScanningManualBatch(pool,actor,{requestId,cells:[{x:0,y:0}],pauseAfterCompletion:false});
        await skipScanningCells(pool,actor,{requestId:randomUUID(),manualRequestId:requestId,cells:[{x:0,y:0}],reason:'Retained pagination fixture'});
      }
      const first=await scanningNotifications(c,actor,{limit:50});expect(first.items).toHaveLength(50);expect(first.unread).toBe(53);
      const older=await scanningNotifications(c,actor,{limit:50,before:first.nextBefore});expect(older.items).toHaveLength(3);expect(older.nextBefore).toBeNull();
      expect(new Set([...first.items,...older.items].map(n=>n.id)).size).toBe(53);
      const batch=randomUUID();await requestScanningManualBatch(pool,actor,{requestId:batch,cells:[{x:0,y:0}]});
      const skip={requestId:randomUUID(),manualRequestId:batch,cells:[{x:0,y:0}],reason:'Explicit manual fixture skip'};
      await skipScanningCells(pool,actor,skip);await skipScanningCells(pool,actor,skip);
      await readScanningNotifications(c,actor,{throughSequence:first.highWater});
      const after=await scanningNotifications(c,actor,{limit:50});expect(after.unread).toBe(1);
      expect(after.items[0]).toMatchObject({manualRequestId:batch,read:false,paused:true,counts:{resolved:1,skipped:1}});
      expect((await scanningNotifications(c,randomUUID(),{})).unread).toBe(54);
      await readScanningNotifications(c,actor,{ids:[after.items[0]!.id]});await reconcileScanningProgress(c);
      expect((await scanningNotifications(c,actor,{})).unread).toBe(0);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_manual_administrative_skips WHERE command_id=$1',[skip.requestId])).rows[0]!.n).toBe(1);
    });
  });

  it('authorizes progress for viewers, keeps changes administrative and scopes notification reads to the Platform subject',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,1);await c.query('SET LOCAL ROLE rockdev_api');
      const app=Fastify();registerDiscoveryRoutes({server:app,pool,service:new DiscoveryService(pool),places:{correctFromObservation:()=>undefined} as never,
        serviceAuthorized:()=>false,mediaGateway:undefined,domainError:(_error,reply)=>reply.code(400).send({error:'invalid_request'}),
        authorize:async(request,reply,permission,operation)=>{
          if(!request.headers['x-user']||permission==='rockdev.admin'&&request.headers['x-admin']!=='true')return reply.code(403).send({error:'forbidden'});
          return operation({topomareUserId:actor} as never,{} as never);
        }});
      try{
        expect((await app.inject('/v1/rockdev/scanning-plan')).statusCode).toBe(403);
        expect((await app.inject({url:'/v1/rockdev/scanning-plan',headers:{'x-user':'viewer'}})).statusCode).toBe(200);
        const legacy=(await app.inject({url:'/v1/rockdev/scanning-plan',headers:{'x-user':'viewer'}})).json();
        expect(legacy.manualOrderGeneration).toBeUndefined();
        const current=await app.inject({url:'/v1/rockdev/scanning-plan?manualDetails=true',headers:{'x-user':'viewer'}});
        expect(current.statusCode).toBe(200);expect(current.json().manualOrderGeneration).toBe(0);
        expect((await app.inject({url:'/v1/rockdev/notifications',headers:{'x-user':'viewer'}})).statusCode).toBe(200);
        for(const action of ['preview','apply','resume','skips','manual'])expect((await app.inject({method:'POST',url:'/v1/rockdev/scanning-plan/'+action,
          headers:{'x-user':'viewer'},payload:{}})).statusCode).toBe(403);
        expect((await app.inject({method:'POST',url:'/v1/rockdev/scanning-plan/manual',headers:{'x-user':'viewer'},payload:{action:'REORDER'}})).statusCode).toBe(403);
        for(const action of ['EDIT','REMOVE'])expect((await app.inject({method:'POST',url:'/v1/rockdev/scanning-plan/manual',headers:{'x-user':'viewer'},payload:{action}})).statusCode).toBe(403);
        expect((await app.inject({method:'POST',url:'/v1/rockdev/notifications/read',headers:{'x-user':'viewer'},payload:{throughSequence:0}})).statusCode).toBe(200);
        expect((await c.query('SELECT actor_user_id FROM rockdev.scanning_notification_watermarks')).rows[0]!.actor_user_id).toBe(actor);
        expect((await app.inject({method:'POST',url:'/v1/rockdev/notifications/read',headers:{'x-user':'viewer'},payload:{throughSequence:0,actorUserId:randomUUID()}})).statusCode).toBe(400);
      }finally{await app.close();}
    });
  });

});
