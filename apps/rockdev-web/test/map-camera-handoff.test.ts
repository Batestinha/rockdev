import {describe,it,expect} from 'vitest';
import {MapCameraHandoff} from '../src/map-camera-handoff.js';
import type {MapViewMode} from '../src/map-view-policy.js';
const modes:MapViewMode[]=['DGT_2D','CESIUM_3D','GOOGLE_3D'];
describe('exact renderer centre handoffs',()=>{
  for(const mode of modes)it(`${mode} zooms for a layer around the native centre and never zooms out`,()=>{
    const bridge=new MapCameraHandoff(mode,{center:[0,0],zoom:9,bearing:0});
    bridge.register(mode,()=>({center:[-9.09,38.44],zoom:10,bearing:35}));
    expect(bridge.zoomToMinimum(13)).toMatchObject({center:[-9.09,38.44],zoom:13,bearing:35});
    bridge.register(mode,()=>({center:[-8,39],zoom:17,bearing:25}));
    expect(bridge.zoomToMinimum(13)).toMatchObject({center:[-8,39],zoom:17,bearing:25});
  });
  for(const from of modes)for(const to of modes.filter(mode=>mode!==from))it(`${from} → ${to} captures the native centre, not the URL or stale report`,()=>{
    const initial={center:[-9.1,38.4] as [number,number],zoom:17,bearing:0};
    const actual={center:[-9.09571234567891,38.4424987654321] as [number,number],zoom:17.345678,bearing:123.4567};
    const bridge=new MapCameraHandoff(from,initial);bridge.register(from,()=>actual);
    const request=bridge.transition(to);expect(request.center).toEqual(actual.center);expect(request.bearing).toBe(actual.bearing);
    bridge.publish(from,0,initial);bridge.publish(to,0,initial);
    expect(bridge.snapshot().center).toEqual(actual.center);
    actual.center[0]=1;expect(bridge.snapshot().center[0]).toBe(-9.09571234567891);
  });
  it('uses the latest native centre when returning to a retained renderer',()=>{
    const camera={center:[-9,38] as [number,number],zoom:17,bearing:0};
    const bridge=new MapCameraHandoff('CESIUM_3D',camera);bridge.transition('GOOGLE_3D');
    bridge.register('GOOGLE_3D',()=>({...camera,center:[-8.123456789012,40.987654321]}));
    expect(bridge.transition('CESIUM_3D').center).toEqual([-8.123456789012,40.987654321]);
  });
  it('retains an explicit last valid anchor when the centre is sky/invalid',()=>{
    const camera={center:[-9.123456789,38.123456789] as [number,number],zoom:17,bearing:0};
    const bridge=new MapCameraHandoff('CESIUM_3D',camera);bridge.register('CESIUM_3D',()=>undefined);
    expect(bridge.transition('GOOGLE_3D').center).toEqual(camera.center);
    bridge.register('GOOGLE_3D',()=>({...camera,center:[NaN,38]}));expect(bridge.transition('DGT_2D').center).toEqual(camera.center);
  });
});
