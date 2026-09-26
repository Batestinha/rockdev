import {afterEach,expect,it,vi} from 'vitest';
import sharp from 'sharp';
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

it('returns every matching fine map at a seam and never adds a coarser map',async()=>{
  vi.spyOn(lnegCoverage,'forPoint').mockResolvedValue({observedAt:'2026-09-24T12:00:00Z',scale:50000,
    features:[{unit:{collectionId:'cgp50k-prt-lneg-en-50k-lithology',featureId:'7',scale:50000,
      name:'Fine unit',lithology:'granite',age:null},geometry:polygon(0,1),bounds:[0,0,1,1]}]});
  const query=vi.fn(async(sql:string)=>({rows:sql.includes('lneg_raster_control')?[{id:'22f42ff8-2c13-4d29-ad19-142d86e33f10',revision:'12'}]:[
    row('west',50000,polygon(0,.5)),row('east',50000,polygon(.5,1)),row('coarse',200000,polygon(0,1))]}));
  const result=await new LnegLocationService({query} as never).context({coordinates:[[.5,.5]]});
  expect(result.samples[0]).toMatchObject({selectedScale:50000,units:[{name:'Fine unit'}],
    maps:[{id:'west'},{id:'east'}]});
  expect(result.observedAt).toBe('2026-09-24T12:00:00Z');
});

it('surfaces an OGC error without inferring absent finer coverage',async()=>{
  vi.spyOn(lnegCoverage,'forPoint').mockRejectedValue(Error('LNEG OGC API returned 503'));
  const query=vi.fn(async()=>({rows:[]}));
  await expect(new LnegLocationService({query} as never).context({coordinates:[[.5,.5]]}))
    .rejects.toThrow(/503/);
});
