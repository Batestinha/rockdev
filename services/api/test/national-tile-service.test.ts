import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PMTiles } from 'pmtiles';
import { coverageAtTile, rectangle, tileBounds, RockdevMapCatalogV3Schema, RockdevCoverageV4Schema } from "@topomare/rockdev-contracts";
import { nationalCoverageSeed, nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import { NationalTileService, clipTileToExtent, reprojectWms, wmsRequest,imageryDiagnosticsHeader, type TileCache } from "../src/rockdev/national-tile-service.js";

const old=RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog);
function memory():TileCache {const values=new Map<string,Buffer>();return {get:async k=>values.get(k),put:async(k,v)=>{values.set(k,v);}};}
const coords=[9,243,196] as const;
const bounds=tileBounds(...coords);
async function png(red:number) {return sharp({create:{width:256,height:256,channels:4,background:{r:red,g:0,b:0,alpha:1}}}).png().toBuffer();}
describe("national imagery delivery",()=>{
  it('expires queued imagery work during upstream saturation and recovers its capacity',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    catalog.coverage=[{...base,coverage:rectangle([-180,-80,180,80]),hosted:[]}];
    const bytes=await png(60);let release!:()=>void;
    const held=new Promise<void>(resolve=>{release=resolve;}),fetcher=vi.fn(async()=>{await held;return new Response(bytes,{headers:{'content-type':'image/png'}});});
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch});
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date']});
    try{
      const pending=Array.from({length:5},(_,i)=>service.browserTile('ortofotos',catalog.catalogVersion,9,243+i,196));
      const outcome=Promise.allSettled(pending);
      // Slow CI hosts need more event-loop turns before all admitted reads reach the fetcher.
      for(let i=0;i<2000&&fetcher.mock.calls.length<4;i++)await new Promise(resolve=>setImmediate(resolve));
      expect(fetcher).toHaveBeenCalledTimes(4);await vi.advanceTimersByTimeAsync(10001);release();
      const results=await outcome;expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(4);
      expect(results[4]).toMatchObject({status:'rejected',reason:{code:'tile_capacity_busy',status:429}});
      expect(fetcher).toHaveBeenCalledTimes(4);
      await expect(service.browserTile('ortofotos',catalog.catalogVersion,9,250,196)).resolves.toMatchObject({complete:true});
    }finally{release();vi.useRealTimers();}
  });
  afterEach(()=>vi.restoreAllMocks());
  it('never requests or records online-only imagery for a pack, while keeping it available in normal browsing',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    catalog.coverage=[{...base,coverage:rectangle(bounds),hosted:[]},
      {...base,sourceId:'view-only-sharper',sourceVersion:'1',resolutionMetres:.1,coverage:rectangle(bounds),hosted:[],
        rights:{...base.rights,offlineAllowed:false,redistributionAllowed:false},online:{...base.online!,layers:'view-only'}}];
    const fetcher=vi.fn(async(input:URL|RequestInfo)=>new Response(await png(new URL(String(input)).searchParams.get('layers')==='view-only'?90:30),
      {headers:{'content-type':'image/png'}}));
    const pack=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch,recordProvenance:true,offlineOnly:true});
    const result=await pack.browserTile('ortofotos',catalog.catalogVersion,...coords);
    expect(result.resolvedSources?.map(source=>source.sourceId)).toEqual([base.sourceId]);
    expect((await sharp(result.bytes).raw().toBuffer())[0]).toBe(30);
    expect(fetcher.mock.calls.every(call=>new URL(String(call[0])).searchParams.get('layers')!=='view-only')).toBe(true);
    const live=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch});
    expect((await sharp((await live.browserTile('ortofotos',catalog.catalogVersion,...coords)).bytes).raw().toBuffer())[0]).toBe(90);
  });
  it('records exact resolved source versions for packs instead of treating cached bytes as provenance',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    catalog.coverage=[{...base,resolutionMetres:.25,coverage:rectangle(bounds),hosted:[]}];
    const fetcher=vi.fn(async()=>new Response(await png(50),{headers:{'content-type':'image/png'}}));
    const cache={get:vi.fn(async()=>png(99)),put:vi.fn(async()=>{})};
    const service=new NationalTileService(catalog,cache,{fetch:fetcher as typeof fetch,recordProvenance:true});
    for(let i=0;i<2;i++){
      const tile=await service.browserTile('ortofotos',catalog.catalogVersion,...coords);
      expect(tile.resolvedSources).toEqual([{origin:'CATALOG',sourceId:base.sourceId,sourceVersion:base.sourceVersion}]);
      expect((await sharp(tile.bytes).raw().toBuffer())[0]).toBe(50);
    }
    expect(cache.get).not.toHaveBeenCalled();expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('uses zero upstream calls when published local pixels provide the best eligible imagery and invalidates by publication revision',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    catalog.coverage=[{...base,resolutionMetres:.25,coverage:rectangle(bounds),hosted:[]}];
    const fetcher=vi.fn(async()=>new Response(await png(50),{headers:{'content-type':'image/png'}}));
    const candidates=vi.fn(async(revision:string)=>[{sourceId:'local',sourceVersion:revision,resolutionMetres:.1,
      acquiredAt:'2020-01-01T00:00:00Z',coverage:rectangle(bounds),pixels:async()=>sharp(await png(Number(revision))).ensureAlpha().raw().toBuffer()}]);
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch,publishedImagery:{candidates}});
    for(const revision of ['100','200']){
      const tile=await service.browserTile('ortofotos',catalog.catalogVersion,...coords,revision);
      expect((await sharp(tile.bytes).raw().toBuffer())[0]).toBe(Number(revision));
      expect(tile.diagnostics).toMatchObject({localPublicationRevision:revision,contributions:['local'],failures:[]});
      expect(tile.resolvedSources).toEqual([{origin:'PUBLISHED_LOCAL',sourceId:'local',sourceVersion:revision}]);
    }
    expect(candidates).toHaveBeenCalledTimes(2);expect(fetcher).not.toHaveBeenCalled();
  });
  it('lets finer external pixels outrank coarser local data even when the local acquisition is newer',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    catalog.coverage=[{...base,resolutionMetres:.1,acquiredAt:'2018-01-01T00:00:00Z',coverage:rectangle(bounds),hosted:[]}];
    const local=vi.fn(async()=>sharp(await png(200)).ensureAlpha().raw().toBuffer());
    const fetcher=vi.fn(async()=>new Response(await png(75),{headers:{'content-type':'image/png'}}));
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch,publishedImagery:{candidates:async()=>[
      {sourceId:'local',sourceVersion:'1',resolutionMetres:.25,acquiredAt:'2025-01-01T00:00:00Z',coverage:rectangle(bounds),pixels:local}]}});
    const tile=await service.browserTile('ortofotos',catalog.catalogVersion,...coords,'1');
    expect((await sharp(tile.bytes).raw().toBuffer())[0]).toBe(75);expect(local).not.toHaveBeenCalled();expect(fetcher).toHaveBeenCalledOnce();
  });
  it('keeps local nodata gaps and pixels distinct during provider failure, then retries the same tile without caching degraded results',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!,pixels=await sharp(await png(210)).ensureAlpha().raw().toBuffer();
    for(let row=0;row<256;row++)pixels.fill(0,(row*256+128)*4,(row*256+256)*4);
    catalog.coverage=[{...base,resolutionMetres:.25,coverage:rectangle(bounds),hosted:[]}];
    const now=vi.spyOn(Date,'now').mockReturnValue(100000),fetcher=vi.fn(async()=>{throw new TypeError('offline');}),cache={get:vi.fn(async()=>undefined),put:vi.fn(async()=>{})};
    const service=new NationalTileService(catalog,cache,{fetch:fetcher as typeof fetch,publishedImagery:{candidates:async()=>[
      {sourceId:'local',sourceVersion:'1',resolutionMetres:.1,acquiredAt:null,coverage:rectangle(bounds),pixels:async()=>pixels}]}});
    const partial=await service.browserTile('ortofotos',catalog.catalogVersion,...coords,'1'),data=await sharp(partial.bytes).raw().toBuffer();
    expect(partial.complete).toBe(false);expect(data[(100*256+32)*4]).toBe(210);expect(data[(100*256+224)*4+3]).toBe(0);
    expect(partial.diagnostics).toMatchObject({tile:[...coords],retryAfterSeconds:60,failures:[{sourceId:base.sourceId,sourceVersion:base.sourceVersion,reason:'provider_transport_failed'}]});
    expect(cache.put).not.toHaveBeenCalled();
    now.mockReturnValue(161000);fetcher.mockImplementation(async()=>new Response(await png(50),{headers:{'content-type':'image/png'}}) as never);
    const recovered=await service.browserTile('ortofotos',catalog.catalogVersion,...coords,'1');
    expect(recovered.complete).toBe(true);expect((await sharp(recovered.bytes).raw().toBuffer())[(100*256+224)*4]).toBe(50);
  });
  it('omits subpixel saved-area imagery without concealing failures at useful scales',async()=>{
    const catalog=nationalMapCatalog(old),extent={west:-9.0898485,east:-9.0841515,south:38.4415757,north:38.4444243};
    catalog.coverage=[{...nationalCoverageSeed()[0]!,coverage:rectangle([-10,37,-7,42]),hosted:[]}];
    const fetcher=vi.fn(async()=>{throw new TypeError('provider unavailable');});
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch,extent});
    const pixels=await sharp(await service.tile('ortofotos',catalog.catalogVersion,3,3,3)).ensureAlpha().raw().toBuffer();
    expect(pixels.some(value=>value!==0)).toBe(false);expect(fetcher).not.toHaveBeenCalled();
    const legacy=await sharp(await clipTileToExtent(await png(190),extent,3,3,3)).ensureAlpha().raw().toBuffer();
    expect(legacy.some(value=>value!==0)).toBe(false);
    await expect(service.tile('ortofotos',catalog.catalogVersion,17,62227,50352)).rejects.toMatchObject({code:'provider_transport_failed'});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('omits subpixel source components without combining distant islands into false coverage',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    catalog.coverage=[{...base,coverage:{type:'MultiPolygon',coordinates:[rectangle([-17.29,32.38,-16.27,33.13]).coordinates,
      rectangle([-31.13,39.65,-31.11,39.69]).coordinates]},hosted:[]}];
    const fetcher=vi.fn(async()=>{throw new TypeError('offline');});
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch});
    const root=await service.browserTile('ortofotos',catalog.catalogVersion,0,0,0);
    expect(root.complete).toBe(true);expect(fetcher).not.toHaveBeenCalled();
    expect(root.diagnostics).toMatchObject({failures:[],notices:[{sourceId:base.sourceId,reason:'subpixel_coverage'}]});
    expect((await sharp(root.bytes).raw().toBuffer()).every(v=>v===0)).toBe(true);
    await expect(service.browserTile('ortofotos',catalog.catalogVersion,5,14,12)).rejects.toMatchObject({code:'provider_transport_failed'});
  });
  it('uses only the honest coarse hosted overview at all five previously failing coordinates, with zero DGT WMS calls',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!,footprint=rectangle([-9.52,36.96,-6.19,42.16]);
    catalog.coverage=[...['2018','2021','2004-2006','2025'].map((year,i)=>({...base,sourceId:'dgt-'+year,sourceVersion:year,
      resolutionMetres:i===2?.5:.25,coverage:footprint,hosted:[],online:{...base.online!,minimumZoom:i<2?5:14}})),
      {...base,sourceId:'local-overview',sourceVersion:'2018-wmts',resolutionMetres:18.7683105469,online:undefined,coverage:footprint,
        hosted:[{archiveUrl:'https://example.test/overview.pmtiles',archiveSha256:'a'.repeat(64),archiveByteSize:1000,coverage:footprint,minimumZoom:0,maximumZoom:13}]}];
    vi.spyOn(PMTiles.prototype,'getZxy').mockResolvedValue({data:Uint8Array.from(await png(135)).buffer});
    const fetcher=vi.fn(async()=>{throw new TypeError('must not reach WMS');});
    const service=new NationalTileService(catalog,memory(),{archiveRoot:'/fixture',fetch:fetcher as typeof fetch});
    for(const xyz of [[4,7,6],[4,7,5],[2,1,1],[0,0,0],[3,3,2]] as const){
      const tile=await service.browserTile('ortofotos',catalog.catalogVersion,...xyz);
      expect(tile.complete,xyz.join('/')).toBe(true);expect(tile.diagnostics?.failures).toEqual([]);
      const data=await sharp(tile.bytes).ensureAlpha().raw().toBuffer();
      expect(data.some((v,i)=>i%4===3&&v>0),xyz.join('/')).toBe(true);
      expect(tile.resolvedSources?.map(s=>s.sourceId)).toEqual(['local-overview']);
      expect(tile.diagnostics?.notices?.every(n=>n.reason==='unsupported_scale')).toBe(true);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('does not confuse a missing local overview archive with expected empty ocean',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    catalog.coverage=[{...base,online:undefined,coverage:rectangle(bounds),hosted:[{archiveUrl:'https://example.test/overview.pmtiles',
      archiveSha256:'a'.repeat(64),archiveByteSize:1000,coverage:rectangle(bounds),minimumZoom:0,maximumZoom:13}]}];
    vi.spyOn(PMTiles.prototype,'getZxy').mockResolvedValue(undefined);
    const cache={get:vi.fn(async()=>undefined),put:vi.fn(async()=>{})},service=new NationalTileService(catalog,cache,{archiveRoot:'/fixture'});
    await expect(service.browserTile('ortofotos',catalog.catalogVersion,...coords)).rejects.toMatchObject({code:'hosted_imagery_unavailable'});
    const ocean=await service.browserTile('ortofotos',catalog.catalogVersion,9,1,1);
    expect(ocean.complete).toBe(true);expect(ocean.diagnostics?.notices?.[0]?.reason).toBe('outside_reviewed_coverage');
    expect(cache.put).toHaveBeenCalledOnce();
  });
  it('limits saved-area provider dependencies and pixels to the requested extent',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    const split=(bounds[0]+bounds[2])/2;
    catalog.coverage=[{...base,sourceId:'selected',coverage:rectangle([bounds[0],bounds[1],split,bounds[3]]),hosted:[]},
      {...base,sourceId:'unrelated',coverage:rectangle([split,bounds[1],bounds[2],bounds[3]]),hosted:[],online:{...base.online!,layers:'unrelated'}}];
    const fetcher=vi.fn(async(url:URL|RequestInfo)=>{
      if(new URL(String(url)).searchParams.get('layers')==='unrelated')throw new TypeError('unrelated provider unavailable');
      return new Response(await png(180),{headers:{'content-type':'image/png'}});
    });
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch,
      extent:{west:bounds[0],south:bounds[1],east:split,north:bounds[3]}});
    const pixels=await sharp(await service.tile('ortofotos',catalog.catalogVersion,...coords)).ensureAlpha().raw().toBuffer();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect([...pixels.subarray((100*256+32)*4,(100*256+32)*4+4)]).toEqual([180,0,0,255]);
    expect([...pixels.subarray((100*256+224)*4,(100*256+224)*4+4)]).toEqual([0,0,0,0]);
    const wholeTile=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch});
    expect((await wholeTile.browserTile('ortofotos',catalog.catalogVersion,...coords)).complete).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('accepts retained imagery covering the saved area without probing an uncovered area',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!,local=await png(210),split=(bounds[0]+bounds[2])/2;
    catalog.coverage=[{...base,coverage:rectangle(bounds),hosted:[{archiveUrl:'https://example.test/local.pmtiles',
      archiveSha256:'a'.repeat(64),archiveByteSize:1000,coverage:rectangle([bounds[0],bounds[1],split,bounds[3]]),minimumZoom:0,maximumZoom:19}]}];
    vi.spyOn(PMTiles.prototype,'getZxy').mockResolvedValue({data:Uint8Array.from(local).buffer});
    const fetcher=vi.fn(async()=>{throw new TypeError('unavailable');});
    const service=new NationalTileService(catalog,memory(),{archiveRoot:'/fixture',fetch:fetcher as typeof fetch,
      extent:{west:bounds[0],south:bounds[1],east:split,north:bounds[3]}});
    const pixels=await sharp(await service.tile('ortofotos',catalog.catalogVersion,...coords)).ensureAlpha().raw().toBuffer();
    expect(fetcher).not.toHaveBeenCalled();expect(pixels[(100*256+32)*4]).toBe(210);expect(pixels[(100*256+224)*4+3]).toBe(0);
  });
  it('keeps separately scoped tiles apart in a shared cache',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!,split=(bounds[0]+bounds[2])/2,cache=memory();
    catalog.coverage=[{...base,coverage:rectangle(bounds),hosted:[]}];
    const fetcher=vi.fn(async()=>new Response(await png(160),{headers:{'content-type':'image/png'}}));
    const left=new NationalTileService(catalog,cache,{fetch:fetcher as typeof fetch,extent:{west:bounds[0],south:bounds[1],east:split,north:bounds[3]}});
    const right=new NationalTileService(catalog,cache,{fetch:fetcher as typeof fetch,extent:{west:split,south:bounds[1],east:bounds[2],north:bounds[3]}});
    const pixels=await Promise.all([left,right].map(async service=>sharp(await service.tile('ortofotos',catalog.catalogVersion,...coords)).ensureAlpha().raw().toBuffer()));
    expect(fetcher).toHaveBeenCalledTimes(2);expect(pixels[0]![(100*256+224)*4+3]).toBe(0);expect(pixels[1]![(100*256+32)*4+3]).toBe(0);
  });
  it('clips legacy unpublished pixels while retaining their selected portion',async()=>{
    const split=(bounds[0]+bounds[2])/2;
    const clipped=await clipTileToExtent(await png(190),{west:bounds[0],south:bounds[1],east:split,north:bounds[3]},...coords);
    const pixels=await sharp(clipped).ensureAlpha().raw().toBuffer();
    expect([...pixels.subarray((100*256+32)*4,(100*256+32)*4+4)]).toEqual([190,0,0,255]);
    expect([...pixels.subarray((100*256+224)*4,(100*256+224)*4+4)]).toEqual([0,0,0,0]);
  });
  it('uses hosted overviews outside detail scales and retains them during detail outages',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    const pixels=Buffer.alloc(256*256*4);
    for(let y=0;y<256;y++)for(let x=0;x<256;x++) {pixels[(y*256+x)*4]=x;pixels[(y*256+x)*4+3]=255;}
    const parent=await sharp(pixels,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
    const archive=vi.spyOn(PMTiles.prototype,'getZxy').mockResolvedValue({data:Uint8Array.from(parent).buffer});
    catalog.coverage=[{...base,coverage:rectangle(bounds),hosted:[],online:{...base.online!,minimumZoom:14}},
      {...base,sourceId:'overview',acquiredAt:'2018-01-01T00:00:00.000Z',online:undefined,coverage:rectangle(bounds),
        hosted:[{archiveUrl:'https://example.test/overview.pmtiles',archiveSha256:'a'.repeat(64),archiveByteSize:1000,
          coverage:rectangle(bounds),minimumZoom:0,maximumZoom:9}]}];
    const fetcher=vi.fn(async()=>{throw new TypeError('offline');}),cache={get:vi.fn(async()=>undefined),put:vi.fn(async()=>{})};
    const service=new NationalTileService(catalog,cache,{archiveRoot:'/fixture',fetch:fetcher as typeof fetch});
    const overview=await service.browserTile('ortofotos',catalog.catalogVersion,...coords);
    expect(overview.complete).toBe(true);expect(fetcher).not.toHaveBeenCalled();
    const detail=await service.browserTile('ortofotos',catalog.catalogVersion,14,coords[1]*32+16,coords[2]*32+16);
    expect(detail.complete).toBe(false);expect(fetcher).toHaveBeenCalledTimes(1);
    expect(archive.mock.calls.at(-1)).toEqual([...coords]);
    const sampled=await sharp(detail.bytes).ensureAlpha().raw().toBuffer();
    expect(sampled[0]).toBe(128);expect(sampled[3]).toBe(255);
    expect(cache.put).toHaveBeenCalledTimes(1);
  });
  it('does not retain a fully transparent upstream response as successful imagery',async()=>{
    const catalog=nationalMapCatalog(old);catalog.coverage=[{...nationalCoverageSeed()[0]!,coverage:rectangle(bounds),hosted:[]}];
    const transparent=await sharp({create:{width:256,height:256,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer();
    const cache={get:vi.fn(async()=>undefined),put:vi.fn(async()=>{})};
    const service=new NationalTileService(catalog,cache,{fetch:vi.fn(async()=>new Response(transparent,{headers:{'content-type':'image/png'}})) as typeof fetch});
    const delivery=await service.browserTile('ortofotos',catalog.catalogVersion,...coords);
    expect(delivery.complete).toBe(false);
    const pixels=await sharp(delivery.bytes).ensureAlpha().raw().toBuffer();
    expect(pixels.some((value,index)=>index%4===3&&value!==0)).toBe(false);
    await expect(service.tile('ortofotos',catalog.catalogVersion,...coords)).rejects.toMatchObject({code:'partial_provider_outage'});
    expect(cache.put).not.toHaveBeenCalled();expect(service.providerHealth()).toEqual({});
  });
  it('retains local pixels during an outage without caching partial tiles or accepting them in packs',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!,local=await png(210);
    const split=(bounds[0]+bounds[2])/2;
    catalog.coverage=[{...base,coverage:rectangle(bounds),hosted:[{
      archiveUrl:'https://example.test/local.pmtiles',archiveSha256:'a'.repeat(64),archiveByteSize:1000,
      coverage:rectangle([bounds[0],bounds[1],split,bounds[3]]),minimumZoom:0,maximumZoom:19,
    }]}];
    vi.spyOn(PMTiles.prototype,'getZxy').mockResolvedValue({data:Uint8Array.from(local).buffer});
    const cache={get:vi.fn(async()=>undefined),put:vi.fn(async()=>{})};
    const fetcher=vi.fn(async()=>{throw new TypeError('fetch failed',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});});
    const service=new NationalTileService(catalog,cache,{archiveRoot:'/unused-fixture',fetch:fetcher as typeof fetch});
    const delivery=await service.browserTile('ortofotos',catalog.catalogVersion,...coords);
    expect(delivery.complete).toBe(false);
    const pixels=await sharp(delivery.bytes).ensureAlpha().raw().toBuffer();
    expect(pixels[(100*256+32)*4]).toBe(210);
    expect(pixels[(100*256+224)*4+3]).toBe(0);
    await expect(service.tile('ortofotos',catalog.catalogVersion,...coords)).rejects.toMatchObject({code:'partial_provider_outage'});
    expect(cache.put).not.toHaveBeenCalled();expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('recovers each exact tile concurrently without sharing different pixels',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    catalog.coverage=[{...base,coverage:rectangle([-180,-85,180,85]),hosted:[]}];
    const now=vi.spyOn(Date,'now').mockReturnValue(100000);
    let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
    let recovering=false;
    const fetcher=vi.fn(async(url:URL|RequestInfo)=>{
      if(!recovering)throw new TypeError('offline');
      await gate;
      return new Response(await png(Number(new URL(String(url)).searchParams.get('bbox')!.split(',')[0])<0?100:200),{headers:{'content-type':'image/png'}});
    });
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch});
    await expect(service.tile('ortofotos',catalog.catalogVersion,3,2,3)).rejects.toMatchObject({code:'provider_transport_failed'});
    now.mockReturnValue(161000);recovering=true;
    const left=service.tile('ortofotos',catalog.catalogVersion,3,2,3),right=service.tile('ortofotos',catalog.catalogVersion,3,5,3);
    await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(3));release();
    const pixels=await Promise.all([left,right].map(async pending=>sharp(await pending).raw().toBuffer()));
    expect(pixels.map(p=>p[0])).toEqual([100,200]);expect(fetcher).toHaveBeenCalledTimes(3);
    expect(service.providerHealth()).toEqual({});
  });
  it('a healthy neighbor neither waits for the failed tile cooldown nor clears its failure',async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    catalog.coverage=[{...base,coverage:rectangle([-180,-85,180,85]),hosted:[]}];
    const fetcher=vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockImplementation(async()=>new Response(await png(90),{headers:{'content-type':'image/png'}}));
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher});
    await expect(service.browserTile('ortofotos',catalog.catalogVersion,3,2,3)).rejects.toMatchObject({diagnostics:{tile:[3,2,3],failures:[{sourceId:base.sourceId,sourceVersion:base.sourceVersion,reason:'provider_transport_failed'}]}});
    await expect(service.browserTile('ortofotos',catalog.catalogVersion,3,5,3)).resolves.toMatchObject({complete:true});
    expect(service.providerHealth()[base.sourceId]).toBeDefined();expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(service.browserTile('ortofotos',catalog.catalogVersion,3,2,3)).rejects.toMatchObject({code:'provider_transport_failed'});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('bounds diagnostic headers even with maximum-length source metadata',()=>{
    const header=imageryDiagnosticsHeader({policy:'resolution-first-v1',tile:[3,2,3],localPublicationRevision:'1',retryAfterSeconds:60,
      failures:Array.from({length:30},()=>({sourceId:'x'.repeat(240),sourceVersion:'v'.repeat(240),reason:'failed'})),contributions:['source'],
      notices:Array.from({length:30},()=>({sourceId:'n'.repeat(240),sourceVersion:'v'.repeat(240),reason:'subpixel_coverage' as const}))});
    expect(header.length).toBeLessThanOrEqual(3500);expect(JSON.parse(decodeURIComponent(header)).truncated).toBe(true);
  });
  it.each([
    [()=>Promise.reject(new TypeError('TLS',{cause:{code:'CERT_HAS_EXPIRED'}})),'provider_tls_failed'],
    [()=>Promise.resolve(new Response('<ServiceException/>',{headers:{'content-type':'text/xml'}})),'provider_wms_exception'],
    [()=>Promise.resolve(new Response('invalid image',{headers:{'content-type':'image/png'}})),'provider_image_decode_failed'],
  ])('distinguishes transport, WMS and decode failures (%#)',async(fetcher,code)=>{
    const catalog=nationalMapCatalog(old);catalog.coverage=[{...nationalCoverageSeed()[0]!,coverage:rectangle(bounds),hosted:[]}];
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch});
    await expect(service.tile('ortofotos',catalog.catalogVersion,...coords)).rejects.toMatchObject({code});
  });
  it("publishes all territories with zero places and honest island availability",()=>{
    const catalog=nationalMapCatalog(old);
    expect(catalog.schemaVersion).toBe(4);
    expect(new Set(catalog.coverage.map(s=>s.territory))).toEqual(new Set(["MAINLAND","MADEIRA","AZORES"]));
    const islandImagery=catalog.coverage.filter(s=>s.territory==="AZORES"&&s.product==="ORTHOPHOTO");
    expect(islandImagery).toHaveLength(9);
    expect(islandImagery.every(s=>s.state==="READY"&&s.online?.spatialReference==="CRS:84"&&s.rights.useRestrictions.includes("NON_COMMERCIAL"))).toBe(true);
    expect(catalog.coverage.some(s=>s.territory==="AZORES"&&s.product==="VECTOR"&&s.state==="READY")).toBe(true);
    expect(catalog.sources.find(s=>s.sourceId==="ortofotos")).toMatchObject({kind:"XYZ_RASTER",mosaic:true});
  });
  it("delivers imagery at every island through the national mosaic",async()=>{
    const catalog=nationalMapCatalog(old),bytes=await png(150);
    const locations=[["sma",-25.145,36.956],["flo",-31.1275,39.4555],["sjo",-28.205,38.684],
      ["gra",-28.006,39.087],["fai",-28.627,38.534],["cor",-31.112,39.670],["pic",-28.529,38.532],
      ["ter",-27.218,38.655],["smg",-25.668,37.742]] as const;
    const fetcher=vi.fn(async()=>new Response(Buffer.from(bytes),{headers:{"content-type":"image/png"}}));
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch});
    for(const [code,lon,lat] of locations) {
      const z=17,x=Math.floor((lon+180)/360*2**z),y=Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z);
      const pixels=await sharp(await service.tile("ortofotos",catalog.catalogVersion,z,x,y)).ensureAlpha().raw().toBuffer();
      expect(pixels[3],code).toBe(255);
      const request=fetcher.mock.calls.at(-1) as unknown as [URL];
      expect(request[0].pathname).toContain(`/qgisserver/${code}/orto2024/`);
      expect(request[0].searchParams.get("crs")).toBe("CRS:84");
      expect(request[0].searchParams.get("bbox")).toBe(tileBounds(z,x,y).join(","));
    }
    expect(fetcher).toHaveBeenCalledTimes(9);
    expect(catalog.coverage.find(s=>s.sourceId==="azores-smg-ortofotos-2024")).toMatchObject({
      acquiredAt:null,datePrecision:"UNKNOWN",title:expect.stringContaining("2021"),
      online:{layers:"ortofotomapa_2024_smg,ortofotomapa_2021_fogo"}});
  });
  it("orders finer native coverage before newer coverage, then resolves equal resolution by date",()=>{
    const a={...nationalCoverageSeed()[0]!,coverage:rectangle(bounds)};
    const b={...a,sourceId:"older",acquiredAt:"2024-01-01T00:00:00.000Z",resolutionMetres:0.01};
    const c={...a,sourceId:"finer",resolutionMetres:0.1};
    expect(coverageAtTile([a,b,c],...coords).map(s=>s.sourceId)).toEqual(["older","finer",a.sourceId]);
    expect(coverageAtTile([{...a,state:"UNAVAILABLE"}],...coords)).toEqual([]);
  });
  it("mosaics partial coverage and keeps revision-bound cache hits independent of providers",async()=>{
    const catalog=nationalMapCatalog(old),base=nationalCoverageSeed()[0]!;
    const split=(bounds[0]+bounds[2])/2;
    catalog.coverage=[{...base,coverage:rectangle([bounds[0],bounds[1],split,bounds[3]]),hosted:[]},
      {...base,sourceId:"older",acquiredAt:"2024-01-01T00:00:00.000Z",coverage:rectangle(bounds),hosted:[],online:{...base.online!,layers:"older"}}];
    const newer=await png(220),older=await png(40);
    const fetcher=vi.fn(async(url:URL|RequestInfo)=>new Response(Buffer.from(String(url).includes("layers=older")?older:newer),{headers:{"content-type":"image/png"}}));
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch});
    const tile=await service.tile("ortofotos",catalog.catalogVersion,...coords);
    const pixels=await sharp(tile).raw().toBuffer();
    expect(pixels[(100*256+32)*4]).toBe(220);expect(pixels[(100*256+224)*4]).toBe(40);
    expect(await service.tile("ortofotos",catalog.catalogVersion,...coords)).toEqual(tile);expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(service.tile("ortofotos","another-revision",...coords)).rejects.toMatchObject({status:409});
  });
  it("returns an upstream failure and does not cache a false empty tile",async()=>{
    const catalog=nationalMapCatalog(old);catalog.coverage=[{...nationalCoverageSeed()[0]!,coverage:rectangle(bounds),hosted:[]}];
    const cache={get:vi.fn(async()=>undefined),put:vi.fn(async()=>{})};
    const service=new NationalTileService(catalog,cache,{fetch:vi.fn(async()=>new Response("denied",{status:403})) as typeof fetch});
    await expect(service.tile("ortofotos",catalog.catalogVersion,...coords)).rejects.toMatchObject({code:"provider_http_403"});
    expect(cache.put).not.toHaveBeenCalled();expect(service.providerHealth()[catalog.coverage[0]!.sourceId]?.failure).toBe("provider_http_403");
  });
  it("queues a viewport burst while limiting concurrent renders and sharing duplicate requests",async()=>{
    const catalog=nationalMapCatalog(old);
    catalog.coverage=[{...nationalCoverageSeed()[0]!,coverage:rectangle([-180,-85,180,85]),hosted:[]}];
    const bytes=await png(100);let active=0,peak=0,release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const fetcher=vi.fn(async()=>{active++;peak=Math.max(peak,active);await gate;active--;
      return new Response(Buffer.from(bytes),{headers:{"content-type":"image/png"}});});
    const service=new NationalTileService(catalog,memory(),{fetch:fetcher as typeof fetch});
    const requests=Array.from({length:32},(_,i)=>service.tile("ortofotos",catalog.catalogVersion,8,115+i%8,90+Math.floor(i/8)));
    requests.push(service.tile("ortofotos",catalog.catalogVersion,8,115,90));
    const settled=Promise.allSettled(requests);
    try {await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(4));}finally{release();}
    const results=await settled;
    expect(results.filter(r=>r.status==="rejected")).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(32);expect(peak).toBeLessThanOrEqual(4);
    expect(results[0]).toEqual(results[32]);
  });
  it("keeps online imagery available when evictable cache storage is full or unavailable",async()=>{
    const catalog=nationalMapCatalog(old);catalog.coverage=[{...nationalCoverageSeed()[0]!,coverage:rectangle(bounds),hosted:[]}];
    const bytes=await png(100),cache={get:async()=>{throw new Error("cache unavailable");},put:async()=>{throw new Error("storage full");}};
    const service=new NationalTileService(catalog,cache,{fetch:vi.fn(async()=>new Response(Buffer.from(bytes),{headers:{"content-type":"image/png"}})) as typeof fetch});
    expect((await sharp(await service.tile("ortofotos",catalog.catalogVersion,...coords)).metadata()).width).toBe(256);
  });
  it("returns pixels and shares them while a bounded single cache writer is blocked",async()=>{
    const catalog=nationalMapCatalog(old);catalog.coverage=[{...nationalCoverageSeed()[0]!,coverage:rectangle([-180,-85,180,85]),hosted:[]}];
    const bytes=await png(100);let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const cache={get:vi.fn(async()=>undefined),put:vi.fn(async()=>gate)};
    const fetcher=vi.fn(async()=>new Response(Buffer.from(bytes),{headers:{"content-type":"image/png"}}));
    const service=new NationalTileService(catalog,cache,{fetch:fetcher as typeof fetch});
    try {
      const results=await Promise.all(Array.from({length:80},(_,i)=>service.tile("ortofotos",catalog.catalogVersion,8,80+i,90)));
      expect(results.every(b=>b.length>0)).toBe(true);expect(cache.put).toHaveBeenCalledTimes(1);
      expect(await service.tile("ortofotos",catalog.catalogVersion,8,80,90)).toEqual(results[0]);
      expect(fetcher).toHaveBeenCalledTimes(80);
    } finally {release();}
    await vi.waitFor(()=>expect(cache.put.mock.calls.length).toBe(64));
  },15_000);
  it("supports correct WMS axis order and rejects caller-controlled upstreams",()=>{
    const source=nationalCoverageSeed()[0]!.online!;
    expect(wmsRequest({...source,spatialReference:"EPSG:4326"},...coords).searchParams.get("bbox")).toBe([bounds[1],bounds[0],bounds[3],bounds[2]].join(","));
    expect(wmsRequest({...source,spatialReference:"CRS:84"},...coords).searchParams.get("bbox")).toBe(bounds.join(","));
    expect(()=>wmsRequest({...source,baseUrl:"https://127.0.0.1/private"},...coords)).toThrow("provider_not_approved");
    expect(()=>tileBounds(4,16,0)).toThrow();
  });
  it("reprojects geographic pixel rows into Web Mercator rather than stretching the image",async()=>{
    const input=Buffer.alloc(256*256*4);
    for(let row=0;row<256;row++)for(let col=0;col<256;col++){input[(row*256+col)*4]=row;input[(row*256+col)*4+3]=255;}
    const image=await sharp(input,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
    const projected=await reprojectWms(image,"CRS:84",2,1,1);
    expect(projected[(128*256+100)*4]).toBeLessThan(128);
    expect(await reprojectWms(image,"EPSG:3857",2,1,1)).toEqual(input);
  },15_000);
  it("rejects DSM, coarse data and unknown height references for cliff detection",()=>{
    const seed=nationalCoverageSeed()[0]!;
    for(const patch of [{product:"DSM"},{product:"DTM",resolutionMetres:30},{product:"DTM",verticalDatum:null}]) {
      expect(RockdevCoverageV4Schema.safeParse({...seed,verticalDatum:"EGM2008",detectorEligible:true,...patch}).success).toBe(false);
    }
    expect(RockdevCoverageV4Schema.safeParse({...seed,product:"DTM",verticalDatum:"CASCAIS_HEIGHT",detectorEligible:true}).success).toBe(true);
  });
});
