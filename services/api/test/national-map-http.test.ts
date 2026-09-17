import {readFile} from 'node:fs/promises';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {RockdevMapCatalogV4Schema} from '@topomare/rockdev-contracts';
import {createServer} from '../src/server.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {NationalTileService} from '../src/rockdev/national-tile-service.js';
const catalog=RockdevMapCatalogV4Schema.parse(JSON.parse(await readFile(new URL('../../../ops/production/test-fixtures/discovery-geospatial.json',import.meta.url),'utf8')).catalog);
describe('national map HTTP boundaries',()=>{
  afterEach(()=>vi.restoreAllMocks());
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
      tile.mockResolvedValue({bytes:Buffer.from('fixture-png'),complete:true});
      expect((await server.inject({url,headers})).headers['cache-control']).toBe('private, max-age=86400');
    }finally{await server.close();}
  });
});
