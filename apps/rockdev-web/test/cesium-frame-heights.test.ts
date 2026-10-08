import {describe,expect,it,vi} from 'vitest';
import {Cartographic,Event,type Cesium3DTileset} from 'cesium';
import {shareCesiumFrameHeights} from '../src/cesium-frame-heights.js';

function setup(){
  const original=vi.fn(()=>100 as number|undefined);
  const tiles:{getHeight:Cesium3DTileset['getHeight'];isDestroyed:()=>boolean}={getHeight:original,isDestroyed:()=>false};
  const scene={preUpdate:new Event(),preRender:new Event(),postRender:new Event()};
  const dispose=shareCesiumFrameHeights(tiles as never,scene as never);
  const query=(point=new Cartographic(1,2,0),target=scene)=>tiles.getHeight(point as never,target as never);
  return {original,tiles,scene,dispose,query};
}
describe('frame-local Cesium surface query sharing',()=>{
  it('does one mesh scan for hundreds of glyph queries at the same point',()=>{
    const {query,original,dispose}=setup();
    for(let i=0;i<500;i++)expect(query()).toBe(100);
    expect(original).toHaveBeenCalledOnce();dispose();
  });
  it('does not quantize positions or conflate different heights',()=>{
    const {query,original,dispose}=setup();
    query();query(new Cartographic(1+1e-12,2,0));query(new Cartographic(1,2,1));
    expect(original).toHaveBeenCalledTimes(3);dispose();
  });
  it('resamples across every scene phase so refinement and collisions stay current',()=>{
    const {query,original,scene,dispose}=setup();query();
    for(const event of [scene.preUpdate,scene.preRender,scene.postRender]){
      original.mockReturnValueOnce(200);event.raiseEvent();expect(query()).toBe(200);expect(query()).toBe(200);
    }
    expect(original).toHaveBeenCalledTimes(4);dispose();
  });
  it('shares missing heights only within a phase, and restores method/listeners',()=>{
    const {query,original,scene,tiles,dispose}=setup();original.mockReturnValue(undefined);
    expect(query()).toBeUndefined();expect(query()).toBeUndefined();expect(original).toHaveBeenCalledOnce();
    original.mockReturnValue(125);scene.preRender.raiseEvent();expect(query()).toBe(125);
    dispose();expect(tiles.getHeight).toBe(original);
    expect(scene.preUpdate.numberOfListeners+scene.preRender.numberOfListeners+scene.postRender.numberOfListeners).toBe(0);
  });
  it('bounds the cache and never shares results with a different scene',()=>{
    const {query,original,dispose}=setup();
    for(let i=0;i<5000;i++)query(new Cartographic(i,2,0));
    query(new Cartographic(4999,2,0));expect(original).toHaveBeenCalledTimes(5001);
    query(undefined,{} as never);query(undefined,{} as never);expect(original).toHaveBeenCalledTimes(5003);dispose();
  });
});
