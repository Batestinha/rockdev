import {afterEach,expect,it,vi} from 'vitest';
import {LnegLocationService,importAuditedFeature} from '../src/rockdev/lneg-location-service.js';
import {lnegCoverage} from '../src/rockdev/lneg-ogc-coverage.js';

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

it('binds the existing toggle to the active geological vector release',async()=>{
  const query=vi.fn(async(_sql:string)=>({rows:[{revision:'23'}]}));
  const layer=await new LnegLocationService({query} as never).layer();
  expect(layer).toMatchObject({id:'lneg-geological-sheets',revision:'23',vectorSourceLayer:'units',availability:'READY'});
  expect(layer.tiles).toContain('revision=23&format=vector');
  expect(query.mock.calls[0]![0]).toContain('geology_data_activations');
  expect(layer.provider?.note).not.toContain('Raster pixels');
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
