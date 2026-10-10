import {describe,expect,it,vi} from 'vitest';
import {Cartesian3,Cartographic,Event as CesiumEvent,HeadingPitchRange} from 'cesium';
import {attachCesiumCameraAnchor} from '../src/cesium-camera-anchor.js';

function setup(){
  let height:number|undefined=100,active=true;
  const postRender=new CesiumEvent(),canvas=new EventTarget(),lookAt=vi.fn(),corrected=vi.fn(),heightAt=vi.fn(()=>height);
  const viewer={canvas,isDestroyed:()=>false,scene:{postRender,requestRender:vi.fn()},camera:{lookAt,lookAtTransform:vi.fn()}};
  const anchor=attachCesiumCameraAnchor(viewer as never,heightAt,()=>active,corrected);
  const placement={target:Cartesian3.fromDegrees(-9.150000123456,38.750000123456,100),offset:new HeadingPitchRange(.2,-Math.PI/4,400)};
  anchor.set(placement);
  return {anchor,placement,canvas,postRender,lookAt,corrected,heightAt,setHeight:(n:number|undefined)=>{height=n;},setActive:(value:boolean)=>{active=value;}};
}
describe('geographic camera anchoring through terrain refinement',()=>{
  it('corrects terrain height without changing coordinates, bearing, pitch or physical range',()=>{
    const s=setup();s.postRender.raiseEvent();expect(s.lookAt).not.toHaveBeenCalled();
    s.setHeight(140);s.postRender.raiseEvent();expect(s.lookAt).toHaveBeenCalledOnce();
    const [target,offset]=s.lookAt.mock.calls[0]!,point=Cartographic.fromCartesian(target),original=Cartographic.fromCartesian(s.placement.target);
    expect(point.longitude).toBeCloseTo(original.longitude,12);expect(point.latitude).toBeCloseTo(original.latitude,12);
    expect(point.height).toBeCloseTo(140);expect(offset).toEqual(s.placement.offset);expect(s.corrected).toHaveBeenCalledOnce();
    s.postRender.raiseEvent();expect(s.lookAt).toHaveBeenCalledOnce();s.anchor.destroy();
  });
  for(const event of ['pointerdown','wheel','keydown'])it('stops all correction work before native '+event+' input',()=>{
    const s=setup();s.canvas.dispatchEvent(new Event(event));s.setHeight(180);s.postRender.raiseEvent();
    expect(s.heightAt).not.toHaveBeenCalled();expect(s.lookAt).not.toHaveBeenCalled();s.anchor.destroy();
  });
  it('ignores missing, coarse, nonfinite and sub-millimetre heights',()=>{
    const s=setup();for(const height of [undefined,NaN,-30000,11000,100.0001]){s.setHeight(height);s.postRender.raiseEvent();}
    expect(s.lookAt).not.toHaveBeenCalled();s.anchor.destroy();
  });
  it('suspends hidden maps and supports a fresh explicit camera request after input',()=>{
    const s=setup();s.setActive(false);s.setHeight(150);s.postRender.raiseEvent();expect(s.heightAt).not.toHaveBeenCalled();
    s.setActive(true);s.canvas.dispatchEvent(new Event('pointerdown'));s.anchor.set(s.placement);s.postRender.raiseEvent();
    expect(s.lookAt).toHaveBeenCalledOnce();s.anchor.destroy();expect(s.postRender.numberOfListeners).toBe(0);
    s.postRender.raiseEvent();expect(s.lookAt).toHaveBeenCalledOnce();
  });
  it('copies placement state and releases it for programmatic bounds fitting',()=>{
    const s=setup();s.placement.offset.range=999;s.setHeight(150);s.postRender.raiseEvent();
    expect(s.lookAt.mock.calls[0]![1].range).toBe(400);s.anchor.cancel();s.heightAt.mockClear();
    s.postRender.raiseEvent();expect(s.heightAt).not.toHaveBeenCalled();s.anchor.destroy();
  });
});
