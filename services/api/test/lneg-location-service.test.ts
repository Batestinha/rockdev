import {afterEach,expect,it,vi} from 'vitest';
import sharp from 'sharp';
import {LnegLocationService,lnegAuditWindows,importCoverageWindow} from '../src/rockdev/lneg-location-service.js';
import {lnegCoverage} from '../src/rockdev/lneg-ogc-coverage.js';

const polygon=(west:number,east:number)=>({type:'Polygon' as const,
  coordinates:[[[west,0],[east,0],[east,1],[west,1],[west,0]]]});
const row=(id:string,scale:50000|200000,footprint:ReturnType<typeof polygon>)=>({id,
  scale_denominator:scale,footprint,metadata:{title:id,sourcePage:'https://geoportal.lneg.pt/map'},
  printed_legends:[{}],revision:'12'});
afterEach(()=>vi.restoreAllMocks());

it('queries the stable coverage-audit grid for a sheet whose tight OGC bbox returns zero features',()=>{
  const footprint={type:'Polygon' as const,coordinates:[[[-8.517250547,41.648723367],[-8.133124883,41.649367442],
    [-8.133126781,41.829434478],[-8.518326934,41.828786335],[-8.517250547,41.648723367]]]};
  expect(lnegAuditWindows(footprint,50000)).toContainEqual({west:-8.75,south:41.5,east:-8.5,north:41.75});
});

it('retries transient OGC import timeouts within a fixed bound',async()=>{
  const coverage=vi.spyOn(lnegCoverage,'forBounds')
    .mockRejectedValueOnce(new DOMException('timed out','TimeoutError'))
    .mockRejectedValueOnce(Error('LNEG OGC API returned 503'))
    .mockResolvedValueOnce({observedAt:'2026-09-26T17:00:00Z',features:[]});
  const delays:number[]=[];
  const result=await importCoverageWindow({west:-8.75,south:41.5,east:-8.5,north:41.75},50000,
    async ms=>{delays.push(ms);});
  expect(result.features).toEqual([]);
  expect(delays).toEqual([500,1000]);
  expect(coverage).toHaveBeenCalledTimes(3);
});

it('does not retry a permanent OGC import error',async()=>{
  const coverage=vi.spyOn(lnegCoverage,'forBounds').mockRejectedValue(Error('LNEG OGC API returned 400'));
  const delay=vi.fn(async()=>undefined);
  await expect(importCoverageWindow({west:-8.75,south:41.5,east:-8.5,north:41.75},50000,delay))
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
