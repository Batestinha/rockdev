import {describe,it,expect,vi} from 'vitest';
import sharp from 'sharp';
import {RockTypeService} from '../src/rockdev/rock-type-service.js';
import type {CoverageFeature} from '../src/rockdev/lneg-ogc-coverage.js';
const geometry:CoverageFeature['geometry']={type:'Polygon',coordinates:[[[0,-1.5],[1.5,-1.5],[1.5,.1],[0,.1],[0,-1.5]]]};
const feature:CoverageFeature={unit:{collectionId:'official-test-50k',featureId:'a',scale:50000,name:'Calcários e arenitos',lithology:'limestone',age:null},geometry,bounds:[0,-1.5,1.5,.1]};
describe('rock-type tile source',()=>{
  it('produces a bounded validated index with every named constituent and coalesces requests',async()=>{
    const forBounds=vi.fn(async(_bounds:unknown,scale:number)=>({observedAt:'2026-09-29T00:00:00Z',features:scale===50000?[feature]:[]}));
    const service=new RockTypeService({forBounds});
    const [a,b]=await Promise.all([service.tile({z:8,x:128,y:128}),service.tile({z:8,x:128,y:128})]);
    expect(a).toEqual(b);expect(forBounds).toHaveBeenCalledTimes(3);expect(a.dictionary[0]!.typeIds).toEqual(expect.arrayContaining(['limestone','sandstone']));
    const pixels=await sharp(Buffer.from(a.indexPng,'base64')).ensureAlpha().raw().toBuffer();expect(pixels[0]).toBe(1);expect(pixels[1]).toBe(0);expect(pixels[3]).toBe(255);
    await service.tile({z:8,x:128,y:128});expect(forBounds).toHaveBeenCalledTimes(3);
  });
  it('does not use coarse coverage when the finer provider fails or cache failed results',async()=>{
    let fail=true;
    const forBounds=vi.fn(async(_bounds:unknown,scale:number)=>{if(fail&&scale===50000)throw Error('provider timeout');return {observedAt:'2026-09-29T00:00:00Z',features:[]};});
    const service=new RockTypeService({forBounds});await expect(service.tile({z:8,x:128,y:128})).rejects.toThrow('provider timeout');
    fail=false;expect((await service.tile({z:8,x:128,y:128})).dictionary).toEqual([]);expect(forBounds).toHaveBeenCalledTimes(6);
    await expect(service.tile({z:8,x:256,y:128})).rejects.toThrow();
  });
  it('shares adjacent detail tiles without opening duplicate source queries',async()=>{
    const forBounds=vi.fn(async(_bounds:unknown,scale:number)=>({observedAt:'2026-09-29T00:00:00Z',features:scale===50000?[feature]:[]}));
    const service=new RockTypeService({forBounds});
    const [a,b]=await Promise.all([service.tile({z:14,x:8192,y:8192}),service.tile({z:14,x:8193,y:8192})]);
    expect(forBounds).toHaveBeenCalledTimes(3);
    expect(a.dictionary).not.toHaveLength(0);expect(b.dictionary).not.toHaveLength(0);
    expect(a.x).toBe(8192);expect(b.x).toBe(8193);
    const bounds=forBounds.mock.calls[0]![0] as {west:number;east:number};
    expect(bounds.east-bounds.west).toBeCloseTo(360/2**11);
  });
  it('limits distinct source windows to three simultaneous provider reads',async()=>{
    let active=0,maximum=0;
    const forBounds=vi.fn(async()=>{active++;maximum=Math.max(maximum,active);
      await new Promise(resolve=>setTimeout(resolve,5));active--;
      return {observedAt:'2026-09-29T00:00:00Z',features:[]};});
    const service=new RockTypeService({forBounds});
    await Promise.all([service.tile({z:14,x:8192,y:8192}),service.tile({z:14,x:8200,y:8192})]);
    expect(forBounds).toHaveBeenCalledTimes(6);expect(maximum).toBe(3);
  });
  it('releases dense source geometry while panning and reloads an evicted window correctly',async()=>{
    // Full upstream polygons can be much larger than the visible tile. Six
    // windows remain below the old 128-entry limit but exceed the heap budget.
    const dense:CoverageFeature={...feature,bounds:[100,0,101,1],geometry:{type:'Polygon',
      coordinates:[Array.from({length:32000},(_,i)=>[100+i/32000,0])]}};
    const forBounds=vi.fn(async(_bounds:unknown,scale:number)=>({observedAt:'2026-09-29T00:00:00Z',features:scale===1000000?[dense]:[]}));
    const service=new RockTypeService({forBounds});
    for(let window=0;window<6;window++)await service.tile({z:14,x:8192+window*8,y:8192});
    expect(forBounds).toHaveBeenCalledTimes(18);
    // A new detail tile in the first window must not reuse its retained polygon.
    expect((await service.tile({z:14,x:8193,y:8192})).dictionary).toEqual([]);
    expect(forBounds).toHaveBeenCalledTimes(21);
    await service.tile({z:14,x:8194,y:8192});expect(forBounds).toHaveBeenCalledTimes(21);
  });
});
