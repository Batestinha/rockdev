import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import type {PoolClient} from 'pg';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {commandScanningSelection,completeScanningSourceRefresh,configureScanningSource,failScanningSourceRefresh,
  listScanningSelections,listScanningSources,requestScanningSourceRefresh,scanningSelectionCells,prepareScanningSelectionBatch,
  controlScanningSelectionQueue,orderScanningSelections} from '../src/rockdev/scanning-selection-service.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {freezeJobPriority} from '../src/rockdev/discovery-priority-service.js';
import {discoveryProgress} from '../src/rockdev/discovery-progress-service.js';
import {skipScanningCells,scanningNotifications,reconcileScanningProgress} from '../src/rockdev/scanning-progress-service.js';

import {prepareNativeScanner,nativeFixtureSource} from './native-scanner-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function fixture(c:PoolClient,cells=160){
  const actor=randomUUID(),boundary=randomUUID(),acquisition=randomUUID();
  // The shared migrated fixture may contain historical mainland lineage. Each
  // rollback-scoped scenario declares the exact prior selections it relies on.
  await c.query('DELETE FROM rockdev.scanning_selected_cell_lineage');
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,$4::int*512,512,3763),4326)),$2,$2,$3,clock_timestamp())`,
    [boundary,discoveryDigest(boundary),actor,cells]);
  await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
    VALUES($1,$2,$3,$4,'{"maximumQueuedCells":2,"maximumDownloadBytes":1073741824}')`,[acquisition,boundary,actor,discoveryDigest(acquisition)]);
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  return {actor};
}
const create=async(pool:Parameters<typeof commandScanningSelection>[0],actor:string,id:string,kind:'FRESH'|'MAINTENANCE'='FRESH')=>
  commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId:id,name:`${kind} selection`,kind,
    filters:{geology:true,settlements:true},pauseAfterCompletion:false});

describe.skipIf(!file)('manual-only scanning selections',()=>{
  it('admits only the first explicit selection, retains an immutable admission, and fences cancelled or paused work',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await prepareNativeScanner(c,pool);
      const {actor}=await fixture(c,4);await c.query('SET LOCAL ROLE rockdev_api');
      const service=new DiscoveryService(pool),geography=(await c.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,2048,512,3763),4326))::jsonb g`)).rows[0].g;
      const source=nativeFixtureSource([0,0,2048,512]);
      const registration={source,geography,modality:'LIDAR',territory:'MAINLAND',priority:0};
      expect((await service.register(registration,actor)).queued).toBe(0);
      const selected=[];
      for(const x of [0,2]){
        const id=randomUUID();let item=await create(pool,actor,id);
        item=await commandScanningSelection(pool,actor,{action:'ADD_CELLS',requestId:randomUUID(),selectionId:id,
          expectedRevision:item.selection.revision,cells:[{x,y:0}]});
        item=await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId:id,expectedRevision:item.selection.revision});
        await prepareScanningSelectionBatch(c);selected.push(item.selection);
      }
      expect((await service.register(registration,actor)).queued).toBe(1);
      const job=(await c.query(`SELECT id,payload,rockdev.scanning_job_selected(j) selected FROM rockdev.discovery_jobs j WHERE kind='SCAN' AND payload#>>'{terrain,source,sourceId}'=$1`,[source.sourceId])).rows[0];
      expect(job.selected).toBe(true);expect(job.payload.terrain.cell.bounds).toEqual([0,0,512,512]);
      const {sha256,...mask}=job.payload.terrain.scanPolicyMask;expect(sha256).toBe(discoveryDigest(mask));
      await freezeJobPriority(c,job.id);await freezeJobPriority(c,job.id);
      expect((await c.query('SELECT selection_id,job_id FROM rockdev.scanning_selection_admissions')).rows)
        .toEqual([{selection_id:selected[0]!.id,job_id:job.id}]);
      const progress=await discoveryProgress(pool);expect(progress.scans.queued).toBe(1);expect(progress.automaticScanning).toBe(false);
      const status=await listScanningSelections(c,{});
      const paused=await controlScanningSelectionQueue(pool,actor,{requestId:randomUUID(),expectedGeneration:status.queueGeneration,paused:true});
      expect((await c.query('SELECT rockdev.scanning_job_selected(j) selected FROM rockdev.discovery_jobs j WHERE id=$1',[job.id])).rows[0].selected).toBe(false);
      await controlScanningSelectionQueue(pool,actor,{requestId:randomUUID(),expectedGeneration:paused.queueGeneration,paused:false});
      await commandScanningSelection(pool,actor,{action:'CANCEL',requestId:randomUUID(),selectionId:selected[0]!.id,expectedRevision:selected[0]!.revision});
      expect((await c.query('SELECT rockdev.scanning_job_selected(j) selected FROM rockdev.discovery_jobs j WHERE id=$1',[job.id])).rows[0].selected).toBe(false);
      expect((await service.register(registration,actor)).queued).toBe(1);
      expect((await discoveryProgress(pool)).scans.queued).toBe(1); // The stranded old queued job is not presented as runnable.
      expect((await c.query('SELECT count(*)::int count FROM rockdev.scanning_selection_admissions')).rows[0].count).toBe(1);
    });
  });

  it('reorders with stale-state protection, preserves receipts, and pauses the queue after completion',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,4),selections=[];
      for(const x of [0,1]){
        const id=randomUUID();let result=await create(pool,actor,id);
        result=await commandScanningSelection(pool,actor,{action:'REPLACE_CELLS',requestId:randomUUID(),selectionId:id,
          expectedRevision:result.selection.revision,cells:[{x,y:0}],pauseAfterCompletion:true});
        result=await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId:id,expectedRevision:result.selection.revision});
        await prepareScanningSelectionBatch(c);selections.push(result.selection);
      }
      const request={requestId:randomUUID(),expectedGeneration:(await listScanningSelections(c,{})).queueGeneration,
        selectionIds:selections.map(s=>s.id).reverse()};
      const ordered=await orderScanningSelections(pool,actor,request);expect(await orderScanningSelections(pool,actor,request)).toEqual(ordered);
      await expect(orderScanningSelections(pool,actor,{...request,requestId:randomUUID()})).rejects.toMatchObject({code:'scanning_selection_queue_conflict'});
      expect((await c.query('SELECT rockdev.scanning_manual_ready($1) first,rockdev.scanning_manual_ready($2) later',
        selections.map(s=>s.activeBatchId))).rows[0]).toEqual({first:false,later:true});
      await skipScanningCells(pool,actor,{requestId:randomUUID(),manualRequestId:selections[1]!.activeBatchId,
        cells:[{x:1,y:0}],reason:'Resolve this isolated fixture cell'});
      const after=await listScanningSelections(c,{});expect(after.queuePaused).toBe(true);
      expect(after.items.find(s=>s.id===selections[1]!.id)).toMatchObject({state:'COMPLETED',resolvedCount:1});
      expect((await c.query('SELECT rockdev.scanning_manual_ready($1) first',[selections[0]!.activeBatchId])).rows[0].first).toBe(false);
      expect((await c.query("SELECT count(*)::int count FROM rockdev.scanning_selection_audit WHERE action='COMPLETED'")).rows[0].count).toBe(1);
      await reconcileScanningProgress(c);
      const inbox=await scanningNotifications(c,actor,{});
      expect(inbox.items.some(item=>item.href===`/?view=map&panel=discovery&discoveryView=scans&scanRequest=${selections[1]!.id}`)).toBe(true);
      expect(inbox.items.every(item=>!item.href.includes('manualRequest=')&&!item.href.includes('scanningStage='))).toBe(true);
    });
  });

  it('materializes configurable named areas, allows free edits, and never changes them on source refresh',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,5),sourceId=randomUUID(),selectionId=randomUUID();
      await configureScanningSource(pool,actor,{requestId:randomUUID(),expectedRevision:0,id:sourceId,key:'any.new.dataset',
        label:'A new administrative dataset',adapter:{key:'geojson-file',kind:'STRUCTURED_FILE',config:{}},refreshDays:30,enabled:true});
      const refresh=async(x:number)=>{
        const snapshotId=randomUUID();await requestScanningSourceRefresh(pool,actor,{requestId:snapshotId,sourceId,expectedRevision:1,reason:'ON_DEMAND'});
        const geometry=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1::int*512+10,10,($1::int+1)*512-10,502,3763),4326))::jsonb g',[x])).rows[0].g;
        await completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,sourceVersion:String(x),acquiredAt:new Date().toISOString(),sha256:'a'.repeat(64),
          acquisition:{kind:'FILE',name:'areas.geojson',byteSize:100,sha256:'a'.repeat(64)},features:[{id:'stable-area-id',name:'Any named area',geometry,properties:{}}]});
        return snapshotId;
      };
      const original=await refresh(0);let result=await create(pool,actor,selectionId);
      result=await commandScanningSelection(pool,actor,{action:'ADD_SOURCE',requestId:randomUUID(),selectionId,expectedRevision:result.selection.revision,
        snapshotId:original,featureIds:['stable-area-id']});expect(result.selection.cellCount).toBe(1);
      result=await commandScanningSelection(pool,actor,{action:'ADD_CELLS',requestId:randomUUID(),selectionId,expectedRevision:result.selection.revision,cells:[{x:3,y:0}]});
      result=await commandScanningSelection(pool,actor,{action:'REMOVE_CELLS',requestId:randomUUID(),selectionId,expectedRevision:result.selection.revision,cells:[{x:0,y:0}]});
      await refresh(4);
      expect((await scanningSelectionCells(c,{selectionId})).items.map(({x,y})=>({x,y}))).toEqual([{x:3,y:0}]);
      expect((await c.query('SELECT snapshot_id FROM rockdev.scanning_selection_sources WHERE selection_id=$1',[selectionId])).rows[0].snapshot_id).toBe(original);
    });
  });

  it('retains more than 100 freely selected cells and materializes an immutable filtered batch',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c),id=randomUUID();let result=await create(pool,actor,id);
      const cells=Array.from({length:125},(_,x)=>({x,y:0}));
      result=await commandScanningSelection(pool,actor,{action:'ADD_CELLS',requestId:randomUUID(),selectionId:id,
        expectedRevision:result.selection.revision,cells});
      expect(result.selection.cellCount).toBe(125);
      // Exclusions are mandatory for current selections and cannot be disabled.
      await expect(commandScanningSelection(pool,actor,{action:'UPDATE',requestId:randomUUID(),selectionId:id,
        expectedRevision:result.selection.revision,filters:{geology:false,settlements:false}})).rejects.toThrow();
      result=await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId:id,
        expectedRevision:result.selection.revision});
      expect(result.selection).toMatchObject({state:'QUEUED',cellCount:125,filters:{geology:true,settlements:true}});
      expect(result.selection.preparing).toBe(true);
      expect(await prepareScanningSelectionBatch(c)).toBe(64);
      expect((await c.query('SELECT rockdev.scanning_manual_ready($1) ready',[result.selection.activeBatchId])).rows[0].ready).toBe(false);
      expect(await prepareScanningSelectionBatch(c)).toBe(61);
      expect((await c.query('SELECT rockdev.scanning_manual_ready($1) ready',[result.selection.activeBatchId])).rows[0].ready).toBe(true);
      expect((await c.query(`SELECT count(*)::int count,bool_and(mask->'geologySnapshotIds'='[]') no_geology,
        bool_and(mask->>'settlementSnapshotId' IS NULL) no_settlements FROM rockdev.scanning_manual_cells WHERE request_id=$1`,
        [result.selection.activeBatchId])).rows[0]).toEqual({count:125,no_geology:true,no_settlements:true});
      const first=await scanningSelectionCells(c,{selectionId:id,limit:100});
      expect(first.items).toHaveLength(100);expect(first.total).toBe(125);expect(first.nextCursor).not.toBeNull();
      const second=await scanningSelectionCells(c,{selectionId:id,limit:100,cursor:first.nextCursor});
      expect(second.items).toHaveLength(25);expect(second.nextCursor).toBeNull();
    });
  });

  it('uses positive-area geometry overlap, keeps fresh work ahead of maintenance, and pauses selections independently',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,5),fresh=randomUUID(),maintenance=randomUUID();let a=await create(pool,actor,fresh);
      const geometry=(await c.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(256,64,768,448,3763),4326))::jsonb geometry`)).rows[0]!.geometry;
      a=await commandScanningSelection(pool,actor,{action:'ADD_GEOMETRY',requestId:randomUUID(),selectionId:fresh,
        expectedRevision:a.selection.revision,geometry});
      expect(a.selection.cellCount).toBe(2);
      a=await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId:fresh,expectedRevision:a.selection.revision});
      expect((await c.query('SELECT cell_x,cell_y,origin FROM rockdev.scanning_selected_cell_lineage ORDER BY cell_x,cell_y')).rows)
        .toEqual([{cell_x:0,cell_y:0,origin:'MANUAL'},{cell_x:1,cell_y:0,origin:'MANUAL'}]);
      let b=await create(pool,actor,maintenance,'MAINTENANCE');
      b=await commandScanningSelection(pool,actor,{action:'ADD_CELLS',requestId:randomUUID(),selectionId:maintenance,
        expectedRevision:b.selection.revision,cells:[{x:0,y:0},{x:4,y:0}]});
      expect(b.selection.cellCount).toBe(1);
      b=await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId:maintenance,expectedRevision:b.selection.revision});
      await prepareScanningSelectionBatch(c);await prepareScanningSelectionBatch(c);
      expect((await c.query('SELECT rockdev.scanning_manual_ready($1) fresh,rockdev.scanning_manual_ready($2) maintenance',
        [a.selection.activeBatchId,b.selection.activeBatchId])).rows[0]).toEqual({fresh:true,maintenance:false});
      a=await commandScanningSelection(pool,actor,{action:'PAUSE',requestId:randomUUID(),selectionId:fresh,expectedRevision:a.selection.revision});
      expect((await c.query('SELECT rockdev.scanning_manual_ready($1) fresh,rockdev.scanning_manual_ready($2) maintenance',
        [a.selection.activeBatchId,b.selection.activeBatchId])).rows[0]).toEqual({fresh:false,maintenance:true});
      const status=await listScanningSelections(c,{});expect(status.items).toHaveLength(2);expect(status.queueGeneration).toBeGreaterThan(0);
    });
  });

  it('keeps the last complete source snapshot active when a generic adapter refresh fails',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor}=await fixture(c,2),sourceId=randomUUID();
      await configureScanningSource(pool,actor,{requestId:randomUUID(),expectedRevision:0,id:sourceId,key:'configured.admin.boundaries',
        label:'Configured administrative boundaries',adapter:{key:'ogc-features',kind:'LIVE_SERVICE',config:{collection:'areas'}},
        refreshDays:30,enabled:true});
      const source=(await listScanningSources(c)).sources[0]!,snapshotId=randomUUID();
      await requestScanningSourceRefresh(pool,actor,{requestId:snapshotId,sourceId,expectedRevision:source.revision,reason:'ON_DEMAND'});
      const geometry=(await c.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,512,512,3763),4326))::jsonb geometry`)).rows[0]!.geometry;
      await completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,sourceVersion:'edition-1',acquiredAt:new Date().toISOString(),
        sha256:'a'.repeat(64),acquisition:{kind:'FILE',name:'fixture.geojson',byteSize:100,sha256:'a'.repeat(64)},
        features:[{id:'feature-1',name:'Named area',geometry,properties:{officialId:'one'}}]});
      const completed=(await listScanningSources(c)).sources[0]!;expect(completed.activeSnapshotId).toBe(snapshotId);
      const failedId=randomUUID();await requestScanningSourceRefresh(pool,actor,{requestId:failedId,sourceId,
        expectedRevision:completed.revision,reason:'ON_DEMAND'});
      await failScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId:failedId,failure:'Upstream unavailable'});
      const after=(await listScanningSources(c)).sources[0]!;
      expect(after).toMatchObject({activeSnapshotId:snapshotId,refreshState:'FAILED'});
    });
  });
});
