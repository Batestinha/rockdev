import {afterEach,describe,expect,it,vi} from 'vitest';
import {Cartesian2,Cartesian3,Cartographic,Event,Ray} from 'cesium';
import {cameraRange,moveSceneCamera,pickSceneCoordinate,pickSceneCoordinateAfterRender,sceneViewport,viewCamera} from '../src/cesium-map-camera.js';
import {compositeRasterStack,rasterTileUrl} from '../src/cesium-raster-provider.js';
import {attachCesiumReadiness} from '../src/cesium-readiness.js';
import {sampleCameraHeight} from '../src/cesium-camera-height.js';

afterEach(()=>vi.useRealTimers());
describe('Cesium native map boundaries',()=>{
  it('uses the exact rendered-mesh ray for a handoff, not a quantized depth pixel or ellipsoid guess',()=>{
    const center:[number,number]=[-9.150000123456,38.750000123456],hit=Cartesian3.fromDegrees(...center,100);
    const depth=vi.fn(()=>Cartesian3.fromDegrees(center[0]+4e-7,center[1],100)),pick=vi.fn(()=>hit);
    const viewer={canvas:{clientWidth:800,clientHeight:600},scene:{pickPositionSupported:true,pickPosition:depth},
      camera:{getPickRay:()=>new Ray(),positionWC:Cartesian3.fromDegrees(...center,400),frustum:{fovy:Math.PI/3},heading:0,pitch:-Math.PI/4,roll:0}};
    const previous={center,zoom:17,bearing:0},camera=viewCamera(viewer as never,previous,pick);
    expect(camera.center[0]).toBeCloseTo(center[0],12);expect(camera.center[1]).toBeCloseTo(center[1],12);
    expect(depth).not.toHaveBeenCalled();expect(viewCamera(viewer as never,previous,()=>undefined)).toBe(previous);
  });
  it('gets one bounded navigation anchor for high ground without accepting coarse depths',async()=>{
    const sampleHeightMostDetailed=vi.fn(async(positions:Cartographic[])=>positions.map(p=>new Cartographic(p.longitude,p.latitude,2000)));
    const viewer={isDestroyed:()=>false,scene:{sampleHeightSupported:true,sampleHeightMostDetailed}};
    expect(await sampleCameraHeight(viewer as never,[-9,39],new AbortController().signal)).toBe(2000);
    expect(sampleHeightMostDetailed.mock.calls[0]![0]).toHaveLength(1);
    sampleHeightMostDetailed.mockImplementation(async positions=>positions.map(p=>new Cartographic(p.longitude,p.latitude,-30000)));
    expect(await sampleCameraHeight(viewer as never,[-9,39],new AbortController().signal)).toBeUndefined();
  });
  it('cancels pending camera queries and bounds an unavailable surface',async()=>{
    vi.useFakeTimers();const controller=new AbortController();
    const viewer={isDestroyed:()=>false,scene:{sampleHeightSupported:true,sampleHeightMostDetailed:()=>new Promise(()=>{})}};
    const aborted=sampleCameraHeight(viewer as never,[-9,39],controller.signal);controller.abort();expect(await aborted).toBeUndefined();
    let active=false,settled=false;
    const timed=sampleCameraHeight(viewer as never,[-9,39],new AbortController().signal,()=>active).finally(()=>{settled=true;});
    await vi.advanceTimersByTimeAsync(60000);expect(settled).toBe(false);active=true;
    await vi.advanceTimersByTimeAsync(30000);expect(await timed).toBeUndefined();expect(vi.getTimerCount()).toBe(0);
  });
  it('requires visible mesh and depth in the same active frame, without waiting for refinement',()=>{
    const preRender=new Event(),postRender=new Event(),tileVisible=new Event(),ready=vi.fn();
    let depth:Cartesian3|undefined,active=true;
    const viewer={isDestroyed:()=>false,canvas:{clientWidth:800,clientHeight:600},
      scene:{preRender,postRender,pickPositionSupported:true,pickPosition:()=>depth}};
    const dispose=attachCesiumReadiness(viewer as never,{tileVisible} as never,()=>active,ready);
    preRender.raiseEvent();postRender.raiseEvent();expect(ready).not.toHaveBeenCalled();
    tileVisible.raiseEvent();postRender.raiseEvent();expect(ready).not.toHaveBeenCalled();
    depth=Cartesian3.fromDegrees(-9,39,-30000);
    postRender.raiseEvent();expect(ready).not.toHaveBeenCalled();
    depth=Cartesian3.fromDegrees(-9,39,100);active=false;
    postRender.raiseEvent();expect(ready).not.toHaveBeenCalled();active=true;
    preRender.raiseEvent();postRender.raiseEvent();expect(ready).not.toHaveBeenCalled();
    tileVisible.raiseEvent();postRender.raiseEvent();postRender.raiseEvent();expect(ready).toHaveBeenCalledOnce();
    dispose();expect(preRender.numberOfListeners+postRender.numberOfListeners+tileVisible.numberOfListeners).toBe(0);
  });
  it('detaches unfinished readiness checks when a view is destroyed',()=>{
    const preRender=new Event(),postRender=new Event(),tileVisible=new Event();
    const dispose=attachCesiumReadiness({scene:{preRender,postRender}} as never,{tileVisible} as never,()=>true,vi.fn());
    dispose();expect(preRender.numberOfListeners+postRender.numberOfListeners+tileVisible.numberOfListeners).toBe(0);
  });
  it('matches screen scale across zoom levels and latitudes',()=>{
    const camera={center:[-9,39] as [number,number],zoom:15,bearing:0};
    expect(cameraRange({...camera,zoom:16},600)).toBeCloseTo(cameraRange(camera,600)/2);
    expect(cameraRange(camera,1200)).toBeCloseTo(cameraRange(camera,600)*2);
  });
  it('never substitutes the ellipsoid for a missing editing surface',()=>{
    const ellipsoid=vi.fn(()=>Cartesian3.fromDegrees(-9,39));
    const viewer={scene:{pickPositionSupported:true,pickPosition:()=>undefined},camera:{pickEllipsoid:ellipsoid}};
    expect(pickSceneCoordinate(viewer as never,new Cartesian2(1,1))).toBeUndefined();
    expect(ellipsoid).not.toHaveBeenCalled();
    viewer.scene.pickPosition=(()=>Cartesian3.fromDegrees(-9,39,100)) as never;
    const coordinate=pickSceneCoordinate(viewer as never,new Cartesian2(1,1))!;
    expect(coordinate[0]).toBeCloseTo(-9);expect(coordinate[1]).toBeCloseTo(39);
  });
  it('rejects coarse globe depths for editing and camera anchoring',()=>{
    const lookAt=vi.fn(),sampleHeight=vi.fn(()=>-30000);
    const viewer={canvas:{clientHeight:600},scene:{pickPositionSupported:true,pickPosition:()=>Cartesian3.fromDegrees(-9,39,-30000),sampleHeightSupported:true,sampleHeight,requestRender:vi.fn()},
      camera:{pitch:-Math.PI/4,frustum:{fovy:Math.PI/3},lookAt,lookAtTransform:vi.fn()}};
    expect(pickSceneCoordinate(viewer as never,new Cartesian2())).toBeUndefined();
    const camera={center:[-9,39] as [number,number],zoom:17,bearing:0};
    moveSceneCamera(viewer as never,camera);
    expect(Cartographic.fromCartesian(lookAt.mock.calls[0]![0]).height).toBeCloseTo(0);
    sampleHeight.mockClear();moveSceneCamera(viewer as never,camera,-Math.PI/4,125);
    expect(sampleHeight).not.toHaveBeenCalled();
    expect(Cartographic.fromCartesian(lookAt.mock.calls[1]![0]).height).toBeCloseTo(125);
  });
  it('bounds local overlay queries to the camera footprint, not the ellipsoid horizon',()=>{
    const center:[number,number]=[-9,39],target=Cartesian3.fromDegrees(...center,100),origin=Cartesian3.fromDegrees(...center,800);
    const direction=Cartesian3.normalize(Cartesian3.subtract(target,origin,new Cartesian3()),new Cartesian3());
    const computeViewRectangle=vi.fn();
    const viewer={canvas:{clientWidth:1000,clientHeight:600},scene:{pickPositionSupported:true,pickPosition:()=>target},
      camera:{getPickRay:()=>new Ray(origin,direction),computeViewRectangle}};
    const view=sceneViewport(viewer as never,{center,zoom:17,bearing:0});
    expect(computeViewRectangle).not.toHaveBeenCalled();
    expect(view.east-view.west).toBeLessThan(.1);expect(view.north-view.south).toBeLessThan(.1);
    expect(view.west).toBeLessThan(-9);expect(view.east).toBeGreaterThan(-9);
  });
  it('reads coordinates after a fresh render, detaching the callback afterwards',async()=>{
    const postRender=new Event(),pickPosition=vi.fn(()=>Cartesian3.fromDegrees(-9,39,100)),requestRender=vi.fn();
    const viewer={isDestroyed:()=>false,scene:{pickPositionSupported:true,pickPosition,postRender,requestRender}};
    const result=pickSceneCoordinateAfterRender(viewer as never,new Cartesian2(1,1));
    expect(pickPosition).not.toHaveBeenCalled();expect(requestRender).toHaveBeenCalledOnce();
    postRender.raiseEvent();expect((await result)![0]).toBeCloseTo(-9);expect(postRender.numberOfListeners).toBe(0);
  });
  it('bounds a pending pick when the renderer is suspended',async()=>{
    vi.useFakeTimers();const postRender=new Event();
    const result=pickSceneCoordinateAfterRender({isDestroyed:()=>false,scene:{postRender,requestRender:()=>{}}} as never,new Cartesian2());
    await vi.advanceTimersByTimeAsync(2000);expect(await result).toBeUndefined();expect(postRender.numberOfListeners).toBe(0);
  });
  it('expands XYZ and EPSG:3857 WMS templates exactly',()=>{
    expect(rasterTileUrl('/tiles/{z}/{x}/{y}.png',2,3,4)).toBe('/tiles/4/2/3.png');
    expect(rasterTileUrl('/wms?bbox={bbox-epsg-3857}',0,0,0)).toBe('/wms?bbox=-20037508.342789244,-20037508.342789244,20037508.342789244,20037508.342789244');
  });
  it('retains the MapLibre stack order and excludes hidden, transparent or unavailable layers',()=>{
    const layers=['top','bottom','hidden','empty','unavailable'].map(id=>({id,availability:id==='unavailable'?'MISSING':'READY'}));
    const states=layers.map(({id})=>({id,visible:id!=='hidden',opacity:id==='empty'?0:.5}));
    expect(compositeRasterStack(layers as never,states).map(({layer,opacity})=>[layer.id,opacity])).toEqual([['bottom',.5],['top',.5]]);
  });
});
