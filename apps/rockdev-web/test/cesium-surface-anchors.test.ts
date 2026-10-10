import {afterEach,describe,expect,it,vi} from 'vitest';
import {Event as CesiumEvent,Cartographic,JulianDate} from 'cesium';
import {CesiumSurfaceAnchors} from '../src/cesium-surface-anchors.js';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
function setup(){
  vi.useFakeTimers();vi.stubGlobal('document',{hidden:false});
  const getHeight=vi.fn(()=>125 as number|undefined),requestRender=vi.fn();
  const viewer={isDestroyed:()=>false,useDefaultRenderLoop:true,scene:{getHeight,requestRender,postUpdate:new CesiumEvent()},
    camera:{moveStart:new CesiumEvent(),moveEnd:new CesiumEvent(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0}};
  return {anchors:new CesiumSurfaceAnchors(viewer as never,getHeight),viewer,getHeight,requestRender};
}
describe('bounded symbol surface anchoring',()=>{
  it('shares each location between a marker and all label glyphs, without clamping callbacks',async()=>{
    const {anchors,getHeight}=setup();anchors.begin('osm');
    const first=anchors.at([-9,39]);for(let i=0;i<1000;i++)expect(anchors.at([-9,39]).position).toBe(first.position);
    anchors.end();expect(first.position.getValue(JulianDate.now())).toBeUndefined();await vi.advanceTimersByTimeAsync(32);
    expect(getHeight).toHaveBeenCalledOnce();
    expect(Cartographic.fromCartesian(first.position.getValue(JulianDate.now())!).height).toBeCloseTo(125);anchors.destroy();
  });
  it('samples at most two locations per idle task and never during pan, rotation or inertia',async()=>{
    const {anchors,viewer,getHeight}=setup();anchors.begin('osm');
    for(let i=0;i<100;i++)anchors.at([-9+i*.001,39]);anchors.end();
    await vi.advanceTimersByTimeAsync(32);expect(getHeight).toHaveBeenCalledTimes(2);
    for(let i=0;i<300;i++){viewer.camera.positionWC.x++;viewer.scene.postUpdate.raiseEvent();await vi.advanceTimersByTimeAsync(100);}
    expect(getHeight).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(232);expect(getHeight).toHaveBeenCalledTimes(4);
    anchors.destroy();expect(vi.getTimerCount()).toBe(0);
  });
  it('drops removed sources, shares retained owners and suspends hidden maps',async()=>{
    const {anchors,viewer,getHeight}=setup();anchors.begin('workspace');anchors.at([-9,39]);anchors.end();
    anchors.begin('osm');anchors.at([-9,39]);anchors.at([-9.1,39]);anchors.end();
    anchors.begin('osm');anchors.end();viewer.useDefaultRenderLoop=false;
    await vi.advanceTimersByTimeAsync(1000);expect(getHeight).not.toHaveBeenCalled();
    viewer.useDefaultRenderLoop=true;anchors.setActive(true);await vi.advanceTimersByTimeAsync(32);expect(getHeight).toHaveBeenCalledOnce();
    anchors.refine();anchors.setActive(false);expect(vi.getTimerCount()).toBe(0);
    anchors.destroy();expect(viewer.camera.moveStart.numberOfListeners+viewer.camera.moveEnd.numberOfListeners).toBe(0);
  });
  it('hides unavailable/coarse surface anchors and resamples when tiles refine',async()=>{
    const {anchors,getHeight}=setup();getHeight.mockReturnValue(-30000);
    anchors.begin('osm');const anchor=anchors.at([-9,39]);anchors.end();await vi.advanceTimersByTimeAsync(32);
    expect(anchor.position.getValue(JulianDate.now())).toBeUndefined();getHeight.mockReturnValue(300);anchors.refine();
    await vi.advanceTimersByTimeAsync(32);
    expect(Cartographic.fromCartesian(anchor.position.getValue(JulianDate.now())!).height).toBeCloseTo(300);anchors.destroy();
  });
});
