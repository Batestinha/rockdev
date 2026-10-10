import {describe,expect,it,vi} from 'vitest';
import {Cartesian2,Cartesian3,Ray,SceneMode} from 'cesium';
import {attachCesiumCameraSurface} from '../src/cesium-camera-surface.js';

function setup(){
  const point=new Cartesian2(20,30),surface=new Cartesian3(10,20,30),depthResult=new Cartesian3(11,22,33);
  const depth=vi.fn(()=>depthResult),pick=vi.fn(()=>surface),ray=new Ray();
  const scene={mode:SceneMode.SCENE3D,verticalExaggeration:1,pickPositionWorldCoordinates:depth,
    screenSpaceCameraController:{update:()=>{}}};
  const update=vi.fn(()=>scene.pickPositionWorldCoordinates());scene.screenSpaceCameraController.update=update;
  const viewer={scene,camera:{getPickRay:vi.fn(()=>ray)}};
  const dispose=attachCesiumCameraSurface(viewer as never,pick);
  return {point,surface,depthResult,depth,pick,scene,update,viewer,dispose,ray};
}
describe('exact camera-only surface picks',()=>{
  it('uses the native mesh ray only inside controller updates, retaining editing depth picks',()=>{
    const f=setup();expect(f.scene.pickPositionWorldCoordinates()).toBe(f.depthResult);
    expect(f.scene.screenSpaceCameraController.update()).toBe(f.surface);
    expect(f.pick).toHaveBeenCalledWith(f.ray,f.scene,undefined);expect(f.depth).toHaveBeenCalledOnce();
    expect(f.dispose.stats).toEqual({queries:1,hits:1,fallbacks:0});f.dispose();
    expect(f.scene.pickPositionWorldCoordinates).toBe(f.depth);expect(f.scene.screenSpaceCameraController.update).toBe(f.update);
  });
  it('keeps native depth fallback for no mesh hit, nonfinite values and unsupported modes',()=>{
    const f=setup();f.pick.mockReturnValueOnce(undefined as never).mockReturnValueOnce(new Cartesian3(NaN,0,0));
    expect(f.scene.screenSpaceCameraController.update()).toBe(f.depthResult);
    expect(f.scene.screenSpaceCameraController.update()).toBe(f.depthResult);
    f.scene.verticalExaggeration=2;expect(f.scene.screenSpaceCameraController.update()).toBe(f.depthResult);
    f.scene.verticalExaggeration=1;f.scene.mode=SceneMode.SCENE2D;expect(f.scene.screenSpaceCameraController.update()).toBe(f.depthResult);
    expect(f.pick).toHaveBeenCalledTimes(2);expect(f.dispose.stats.fallbacks).toBe(2);f.dispose();
  });
  it('restores the camera-only guard after an exception',()=>{
    const f=setup();f.pick.mockImplementationOnce(()=>{throw Error('native mesh failure');});
    expect(()=>f.scene.screenSpaceCameraController.update()).toThrow('native mesh failure');
    expect(f.scene.pickPositionWorldCoordinates()).toBe(f.depthResult);f.dispose();
  });
  it('does not overwrite another owner on teardown',()=>{
    const f=setup(),other=vi.fn();f.scene.screenSpaceCameraController.update=other;f.dispose();
    expect(f.scene.screenSpaceCameraController.update).toBe(other);
  });
});
