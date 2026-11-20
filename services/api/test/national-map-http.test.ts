import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import sharp from 'sharp';
import {RockdevMapCatalogV3Schema,RockdevMapCatalogV4Schema,rectangle,tileBounds} from '@topomare/rockdev-contracts';
import {nationalMapCatalog,nationalCoverageSeed} from '../../../scripts/tests/national-map-catalog-fixture.js';
import {createServer} from '../src/server.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {DiscoveryError} from '../src/rockdev/discovery-support.js';
import {NationalTileService} from '../src/rockdev/national-tile-service.js';
const catalog=RockdevMapCatalogV4Schema.parse(JSON.parse(await readFile(new URL('../../../ops/production/test-fixtures/discovery-geospatial.json',import.meta.url),'utf8')).catalog);
describe('national map HTTP boundaries',()=>{
  afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
  it('serves the exact advertised source revision when it differs from the catalog revision',async()=>{
    const legacy=RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL('../../../scripts/tests/current-geospatial-fixture.json',import.meta.url),'utf8')).catalog);
    const deployed=nationalMapCatalog(legacy),coordinates=[9,243,196] as const;
    const source=deployed.sources.find(s=>s.sourceId==='ortofotos');
    if(source?.kind!=='XYZ_RASTER')throw Error('National imagery fixture is missing');
    source.sourceVersion='imagery-independent-revision';
    source.urlTemplate=`https://example.test/api/v4/rockdev/map-tiles/ortofotos/${source.sourceVersion}/{z}/{x}/{y}.png`;
    deployed.coverage=[{...nationalCoverageSeed()[0]!,coverage:rectangle(tileBounds(...coordinates)),hosted:[]}];
    const pixels=await sharp({create:{width:256,height:256,channels:4,background:{r:24,g:112,b:64,alpha:1}}}).png().toBuffer();
    const upstream=vi.fn(async()=>new Response(Buffer.from(pixels),{headers:{'content-type':'image/png'}}));
    vi.stubGlobal('fetch',upstream);
    const cacheRoot=await mkdtemp(join(tmpdir(),'rockdev-tile-revision-'));
    const access={runAuthorized:vi.fn(async(_request,operation)=>operation({topomareUserId:'018fd3dd-7f55-7c33-b2c7-66c6f7f14d01'}))};
    const server=createServer({pool:{query:vi.fn(async()=>({rows:[]}))} as never,access:access as never,
      catalogProposals:{submit:vi.fn()} as never,catalogEvidenceToken:'catalog-evidence-service-token-000001',mapCatalog:deployed,
      nationalMap:{cacheRoot,archiveRoot:'/unused-archives'},featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:true}});
    const headers={authorization:'Bearer isolated-map-http-fixture'};
    try {
      const advertised=RockdevMapCatalogV4Schema.parse((await server.inject({url:'/v4/rockdev/map-catalog',headers})).json()).sources.find(s=>s.sourceId==='ortofotos');
      if(advertised?.kind!=='XYZ_RASTER')throw Error('Advertised imagery fixture is missing');
      const url=new URL(advertised.urlTemplate.replace('{z}',String(coordinates[0])).replace('{x}',String(coordinates[1])).replace('{y}',String(coordinates[2]))).pathname.replace(/^\/api/u,'');
      expect((await server.inject(url)).statusCode).toBe(401);
      expect(upstream).not.toHaveBeenCalled();
      for(const revision of [deployed.catalogVersion,'retired-imagery-revision']) {
        const rejected=await server.inject({url:url.replace(source.sourceVersion,revision),headers});
        expect(rejected.statusCode).toBe(409);expect(rejected.json()).toEqual({error:'source_revision_unavailable'});
      }
      expect(upstream).not.toHaveBeenCalled();
      const response=await server.inject({url,headers});
      expect(response.statusCode).toBe(200);expect(response.headers['content-type']).toBe('image/png');
      expect(response.headers['x-rockdev-imagery']).toBe('complete');
      const decoded=await sharp(response.rawPayload).ensureAlpha().raw().toBuffer({resolveWithObject:true});
      expect([decoded.info.width,decoded.info.height]).toEqual([256,256]);
      expect([...decoded.data.subarray(0,4)]).toEqual([24,112,64,255]);
      expect(upstream).toHaveBeenCalledTimes(1);
      // The Discovery health poll increments this browser cache buster after
      // an outage. It must not become a rejected request or a new server tile.
      for(const recovery of ['1','2','9007199254740991']){
        const recovered=await server.inject({url:url+'?recovery='+recovery,headers});
        expect(recovered.statusCode).toBe(200);
        expect(recovered.rawPayload).toEqual(response.rawPayload);
      }
      expect(upstream).toHaveBeenCalledTimes(1);
      for(const query of ['recovery=-1','recovery=1.5','recovery=9007199254740992','recovery=foo','recovery=1&recovery=2','unexpected=1']){
        expect((await server.inject({url:url+'?'+query,headers})).statusCode).toBe(400);
      }
      expect((await server.inject(url+'?recovery=1')).statusCode).toBe(401);
      const frozen=new NationalTileService(deployed,{get:async()=>undefined,put:async()=>{}});
      expect(await frozen.tile(source.sourceId,source.sourceVersion,...coordinates)).toEqual(response.rawPayload);
      const individual=deployed.coverage[0]!;
      expect((await frozen.browserTile(individual.sourceId,individual.sourceVersion,...coordinates)).complete).toBe(true);
      await expect(frozen.browserTile('missing-source',source.sourceVersion,...coordinates)).rejects.toMatchObject({status:404});
    } finally {await server.close();await rm(cacheRoot,{recursive:true,force:true});}
  });
  it('authenticates compact pages and details, and marks partial imagery as non-cacheable',async()=>{
    const access={runAuthorized:vi.fn(async(_request,operation)=>operation({topomareUserId:'018fd3dd-7f55-7c33-b2c7-66c6f7f14d01'}))};
    const page=vi.spyOn(DiscoveryService.prototype,'map').mockResolvedValue({schemaVersion:6,contract:'topomare.rockdev.discovery-map.v6',candidates:[],nextCursor:null});
    vi.spyOn(DiscoveryService.prototype,'candidate').mockResolvedValue(undefined);
    const tile=vi.spyOn(NationalTileService.prototype,'browserTile').mockResolvedValue({bytes:Buffer.from('fixture-png'),complete:false});
    const server=createServer({pool:{query:vi.fn(async()=>({rows:[]}))} as never,access:access as never,
      catalogProposals:{submit:vi.fn()} as never,catalogEvidenceToken:'catalog-evidence-service-token-000001',mapCatalog:catalog,
      nationalMap:{cacheRoot:'/unused-cache',archiveRoot:'/unused-archives'},featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:true}});
    const headers={authorization:'Bearer isolated-map-http-fixture'},viewport='west=-9.3&south=38.4&east=-8.8&north=38.6';
    try {
      expect((await server.inject('/v6/rockdev/detector/candidates/map?'+viewport)).statusCode).toBe(401);
      expect(page).not.toHaveBeenCalled();
      const response=await server.inject({url:'/v6/rockdev/detector/candidates/map?'+viewport,headers});
      expect(response.statusCode).toBe(200);expect(page.mock.calls[0]?.[0]).toMatchObject({west:'-9.3',east:'-8.8'});
      expect(access.runAuthorized.mock.calls.at(-1)?.[0].permissionKey).toBe('rockdev.view');
      expect((await server.inject({url:'/v6/rockdev/detector/candidates/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02',headers})).statusCode).toBe(404);
      for(const version of [4,5])expect((await server.inject({url:`/v${version}/rockdev/detector/candidates/map?`+viewport,headers})).statusCode).toBe(404);
      const url='/v4/rockdev/map-tiles/ortofotos/fixture/9/243/196.png';
      const partial=await server.inject({url,headers});expect(partial.statusCode).toBe(200);
      expect(partial.headers['cache-control']).toBe('private, no-store');expect(partial.headers['x-rockdev-imagery']).toBe('partial');
      const retried=await server.inject({url:url+'?localPublicationRevision=603&recovery=1',headers});
      expect(retried.statusCode).toBe(200);expect(retried.headers['cache-control']).toBe('private, no-store');
      expect(tile.mock.calls.at(-1)).toEqual(['ortofotos','fixture',9,243,196,'603']);
      tile.mockResolvedValue({bytes:Buffer.from('fixture-png'),complete:true});
      expect((await server.inject({url,headers})).headers['cache-control']).toBe('private, max-age=86400');
    }finally{await server.close();}
  });
  it('answers opportunity counts that cannot load yet as a retryable 503 with Retry-After, never 500 (11-20)',async()=>{
    const access={runAuthorized:vi.fn(async(_request,operation)=>operation({topomareUserId:'018fd3dd-7f55-7c33-b2c7-66c6f7f14d01'}))};
    const page=vi.spyOn(DiscoveryService.prototype,'map').mockRejectedValue(
      new DiscoveryError('opportunity_counts_unavailable','Opportunity counts are temporarily unavailable. Please retry shortly.'));
    const server=createServer({pool:{query:vi.fn(async()=>({rows:[]}))} as never,access:access as never,
      catalogProposals:{submit:vi.fn()} as never,catalogEvidenceToken:'catalog-evidence-service-token-000001',mapCatalog:catalog,
      nationalMap:{cacheRoot:'/unused-cache',archiveRoot:'/unused-archives'},featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:true}});
    const headers={authorization:'Bearer isolated-map-http-fixture'},viewport='west=-9.3&south=38.4&east=-8.8&north=38.6';
    try{
      const response=await server.inject({url:'/v6/rockdev/detector/candidates/map?'+viewport,headers});
      expect(page).toHaveBeenCalled();
      expect(response.statusCode).toBe(503);expect(response.headers['retry-after']).toBe('10');
      expect(response.json()).toMatchObject({error:'opportunity_counts_unavailable',retryable:true});
      // A genuine bug stays a server error, without a retry promise.
      page.mockRejectedValue(new Error('unexpected'));
      const broken=await server.inject({url:'/v6/rockdev/detector/candidates/map?'+viewport,headers});
      expect(broken.statusCode).toBe(500);expect(broken.headers['retry-after']).toBeUndefined();
    }finally{await server.close();}
  });
});
