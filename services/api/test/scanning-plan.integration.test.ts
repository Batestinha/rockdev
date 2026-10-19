import type {DatabasePool} from '../src/database.js';
import {commandScanningSelection,listScanningSelections,prepareScanningSelectionBatch,orderScanningSelections,controlScanningSelectionQueue,scanningSelectionCells} from '../src/rockdev/scanning-selection-service.js';
import {queueNativeFixture,publishNativeFixture} from './native-scanner-fixture.js';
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
// Current persistent selections replace the retired stage scheduler. The retained
// historical-plan schema, spatial-mask and HTTP authorization cases remain below.
async function selected(c:PoolClient,pool:DatabasePool,actor:string,cells:{x:number;y:number}[],kind:'FRESH'|'MAINTENANCE'='FRESH',pause=false){
  const id=randomUUID();let r=await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId:id,name:'Regression selection',kind,filters:{geology:true,settlements:true},pauseAfterCompletion:pause});
  r=await commandScanningSelection(pool,actor,{action:'ADD_CELLS',requestId:randomUUID(),selectionId:id,expectedRevision:r.selection.revision,cells});
  r=await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId:id,expectedRevision:r.selection.revision});
  for(let i=0;i<Math.ceil(cells.length/64)+1;i++)await prepareScanningSelectionBatch(c);
  await reconcileScanningProgress(c,256);return (await listScanningSelections(c,{})).items.find(s=>s.id===id)!;
}
const skip=(pool:DatabasePool,actor:string,batch:string,cells:{x:number;y:number}[])=>skipScanningCells(pool,actor,{requestId:randomUUID(),manualRequestId:batch,cells,reason:'Explicit isolated regression fixture resolution'});
const change=(pool:DatabasePool,actor:string,s:{id:string;revision:number},action:string,fields:object={})=>commandScanningSelection(pool,actor,{action,requestId:randomUUID(),selectionId:s.id,expectedRevision:s.revision,...fields});
const savedBatch=async(c:PoolClient,id:string)=>(await c.query('SELECT to_jsonb(b) evidence FROM rockdev.scanning_manual_batches b WHERE id=$1',[id])).rows[0].evidence;

describe.skipIf(!file)('persistent scanning selections and frozen policy masks',()=>{
  it('edits cells in the same queue slot without rewriting the original batch or treating an administrative skip as measured coverage',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c);const first=await selected(c,pool,actor,[{x:0,y:0},{x:1,y:0}]);
      const later=await selected(c,pool,actor,[{x:3,y:0}]);
      await skip(pool,actor,first.activeBatchId!,[{x:0,y:0}]);const before=await savedBatch(c,first.activeBatchId!);
      const request={action:'REPLACE_CELLS',requestId:randomUUID(),selectionId:first.id,expectedRevision:first.revision,cells:[{x:0,y:0},{x:2,y:0}]};
      const edited=await commandScanningSelection(pool,actor,request);expect(await commandScanningSelection(pool,actor,request)).toEqual(edited);
      await prepareScanningSelectionBatch(c);await reconcileScanningProgress(c);
      expect(await savedBatch(c,first.activeBatchId!)).toEqual(before);
      expect(edited.selection.queuePosition).toBe(first.queuePosition);expect(edited.selection.activeBatchId).not.toBe(first.activeBatchId);
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(1,0) removed,rockdev.scanning_cell_allowed(2,0) edited,rockdev.scanning_cell_allowed(3,0) later')).rows[0]).toEqual({removed:false,edited:true,later:false});
      expect((await c.query('SELECT state FROM rockdev.scanning_manual_cells WHERE request_id=$1 AND cell_x=0',[edited.selection.activeBatchId])).rows[0].state).not.toBe('SCANNED');
      await expect(commandScanningSelection(pool,actor,{...request,cells:[{x:3,y:0}]})).rejects.toMatchObject({code:'scanning_selection_command_conflict'});
      await expect(commandScanningSelection(pool,actor,{...request,requestId:randomUUID()})).rejects.toMatchObject({code:'scanning_selection_revision_conflict'});
      await change(pool,actor,edited.selection,'CANCEL');expect((await c.query('SELECT rockdev.scanning_manual_ready($1) ready',[later.activeBatchId])).rows[0].ready).toBe(true);
    });
  });
  it('edits more than 100 cells without double-counting replaced work and rolls back duplicate input',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,126),cells=Array.from({length:125},(_,x)=>({x,y:0})),s=await selected(c,pool,actor,cells);
      await expect(change(pool,actor,s,'REPLACE_CELLS',{cells:[{x:0,y:0},{x:0,y:0}]})).rejects.toMatchObject({code:'scan_cells_duplicate'});
      expect((await scanningSelectionCells(c,{selectionId:s.id,limit:200})).items).toHaveLength(125);
      const edited=(await change(pool,actor,s,'REPLACE_CELLS',{cells:[...cells.slice(1),{x:125,y:0}]})).selection;
      for(let i=0;i<3;i++)await prepareScanningSelectionBatch(c);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_manual_cells m JOIN rockdev.scanning_selection_batches b ON b.batch_id=m.request_id WHERE b.active')).rows[0].n).toBe(125);
      expect(edited.activeBatchId).not.toBe(s.activeBatchId);
    });
  },30000);
  it('rejects edits and cancellation of completed selections while preserving completion receipts',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),s=await selected(c,pool,actor,[{x:0,y:0}]);await skip(pool,actor,s.activeBatchId!,[{x:0,y:0}]);
      const done=(await listScanningSelections(c,{})).items[0]!,before=(await c.query('SELECT to_jsonb(e) evidence FROM rockdev.scanning_completion_events e')).rows;
      for(const action of ['CANCEL','REPLACE_CELLS'])await expect(change(pool,actor,done,action,action==='REPLACE_CELLS'?{cells:[{x:1,y:0}]}:{})).rejects.toMatchObject({code:'scanning_selection_terminal'});
      expect((await c.query('SELECT to_jsonb(e) evidence FROM rockdev.scanning_completion_events e')).rows).toEqual(before);
    });
  });
  it('withdraws unstarted native scans while allowing an already issued lease to finish publication',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),{selection}=await queueNativeFixture(c,pool,service,[0,0,1024,512]);
      const work=await service.claim('foreground');expect(work?.kind).toBe('SCAN');
      const before=(await c.query('SELECT state,lease_id,lease_until FROM rockdev.discovery_jobs WHERE id=$1',[work!.jobId])).rows[0];
      await change(pool,randomUUID(),selection,'CANCEL');
      expect((await c.query('SELECT state,lease_id,lease_until FROM rockdev.discovery_jobs WHERE id=$1',[work!.jobId])).rows[0]).toEqual(before);
      expect((await c.query('SELECT rockdev.scanning_publication_allowed(j) publication,rockdev.scanning_job_allowed(j) admission FROM rockdev.discovery_jobs j WHERE id=$1',[work!.jobId])).rows[0]).toEqual({publication:true,admission:false});
      expect((await publishNativeFixture(service,work!)).replay).toMatchObject({replayed:true});
      expect(await service.claim('foreground')).toBeUndefined();
    });
  },60000);
  it('orders persistent selections with immutable replay and stale-generation protection',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),a=await selected(c,pool,actor,[{x:0,y:0}]),b=await selected(c,pool,actor,[{x:1,y:0}]);
      const request={requestId:randomUUID(),expectedGeneration:(await listScanningSelections(c,{})).queueGeneration,selectionIds:[b.id,a.id]};
      const response=await orderScanningSelections(pool,actor,request);expect(await orderScanningSelections(pool,actor,request)).toEqual(response);
      await expect(orderScanningSelections(pool,actor,{...request,requestId:randomUUID()})).rejects.toMatchObject({code:'scanning_selection_queue_conflict'});
      expect((await c.query('SELECT rockdev.scanning_manual_ready($1) first,rockdev.scanning_manual_ready($2) later',[b.activeBatchId,a.activeBatchId])).rows[0]).toEqual({first:true,later:false});
    });
  });
  it('rejects obsolete stage placement fields without losing a draft',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),id=randomUUID(),r=await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId:id,name:'Draft',kind:'FRESH',filters:{geology:true,settlements:true}});
      await expect(change(pool,actor,r.selection,'QUEUE',{afterStageId:randomUUID()})).rejects.toThrow();
      expect((await listScanningSelections(c,{})).items[0]).toMatchObject({id,state:'DRAFT',revision:1,activeBatchId:null});
    });
  });
  it('unlocks the next explicit selection after completion without activating automatic expansion',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),a=await selected(c,pool,actor,[{x:0,y:0}]),b=await selected(c,pool,actor,[{x:1,y:0}]);
      await skip(pool,actor,a.activeBatchId!,[{x:0,y:0}]);
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(1,0) next,rockdev.scanning_cell_allowed(2,0) unselected,rockdev.scanning_manual_only() manual')).rows[0]).toEqual({next:true,unselected:false,manual:true});
      expect((await listScanningSelections(c,{})).items.find(s=>s.id===b.id)?.state).toBe('QUEUED');
    });
  });
  it('prioritizes fresh work over maintenance and admits maintenance only on previously selected cells',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),a=await selected(c,pool,actor,[{x:0,y:0}]);await change(pool,actor,a,'CANCEL');
      const m=await selected(c,pool,actor,[{x:0,y:0},{x:3,y:0}],'MAINTENANCE'),f=await selected(c,pool,actor,[{x:1,y:0}]);
      expect(m.cellCount).toBe(1);expect((await c.query('SELECT rockdev.scanning_manual_ready($1) maintenance,rockdev.scanning_manual_ready($2) fresh',[m.activeBatchId,f.activeBatchId])).rows[0]).toEqual({maintenance:false,fresh:true});
      await skip(pool,actor,f.activeBatchId!,[{x:1,y:0}]);expect((await c.query('SELECT rockdev.scanning_manual_ready($1) ready',[m.activeBatchId])).rows[0].ready).toBe(true);
    });
  });
  it('freezes source and policy inputs in each immutable selection batch',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),s=await selected(c,pool,actor,[{x:0,y:0}]),before=await savedBatch(c,s.activeBatchId!),snapshot=randomUUID();
      await c.query(`INSERT INTO rockdev.geology_snapshots(snapshot_id,source_id,source_version,source_sha256,metadata,active) VALUES($1,$1,'new',$2,'{"scaleDenominator":50000}',true)`,[snapshot,discoveryDigest(snapshot)]);
      expect(await savedBatch(c,s.activeBatchId!)).toEqual(before);
      const next=(await change(pool,actor,s,'REPLACE_CELLS',{cells:[{x:1,y:0}]})).selection;await prepareScanningSelectionBatch(c);
      const after=await savedBatch(c,next.activeBatchId!);expect(after.inputs.geologySnapshotIds).toContain(snapshot);expect(before.inputs.geologySnapshotIds).not.toContain(snapshot);
    });
  });
  it('retains historical plans without granting them automatic or staged admission',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c),plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Retained preview',origin,manual:{},requiredModalities:['LIDAR'],stages:[{id:randomUUID(),parentId:null,name:'Historical stage',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}}]});
      const preview=await compile(pool,c,actor,plan);expect(preview.status.preview?.state).toBe('READY');
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(0,0) allowed')).rows[0].allowed).toBe(false);
      await expect(requestManualDiscoveryScans(pool,actor,{requestId:randomUUID(),cells:[{x:0,y:0}]})).rejects.toThrow('scanning_selection_upgrade_required');
      expect((await c.query('SELECT plan FROM rockdev.scanning_plan_revisions WHERE revision=$1',[preview.revision])).rows[0].plan).toEqual(plan);
    });
  });
  it('continues using the captured acquisition identity after another provider plan is created',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,acquisition}=await fixture(c),s=await selected(c,pool,actor,[{x:0,y:0}]),next=randomUUID();
      await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration) SELECT $1,boundary_id,actor_user_id,$2,configuration FROM rockdev.national_acquisition_plans WHERE id=$3`,[next,discoveryDigest(next),acquisition]);
      expect((await c.query('SELECT rockdev.scanning_acquisition_allowed(0,0,$1) captured,rockdev.scanning_acquisition_allowed(0,0,$2) replacement',[acquisition,next])).rows[0]).toEqual({captured:true,replacement:false});
      expect((await savedBatch(c,s.activeBatchId!)).inputs.acquisitionPlanId).toBe(acquisition);
    });
  });
  it('keeps failed inputs unresolved and records one atomic administrative completion and pause',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),s=await selected(c,pool,actor,[{x:0,y:0},{x:1,y:0}],'FRESH',true);
      expect((await listScanningSelections(c,{})).items[0]?.state).toBe('QUEUED');
      const request={requestId:randomUUID(),manualRequestId:s.activeBatchId,cells:[{x:0,y:0},{x:1,y:0}],reason:'Explicit resolution of failed synthetic provider'};
      await skipScanningCells(pool,actor,request);await skipScanningCells(pool,actor,request);
      const after=await listScanningSelections(c,{});expect(after).toMatchObject({queuePaused:true,items:[{state:'COMPLETED',resolvedCount:2}]});
      expect((await c.query('SELECT counts FROM rockdev.scanning_completion_events WHERE manual_request_id=$1',[s.activeBatchId])).rows).toEqual([{counts:expect.objectContaining({resolved:2,skipped:2,scanned:0})}]);
    });
  });
  it('keeps overlapping selections independent when the first selection is cancelled',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),a=await selected(c,pool,actor,[{x:0,y:0},{x:1,y:0}]),b=await selected(c,pool,actor,[{x:1,y:0},{x:2,y:0}]);
      const before=await savedBatch(c,b.activeBatchId!);await change(pool,actor,a,'CANCEL');
      expect(await savedBatch(c,b.activeBatchId!)).toEqual(before);expect((await c.query('SELECT rockdev.scanning_cell_allowed(0,0) removed,rockdev.scanning_cell_allowed(1,0) overlap,rockdev.scanning_cell_allowed(2,0) next')).rows[0]).toEqual({removed:false,overlap:true,next:true});
    });
  });
  it('reuses a verified native receipt for fresh coverage and requires a new maintenance generation',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),{selection}=await queueNativeFixture(c,pool,service),work=await service.claim('foreground');
      expect(work?.kind).toBe('SCAN');const actor=randomUUID();
      const receipt=await publishNativeFixture(service,work!);await reconcileScanningProgress(c);expect(receipt.result).toMatchObject({recorded:true});
      const first=(await listScanningSelections(c,{})).items.find(s=>s.id===selection.id)!;expect(first.state).toBe('COMPLETED');
      const next=await selected(c,pool,actor,[{x:0,y:0}]);expect(next.state).toBe('COMPLETED');
      const maintenance=await selected(c,pool,actor,[{x:0,y:0}],'MAINTENANCE');expect(maintenance.state).toBe('QUEUED');
      const original=(await c.query('SELECT receipt FROM rockdev.discovery_receipts WHERE job_id=$1',[work!.jobId])).rows;
      expect(original).toHaveLength(1);expect(original[0].receipt).toEqual(receipt.request.receipt);
    });
  },60000);
  it('rejects an obsolete queue resume generation after a new completion',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),s=await selected(c,pool,actor,[{x:0,y:0}],'FRESH',true),before=await listScanningSelections(c,{});
      await skip(pool,actor,s.activeBatchId!,[{x:0,y:0}]);
      await expect(controlScanningSelectionQueue(pool,actor,{requestId:randomUUID(),expectedGeneration:before.queueGeneration,paused:false})).rejects.toMatchObject({code:'scanning_selection_queue_conflict'});
      const after=await listScanningSelections(c,{});expect(after.queuePaused).toBe(true);
      await controlScanningSelectionQueue(pool,actor,{requestId:randomUUID(),expectedGeneration:after.queueGeneration,paused:false});expect((await listScanningSelections(c,{})).queuePaused).toBe(false);
    });
  });
  it('paginates persistent completion notices and preserves a new notice across mark-all-read under the API role',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,1);await c.query('SET LOCAL ROLE rockdev_api');
      for(let i=0;i<53;i++){const s=await selected(c,pool,actor,[{x:0,y:0}]);await skip(pool,actor,s.activeBatchId!,[{x:0,y:0}]);}
      const first=await scanningNotifications(c,actor,{limit:50}),older=await scanningNotifications(c,actor,{limit:50,before:first.nextBefore});
      expect(first.items).toHaveLength(50);expect(first.unread).toBe(53);expect(older.items).toHaveLength(3);
      expect(new Set([...first.items,...older.items].map(n=>n.id)).size).toBe(53);
      const s=await selected(c,pool,actor,[{x:0,y:0}],'FRESH',true);await skip(pool,actor,s.activeBatchId!,[{x:0,y:0}]);
      await readScanningNotifications(c,actor,{throughSequence:first.highWater});const after=await scanningNotifications(c,actor,{});
      expect(after.unread).toBe(1);expect(after.items[0]).toMatchObject({manualRequestId:s.activeBatchId,read:false,paused:true});
      expect((await scanningNotifications(c,randomUUID(),{})).unread).toBe(54);
      await readScanningNotifications(c,actor,{ids:[after.items[0]!.id]});expect((await scanningNotifications(c,actor,{})).unread).toBe(0);
    });
  },60000);
  it('rejects new imagery plans and preserves the historical plan read contract',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,origin}=await fixture(c,1);
      const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Retired imagery',origin,manual:{},requiredModalities:['LIDAR','VISUAL'],stages:[
        {id:randomUUID(),parentId:null,name:'Current',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}}]});
      await expect(previewScanningPlan(pool,actor,{requestId:randomUUID(),expectedRevision:0,plan})).rejects.toMatchObject({code:'scanner_retired'});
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
