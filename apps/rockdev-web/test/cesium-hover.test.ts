import {afterEach,describe,expect,it,vi} from 'vitest';
import {Event as CesiumEvent} from 'cesium';
import {attachCesiumHover} from '../src/cesium-hover.js';
import {mapCreditHtml,cesiumCreditHtml,OSM_CREDIT_HTML} from '../src/map-credit.js';

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
function fixture(){
  vi.useFakeTimers();const win=new EventTarget();vi.stubGlobal('window',win);
  const canvas=Object.assign(new EventTarget(),{style:{cursor:''},getBoundingClientRect:()=>({left:10,top:20})});
  const camera={moveStart:new CesiumEvent(),moveEnd:new CesiumEvent(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0},hit=vi.fn(()=>true);
  const scene={postUpdate:new CesiumEvent()};
  let enabled=true,cursor='';
  const dispose=attachCesiumHover({canvas,camera,scene} as never,()=>enabled,()=>cursor,hit);
  const pointer=(type:string,buttons=0)=>canvas.dispatchEvent(Object.assign(new Event(type),{clientX:100,clientY:200,buttons}));
  return {canvas,camera,scene,hit,dispose,pointer,win,enabled:(value:boolean)=>enabled=value,cursor:(value:string)=>cursor=value};
}
describe('Cesium interaction cost',()=>{
  it('keeps Google Maps attribution legible without a blocked cross-origin logo',()=>{
    const credit='<a href="https://maps.google.com"><img src="https://assets.ion.cesium.com/google-credit.png" alt="Google"></a> · Airbus · Landsat';
    const result=cesiumCreditHtml(credit);
    expect(result).toContain('Google Maps');expect(result).not.toContain('<img');
    expect(result).toContain('Airbus · Landsat');expect(result).toContain('href="https://maps.google.com"');
    const other='<img src="https://example.test/credit.png"> · Upgrade for commercial use.';
    expect(cesiumCreditHtml(other)).toBe(other);
  });
  it('coalesces pointer bursts to one idle pick',()=>{
    const f=fixture();for(let i=0;i<200;i++){f.pointer('pointermove');vi.advanceTimersByTime(2);}
    expect(f.hit).not.toHaveBeenCalled();vi.advanceTimersByTime(120);
    expect(f.hit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({x:90,y:180}));
    expect(f.canvas.style.cursor).toBe('pointer');f.dispose();expect(vi.getTimerCount()).toBe(0);
  });
  it('does no GPU hover work during a sustained drag or camera inertia',()=>{
    const f=fixture();f.pointer('pointermove');f.pointer('pointerdown',1);f.camera.positionWC.x++;f.camera.moveStart.raiseEvent();
    for(let i=0;i<100;i++){f.pointer('pointermove',1);vi.advanceTimersByTime(200);f.camera.heading+=.01;f.scene.postUpdate.raiseEvent();}
    expect(f.hit).not.toHaveBeenCalled();expect(f.canvas.style.cursor).toBe('grabbing');
    f.win.dispatchEvent(new Event('pointerup'));
    for(let i=0;i<10;i++){vi.advanceTimersByTime(100);f.camera.heading+=.001;f.scene.postUpdate.raiseEvent();}
    expect(f.hit).not.toHaveBeenCalled();vi.advanceTimersByTime(419);expect(f.hit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);expect(f.hit).toHaveBeenCalledOnce();f.dispose();
  });
  it('cancels picks outside the canvas, while hidden, during tools and on teardown',()=>{
    const f=fixture();f.pointer('pointermove');f.pointer('pointerleave');vi.advanceTimersByTime(200);expect(f.hit).not.toHaveBeenCalled();
    f.enabled(false);f.pointer('pointermove');vi.advanceTimersByTime(200);expect(f.hit).not.toHaveBeenCalled();
    f.enabled(true);f.cursor('crosshair');f.pointer('pointermove');vi.advanceTimersByTime(200);expect(f.hit).not.toHaveBeenCalled();
    expect(f.canvas.style.cursor).toBe('crosshair');f.cursor('');f.pointer('pointermove');f.dispose();vi.advanceTimersByTime(200);
    expect(f.hit).not.toHaveBeenCalled();expect(f.camera.moveStart.numberOfListeners+f.camera.moveEnd.numberOfListeners).toBe(0);
  });
  it('escapes provider credit content and canonicalizes OSM attribution',()=>{
    expect(mapCreditHtml({text:'© OpenStreetMap contributors',url:'https://www.openstreetmap.org/copyright'})).toBe(OSM_CREDIT_HTML);
    expect(mapCreditHtml({text:'<script> & "copyright"',url:'https://example.test/?x="'})).toContain('&lt;script&gt; &amp; &quot;copyright&quot;');
    expect(mapCreditHtml({text:'test',url:'https://example.test/?x="'})).toContain('x=&quot;');
    expect(mapCreditHtml({text:'provider',url:'javascript:alert(1)'})).toBe('provider');
  });
});
