import Fastify from 'fastify';
import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {registerExplorerProvider} from '../src/rockdev/explorer-provider.js';
import {NationalTileError} from '../src/rockdev/national-tile-service.js';

describe('RockDB read-only asset provider',()=>{
  it('reads authored approach trails through the existing provider credential without forwarding them to geography',async()=>{
    const server=Fastify(),approachTrails=vi.fn(async()=>({sections:[]})),rpc=vi.fn();
    registerExplorerProvider({server,token:'provider-fixture-token',pool:{} as never,layers:{} as never,
      pathNetwork:{approachTrails} as never,sharedGeography:{rpc} as never});
    const url='/v1/providers/rockdb-explorer/approach-trails',payload={requestId:'22222222-2222-4222-8222-222222222222',point:[-9.090968,38.440282]};
    try{
      expect((await server.inject({method:'POST',url,payload})).statusCode).toBe(401);
      expect((await server.inject({method:'POST',url,payload,headers:{authorization:'Bearer provider-fixture-token',cookie:'browser=fixture'}})).statusCode).toBe(401);
      expect(approachTrails).not.toHaveBeenCalled();
      const response=await server.inject({method:'POST',url,payload,headers:{authorization:'Bearer provider-fixture-token'}});
      expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('private, no-store');
      expect(approachTrails).toHaveBeenCalledWith(payload);expect(rpc).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it('shares the current container palette only through the authenticated provider',async()=>{
    const query=vi.fn().mockResolvedValue({rows:[{revision:3,region_color:'#7C3AED',area_color:'#06B6D4',sector_color:'#E11D48',updated_at:new Date('2026-10-24T12:00:00Z'),actor_user_id:null}]});
    const server=Fastify();
    registerExplorerProvider({server,token:'provider-fixture-token',pool:{query} as never,layers:{} as never});
    const url='/v1/providers/rockdb-explorer/map-appearance';
    try{
      expect((await server.inject({url})).statusCode).toBe(401);
      expect((await server.inject({url,headers:{authorization:'Bearer provider-fixture-token',cookie:'browser=fixture'}})).statusCode).toBe(401);
      expect(query).not.toHaveBeenCalled();
      const response=await server.inject({url,headers:{authorization:'Bearer provider-fixture-token'}});
      expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.json()).toMatchObject({revision:3,containerColors:{REGION:'#7C3AED',AREA:'#06B6D4',SECTOR:'#E11D48'}});
      expect((await server.inject({method:'POST',url,headers:{authorization:'Bearer provider-fixture-token'},payload:{}})).statusCode).toBe(404);
    }finally{await server.close();}
  });
  it('requires its machine credential and pins allowed map revisions',async()=>{
    const server=Fastify(),bytes=Buffer.from('fixture image'),browserTile=vi.fn(async()=>({complete:true,bytes}));
    const client={query:vi.fn().mockResolvedValue({rows:[]}),release:vi.fn()};
    registerExplorerProvider({server,token:'provider-fixture-token',pool:{query:vi.fn(),connect:async()=>client} as never,
      layers:{lneg:{layer:async()=>({availability:'UNAVAILABLE'})}} as never,
      tiles:{browserTile} as never,catalog:{catalogVersion:1,sources:[{sourceId:'ortofotos',kind:'XYZ_RASTER',
        role:'IMAGERY_BASEMAP',sourceVersion:'revision-1',title:'Imagery',minimumZoom:0,maximumZoom:22,
        attribution:{text:'Fixture'},rights:{viewAllowed:true,offlineAllowed:false},coverage:null}]} as never});
    try{
      const base='/v1/providers/rockdb-explorer',headers={authorization:'Bearer provider-fixture-token'};
      expect((await server.inject({url:base+'/manifest'})).statusCode).toBe(401);
      expect((await server.inject({url:base+'/manifest',headers:{...headers,cookie:'browser=fixture'}})).statusCode).toBe(401);
      expect((await server.inject({url:base+'/manifest',headers})).json().sources[0]).toMatchObject({offlineAllowed:false,revision:'revision-1'});
      expect((await server.inject({url:base+'/tiles/ortofotos/old/0/0/0',headers})).statusCode).toBe(404);
      expect((await server.inject({url:base+'/tiles/ortofotos/revision-1/0/1/0',headers})).statusCode).toBe(400);
      const response=await server.inject({url:base+'/tiles/ortofotos/revision-1/0/0/0',headers});
      expect(response.statusCode).toBe(200);expect(response.headers['x-content-sha256']).toBe(createHash('sha256').update(bytes).digest('hex'));
      browserTile.mockResolvedValueOnce({complete:false,bytes});
      const partial=await server.inject({url:base+'/tiles/ortofotos/revision-1/0/0/0',headers});
      expect(partial.statusCode).toBe(200);expect(partial.headers['x-rockdev-imagery']).toBe('partial');expect(partial.headers['cache-control']).toBe('private, no-store');expect(partial.rawPayload).toEqual(bytes);
      browserTile.mockRejectedValueOnce(new NationalTileError('imagery_unavailable',503));
      expect((await server.inject({url:base+'/tiles/ortofotos/revision-1/0/0/0',headers})).statusCode).toBe(503);
    }finally{await server.close();}
  });
});
