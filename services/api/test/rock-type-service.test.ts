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
});
