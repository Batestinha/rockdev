import {afterEach,describe,expect,it,vi} from 'vitest';
import {Event} from 'cesium';
import {attachCesiumMotionQuality} from '../src/cesium-motion-quality.js';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
describe('bounded motion quality',()=>{
  it('does not mistake its own frustum resize for renewed camera motion',async()=>{
    vi.useFakeTimers();const win=new EventTarget();vi.stubGlobal('window',win);vi.stubGlobal('document',new EventTarget());
    const camera={moveStart:new Event(),moveEnd:new Event(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0};
    const viewer={camera,canvas:new EventTarget(),resolutionScale:1,isDestroyed:()=>false,scene:{requestRender:vi.fn(),postUpdate:new Event(),postRender:new Event()}};
    const remove=attachCesiumMotionQuality(viewer as never,{maximumScreenSpaceError:16} as never,false);
    camera.positionWC.x=1;camera.moveStart.raiseEvent();expect(viewer.resolutionScale).toBe(.35);
    // Even if native moveEnd never arrives, the physical pose settles.
    await vi.advanceTimersByTimeAsync(300);expect(viewer.resolutionScale).toBe(1);
    camera.moveStart.raiseEvent();expect(viewer.resolutionScale).toBe(1);
    camera.moveEnd.raiseEvent();await vi.advanceTimersByTimeAsync(1000);expect(viewer.resolutionScale).toBe(1);remove();
  });
  it.each([false,true])('restores full quality after inertia, without disabling collision (mobile=%s)',async mobile=>{
    vi.useFakeTimers();const win=new EventTarget(),doc=new EventTarget();vi.stubGlobal('window',win);vi.stubGlobal('document',doc);
    const viewer={canvas:new EventTarget(),camera:{moveStart:new Event(),moveEnd:new Event(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0},resolutionScale:1,
      isDestroyed:()=>false,scene:{requestRender:vi.fn(),postUpdate:new Event(),postRender:new Event(),screenSpaceCameraController:{enableCollisionDetection:true}}};
    const tiles={maximumScreenSpaceError:mobile?24:16,enableCollision:true,dynamicScreenSpaceError:false,foveatedScreenSpaceError:false};
    const remove=attachCesiumMotionQuality(viewer as never,tiles as never,mobile);
    viewer.canvas.dispatchEvent(new globalThis.Event('pointerdown'));expect(viewer.resolutionScale).toBe(1);
    win.dispatchEvent(new globalThis.Event('pointerup'));
    viewer.camera.positionWC.x=1;viewer.camera.moveStart.raiseEvent();expect(viewer.resolutionScale).toBe(mobile?.75:.35);expect(tiles.maximumScreenSpaceError).toBe(mobile?48:96);expect(tiles.dynamicScreenSpaceError).toBe(true);expect(tiles.foveatedScreenSpaceError).toBe(true);
    for(let i=0;i<10;i++){await vi.advanceTimersByTimeAsync(100);viewer.camera.heading+=.01;viewer.scene.postUpdate.raiseEvent();}
    expect(viewer.resolutionScale).toBe(mobile?.75:.35);
    await vi.advanceTimersByTimeAsync(299);expect(viewer.resolutionScale).toBe(mobile?.75:.35);
    viewer.camera.positionWC.x+=1;viewer.scene.postUpdate.raiseEvent();
    await vi.advanceTimersByTimeAsync(300);expect(viewer.resolutionScale).toBe(1);
    expect(tiles.maximumScreenSpaceError).toBe(mobile?24:16);expect(tiles.enableCollision).toBe(true);expect(tiles.dynamicScreenSpaceError).toBe(false);expect(tiles.foveatedScreenSpaceError).toBe(false);
    expect(viewer.scene.screenSpaceCameraController.enableCollisionDetection).toBe(true);
    remove();expect(vi.getTimerCount()).toBe(0);expect(viewer.camera.moveStart.numberOfListeners).toBe(0);expect(viewer.scene.postUpdate.numberOfListeners).toBe(0);expect(viewer.scene.postRender.numberOfListeners).toBe(0);
  });
});
