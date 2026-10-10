import {afterEach,describe,expect,it,vi} from 'vitest';
import {Event as CesiumEvent} from 'cesium';
import {CesiumIdleWork} from '../src/cesium-idle-work.js';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
function setup(){
  vi.useFakeTimers();vi.stubGlobal('window',new EventTarget());vi.stubGlobal('document',Object.assign(new EventTarget(),{hidden:false}));
  const viewer={canvas:new EventTarget(),isDestroyed:()=>false,useDefaultRenderLoop:true,
    scene:{postUpdate:new CesiumEvent()},camera:{moveStart:new CesiumEvent(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0}};
  return {viewer,idle:new CesiumIdleWork(viewer as never)};
}
describe('optional Cesium overlay work',()=>{
  it('yields a frame and waits for pointer gestures, physical motion and inertia',async()=>{
    const {viewer,idle}=setup(),done=vi.fn(),abort=new AbortController();
    viewer.canvas.dispatchEvent(new Event('pointerdown'));
    const work=idle.yield(abort.signal).then(done);await vi.advanceTimersByTimeAsync(200);expect(done).not.toHaveBeenCalled();
    viewer.camera.heading+=.1;viewer.scene.postUpdate.raiseEvent();window.dispatchEvent(new Event('pointerup'));
    await vi.advanceTimersByTimeAsync(299);expect(done).not.toHaveBeenCalled();
    viewer.camera.heading+=.1;viewer.scene.postUpdate.raiseEvent();await vi.advanceTimersByTimeAsync(300);
    await work;expect(done).toHaveBeenCalledOnce();idle.destroy();expect(vi.getTimerCount()).toBe(0);
  });
  it('suspends inactive renderers and cancels both delayed and suspended work',async()=>{
    const {idle}=setup(),abort=new AbortController();idle.setActive(false);
    const cancelled=idle.yield(abort.signal);const rejection=expect(cancelled).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(16);expect(vi.getTimerCount()).toBe(0);abort.abort();await rejection;
    const done=vi.fn(),resumed=idle.yield(new AbortController().signal).then(done);
    await vi.advanceTimersByTimeAsync(32);expect(done).not.toHaveBeenCalled();idle.setActive(true);await resumed;
    const destroyed=expect(idle.yield(new AbortController().signal)).rejects.toThrow();idle.destroy();await destroyed;
    expect(vi.getTimerCount()).toBe(0);
  });
});
