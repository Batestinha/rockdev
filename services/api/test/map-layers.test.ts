import {afterEach,describe,expect,it,vi} from 'vitest';
import Fastify from 'fastify';
import sharp from 'sharp';
import {LnegMapService,lnegLayer} from '../src/rockdev/lneg-map-service.js';
import {MapLayerService} from '../src/rockdev/map-layer-service.js';
import {registerMapLayerRoutes} from '../src/rockdev/map-layer-routes.js';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('LNEG geological sheets',()=>{
  it('uses the official row/column tile order, bounds and deduplicates image reads',async()=>{
    const png=await sharp({create:{width:256,height:256,channels:4,background:'#234567'}}).png().toBuffer();
    const fetcher=vi.fn(async()=>new Response(Uint8Array.from(png)));vi.stubGlobal('fetch',fetcher);
    const service=new LnegMapService();
    const [a,b]=await Promise.all([service.tile(8,120,99),service.tile(8,120,99)]);
    expect(a).toEqual(b);expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('https://sig.lneg.pt/server/rest/services/CGP50k/MapServer/tile/8/99/120');
    await expect(service.tile(8,256,99)).rejects.toThrow(/coordinates/);
    expect(lnegLayer('0')).toMatchObject({delivery:'LIVE',offlineAllowed:false,kind:'GEOLOGY',provider:{scale:50000}});
  });
  it('returns sheet metadata and unpublished gaps without inventing geological measurements',async()=>{
    const fetcher=vi.fn(async()=>Response.json({features:[{attributes:{Codigo:'38-B',Nome:'Setúbal',Ano:1994,Edicao:'2ª edição',Digital:'Sim',FileCarta:1,FileNoticia:1}}]}));
    vi.stubGlobal('fetch',fetcher);
    const result=await new LnegMapService().inspect('0',[[-8.9,38.5]]);
    expect(result.samples[0]).toMatchObject({status:'COMPLETE',value:null,sheets:[{code:'38-B',year:1994,published:true,
      url:'https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/38-B'}]});
    fetcher.mockImplementation(async()=>Response.json({features:[]}));
    expect((await new LnegMapService().inspect('0',[[-8,40]])).samples[0]?.status).toBe('UNAVAILABLE');
  });
  it('rejects oversized responses and non-map upstream content',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('too large',{headers:{'content-length':'3000000'}})));
    await expect(new LnegMapService().tile(8,120,99)).rejects.toThrow(/byte budget/);
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('<html>provider error</html>')));
    await expect(new LnegMapService().tile(8,120,99)).rejects.toThrow();
  });
});
describe('map delivery boundary',()=>{
  it('keeps styled and numeric tile routes distinct, authorizes reads and rejects unbounded inspection',async()=>{
    const server=Fastify(),tile=vi.spyOn(MapLayerService.prototype,'tile').mockResolvedValue(Buffer.from('png'));
    const authorize=vi.fn(async(_request,_reply,work)=>work());
    registerMapLayerRoutes({server,pool:{} as never,authorize,domainError:(_e,reply)=>reply.code(400).send({error:'invalid_request'})});
    try{
      expect((await server.inject('/v4/rockdev/map-layer-tiles/discovery-elevation/1/19/1/2.values.png')).statusCode).toBe(200);
      expect(tile).toHaveBeenLastCalledWith('discovery-elevation','1',19,1,2,true,undefined);
      await server.inject('/v4/rockdev/map-layer-tiles/discovery-elevation/1/19/1/2.png');
      expect(tile).toHaveBeenLastCalledWith('discovery-elevation','1',19,1,2,false,undefined);
      expect((await server.inject({method:'POST',url:'/v4/rockdev/map-layers/discovery-elevation/1/inspect',payload:{coordinates:Array(65).fill([-8,39])}})).statusCode).toBe(400);
      expect(authorize).toHaveBeenCalledTimes(3);
    }finally{await server.close();}
  });
});
