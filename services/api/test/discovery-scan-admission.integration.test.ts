import type {DatabasePool} from '../src/database.js';
import {registerSelectedRaster} from './selected-raster-fixture.js';
import {selectFixtureCells} from './scanning-selection-fixture.js';
import {commandScanningSelection,listScanningSelections,prepareScanningSelectionBatch} from '../src/rockdev/scanning-selection-service.js';
import {reconcileScanningProgress} from '../src/rockdev/scanning-progress-service.js';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,it,expect,vi} from 'vitest';
import type {PoolClient} from 'pg';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {controlDiscoveryScans,requestManualDiscoveryScans,refreshManualDiscoveryCells} from '../src/rockdev/discovery-scan-controls.js';
import {discoveryProgress} from '../src/rockdev/discovery-progress-service.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';
import {queueSettlementRescan} from '../src/rockdev/settlement-rescan.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function shape(c:PoolClient,b:number[]) {return (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g',b)).rows[0]!.g;}
async function geology(c:PoolClient,b:number[],description:string,snapshotId=randomUUID()) {
  await c.query(`INSERT INTO rockdev.geology_snapshots(snapshot_id,source_id,source_version,source_sha256,metadata,active)
    VALUES($1,$1,'fixture',$2,'{"scaleDenominator":1000000}',true) ON CONFLICT DO NOTHING`,[snapshotId,discoveryDigest(snapshotId)]);
  await c.query(`INSERT INTO rockdev.geology_units(snapshot_id,unit_id,geometry,properties)
    VALUES($1,$2,ST_Multi(ST_GeomFromGeoJSON($3)),$4)`,[snapshotId,randomUUID(),JSON.stringify(await shape(c,b)),JSON.stringify({normalized:{unitName:description,representativeLithology:'sand'}})]);
  return snapshotId;
}
async function source(c:PoolClient,pool:DatabasePool,service:DiscoveryService,b=[0,0,512,512]) {
  const input={source:{sourceId:randomUUID(),sourceVersion:'fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,
    analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:discoveryDigest(b),byteSize:100,metricBounds:b}]},
    geography:await shape(c,b),modality:'LIDAR',territory:'MAINLAND',priority:0};
  return {...await registerSelectedRaster(c,pool,input,service),input};
}
async function survey(c:PoolClient) {
  const id=randomUUID(),actor=randomUUID(),g=await shape(c,[-512,-512,4096,4096]),sha=discoveryDigest(g);
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,clock_timestamp())`,[id,JSON.stringify(g),sha,actor]);
  const plan=randomUUID();await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
    VALUES($1,$2,$3,$4,'{"maximumQueuedCells":2,"maximumDownloadBytes":1073741824}')`,[plan,id,actor,sha]);
  // No more data is expected from this fixture provider, so manual completion
  // follows the registered input jobs without contacting a live provider.
  await c.query("INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state) VALUES($1,$2,0,0,'EMPTY')",[randomUUID(),plan]);
  return actor;
}
describe.skipIf(!file)('scan admission and scheduling controls',()=>{
  it('skips cells fully covered by mapped settlement footprints, but keeps partial cells eligible',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const snapshot=randomUUID();
      await c.query('UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active');
      await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_sha256,source_url,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,'https://example.test/osm','2026-09-18','ODbL-1.0','Fixture','{}',0,true)`,[snapshot,discoveryDigest(snapshot)]);
      await c.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
        VALUES($1,'osm:way:100','SETTLEMENT',ST_Multi(ST_GeomFromGeoJSON($2)),'{"verifiedFootprint":true}')`,
        [snapshot,JSON.stringify(await shape(c,[-1,-1,513,513]))]);
      const service=new DiscoveryService(pool),registered=await source(c,pool,service,[0,0,1024,512]);
      await reconcileScanningProgress(c);
      const cells=(await c.query('SELECT cell_x,state,mask FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x',[registered.selection.activeBatchId])).rows;
      expect(cells[0]).toMatchObject({cell_x:0,state:'SKIPPED',mask:{fullyExcluded:true,settlementSnapshotId:snapshot}});
      expect(registered.queued).toBe(1);
      const jobs=(await c.query("SELECT payload FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows;
      expect(jobs).toHaveLength(1);expect(jobs[0].payload.terrain.cell.bounds).toEqual([512,0,1024,512]);
      expect(jobs[0].payload.terrain.scanPolicyMask.fullyExcluded).toBe(false);

    });
  });
  it('freezes a queued settlement mask and requires an explicit new selection after source corrections',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),registered=await source(c,pool,service),actor=randomUUID();
      const old=(await c.query("SELECT id,payload FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0];
      const snapshot=randomUUID();await c.query('UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active');
      await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_sha256,source_url,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,'https://fixture.invalid/osm',clock_timestamp(),'Fixture','Fixture','{}',1,true)`,[snapshot,discoveryDigest(snapshot)]);
      await c.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties) VALUES($1,'settlement','SETTLEMENT',ST_Multi(ST_GeomFromGeoJSON($2)),'{"verifiedFootprint":true}')`,[snapshot,JSON.stringify(await shape(c,[-1,-1,513,513]))]);
      expect(await queueSettlementRescan(c,input=>service.register(input,null,c))).toBe(false);
      expect((await c.query('SELECT payload FROM rockdev.discovery_jobs WHERE id=$1',[old.id])).rows[0].payload).toEqual(old.payload);
      await commandScanningSelection(pool,actor,{action:'CANCEL',requestId:randomUUID(),selectionId:registered.selection.id,expectedRevision:registered.selection.revision});
      const excluded=await selectFixtureCells(c,pool,actor,[{x:0,y:0}]);await reconcileScanningProgress(c);
      expect((await c.query('SELECT state,mask FROM rockdev.scanning_manual_cells WHERE request_id=$1',[excluded.activeBatchId])).rows[0]).toMatchObject({state:'SKIPPED',mask:{fullyExcluded:true}});
      expect((await service.register(registered.input,null)).queued).toBe(0);
      await c.query('UPDATE rockdev.geographic_search_snapshots SET active=false WHERE snapshot_id=$1',[snapshot]);
      const cleared=await selectFixtureCells(c,pool,actor,[{x:0,y:0}]);
      await service.register(registered.input,null);
      expect((await service.claim('foreground'))?.kind).toBe('SCAN');
      expect((await c.query('SELECT mask FROM rockdev.scanning_manual_cells WHERE request_id=$1',[cleared.activeBatchId])).rows[0].mask.fullyExcluded).toBe(false);
      expect((await c.query('SELECT payload FROM rockdev.discovery_jobs WHERE id=$1',[old.id])).rows[0].payload).toEqual(old.payload);
    });
  });
  it('publishes an empty-input outcome once and never queues a retry for it',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool);await source(c,pool,service);
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      vi.spyOn(service.learning,'schedule').mockResolvedValue({} as never);
      const work=await service.claim('foreground');if(work?.kind!=='SCAN')throw Error('expected scan');
      const p=work.payload.terrain!,evidence={schemaVersion:1,contract:'topomare.rockdev.discovery-empty-cell.v1',modality:'LIDAR',
        sourceId:p.source.sourceId,sourceSha256:p.sourceManifestSha256,crs:p.source.nativeCrs,resolutionMetres:p.source.resolutionMetres,
        coreBounds:p.cell.bounds,sourceSha256s:p.source.assets.map(a=>a.sha256),validCorePixels:0,
        policyCoverage:{maskSha256:p.scanPolicyMask!.sha256,sourceValidCorePixels:0,policyExcludedCorePixels:0,eligibleValidCorePixels:0}};
      const directory=await mkdtemp(join(tmpdir(),'rockdev-empty-evidence-'));
      try{
        const bytes=Buffer.from(JSON.stringify(evidence)),sha=createHash('sha256').update(bytes).digest('hex'),path=join(directory,'evidence.json');await writeFile(path,bytes);
        vi.spyOn(service.learning.artifacts,'path').mockResolvedValue(path);
        const artifact={key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:bytes.length,mediaType:'application/json'};
        const request={jobId:work.jobId,leaseId:work.leaseId,workSha256:work.workSha256,receipt:{schemaVersion:1,
          contract:'topomare.rockdev.discovery-scan-receipt.v1',status:'NO_DATA',runs:[],artifacts:[artifact],noData:[{evidence,artifact}],
          imageDigest:`sha256:${'f'.repeat(64)}`,resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}}};
        await service.publish(request);expect(await service.publish(request)).toMatchObject({replayed:true});
        await service.failed(work.jobId,work.leaseId,'late-error');expect(await service.claim('foreground')).toBeUndefined();
        const progress=await discoveryProgress(pool,{detailContract:'7'});if(progress.schemaVersion!==7)throw Error('Expected history detail');expect(progress.history.scans).toMatchObject({unavailable:1,completed:0,retrying:0,queued:0});
        expect(progress.history.recent[0]).toMatchObject({stage:'NO_COVERAGE',failureCode:'NO_VALID_SOURCE_PIXELS',retryAt:null});
      }finally{await rm(directory,{recursive:true,force:true});}
    });
  });
  it('skips a whole unsuitable cell before any lease and retains a source-bound admission',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      // A 1:1,000,000 unit must extend beyond the complete uncertainty margin.
      await geology(c,[-600,-600,1200,1200],'Areias, cascalheiras, siltes e argilas');
      expect((await c.query('SELECT rockdev.discovery_unsuitable_map_context(properties) unsuitable FROM rockdev.geology_units')).rows[0]?.unsuitable).toBe(true);
      const registration=await source(c,pool,new DiscoveryService(pool));expect(registration.queued).toBe(0);
      await reconcileScanningProgress(c);
      const retained=(await c.query('SELECT state,mask FROM rockdev.scanning_manual_cells WHERE request_id=$1',[registration.selection.activeBatchId])).rows[0];
      expect(retained).toMatchObject({state:'SKIPPED',mask:{fullyExcluded:true}});expect(retained.mask.geologySnapshotIds).toHaveLength(1);
      expect((await c.query("SELECT id FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows).toEqual([]);
      expect((await listScanningSelections(c,{})).items[0]).toMatchObject({state:'COMPLETED',resolvedCount:1});

    });
  });
  it.each(['gap','mixed-unit','overlap','deposit-name','rock-name'])('keeps %s context eligible',async(mode)=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await geology(c,mode==='gap'?[0,0,256,512]:[0,0,512,512],mode==='mixed-unit'?'Areias e calcários':mode==='deposit-name'?'Aluviões':mode==='rock-name'?'Gesso':'Areias');
      if(mode==='overlap')await geology(c,[128,128,256,256],'Granitos');
      expect((await source(c,pool,new DiscoveryService(pool))).queued).toBe(1);
    });
  });
  it('preserves polygon uncertainty and freezes admission when geology changes before claim',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const id=await geology(c,[-512,-512,256,1024],'Areias');await geology(c,[256,-512,1024,1024],'Argilas',id);
      const service=new DiscoveryService(pool);await source(c,pool,service);
      const original=(await c.query("SELECT id,state,payload FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!;
      expect(original.state).toBe('QUEUED');
      const originalMask=original.payload.terrain.scanPolicyMask;
      await c.query('UPDATE rockdev.geology_snapshots SET active=false WHERE snapshot_id=$1',[id]);
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      vi.spyOn(service.learning,'schedule').mockResolvedValue({} as never);
      const work=await service.claim('foreground');expect(work?.kind).toBe('SCAN');
      if(work?.kind!=='SCAN')throw Error('expected frozen scan');
      expect(work.payload.terrain!.scanPolicyMask).toEqual(originalMask);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_scan_admissions')).rows[0]!.n).toBe(1);
    });
  });
  it('excludes offshore cells while retaining partly coastal land cells',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const id=randomUUID(),g=await shape(c,[0,0,600,512]),sha=discoveryDigest(g);
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,clock_timestamp())`,[id,JSON.stringify(g),sha,randomUUID()]);
      expect((await source(c,pool,new DiscoveryService(pool),[0,0,1536,512])).queued).toBe(2);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE state='SKIPPED' AND failure_code='POLICY_EXCLUDED_CORE'")).rows[0]!.n).toBe(0);
    });
  });
  it('honors pause and manual-only mode without resurrecting automatic scanning',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c),service=new DiscoveryService(pool),registered=await source(c,pool,service,[0,0,1536,512]);
      await controlDiscoveryScans(pool,actor,{paused:true,automaticScanning:false});expect(await service.claim('foreground')).toBeUndefined();
      await controlDiscoveryScans(pool,actor,{paused:false});const work=await service.claim('foreground');expect(work?.kind).toBe('SCAN');
      await expect(controlDiscoveryScans(pool,actor,{automaticScanning:true})).rejects.toMatchObject({code:'scanning_plan_retired'});
      await commandScanningSelection(pool,actor,{action:'CANCEL',requestId:randomUUID(),selectionId:registered.selection.id,expectedRevision:registered.selection.revision});
      expect(await service.claim('foreground')).toBeUndefined();
      expect((await c.query('SELECT rockdev.scanning_publication_allowed(j) allowed FROM rockdev.discovery_jobs j WHERE id=$1',[work!.jobId])).rows[0].allowed).toBe(true);
    });
  });
  it('prioritizes acquiring a requested cell despite a full automatic scan backlog',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c);await c.query("UPDATE rockdev.national_acquisition_cells SET state='QUEUED'");
      const previous=await source(c,pool,new DiscoveryService(pool),[0,0,1536,512]);
      await commandScanningSelection(pool,actor,{action:'CANCEL',requestId:randomUUID(),selectionId:previous.selection.id,expectedRevision:previous.selection.revision});
      await controlDiscoveryScans(pool,actor,{paused:true,automaticScanning:false});
      const selected=await selectFixtureCells(c,pool,actor,[{x:4,y:0}]);
      const requestPreview=vi.fn(async(previewActor:string,input:{mutationId:string;geometry:unknown;collections:string[]})=>{
        const previewId=randomUUID();
        await c.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
          VALUES($1,$2,$3,$4,ST_GeomFromGeoJSON($5),$6)`,
          [previewId,input.mutationId,previewActor,discoveryDigest(input),JSON.stringify(input.geometry),JSON.stringify(input.collections)]);
        return {previewId};
      });
      const acquisition=new NationalAcquisitionService(pool,{requestPreview} as never);
      expect(await acquisition.pending()).toBe(false);await acquisition.advance();expect(requestPreview).not.toHaveBeenCalled();
      await controlDiscoveryScans(pool,actor,{paused:false});expect(await acquisition.pending()).toBe(true);
      await acquisition.advance();expect(requestPreview).toHaveBeenCalledTimes(1);
      expect((await c.query('SELECT state FROM rockdev.scanning_manual_cells WHERE request_id=$1',[selected.activeBatchId])).rows[0].state).toBe('PENDING');
      expect((await c.query('SELECT state FROM rockdev.national_acquisition_cells')).rows[0]!.state).toBe('PREVIEW');
    });
  });
});
