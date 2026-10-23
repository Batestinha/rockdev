import Fastify from 'fastify';
import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {registerExplorerProvider} from '../src/rockdev/explorer-provider.js';
import {NationalTileError} from '../src/rockdev/national-tile-service.js';

describe('RockDB read-only asset provider',()=>{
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
