import Fastify from 'fastify';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {z} from 'zod';
import {registerExplorerProvider} from '../src/rockdev/explorer-provider.js';
import {GeographicSearchService} from '../src/rockdev/geographic-search-service.js';
afterEach(()=>vi.restoreAllMocks());
describe('RockDB geographic tools provider',()=>{
 it('rejects browser credentials and private search fields before touching geographic data',async()=>{
  const server=Fastify(),never=vi.fn(async()=>{throw Error('Private data read');});
  server.setErrorHandler((e,_r,reply)=>reply.code(e instanceof z.ZodError?400:e.statusCode??500).send({error:'rejected'}));
  const search=vi.spyOn(GeographicSearchService.prototype,'geographic').mockResolvedValue({state:'READY',entries:[],nextCursor:null,snapshot:null,message:null,coverage:'PORTUGAL'});
  const route=vi.fn(async()=>({code:'Ok',routes:[]}));
  registerExplorerProvider({server,token:'machine',pool:{query:never,connect:never} as never,layers:{} as never,navigation:{route} as never});
  const base='/v1/providers/rockdb-explorer/tools',headers={authorization:'Bearer machine'};
  try{
   for(const url of ['/capabilities','/search?q=beach','/search-region?west=-9&east=-8.9&south=38&north=38.1']){
    expect((await server.inject({url:base+url})).statusCode).toBe(401);
    expect((await server.inject({url:base+url,headers:{...headers,cookie:'browser=yes'}})).statusCode).toBe(401);
   }
   for(const query of ['q=boulder&scope=ROCKDEV','q=boulder&includeArchived=true','q=x&longitude=10'])expect((await server.inject({url:base+'/search?'+query,headers})).statusCode).toBe(400);
   expect(search).not.toHaveBeenCalled();
   expect((await server.inject({url:base+'/search?q=beach',headers})).statusCode).toBe(200);
   expect(search).toHaveBeenCalledWith(expect.objectContaining({scope:'GEOGRAPHIC',q:'beach',limit:25}));
   expect((await server.inject({url:base+'/capabilities',headers})).json()).toEqual({schemaVersion:1,contract:'topomare.explorer-tools.v1',search:true,route:true,inspect:true});
   expect((await server.inject({method:'POST',url:base+'/route',headers,payload:{origin:[200,0],destination:[0,0],mode:'walking'}})).statusCode).toBe(400);expect(route).not.toHaveBeenCalled();
   expect((await server.inject({method:'POST',url:base+'/inspect/working-places',headers,payload:{coordinate:[-9,38]}})).statusCode).toBe(400);
   expect(never).not.toHaveBeenCalled();
  }finally{await server.close();}
 });
});
