import {afterEach,describe,expect,it,vi} from 'vitest';
import Fastify from 'fastify';
import sharp from 'sharp';
import {PublishedRasterReader} from '@topomare/rockdev-map-delivery';
import {LnegMapService,lnegLayer} from '../src/rockdev/lneg-map-service.js';
import {MapLayerService} from '../src/rockdev/map-layer-service.js';
import {registerMapLayerRoutes} from '../src/rockdev/map-layer-routes.js';
import {PublishedGeologyService} from '../src/rockdev/published-geology-service.js';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('LNEG geological sheets',()=>{
  it('renders retained local tiles, pins the independent revision and never fetches the public API',async()=>{
    const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
    const pixels=Buffer.alloc(256*256*4);for(let i=0;i<pixels.length;i+=4){pixels[i]=35;pixels[i+1]=69;pixels[i+2]=103;pixels[i+3]=255;}
    const reader=vi.spyOn(PublishedRasterReader.prototype,'artifactPixels').mockResolvedValue(pixels);
    const artifact={key:`discovery/artifacts/sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:100,mediaType:'application/vnd.pmtiles'};
    const query=vi.fn(async()=>({rows:[{tiles:{artifact,minimumZoom:8,maximumZoom:15}}]}));
    const service=new LnegMapService({query} as never);
    const a=await service.tile('41',8,120,99),b=await service.tile('41',8,120,99);
    expect(a).toEqual(b);expect(query).toHaveBeenCalledTimes(1);expect(reader).toHaveBeenCalledWith(artifact,8,120,99);
    expect((await sharp(a).raw().toBuffer()).subarray(0,4)).toEqual(Buffer.from([35,69,103,255]));
    expect(query.mock.calls[0]?.[1]?.[0]).toBe('41');expect(fetcher).not.toHaveBeenCalled();
    await expect(service.tile('41',8,256,99)).rejects.toThrow(/coordinates/);
    expect(lnegLayer('41',true)).toMatchObject({delivery:'IMMUTABLE',offlineAllowed:true,revision:'41',kind:'GEOLOGY',provider:{scale:50000}});
  });
  it('uses the retained sheet index for document-only coverage without inventing measurements',async()=>{
    const query=vi.fn(async()=>({rows:[{code:'38-B',metadata:{title:'Setúbal',year:1994,edition:'2ª edição',status:'DOCUMENTS',
      sourcePage:'https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/38-B'},originals:[{kind:'NOTES'}]}]}));
    const service=new LnegMapService({query} as never),result=await service.inspect('12',[[-8.9,38.5]]);
    expect(result.samples[0]).toMatchObject({status:'COMPLETE',value:null,sheets:[{code:'38-B',year:1994,published:true,hasExplanatoryNotes:true}]});
    query.mockResolvedValue({rows:[]});expect((await service.inspect('12',[[-8,40]])).samples[0]?.status).toBe('UNAVAILABLE');
    await expect(service.inspect('12',[[-8,40],[-9,39]])).rejects.toThrow(/one geological location/);
  });
  it('bounds overlapping sheet reads and returns transparent pixels outside retained coverage',async()=>{
    const query=vi.fn(async()=>({rows:Array(17).fill({tiles:{}})})),service=new LnegMapService({query} as never);
    await expect(service.tile('4',8,120,99)).rejects.toThrow(/source budget/);
    query.mockResolvedValue({rows:[]});
    const bytes=await sharp(await service.tile('4',8,120,99)).raw().toBuffer();expect(bytes.every(b=>b===0)).toBe(true);
  });
});
describe('map delivery boundary',()=>{
  it('rejects retired terrain maps before reading revisions or retained files',async()=>{
    const query=vi.fn(),service=new MapLayerService({query} as never);
    for(const id of ['discovery-elevation','discovery-slope','discovery-hillshade','discovery-lidar-coverage']){
      await expect(service.tile(id,'1',15,15555,12555)).rejects.toThrow();
      await expect(service.inspect(id,'1',[[-9,39]])).rejects.toThrow();
    }
    expect(query).not.toHaveBeenCalled();
  });
  it('denies geology tiles before reading providers and rejects extra query fields',async()=>{
    const server=Fastify(),tile=vi.spyOn(PublishedGeologyService.prototype,'tile').mockResolvedValue({schemaVersion:1} as never);
    let allowed=false;
    registerMapLayerRoutes({server,pool:{} as never,
      authorize:async(_request,reply,work)=>allowed?work():reply.code(403).send({error:'permission_denied'}),
      domainError:(_e,reply)=>reply.code(400).send({error:'invalid_request'})});
    try{
      expect((await server.inject('/v1/rockdev/geology/rock-types/tiles/15/15555/12555')).statusCode).toBe(403);
      expect(tile).not.toHaveBeenCalled();allowed=true;
      expect((await server.inject('/v1/rockdev/geology/rock-types/tiles/15/15555/12555?filter=granite')).statusCode).toBe(400);
      expect(tile).not.toHaveBeenCalled();
      const response=await server.inject('/v1/rockdev/geology/rock-types/tiles/15/15555/12555');
      expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('private, max-age=60');
      expect(tile).toHaveBeenCalledWith({z:'15',x:'15555',y:'12555'},undefined);
      const pinned=await server.inject('/v1/rockdev/geology/rock-types/tiles/15/15555/12555?revision=4');
      expect(pinned.statusCode).toBe(200);expect(pinned.headers['cache-control']).toBe('private, max-age=31536000, immutable');
      expect(tile).toHaveBeenLastCalledWith({z:'15',x:'15555',y:'12555'},'4');
    }finally{await server.close();}
  });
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
