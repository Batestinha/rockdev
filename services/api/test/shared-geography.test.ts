import Fastify from 'fastify';
import {describe,it,expect,vi} from 'vitest';
import {GeographyClient} from '@topomare/geography-client';
import {registerExplorerProvider} from '../src/rockdev/explorer-provider.js';
import {GeographicSearchService} from '../src/rockdev/geographic-search-service.js';
import {RockdevSearchQuerySchema} from '@topomare/rockdev-contracts';

describe('shared geographic boundary',()=>{
  it('forwards the legacy read endpoint after machine authorization without reading Rockdev geographic tables',async()=>{
    const query=vi.fn(()=>{throw Error('Rockdev geography database access is forbidden');}),fetcher=vi.fn(async()=>new Response(JSON.stringify({schemaVersion:1,revision:12,containerColors:{REGION:'#0F55F9',AREA:'#2BFE05',SECTOR:'#FF1515'},updatedAt:'2026-01-01T00:00:00Z',updatedBy:null}),{headers:{'content-type':'application/json'}}));
    const sharedGeography=new GeographyClient('https://geography.example.test','x'.repeat(48),fetcher),server=Fastify();
    registerExplorerProvider({server,pool:{query} as never,token:'legacy-provider',layers:{} as never,sharedGeography});
    try{
      expect((await server.inject({url:'/v1/providers/rockdb-explorer/map-appearance'})).statusCode).toBe(401);expect(fetcher).not.toHaveBeenCalled();
      const result=await server.inject({url:'/v1/providers/rockdb-explorer/map-appearance',headers:{authorization:'Bearer legacy-provider'}});
      expect(result.statusCode).toBe(200);expect(result.json().revision).toBe(12);expect(query).not.toHaveBeenCalled();
      expect(String(fetcher.mock.calls[0]?.[0])).toBe('https://geography.example.test/v1/map-appearance');
      expect((fetcher.mock.calls[0]?.[1] as RequestInit).headers).toMatchObject({authorization:'Bearer '+'x'.repeat(48)});
    }finally{await server.close();}
  });
  it('keeps climbing-only query fields out of the geographic request',async()=>{
    const fetcher=vi.fn(async(_url:unknown,options:RequestInit)=>{expect(JSON.parse(String(options.body))).toEqual({args:[{q:'Lisbon',limit:20}]});return new Response(JSON.stringify({state:'READY',entries:[],snapshot:null,nextCursor:null,message:null,coverage:'UNAVAILABLE'}));});
    const client=new GeographyClient('https://geography.example.test','x'.repeat(48),fetcher as typeof fetch),search=new GeographicSearchService({connect:()=>{throw Error('No local geo database');}} as never,undefined,client);
    expect(await search.geographic(RockdevSearchQuerySchema.parse({q:'Lisbon',limit:20,scope:'GEOGRAPHIC',includeArchived:true}))).toMatchObject({state:'READY'});
  });
});
