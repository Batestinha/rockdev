import {afterEach,expect,it,vi} from 'vitest';
import sharp from 'sharp';
import {LnegLocationService,importAuditedFeature} from '../src/rockdev/lneg-location-service.js';
import {lnegCoverage} from '../src/rockdev/lneg-ogc-coverage.js';
import {PublishedRasterReader} from '@topomare/rockdev-map-delivery';

const polygon=(west:number,east:number)=>({type:'Polygon' as const,
  coordinates:[[[west,0],[east,0],[east,1],[west,1],[west,0]]]});
const row=(id:string,scale:50000|200000,footprint:ReturnType<typeof polygon>)=>({id,
  scale_denominator:scale,footprint,metadata:{title:id,sourcePage:'https://geoportal.lneg.pt/map'},
  printed_legends:[{}],revision:'12'});
afterEach(()=>vi.restoreAllMocks());

it('retries transient OGC import timeouts within a fixed bound',async()=>{
  const coverage=vi.spyOn(lnegCoverage,'outline')
    .mockRejectedValueOnce(new DOMException('timed out','TimeoutError'))
    .mockRejectedValueOnce(Error('LNEG OGC API returned 503'))
    .mockResolvedValueOnce({name:'Unit',geometry:polygon(0,1)});
  const delays:number[]=[];
  const result=await importAuditedFeature(50000,'2944',
    async ms=>{delays.push(ms);});
  expect(result.name).toBe('Unit');
  expect(delays).toEqual([500,1000]);
  expect(coverage).toHaveBeenCalledTimes(3);
  expect(coverage).toHaveBeenCalledWith('cgp50k-prt-lneg-en-50k-lithology','2944');
});

it('does not retry a permanent OGC import error',async()=>{
  const coverage=vi.spyOn(lnegCoverage,'outline').mockRejectedValue(Error('LNEG OGC API returned 400'));
  const delay=vi.fn(async()=>undefined);
  await expect(importAuditedFeature(50000,'2944',delay))
    .rejects.toThrow(/400/);
  expect(coverage).toHaveBeenCalledTimes(1);
  expect(delay).not.toHaveBeenCalled();
});

it('renders an unavailable release transparently without waiting on live LNEG',async()=>{
  const coverage=vi.spyOn(lnegCoverage,'forBounds').mockRejectedValue(Error('LNEG is unavailable'));
  const query=vi.fn(async()=>{throw Error('A missing release must not read map rows');});
  const tile=await new LnegLocationService({query} as never).tile('0',13,3928,3111);
  const {data,info}=await sharp(tile).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  expect([info.width,info.height,info.channels]).toEqual([256,256,4]);
  expect(data.some((_,index)=>index%4===3&&data[index]!==0)).toBe(false);
  expect(coverage).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

it('renders an imported release from retained official pixels without an OGC round trip',async()=>{
  const coverage=vi.spyOn(lnegCoverage,'forBounds').mockRejectedValue(Error('Upstream unavailable'));
  const fine=Buffer.alloc(256*256*4),coarse=Buffer.alloc(256*256*4);
  for(let pixel=0;pixel<256*256;pixel++){
    const offset=pixel*4;
    if(pixel%256<128){fine[offset]=220;fine[offset+3]=255;}
    coarse[offset+1]=180;coarse[offset+3]=255;
  }
  const read=vi.spyOn(PublishedRasterReader.prototype,'artifactPixels').mockImplementation(async artifact=>
    artifact.sha256==='a'.repeat(64)?fine:coarse);
  const tiles=(sha256:string)=>({minimumZoom:8,maximumZoom:15,artifact:{sha256}});
  const query=vi.fn(async()=>({rows:[
    {id:'fine',scale_denominator:50000,tiles:tiles('a'.repeat(64))},
    {id:'coarse',scale_denominator:200000,tiles:tiles('b'.repeat(64))},
  ]}));
  const service=new LnegLocationService({query} as never);
  const {data,info}=await sharp(await service.tile('12',13,3928,3111)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  expect([info.width,info.height,info.channels]).toEqual([256,256,4]);
  expect([...data.subarray((10*256+10)*4,(10*256+10)*4+4)]).toEqual([220,0,0,255]);
  expect([...data.subarray((10*256+200)*4,(10*256+200)*4+4)]).toEqual([0,180,0,255]);
  expect(query.mock.calls).toHaveLength(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(coverage).not.toHaveBeenCalled();
});

it('keeps a gap transparent when no imported map covers its tile',async()=>{
  const coverage=vi.spyOn(lnegCoverage,'forBounds').mockRejectedValue(Error('Upstream unavailable'));
  const query=vi.fn(async()=>({rows:[]}));
  const {data}=await sharp(await new LnegLocationService({query} as never).tile('12',13,3928,3111))
    .ensureAlpha().raw().toBuffer({resolveWithObject:true});
  expect(data.some((value,index)=>index%4===3&&value!==0)).toBe(false);
  expect(coverage).not.toHaveBeenCalled();
});

it('lists retained maps in a broad viewport without a tile-budget error or OGC request',async()=>{
  const coverage=vi.spyOn(lnegCoverage,'forBounds').mockRejectedValue(Error('Upstream unavailable'));
  const query=vi.fn(async(sql:string)=>({rows:sql.includes('lneg_raster_control')?
    [{id:'22f42ff8-2c13-4d29-ad19-142d86e33f10',revision:'12'}]:
    [row('wide',50000,polygon(0,1))]}));
  const result=await new LnegLocationService({query} as never).legends({
    west:-18.76,south:36.5,east:-5.2,north:42.56,zoom:8,page:1,
  });
  expect(result.maps.map(map=>map.id)).toEqual(['wide']);
  expect(query.mock.calls).toHaveLength(2);
  expect(coverage).not.toHaveBeenCalled();
});

it('returns every matching fine map at a seam and never adds a coarser map',async()=>{
  vi.spyOn(lnegCoverage,'forPoint').mockResolvedValue({observedAt:'2026-09-24T12:00:00Z',scale:50000,
    features:[{unit:{collectionId:'cgp50k-prt-lneg-en-50k-lithology',featureId:'7',scale:50000,
      name:'Fine unit',lithology:'granite',age:null},geometry:polygon(0,1),bounds:[0,0,1,1]}]});
  const query=vi.fn(async(sql:string)=>({rows:sql.includes('lneg_raster_control')?[{id:'22f42ff8-2c13-4d29-ad19-142d86e33f10',revision:'12'}]:[
    row('west',50000,polygon(0,.5)),row('east',50000,polygon(.5,1)),row('coarse',200000,polygon(0,1))]}));
  const result=await new LnegLocationService({query} as never,{forPoint:lnegCoverage.forPoint.bind(lnegCoverage),outline:lnegCoverage.outline.bind(lnegCoverage)}).context({coordinates:[[.5,.5]]});
  expect(result.samples[0]).toMatchObject({selectedScale:50000,units:[{name:'Fine unit'}],
    maps:[{id:'west'},{id:'east'}]});
  expect(result.observedAt).toBe('2026-09-24T12:00:00Z');
});

it('surfaces a missing retained dataset without inferring absent finer coverage',async()=>{
  const provider=vi.spyOn(lnegCoverage,'forPoint');
  const query=vi.fn(async()=>({rows:[]}));
  await expect(new LnegLocationService({query} as never).context({coordinates:[[.5,.5]]}))
    .rejects.toThrow(/complete geology data release/);
  expect(provider).not.toHaveBeenCalled();
});
