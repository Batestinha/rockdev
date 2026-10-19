import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import {ImageryOverviewReceiptSchema} from '@topomare/rockdev-contracts';
import {PublishedRasterReader} from '@topomare/rockdev-map-delivery';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {DiscoveryArtifactStore} from '../src/rockdev/discovery-artifact-store.js';
import {MapLayerService} from '../src/rockdev/map-layer-service.js';
import {pendingImageryOverviews,queueImageryOverviews} from '../src/rockdev/imagery-overview-publication.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {publishedImageryFixture} from './published-imagery-fixture.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('immutable background RGB overviews',()=>{
  it('claims display-only work while scanning is paused; revision-gates cache and frozen packs without changing evidence',async()=>{
    // Real PNG/PMTiles derivation and header verification have separate native
    // tests. This fixture isolates SQL admission, permissions and transactions.
    const artifact=vi.spyOn(DiscoveryArtifactStore.prototype,'verify').mockResolvedValue('/fixture/verified');
    const archive=vi.spyOn(PublishedRasterReader.prototype,'verifyImageryOverview').mockResolvedValue(undefined);
    try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const parent=await publishedImageryFixture(c);
      const before=(await c.query('SELECT count(*)::int n FROM rockdev.discovery_scan_metrics')).rows[0]!.n;
      await c.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
      await c.query('SET LOCAL ROLE rockdev_api');
      expect(await pendingImageryOverviews(pool)).toBe(true);
      await queueImageryOverviews(c);await queueImageryOverviews(c);
      expect(await pendingImageryOverviews(pool)).toBe(false);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE kind='PUBLISH_IMAGERY_OVERVIEW'")).rows[0]!.n).toBe(1);
      // The retained API/worker must remain a safe application rollback even
      // after the additive migration and new jobs exist. Its original admission
      // predicate cannot feed an unknown kind to the historical decoder.
      expect((await c.query("SELECT rockdev.scanning_job_allowed(j) allowed FROM rockdev.discovery_jobs j WHERE kind='PUBLISH_IMAGERY_OVERVIEW'")).rows[0]!.allowed).toBe(false);
      const service=new DiscoveryService(pool,{imageDigest:parent.receipt.imageDigest});
      expect(await service.claim('background')).toBeUndefined();
      const work=await service.claim('background',true);
      expect(work?.kind).toBe('PUBLISH_IMAGERY_OVERVIEW');if(work?.kind!=='PUBLISH_IMAGERY_OVERVIEW')throw Error('Overview not claimed');
      expect(await service.heartbeat(work.jobId,work.leaseId)).toBe(true);
      const display={key:`discovery/artifacts/sha256/cc/${'c'.repeat(64)}`,sha256:'c'.repeat(64),byteSize:512,mediaType:'application/vnd.pmtiles'};
      const receipt=ImageryOverviewReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.imagery-overview.v1',status:'COMPLETED',input:work.payload,
        display,minimumZoom:0,maximumZoom:12,tileCount:13,imageDigest:parent.receipt.imageDigest,resources:{wallSeconds:1,peakRssMiB:20,cpuThreads:1}});
      const publish={jobId:work.jobId,leaseId:work.leaseId,workSha256:work.workSha256,receipt};
      await expect(service.publish({...publish,receipt:{...receipt,input:{...work.payload,publicationRevision:'99999999'}}}))
        .rejects.toMatchObject({code:'imagery_overview_binding'});
      const layers=new MapLayerService(pool);
      expect((await layers.imageryCandidates(parent.revision,12,1949,1534))).toHaveLength(0);
      await service.publish(publish);expect((await service.publish(publish)).replayed).toBe(true);
      const revision=await layers.revision();expect(BigInt(revision)).toBeGreaterThan(BigInt(parent.revision));
      const bounds={west:-8.63,south:41.14,east:-8.61,north:41.16};
      const frozen=await layers.freezeImagery(bounds,revision,true);
      expect(frozen.publications[0]?.overview?.revision).toBe(revision);
      expect((await layers.freezeImagery(bounds,parent.revision,true)).publications[0]?.overview).toBeUndefined();
      expect((await layers.imageryCandidates(parent.revision,12,1949,1534))).toHaveLength(0);
      // Query an actual intersecting low-zoom tile after publication.
      expect((await layers.imageryCandidates(revision,0,0,0))).toHaveLength(1);
      expect((await c.query('SELECT receipt FROM rockdev.discovery_map_publications WHERE revision=$1',[parent.revision])).rows[0]!.receipt).toEqual(parent.receipt);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_scan_metrics')).rows[0]!.n).toBe(before);
      await c.query('SAVEPOINT wrong_overview');
      await expect(c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory)
        VALUES($1,$2,'PUBLISH_IMAGERY_OVERVIEW',$3,$2,'MAINLAND')`,[randomUUID(),discoveryDigest(randomUUID()),{...work.payload,sourceSha256:'0'.repeat(64)}]))
        .rejects.toThrow(/completed RGB/);
      await c.query('ROLLBACK TO SAVEPOINT wrong_overview');
      const retired=randomUUID();
      await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory)
        VALUES($1,$2,'PUBLISH_MAP_LAYERS','{"modality":"LIDAR"}',$2,'MAINLAND')`,[retired,discoveryDigest(retired)]);
      expect((await c.query('SELECT state,failure_code FROM rockdev.discovery_jobs WHERE id=$1',[retired])).rows[0])
        .toEqual({state:'CANCELLED',failure_code:'SCANNER_POLICY_REPLACED'});
    });}finally{artifact.mockRestore();archive.mockRestore();}
  });
});
