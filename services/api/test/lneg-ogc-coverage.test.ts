import {describe,it,expect,vi} from 'vitest';
import {LnegOgcCoverage} from '../src/rockdev/lneg-ogc-coverage.js';

const polygon=(west:number,south:number,east:number,north:number)=>({type:'Polygon' as const,
  coordinates:[[[west,south],[east,south],[east,north],[west,north],[west,south]]]});
const feature=(id:number,geometry:ReturnType<typeof polygon>)=>({type:'Feature',id,geometry,
  properties:{siglnegcreator_geunit_featurename:`Unit ${id}`,siglnegcreator_geunit_representativelithology_label:'granite',
    siglnegcreator_geunit_series:'Jurassic'}});
const page=(features:unknown[],links:unknown[]=[])=>(JSON.stringify({type:'FeatureCollection',features,
  numberReturned:features.length,timeStamp:'2026-09-24T12:00:00Z',links}));
describe('LNEG OGC coverage',()=>{
  it('serves oversized geometry without keeping a settled promise in the cache',async()=>{
    const ring=Array.from({length:19000},(_,i)=>[i/19000,0]);ring.push([0,0]);
    const dense={type:'Polygon' as const,coordinates:[ring]};
    const request=vi.fn(async()=>new Response(page(Array.from({length:7},(_,i)=>feature(i,dense)))));
    const client=new LnegOgcCoverage(request as typeof fetch),bounds={west:0,south:0,east:1,north:1};
    const [first,duplicate]=await Promise.all([client.forBounds(bounds,50000),client.forBounds(bounds,50000)]);
    expect(first).toBe(duplicate);expect(first.features[0]?.geometry.coordinates[0]).toHaveLength(19001);
    expect(request).toHaveBeenCalledTimes(1);
    expect((await client.forBounds(bounds,50000)).features).toHaveLength(7);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('selects 50k, then 200k, then 1M by polygon at the point',async()=>{
    const request=vi.fn(async(input:URL)=>new Response(input.pathname.includes('50k-')?page([feature(50,polygon(0,0,1,1))]):
      input.pathname.includes('200k-')?page([feature(200,polygon(0,0,2,2))]):page([feature(1000,polygon(0,0,3,3))])));
    const client=new LnegOgcCoverage(request as typeof fetch);
    expect((await client.forPoint([.5,.5])).scale).toBe(50000);
    expect((await client.forPoint([1.5,1.5])).scale).toBe(200000);
    expect((await client.forPoint([2.5,2.5])).scale).toBe(1000000);
    expect((await client.forPoint([4,4])).scale).toBeNull();
    const first=await client.forPoint([.5,.5]);
    expect(first.features[0]?.unit).toMatchObject({collectionId:'cgp50k-prt-lneg-en-50k-lithology',featureId:'50',name:'Unit 50'});
  });
  it('preserves an upstream failure instead of falling back',async()=>{
    const request=vi.fn(async()=>new Response('failure',{status:503}));
    await expect(new LnegOgcCoverage(request as typeof fetch).forPoint([0,0])).rejects.toThrow(/503/);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('stops repeated coverage calls during an upstream outage, then probes again',async()=>{
    const clock=vi.spyOn(Date,'now').mockReturnValue(1000);
    const request=vi.fn().mockResolvedValueOnce(new Response('failure',{status:503}))
      .mockResolvedValue(new Response(page([feature(7,polygon(0,0,3,3))])));
    const client=new LnegOgcCoverage(request as typeof fetch);
    await expect(client.forBounds({west:0,south:0,east:1,north:1},50000)).rejects.toThrow(/503/);
    await expect(client.forBounds({west:1,south:1,east:2,north:2},50000))
      .rejects.toThrow(/temporarily unavailable/);
    expect(request).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(62000);
    await expect(client.forBounds({west:1,south:1,east:2,north:2},50000))
      .resolves.toMatchObject({features:[{unit:{featureId:'7'}}]});
    expect(request).toHaveBeenCalledTimes(2);
    clock.mockRestore();
  });
  it('rejects pagination to another host and shares successful coverage for five minutes',async()=>{
    const bad=vi.fn(async()=>new Response(page([], [{rel:'next',href:'https://example.org/items'}])));
    await expect(new LnegOgcCoverage(bad as typeof fetch).forPoint([0,0])).rejects.toThrow(/allowlist/);
    const good=vi.fn(async()=>new Response(page([feature(1,polygon(-1,-1,1,1))])));
    const client=new LnegOgcCoverage(good as typeof fetch);
    await client.forPoint([0,0]);await client.forPoint([0,0]);
    expect(good).toHaveBeenCalledTimes(1);
  });
  it('covers a wide viewport in bounded windows and deduplicates seam features',async()=>{
    const request=vi.fn(async(input:URL)=>{
      const bbox=input.searchParams.get('bbox')!.split(',').map(Number);
      expect(bbox[2]!-bbox[0]!).toBeLessThanOrEqual(2);
      expect(bbox[3]!-bbox[1]!).toBeLessThanOrEqual(2);
      return new Response(page([feature(7,polygon(0,0,5,1))]));
    });
    const coverage=await new LnegOgcCoverage(request as typeof fetch).forBounds({west:0,south:0,east:5,north:1},50000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(coverage.features).toHaveLength(1);
  });
  it('subdivides a dense OGC window without interpreting a response bound as absent coverage',async()=>{
    const request=vi.fn(async(input:URL)=>{
      const [west,,east]=input.searchParams.get('bbox')!.split(',').map(Number);
      if(east!-west!>.25)return new Response('',{headers:{'content-length':String(8*1024**2+1)}});
      return new Response(page([feature(7,polygon(0,0,1,1))]));
    });
    const coverage=await new LnegOgcCoverage(request as typeof fetch)
      .forBounds({west:0,south:0,east:1,north:.2},50000);
    expect(request.mock.calls.length).toBeGreaterThan(1);
    expect(coverage.features.map(f=>f.unit.featureId)).toEqual(['7']);
  });
  it('bounds a requested feature outline and checks its identity',async()=>{
    const request=vi.fn(async()=>new Response(JSON.stringify(feature(7,polygon(0,0,1,1)))));
    const client=new LnegOgcCoverage(request as typeof fetch);
    await expect(client.outline('cgp50k-prt-lneg-en-50k-lithology','7')).resolves.toMatchObject({name:'Unit 7'});
    await expect(client.outline('cgp50k-prt-lneg-en-50k-lithology','8')).rejects.toThrow(/identity/);
    await expect(client.outline('unknown','7')).rejects.toThrow(/Unknown/);
  });
});
