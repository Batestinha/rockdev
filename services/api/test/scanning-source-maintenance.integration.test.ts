import {randomUUID} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {claimScanningSourceRefresh,completeScanningSourceRefresh,configureScanningSource,listScanningSources,
  pendingScanningSourceRefreshes,releaseScanningSourceClaim,requestScanningSourceRefresh,scanningSourceFeatures} from '../src/rockdev/scanning-selection-service.js';
import {runScanningSourceMaintenancePass} from '../src/rockdev/scanning-source-maintenance.js';
import type {DatabasePool} from '../src/database.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const features=[{id:'custom-feature',name:'Custom boundary',properties:{sourceId:'source-17'},geometry:{type:'Polygon' as const,
  coordinates:[[[-9,38] as [number,number],[-8,38] as [number,number],[-8,39] as [number,number],[-9,38] as [number,number]]]}}];
const acquired=()=>({features,sha256:'a'.repeat(64),sourceVersion:'fixture-1',acquiredAt:new Date().toISOString(),
  acquisition:{kind:'HTTP' as const,pages:[{url:'https://public-source.example/areas',sha256:'b'.repeat(64),byteSize:1024}]}});
async function source(pool:DatabasePool,actor:string){
  const id=randomUUID(),request={requestId:randomUUID(),expectedRevision:0,id,key:'custom.administrative.package',label:'A configurable source',
    adapter:{key:'geojson-http',kind:'STRUCTURED_FILE',config:{url:'https://public-source.example/areas'}},refreshDays:30,enabled:true};
  await configureScanningSource(pool,actor,request);return request;
}

describe.skipIf(!file)('source snapshot worker lifecycle',()=>{
  it('runs a due source as the API role, freezes its adapter, and records complete immutable acquisition evidence',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query('SET LOCAL ROLE rockdev_api');const actor=randomUUID(),configured=await source(pool,actor);
      const acquire=vi.fn(async()=>acquired());
      expect(await runScanningSourceMaintenancePass(pool,new AbortController().signal,acquire)).toBe(true);
      expect(acquire).toHaveBeenCalledTimes(1);
      const saved=(await listScanningSources(c)).sources.find(item=>item.id===configured.id)!;
      expect(saved).toMatchObject({refreshState:'CURRENT',pendingSnapshotId:null,refreshDays:30});
      const page=await scanningSourceFeatures(c,{snapshotId:saved.activeSnapshotId});
      expect(page.snapshot).toMatchObject({state:'COMPLETE',sourceRevision:1,adapter:configured.adapter,acquisition:acquired().acquisition});
      expect(page.snapshot.normalizedSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(page.items).toEqual([{key:'custom-feature',name:'Custom boundary',properties:{sourceId:'source-17'}}]);
      expect(await runScanningSourceMaintenancePass(pool,new AbortController().signal,acquire)).toBe(false);
    });
  });

  it('retains the last complete snapshot on fetch failure and does not hammer the failing upstream',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),configured=await source(pool,actor);
      await runScanningSourceMaintenancePass(pool,new AbortController().signal,async()=>acquired());
      const original=(await listScanningSources(c)).sources.find(item=>item.id===configured.id)!;
      await requestScanningSourceRefresh(pool,actor,{requestId:randomUUID(),sourceId:configured.id,expectedRevision:1,reason:'ON_DEMAND'});
      await runScanningSourceMaintenancePass(pool,new AbortController().signal,async()=>{throw Error('Upstream unavailable');});
      const saved=(await listScanningSources(c)).sources.find(item=>item.id===configured.id)!;
      expect(saved).toMatchObject({activeSnapshotId:original.activeSnapshotId,refreshState:'FAILED',pendingSnapshotId:null});
      expect(new Date(saved.nextRefreshAt!).getTime()).toBeGreaterThan(Date.now()+23*60*60_000);
      const acquire=vi.fn(async()=>acquired());expect(await runScanningSourceMaintenancePass(pool,new AbortController().signal,acquire)).toBe(false);
      expect(acquire).not.toHaveBeenCalled();
    });
  });

  it('fences stale claims, allows crash recovery, and does not let an old release clear a successor claim',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),configured=await source(pool,actor),snapshotId=randomUUID();
      await requestScanningSourceRefresh(pool,actor,{requestId:snapshotId,sourceId:configured.id,expectedRevision:1,reason:'ON_DEMAND'});
      const first=(await claimScanningSourceRefresh(pool,['geojson-http']))!;
      expect(await claimScanningSourceRefresh(pool,['geojson-http'])).toBeUndefined();
      expect((await pendingScanningSourceRefreshes(c,{})).items).toHaveLength(0);
      await c.query("UPDATE rockdev.scanning_source_snapshots SET claim_until=clock_timestamp()-interval '1 second' WHERE id=$1",[snapshotId]);
      const second=(await claimScanningSourceRefresh(pool,['geojson-http']))!;
      expect(second.claimToken).not.toBe(first.claimToken);expect(second.attempt).toBe(2);
      await expect(completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,claimToken:first.claimToken,...acquired()})).rejects.toThrow(/another worker|expired/);
      await releaseScanningSourceClaim(c,first);
      expect((await c.query('SELECT claim_token FROM rockdev.scanning_source_snapshots WHERE id=$1',[snapshotId])).rows[0].claim_token).toBe(second.claimToken);
      await completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,claimToken:second.claimToken,...acquired()});
    });
  });

  it('keeps a superseded attempt as evidence without activating it under a different source configuration',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),configured=await source(pool,actor),snapshotId=randomUUID();
      await requestScanningSourceRefresh(pool,actor,{requestId:snapshotId,sourceId:configured.id,expectedRevision:1,reason:'ON_DEMAND'});
      const claim=(await claimScanningSourceRefresh(pool,['geojson-http']))!;
      await configureScanningSource(pool,actor,{...configured,requestId:randomUUID(),expectedRevision:1,
        adapter:{...configured.adapter,config:{url:'https://replacement.example/areas'}}});
      await completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,claimToken:claim.claimToken,...acquired()});
      expect((await scanningSourceFeatures(c,{snapshotId})).snapshot.adapter).toEqual(configured.adapter);
      expect((await listScanningSources(c)).sources.find(item=>item.id===configured.id)!.activeSnapshotId).toBeNull();
      const acquire=vi.fn(async()=>acquired());await runScanningSourceMaintenancePass(pool,new AbortController().signal,acquire);
      expect(acquire.mock.calls[0]![0]).toMatchObject({config:{url:'https://replacement.example/areas'}});
    });
  });

  it('releases a claim on graceful shutdown without consuming the crash-retry budget',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),configured=await source(pool,actor),controller=new AbortController();
      expect(await runScanningSourceMaintenancePass(pool,controller.signal,async()=>{controller.abort();throw Error('shutdown');})).toBe(false);
      const row=(await c.query('SELECT state,claim_token,claim_attempts FROM rockdev.scanning_source_snapshots WHERE source_id=$1',[configured.id])).rows[0];
      expect(row).toEqual({state:'PENDING',claim_token:null,claim_attempts:0});
    });
  });
});
