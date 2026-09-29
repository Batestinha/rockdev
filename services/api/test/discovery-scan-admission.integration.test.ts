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
async function source(c:PoolClient,service:DiscoveryService,b=[0,0,512,512]) {
  return service.register({source:{sourceId:randomUUID(),sourceVersion:'fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,
    analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:discoveryDigest(b),byteSize:100,metricBounds:b}]},
    geography:await shape(c,b),modality:'LIDAR',territory:'MAINLAND',priority:0},null);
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
      const service=new DiscoveryService(pool);await source(c,service);
      expect((await c.query("SELECT state,failure_code FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0])
        .toMatchObject({state:'SKIPPED',failure_code:'POLICY_EXCLUDED_CORE'});
      expect((await c.query('SELECT snapshot_id FROM rockdev.discovery_settlement_rescans')).rows)
        .toEqual([{snapshot_id:snapshot}]);
    });
  });
  it('replaces queued scans when settlements appear and regenerates masked cells when they disappear',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool);await source(c,service);
      const old=(await c.query("SELECT id FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!.id;
      const snapshot=randomUUID();
      await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_sha256,source_url,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,'https://example.test/osm','2026-09-18','ODbL-1.0','Fixture','{}',0,true)`,[snapshot,discoveryDigest(snapshot)]);
      await c.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
        VALUES($1,'osm:way:100','SETTLEMENT',ST_Multi(ST_GeomFromGeoJSON($2)),'{"verifiedFootprint":true}')`,
        [snapshot,JSON.stringify(await shape(c,[-1,-1,513,513]))]);
      expect(await queueSettlementRescan(c,input=>service.register(input,null,c))).toBe(true);
      expect((await c.query('SELECT state,failure_code FROM rockdev.discovery_jobs WHERE id=$1',[old])).rows[0])
        .toMatchObject({state:'CANCELLED',failure_code:'SUPERSEDED_SETTLEMENT_MASK'});
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='SKIPPED'")).rows[0]!.n).toBe(1);
      await c.query('UPDATE rockdev.geographic_search_snapshots SET active=false WHERE snapshot_id=$1',[snapshot]);
      const cleared=randomUUID();await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_sha256,source_url,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,'https://example.test/osm','2026-09-19','ODbL-1.0','Fixture','{}',0,true)`,[cleared,discoveryDigest(cleared)]);
      expect(await queueSettlementRescan(c,input=>service.register(input,null,c))).toBe(true);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='QUEUED'")).rows[0]!.n).toBe(1);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='SKIPPED'")).rows[0]!.n).toBe(0);
    });
  });
  it('publishes an empty-input outcome once and never queues a retry for it',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool);await source(c,service);
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      vi.spyOn(service.learning,'schedule').mockResolvedValue({} as never);
      const work=await service.claim();if(work?.kind!=='SCAN')throw Error('expected scan');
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
        await service.failed(work.jobId,work.leaseId,'late-error');expect(await service.claim()).toBeUndefined();
        const progress=await discoveryProgress(pool);expect(progress.scans).toMatchObject({unavailable:1,completed:0,retrying:0,queued:0});
        expect(progress.recent[0]).toMatchObject({stage:'NO_COVERAGE',failureCode:'NO_VALID_SOURCE_PIXELS',retryAt:null});
      }finally{await rm(directory,{recursive:true,force:true});}
    });
  });
  it('skips a whole unsuitable cell before any lease and retains a source-bound admission',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      // A 1:1,000,000 unit must extend beyond the complete uncertainty margin.
      await geology(c,[-600,-600,1200,1200],'Areias, cascalheiras, siltes e argilas');
      expect((await c.query('SELECT rockdev.discovery_unsuitable_map_context(properties) unsuitable FROM rockdev.geology_units')).rows[0]?.unsuitable).toBe(true);
      const registration=await source(c,new DiscoveryService(pool));expect(registration.queued).toBe(0);
      const job=(await c.query("SELECT * FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!;
      expect(job).toMatchObject({state:'SKIPPED',attempts:0,lease_id:null,failure_code:'POLICY_EXCLUDED_CORE'});
      const retained=(await c.query('SELECT decision FROM rockdev.discovery_scan_admissions WHERE job_id=$1',[job.id])).rows[0]!.decision;
      expect(retained.maskSha256s).toEqual([job.payload.terrain.scanPolicyMask.sha256]);
      expect(job.payload.terrain.scanPolicyMask.geologySnapshotIds).toHaveLength(1);
      expect((await discoveryProgress(pool)).scans).toMatchObject({skipped:1,queued:0,retrying:0,completed:0});
    });
  });
  it.each(['gap','mixed-unit','overlap','deposit-name','rock-name'])('keeps %s context eligible',async(mode)=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await geology(c,mode==='gap'?[0,0,256,512]:[0,0,512,512],mode==='mixed-unit'?'Areias e calcários':mode==='deposit-name'?'Aluviões':mode==='rock-name'?'Gesso':'Areias');
      if(mode==='overlap')await geology(c,[128,128,256,256],'Granitos');
      expect((await source(c,new DiscoveryService(pool))).queued).toBe(1);
    });
  });
  it('preserves polygon uncertainty and freezes admission when geology changes before claim',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const id=await geology(c,[-512,-512,256,1024],'Areias');await geology(c,[256,-512,1024,1024],'Argilas',id);
      const service=new DiscoveryService(pool);await source(c,service);
      const original=(await c.query("SELECT id,state,payload FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!;
      expect(original.state).toBe('QUEUED');
      const originalMask=original.payload.terrain.scanPolicyMask;
      await c.query('UPDATE rockdev.geology_snapshots SET active=false WHERE snapshot_id=$1',[id]);
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      vi.spyOn(service.learning,'schedule').mockResolvedValue({} as never);
      const work=await service.claim();expect(work?.kind).toBe('SCAN');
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
      expect((await source(c,new DiscoveryService(pool),[0,0,1536,512])).queued).toBe(2);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE state='SKIPPED' AND failure_code='POLICY_EXCLUDED_CORE'")).rows[0]!.n).toBe(1);
    });
  });
  it('promotes existing work, honors pause and manual-only mode, then resumes the automatic queue',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c),service=new DiscoveryService(pool);await source(c,service,[0,0,1536,512]);
      vi.spyOn(service.learning,'schedule').mockResolvedValue({} as never);
      await controlDiscoveryScans(pool,actor,{paused:true,automaticScanning:false});
      const request={requestId:randomUUID(),cells:[{x:2,y:0}]};
      await requestManualDiscoveryScans(pool,actor,request);await requestManualDiscoveryScans(pool,actor,request);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!.n).toBe(3);
      expect(await service.claim()).toBeUndefined();
      await controlDiscoveryScans(pool,actor,{paused:false});
      const next=await service.claim('foreground');expect(next?.kind).toBe('SCAN');
      if(next?.kind!=='SCAN')throw Error('expected selected scan');
      expect(next.payload.terrain?.cell.bounds).toEqual([1024,0,1536,512]);
      await c.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp(),lease_id=NULL,lease_until=NULL WHERE id=$1",[next.jobId]);
      await refreshManualDiscoveryCells(c);expect(await service.claim()).toBeUndefined();
      await controlDiscoveryScans(pool,actor,{automaticScanning:true});expect((await service.claim())?.kind).toBe('SCAN');
      // Completion requires a verified scan receipt, independently of map files.
      expect((await discoveryProgress(pool)).manualCells[0]).toMatchObject({state:'NEEDS_ATTENTION',reason:'SCAN_RECEIPT_UNAVAILABLE'});
    });
  });
  it('prioritizes acquiring a requested cell despite a full automatic scan backlog',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c);await c.query("UPDATE rockdev.national_acquisition_cells SET state='QUEUED'");
      await source(c,new DiscoveryService(pool),[0,0,1536,512]);
      await controlDiscoveryScans(pool,actor,{paused:true,automaticScanning:false});
      await requestManualDiscoveryScans(pool,actor,{requestId:randomUUID(),cells:[{x:4,y:0}]});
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
      expect((await discoveryProgress(pool)).manualCells[0]?.state).toBe('WAITING_DATA');
      expect((await c.query('SELECT state FROM rockdev.national_acquisition_cells')).rows[0]!.state).toBe('PREVIEW');
    });
  });
});
