import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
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
describe.skipIf(!file||!python)('retained native map publication',()=>{
  it('publishes independently of paused scanning and freezes exact numeric values, source and measured area',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-map-publication-')),run=promisify(execFile);
    vi.stubEnv('ROCKDEV_DISCOVERY_DATA_ROOT',root);
    try{await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const sourcePath=join(root,'source.tif');
      await run(python!,['-c',`import sys,numpy as np,rasterio
from rasterio.transform import from_origin
data=np.zeros((130,130),dtype='float32');data[20:30,20:30]=np.nan
with rasterio.open(sys.argv[1],'w',driver='GTiff',width=130,height=130,count=1,dtype='float32',crs='EPSG:3763',transform=from_origin(-4,516,4,4),nodata=np.nan) as r:r.write(data,1)`,sourcePath]);
      const bytes=await readFile(sourcePath),sha=createHash('sha256').update(bytes).digest('hex');
      const key=`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`;
      await mkdir(join(root,'discovery/artifacts/sha256',sha.slice(0,2)),{recursive:true});await writeFile(join(root,key),bytes);
      const artifact={key,sha256:sha,byteSize:bytes.length,mediaType:'image/tiff'};
      const geography=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,512,512,3763),4326))::jsonb g')).rows[0].g;
      const imageDigest=`sha256:${'b'.repeat(64)}`,service=new DiscoveryService(pool,{imageDigest});
      const source=await service.register({source:{sourceId:randomUUID(),sourceVersion:'fixture-native-v1',nativeCrs:'EPSG:3763',resolutionMetres:4,
        analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:sha,byteSize:bytes.length,metricBounds:[0,0,512,512]}]},
        geography,modality:'LIDAR',territory:'MAINLAND',priority:0},null);
      const scan=(await c.query("SELECT * FROM rockdev.discovery_jobs WHERE kind='SCAN' LIMIT 1")).rows[0];
      await c.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp() WHERE id=$1",[scan.id]);
      const retained={schemaVersion:1,contract:'topomare.rockdev.discovery-scan-receipt.v1',status:'CHECKPOINT',runs:[],artifacts:[artifact],checkpoint:artifact,imageDigest,resources:{wallSeconds:1,peakRssMiB:10,cpuThreads:1}};
      await c.query('INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,false)',[randomUUID(),scan.id,discoveryDigest(retained),retained]);
      await c.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
      await c.query('SET LOCAL ROLE rockdev_api');
      const work=await service.claim();expect(work?.kind).toBe('PUBLISH_MAP_LAYERS');if(work?.kind!=='PUBLISH_MAP_LAYERS')throw Error('Map publication not claimed');
      const input=join(root,'work.json'),output=join(root,'receipt.json');await writeFile(input,JSON.stringify(work.payload));
      await run(python!,[resolve('../../scripts/publish-discovery-map.py'),'--input',input,'--output',output,'--root',root,'--image-digest',imageDigest],{timeout:120000});
      const receipt=MapPublicationReceiptSchema.parse(JSON.parse(await readFile(output,'utf8')));
      const publication={jobId:work.jobId,leaseId:work.leaseId,workSha256:work.workSha256,receipt};
      await expect(service.publish({...publication,receipt:{...receipt,sourceSha256:'0'.repeat(64)}})).rejects.toMatchObject({code:'map_publication_binding'});
      await service.publish(publication);expect((await service.publish(publication)).replayed).toBe(true);
      const q={west:-8.14,south:39.66,east:-8.12,north:39.68,zoom:16};
      const layers=new MapLayerService(pool),catalog=await layers.catalog(qWithoutZoom(q));
      expect(catalog.layers.find(l=>l.kind==='ELEVATION')).toMatchObject({availability:'READY',sources:[{sourceSha256:source.sourceManifestSha256,nativeResolutionMetres:4}]});
      const coordinate=(await c.query('SELECT ST_X(g) x,ST_Y(g) y FROM (SELECT ST_Transform(ST_SetSRID(ST_Point(256,256),3763),4326) g) q')).rows[0];
      const sample=(await layers.inspect('discovery-elevation',catalog.revision,[[coordinate.x,coordinate.y]])).samples[0]!;
      expect(sample).toMatchObject({status:'COMPLETE',value:0,source:{sourceSha256:source.sourceManifestSha256}});
      const coverage=await discoveryScanCoverage(pool,q),cell=coverage.features.find(f=>f.id==='512:0:0')!.properties;
      expect(cell.sourceCoverage.lidar).toMatchObject({measuredAreaSquareMetres:512**2,validAreaSquareMetres:512**2-1600,processedAreaSquareMetres:512**2-1600});
      expect(discoveryCoverageStage(cell,'LIDAR')).toBe('PARTIAL');expect(discoveryCoverageStage(cell,'COMBINED')).toBe('PARTIAL');
      // Rescanning never doubles the owned area or invalidates an existing map revision.
      const next=randomUUID(),hash=discoveryDigest(next);
      await c.query("INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory) VALUES($1,$2,'SCAN',$3,$2,'MAINLAND')",[next,hash,scan.payload]);
      const updating=(await discoveryScanCoverage(pool,q)).features.find(f=>f.id===cell.id)!.properties;
      expect(updating.sourceCoverage).toEqual(cell.sourceCoverage);expect(updating.updating).toBe(true);
      expect((await layers.inspect('discovery-elevation',catalog.revision,[[coordinate.x,coordinate.y]])).samples[0]?.value).toBe(0);
    });}finally{vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
  },180000);
});
function qWithoutZoom(q:{west:number;south:number;east:number;north:number}){return {west:q.west,south:q.south,east:q.east,north:q.north};}
