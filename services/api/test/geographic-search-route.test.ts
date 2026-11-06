import Fastify from 'fastify';
import {describe,it,expect,vi} from 'vitest';
import {GeographyClient} from '@topomare/geography-client';
import {registerGeographicSearchRoute} from '../src/rockdev/geographic-search-route.js';

describe('viewer and editor geographic search parity',()=>{
  it('forwards the same query, proximity and cursor to the owner only after authorization',async()=>{
    const result={schemaVersion:2,contract:'topomare.geographic-search.v2',state:'READY',entries:[],nextCursor:null,message:null,snapshot:null,
      provider:{id:'shared',attribution:'Fixture',observedAt:'2026-01-01T00:00:00Z',kind:'LIVE'},coverage:'WORLD'};
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json(result)),server=Fastify();
    registerGeographicSearchRoute(server,new GeographyClient('https://geography.example.test','x'.repeat(48),fetcher),
      async(request,reply,work)=>request.headers.authorization==='original-browser'?work():reply.code(401).send());
    try{
      expect((await server.inject('/v2/rockdev/geographic-search?q=Lisboa')).statusCode).toBe(401);expect(fetcher).not.toHaveBeenCalled();
      const response=await server.inject({url:'/v2/rockdev/geographic-search?q=Lisboa&limit=25&longitude=-9.13&latitude=38.72&geographicCursor=next',headers:{authorization:'original-browser'}});
      expect(response.statusCode).toBe(200);expect(response.json()).toEqual(result);
      const url=new URL(String(fetcher.mock.calls[0]![0]));expect(url.pathname).toBe('/v2/search');
      expect(Object.fromEntries(url.searchParams)).toEqual({q:'Lisboa',limit:'25',longitude:'-9.13',latitude:'38.72',geographicCursor:'next'});
    }finally{await server.close();}
  });
});
