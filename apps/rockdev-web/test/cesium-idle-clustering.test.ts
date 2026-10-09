import {afterEach,describe,expect,it,vi} from 'vitest';
import {Event as CesiumEvent} from 'cesium';
import {deferCesiumClustering} from '../src/cesium-idle-clustering.js';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
function setup(){
  vi.useFakeTimers();vi.stubGlobal('window',new EventTarget());vi.stubGlobal('document',Object.assign(new EventTarget(),{hidden:false}));
  const viewer={canvas:new EventTarget(),useDefaultRenderLoop:true,isDestroyed:()=>false,
    camera:{changed:new CesiumEvent(),moveStart:new CesiumEvent(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0},
    scene:{postUpdate:new CesiumEvent(),requestRender:vi.fn()}};
  const native=vi.fn(),cluster={_cluster:native as (amount?:number)=>void,_clusterDirty:false,show:true,enabled:true,
    _removeEventListener:viewer.camera.changed.addEventListener(native)};
  const remove=deferCesiumClustering(viewer as never,cluster as never);
  return {viewer,cluster,native,remove};
}
describe('idle native OSM decluttering',()=>{
  it('retains visible representatives through pointer motion and inertia, then recomputes once',async()=>{
    const {viewer,cluster,native,remove}=setup();viewer.canvas.dispatchEvent(new Event('pointerdown'));
    for(let i=0;i<100;i++){viewer.camera.changed.raiseEvent(.1);cluster._cluster();}
    expect(native).not.toHaveBeenCalled();expect(cluster.show&&cluster.enabled).toBe(true);
    viewer.camera.heading+=.1;viewer.scene.postUpdate.raiseEvent();window.dispatchEvent(new Event('pointerup'));
    await vi.advanceTimersByTimeAsync(299);expect(viewer.scene.requestRender).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(17);expect(cluster._clusterDirty).toBe(true);cluster._cluster();expect(native).toHaveBeenCalledOnce();
    expect(native).toHaveBeenCalledWith(undefined);remove();expect(cluster._cluster).toBe(native);
    expect(viewer.camera.changed.numberOfListeners).toBe(1);expect(viewer.scene.postUpdate.numberOfListeners).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not schedule while suspended, and cancels a pending idle pass on a fresh gesture',async()=>{
    const {viewer,cluster,native,remove}=setup();viewer.useDefaultRenderLoop=false;cluster._cluster();
    await vi.advanceTimersByTimeAsync(1000);expect(vi.getTimerCount()).toBe(0);
    viewer.useDefaultRenderLoop=true;viewer.scene.postUpdate.raiseEvent();
    viewer.canvas.dispatchEvent(new Event('pointerdown'));await vi.advanceTimersByTimeAsync(100);expect(native).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pointerup'));await vi.advanceTimersByTimeAsync(16);cluster._cluster();expect(native).toHaveBeenCalledOnce();
    remove();expect(vi.getTimerCount()).toBe(0);
  });
});
