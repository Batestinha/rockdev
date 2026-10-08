import {afterEach,describe,expect,it,vi} from 'vitest';
import {BillboardVisualizer,CallbackProperty,Cartesian3,CustomDataSource,Event,JulianDate,LabelVisualizer} from 'cesium';
import {retainStaticCesiumSymbols} from '../src/cesium-static-symbols.js';
afterEach(()=>vi.useRealTimers());
function setup(){
  vi.useFakeTimers();const source=new CustomDataSource(),native=vi.fn(()=>true),geometry={update:vi.fn(()=>true)};
  const symbols=[Object.assign(Object.create(LabelVisualizer.prototype),{update:native}),
    Object.assign(Object.create(BillboardVisualizer.prototype),{update:native})];
  Object.assign(source,{_visualizers:[...symbols,geometry]});
  const viewer={scene:{postUpdate:new Event()},camera:{moveStart:new Event(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0}};
  const entity=source.entities.add({id:'label',position:Cartesian3.fromDegrees(-9,39),label:{text:'Label'},billboard:{image:'fixture'}});
  const remove=retainStaticCesiumSymbols(viewer as never,source),tick=()=>symbols.forEach(v=>v.update(JulianDate.now()));
  const move=()=>{viewer.camera.positionWC.x++;viewer.scene.postUpdate.raiseEvent();};
  return {source,entity,native,geometry,symbols,viewer,remove,tick,move};
}
describe('native static symbol update reuse',()=>{
  it('reuses only unchanged successful static updates during motion and invalidates edits',async()=>{
    const {entity,native,geometry,symbols,remove,tick,move}=setup();tick();expect(native).toHaveBeenCalledTimes(2);
    move();for(let i=0;i<100;i++)tick();expect(native).toHaveBeenCalledTimes(2);
    entity.label!.text='Changed' as never;tick();expect(native).toHaveBeenCalledTimes(4);tick();expect(native).toHaveBeenCalledTimes(4);
    entity.show=false;tick();expect(native).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(300);tick();tick();expect(native).toHaveBeenCalledTimes(10);
    expect(geometry.update).toHaveBeenCalledTimes(0);remove();expect(symbols.every(v=>v.update===native)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('never skips time-varying properties or a native update that is not ready',()=>{
    const {entity,native,remove,tick,move}=setup();entity.label!.text=new CallbackProperty(()=>String(Date.now()),false);
    tick();move();tick();tick();expect(native).toHaveBeenCalledTimes(6);
    entity.label!.text='Static again' as never;native.mockReturnValue(false);tick();tick();expect(native).toHaveBeenCalledTimes(10);
    native.mockReturnValue(true);tick();tick();expect(native).toHaveBeenCalledTimes(12);remove();
  });
});
