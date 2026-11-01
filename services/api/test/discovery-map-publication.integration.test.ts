import {retainDiscoverySource} from './retained-discovery-fixture.js';
import {queueNativeFixture,publishNativeFixture} from './native-scanner-fixture.js';
import {pendingMapPublications,queueMapPublications,publishMapProducts} from '../src/rockdev/discovery-map-publication.js';
import {MapPublicationPayloadSchema} from '@topomare/rockdev-contracts';
import {requestManualDiscoveryScans} from '../src/rockdev/discovery-scan-controls.js';
import {previewPrioritySelection} from '../src/rockdev/discovery-selection-service.js';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {describe,it,expect,vi} from 'vitest';
import {discoveryCoverageStage,MapPublicationReceiptSchema} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {MapLayerService} from '../src/rockdev/map-layer-service.js';
import {discoveryScanCoverage} from '../src/rockdev/discovery-progress-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,python=process.env.ROCKDEV_MAP_TEST_PYTHON;
describe.skipIf(!file||!python)('retained raster products and native completion',()=>{
  it.each(['usable','empty'])('retains %s raster derivation evidence while current native scans complete without a map publication stage',async(mode)=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-map-publication-')),run=promisify(execFile);
    vi.stubEnv('ROCKDEV_DISCOVERY_DATA_ROOT',root);
    try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const sourcePath=join(root,'source.tif');
      await run(python!,['-c',`import sys,numpy as np,rasterio
from rasterio.transform import from_origin
data=np.zeros((130,130),dtype='float32');data[20:30,20:30]=np.nan
${mode==='empty'?'data[:]=np.nan':''}
with rasterio.open(sys.argv[1],'w',driver='GTiff',width=130,height=130,count=1,dtype='float32',crs='EPSG:3763',transform=from_origin(-4,516,4,4),nodata=np.nan) as r:r.write(data,1)`,sourcePath]);
      const bytes=await readFile(sourcePath),sha=createHash('sha256').update(bytes).digest('hex');
      const key=`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`;
      await mkdir(join(root,'discovery/artifacts/sha256',sha.slice(0,2)),{recursive:true});await writeFile(join(root,key),bytes);
      const artifact={key,sha256:sha,byteSize:bytes.length,mediaType:'image/tiff'};
      const geography=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,512,512,3763),4326))::jsonb g')).rows[0].g;
      const imageDigest=`sha256:${'b'.repeat(64)}`,service=new DiscoveryService(pool,{imageDigest});
      const manifest={sourceId:randomUUID(),sourceVersion:'retained-raster-v1',nativeCrs:'EPSG:3763',resolutionMetres:4,
        analysisAllowed:true,license:'Fixture',attribution:'Synthetic retained input',assets:[{fileName:'fixture.tif',sha256:sha,byteSize:bytes.length,metricBounds:[0,0,512,512]}]};
      const source=await retainDiscoverySource(c,manifest,'LIDAR',geography);
      const payload=MapPublicationPayloadSchema.parse({scanJobId:source.jobId,modality:'LIDAR',
        preparation:{source:manifest,sourceManifestSha256:source.sourceManifestSha256,cell:{bounds:[0,0,512,512],haloMetres:256}},raster:artifact,derivation:'DISCOVERY_MAP_NATIVE_V1'});
      const input=join(root,'retained-work.json'),output=join(root,'retained-receipt.json');await writeFile(input,JSON.stringify(payload));
      // The retained offline decoder remains exercised, without issuing retired
      // runtime publication work or making these products current map layers.
      await run(python!,[fileURLToPath(new URL('../../../scripts/publish-discovery-map.py',import.meta.url)),'--input',input,'--output',output,'--root',root,'--image-digest',imageDigest],{timeout:120000,env:{...process.env,ROCKDEV_GEODATA_RESERVE_FRACTION:'0'}});
      const receipt=MapPublicationReceiptSchema.parse(JSON.parse(await readFile(output,'utf8')));
      expect(receipt).toMatchObject({status:'COMPLETED',scanJobId:source.jobId,sourceSha256:source.sourceManifestSha256,rasterSha256:sha,coreBounds:[0,0,512,512]});
      if(mode==='empty'){expect(receipt.validCorePixels).toBe(0);expect(receipt.products).toEqual([]);}
      else{
        expect(receipt.validCorePixels).toBe(128*128-100);
        expect(receipt.terrainStatistics).toMatchObject({meanSlopeDegrees:0,roughnessMetres:0});
        expect(receipt.products.map(p=>p.kind).sort()).toEqual(['COVERAGE','ELEVATION','HILLSHADE','SLOPE']);
        for(const product of receipt.products)for(const retained of [product.display,...(product.values?[product.values]:[])])await service.learning.artifacts.verify(retained);
      }
      const publicationId=randomUUID();await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
        VALUES($1,$2,'PUBLISH_MAP_LAYERS',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[publicationId,discoveryDigest(publicationId),payload]);
      await c.query('INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,true)',[randomUUID(),publicationId,discoveryDigest(receipt),receipt]);
      expect(await pendingMapPublications(pool)).toBe(false);await queueMapPublications(c);
      await expect(publishMapProducts(c,publicationId,payload,receipt)).rejects.toMatchObject({code:'map_products_retired'});
      const currentService=new DiscoveryService(pool),{jobs}=await queueNativeFixture(c,pool,currentService);
      const work=await currentService.claim('foreground');expect(work?.jobId).toBe(jobs[0]!.id);
      expect((await publishNativeFixture(currentService,work!,mode==='empty')).replay).toMatchObject({replayed:true});
      expect((await c.query('SELECT measurement_kind,valid_core_pixels::int FROM rockdev.discovery_scan_metrics WHERE scan_job_id=$1',[work!.jobId])).rows[0]).toEqual({measurement_kind:'POINTS',valid_core_pixels:mode==='empty'?0:1000});
      expect((await c.query("SELECT id FROM rockdev.discovery_jobs WHERE kind='PUBLISH_MAP_LAYERS' AND state<>'COMPLETED'")).rows).toEqual([]);
      expect((await c.query('SELECT receipt FROM rockdev.discovery_receipts WHERE job_id=$1',[publicationId])).rows[0].receipt).toEqual(receipt);
      expect(await readFile(sourcePath)).toEqual(bytes);
    });}finally{vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
  },180000);
});
function qWithoutZoom(q:{west:number;south:number;east:number;north:number}){return {west:q.west,south:q.south,east:q.east,north:q.north};}
