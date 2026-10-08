import {useEffect,useRef,useState} from 'react';
import {Cartesian2,Cesium3DTileset,Credit,Resource,ScreenSpaceEventHandler,ScreenSpaceEventType,Viewer} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import './cesium-map.css';
import type {Cesium3DEndpoint,Cesium3DObservation} from '@topomare/rockdev-contracts';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import {DEFAULT_MAP_CAMERA,type MapCamera,type MapViewport} from './map-view-policy.js';
import {moveSceneCamera,viewCamera,sceneViewport,pickSceneCoordinateAfterRender,fitSceneCoordinates} from './cesium-map-camera.js';
import {CompositeRasterProvider,compositeRasterStack} from './cesium-raster-provider.js';
import {CesiumSceneOverlays} from './cesium-scene-overlays.js';
import {attachCesiumEditHandles} from './cesium-edit-handles.js';
import {attachCesiumPrioritySelection} from './cesium-priority-selection.js';
import {PublishedTerrainSampler} from './published-terrain-sampler.js';
import {loadOsmSceneFeatures} from './osm-overlay-features.js';
import {useMobileMapContextMenu} from './useMobileMapContextMenu.js';
import {useLanguage} from './language.js';
import {attachCesiumReadiness} from './cesium-readiness.js';
import {sampleCameraHeight} from './cesium-camera-height.js';
import {attachCesiumHover} from './cesium-hover.js';
import {mapCreditHtml,cesiumCreditHtml} from './map-credit.js';
import {shareCesiumFrameHeights} from './cesium-frame-heights.js';
import {retainCesiumCollisionReads} from './cesium-collision-cache.js';

export type CesiumPlaceMapProps=WorkspaceMapProps&{
  endpoint:Cesium3DEndpoint;onReady?:()=>void;onLoading:(loading:boolean)=>void;
  onFailure:(message:string,result?:Cesium3DObservation['result'])=>void;
};
const missingSurface='The 3D surface is not ready here. Zoom in or wait for tiles before placing a point.';
const failed='Cesium 3D could not render this view. Continue in 2D.';
export function CesiumPlaceMap(props:CesiumPlaceMapProps){
  const {t}=useLanguage(),host=useRef<HTMLDivElement>(null),handles=useRef<HTMLDivElement>(null),credits=useRef<HTMLDivElement>(null);
  const renderReady=useRef(false);
  const pendingReport=useRef<(()=>void)|undefined>(undefined);
  const latest=useRef(props);latest.current=props;
  const viewer=useRef<Viewer|undefined>(undefined),tiles=useRef<Cesium3DTileset|undefined>(undefined),overlays=useRef<CesiumSceneOverlays|undefined>(undefined);
  const camera=useRef<MapCamera>(props.cameraRequest??DEFAULT_MAP_CAMERA),handedOff=useRef<number|undefined>(undefined);
  const [revision,setRevision]=useState(0),[view,setView]=useState<MapViewport>();
  const [message,setMessage]=useState<string>(),[osmMessage,setOsmMessage]=useState<string>();
  const [profile,setProfile]=useState<[number,number][]>([]),profileStart=useRef<[number,number]|undefined>(undefined);
  const measurement=useRef(0);
  // Handoff already contains the camera reached by the other renderer. Only
  // new explicit actions may recenter it; old focus revisions must not replay.
  const focused=useRef({explore:props.exploreNode?.revision,group:props.candidateGroupExplore?.revision,
    geometry:props.geometryFrame?.key,footprint:props.footprintFocusRevision,access:props.accessFitRevision});
  const moveCamera=(next:MapCamera,pitch?:number,height?:number)=>{
    const v=viewer.current;if(!v||v.isDestroyed())return;
    camera.current=next;moveSceneCamera(v,next,pitch,height);
  };
  const report=()=>{
    const v=viewer.current;if(!v||v.isDestroyed()||!latest.current.active)return;
    if(pendingReport.current)return;
    const remove=v.scene.postRender.addEventListener(()=>{
      remove();pendingReport.current=undefined;
      if(v.isDestroyed()||!latest.current.active)return;
      // Camera moves/height sampling may leave offscreen depth buffers active.
      // Publish only a fresh main-frame camera, never that transient depth.
      if(renderReady.current){camera.current=viewCamera(v,camera.current);latest.current.onCameraChange?.(camera.current);}
      const bounds=sceneViewport(v,camera.current);latest.current.onViewportChange?.(bounds);setView(bounds);
    });pendingReport.current=remove;v.scene.requestRender();
  };
  const context=async(x:number,y:number)=>{
    const v=viewer.current,p=latest.current;if(!v||!p.active||p.selectingScanCells||p.terrainTool!=='NONE')return;
    const rect=v.canvas.getBoundingClientRect(),coordinate=await pickSceneCoordinateAfterRender(v,new Cartesian2(x-rect.left,y-rect.top));
    if(v.isDestroyed()||!latest.current.active)return;
    if(!coordinate){setMessage(missingSurface);return;}setMessage(undefined);p.onMapContextMenu?.({coordinate,x,y});
  };
  const touch=useMobileMapContextMenu(context,target=>target===viewer.current?.canvas);
  const touchRef=useRef(touch);touchRef.current=touch;
  useEffect(()=>{
    if(!host.current)return;let disposed=false,v:Viewer|undefined,handler:ScreenSpaceEventHandler|undefined;
    let resize:ResizeObserver|undefined,timeout:ReturnType<typeof setInterval>|undefined,failedOnce=false,ready=false;
    const navigationAbort=new AbortController();renderReady.current=false;
    const disposeListeners:(()=>void)[]=[];
    const fail=(result:Cesium3DObservation['result']='UNKNOWN_ERROR')=>{
      if(disposed||failedOnce)return;failedOnce=true;clearInterval(timeout);latest.current.onLoading(false);
      latest.current.onFailure(result==='BROWSER_UNSUPPORTED'?'This browser cannot render the 3D map. Continue in 2D.':failed,result);
    };
    const suspend=()=>{if(!v||v.isDestroyed())return;const active=!!latest.current.active&&!document.hidden;
      v.useDefaultRenderLoop=active;overlays.current?.setActive(active);if(tiles.current)tiles.current.show=active;if(active){v.resize();v.scene.requestRender();}};
    latest.current.onLoading(true);
    void (async()=>{
      try{
        v=new Viewer(host.current!,{baseLayer:false,globe:false,geocoder:false,baseLayerPicker:false,creditContainer:props.creditContainer??credits.current!,
          animation:false,timeline:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,
          fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false,
          msaaSamples:1,
          requestRenderMode:true,maximumRenderTimeChange:Infinity,showRenderLoopErrors:false,
          contextOptions:{webgl:{alpha:false,antialias:!window.matchMedia('(max-width: 800px)').matches}}});
        viewer.current=v;
        v.scene.postProcessStages.fxaa.enabled=true;
        v.scene.screenSpaceCameraController.enableInputs=false;
        if(!v.scene.pickPositionSupported){fail('BROWSER_UNSUPPORTED');return;}
        v.canvas.setAttribute('aria-label','Cesium 3D map canvas');v.canvas.tabIndex=0;
        v.scene.requestRenderMode=true;v.camera.percentageChanged=.02;
        disposeListeners.push(v.scene.renderError.addEventListener(()=>fail()));
        disposeListeners.push(v.camera.moveEnd.addEventListener(report));
        disposeListeners.push(v.camera.moveStart.addEventListener(()=>latest.current.onMapContextMenu?.(undefined)));
        const lost=(event:Event)=>{event.preventDefault();fail('BROWSER_UNSUPPORTED');};
        v.canvas.addEventListener('webglcontextlost',lost);disposeListeners.push(()=>v?.canvas.removeEventListener('webglcontextlost',lost));
        moveCamera(camera.current,-Math.PI/4);
        overlays.current=new CesiumSceneOverlays(v,point=>tiles.current?.getHeight(point,v!.scene));
        handler=new ScreenSpaceEventHandler(v.canvas);
        handler.setInputAction(async(event:{position:Cartesian2})=>{
          const p=latest.current;if(!p.active||touchRef.current.suppressNative()||p.selectingScanCells)return;
          p.onMapContextMenu?.(undefined);
          if(p.inspectCoordinate||p.markerPlacementEnabled||p.coordinatePicking||p.terrainTool!=='NONE'){
            const coordinate=await pickSceneCoordinateAfterRender(v!,Cartesian2.clone(event.position));
            if(disposed||!latest.current.active)return;
            if(!coordinate){setMessage(missingSurface);return;}
            setMessage(undefined);
            if(p.inspectCoordinate){p.onInspectCoordinate?.(coordinate);return;}
            if(p.markerPlacementEnabled){p.onDraftMarkerChange?.(coordinate);return;}
            if(p.coordinatePicking){p.onCoordinatePick(...coordinate);return;}
            const sampler=new PublishedTerrainSampler(p.rasterLayers?.find(l=>l.kind==='ELEVATION'),p.online!==false),issued=++measurement.current;
            if(p.terrainTool==='ELEVATION'){
              const sample=await sampler.point(coordinate);
              if(!disposed&&issued===measurement.current)latest.current.onTerrainMeasurement?.({kind:'ELEVATION',...sample});
            }else if(!profileStart.current){profileStart.current=coordinate;setProfile([coordinate]);}
            else{
              const from=profileStart.current;profileStart.current=undefined;setProfile([from,coordinate]);
              const sample=await sampler.profile(from,coordinate);
              if(!disposed&&issued===measurement.current)latest.current.onTerrainMeasurement?.({kind:'PROFILE',from,to:coordinate,...sample});
            }return;
          }
          overlays.current?.action(v!.scene.drillPick(event.position,32))?.run();
        },ScreenSpaceEventType.LEFT_CLICK);
        handler.setInputAction((event:{position:Cartesian2})=>{
          if(touchRef.current.suppressNative())return;
          const rect=v!.canvas.getBoundingClientRect();context(rect.left+event.position.x,rect.top+event.position.y);
        },ScreenSpaceEventType.RIGHT_CLICK);
        disposeListeners.push(attachCesiumHover(v,()=>renderReady.current&&!!latest.current.active&&!document.hidden,()=>{
          const p=latest.current;return p.selectingScanCells||p.coordinatePicking||p.markerPlacementEnabled||p.inspectCoordinate||p.terrainTool!=='NONE'?'crosshair':'';
        },point=>{
          // Cursor feedback only needs the topmost object. Multi-layer drill
          // picking hides/rebuilds clustered entities between passes and is
          // reserved for deliberate priority-selection clicks.
          try{return !!overlays.current?.action([v!.scene.pick(point)]);}
          // Restore main-view depth after the offscreen hover pass before the
          // native camera controller handles the next drag.
          finally{v!.scene.requestRender();}
        }));
        resize=new ResizeObserver(()=>{if(v&&!v.isDestroyed()&&latest.current.active){v.resize();v.scene.requestRender();}});
        resize.observe(host.current!);document.addEventListener('visibilitychange',suspend);suspend();
        const mobile=window.matchMedia('(max-width: 800px)').matches;
        // Resource supports credits in pinned Cesium 1.146 (as used by
        // IonResource); its ConstructorOptions declaration omits that field.
        const resourceOptions={url:props.endpoint.url,credits:props.endpoint.attributions.map(a=>new Credit(cesiumCreditHtml(a.html),a.showOnScreen))};
        const tileset=await Cesium3DTileset.fromUrl(new Resource(resourceOptions),
          {showCreditsOnScreen:true,enableCollision:true,cacheBytes:(mobile?256:512)*1024**2,
            maximumCacheOverflowBytes:128*1024**2,maximumScreenSpaceError:mobile?24:16,asynchronouslyLoadImagery:true});
        if(disposed){tileset.destroy();return;}
        const releaseCollisionReads=retainCesiumCollisionReads(tileset,(mobile?32:64)*1024**2);
        const releaseFrameHeights=shareCesiumFrameHeights(tileset,v.scene);
        disposeListeners.push(()=>{releaseFrameHeights();releaseCollisionReads();});
        tiles.current=tileset;v.scene.primitives.add(tileset);
        disposeListeners.push(tileset.allTilesLoaded.addEventListener(()=>overlays.current?.refineHeights()));
        let failures=0;
        disposeListeners.push(tileset.tileFailed.addEventListener((error:{message?:string})=>{
          // Never log or display Cesium's credential-bearing URL/error object.
          const quota=/\b429\b/u.test(error.message??'');
          if(quota||++failures>=3)fail(quota?'QUOTA_EXCEEDED':'NETWORK_ERROR');
        }));
        const height=await sampleCameraHeight(v,camera.current.center,navigationAbort.signal,()=>!!latest.current.active&&!document.hidden);
        if(disposed||failedOnce)return;
        if(height===undefined){fail('NETWORK_ERROR');return;}
        moveCamera(camera.current,latest.current.selectingScanCells?-Math.PI/2:-Math.PI/4,height);
        disposeListeners.push(attachCesiumReadiness(v,tileset,()=>!!latest.current.active&&!document.hidden,()=>{
          if(disposed||ready||failedOnce)return;ready=true;renderReady.current=true;clearInterval(timeout);
          v!.scene.screenSpaceCameraController.enableInputs=!latest.current.selectingScanCells;
          report();latest.current.onLoading(false);latest.current.onReady?.();
        }));
        // Count only visible loading time; hiding a tab must neither fail it nor
        // silently remove its timeout for the next visit.
        let visibleLoadingMs=0,lastTick=performance.now();
        timeout=setInterval(()=>{const now=performance.now(),elapsed=Math.min(1000,now-lastTick);lastTick=now;
          if(!ready&&latest.current.active&&!document.hidden){visibleLoadingMs+=elapsed;if(visibleLoadingMs>=45000)fail('NETWORK_ERROR');}
        },1000);
        setRevision(n=>n+1);suspend();report();
      }catch{fail(v?'NETWORK_ERROR':'BROWSER_UNSUPPORTED');}
    })();
    return()=>{disposed=true;navigationAbort.abort();renderReady.current=false;pendingReport.current?.();pendingReport.current=undefined;
      measurement.current++;clearInterval(timeout);resize?.disconnect();
      document.removeEventListener('visibilitychange',suspend);disposeListeners.forEach(remove=>remove());handler?.destroy();
      overlays.current?.destroy();overlays.current=undefined;
      if(v&&!v.isDestroyed())v.destroy();viewer.current=undefined;tiles.current=undefined;};
  },[props.endpoint.url]);
  useEffect(()=>{
    const v=viewer.current;if(!v||v.isDestroyed())return;
    const active=!!props.active&&!document.hidden;v.useDefaultRenderLoop=active;overlays.current?.setActive(active);if(tiles.current)tiles.current.show=active;
    if(active){v.resize();v.scene.requestRender();report();}
  },[props.active,revision]);
  useEffect(()=>{
    const v=viewer.current,request=props.cameraRequest;if(!v||!props.active||!request||handedOff.current===request.revision)return;
    handedOff.current=request.revision;moveCamera(request);report();
  },[props.active,props.cameraRequest?.revision,revision]);
  useEffect(()=>{
    if(!renderReady.current||!props.active||!overlays.current||!view)return;overlays.current.sync(props,view,profile);
  },[revision,props.active,view,profile,props.hierarchyPlaces,props.selectedPlaceId,props.selectedNodeKey,props.selectedNodePlaceIds,
    props.fanNode,props.detectorCandidates,props.showDetectorCandidates,props.selectedDetectorCandidateId,props.geographicSelection,
    props.scanningOrigin,props.draftMarker,props.selectedFootprint,props.scanCoverage,props.showScanCoverage,props.scanCoverageStale,
    props.selectedScanCellIds,props.coverageMode,props.coverageOpacity,props.prioritySelection,props.priorityRulePreview,
    props.priorityRuleArea,props.geologyOutline,props.scanningCells,props.geometryDraft,props.approachDraft,props.accessOverlay,props.namesEnabled]);
  const rasterSignature=JSON.stringify([props.rasterLayers,props.rasterStates,props.imageryRefresh]);
  const creditSignature=JSON.stringify(props.mapAttributions??[]);
  useEffect(()=>{
    const v=viewer.current;if(!v||v.isDestroyed())return;
    // The native OSM overlay owns its dynamic attribution; adding the same
    // static Credit twice is not reference-counted by Cesium.
    const additional=(props.mapAttributions??[]).filter(credit=>credit.url!=='https://www.openstreetmap.org/copyright')
      .map(credit=>new Credit(mapCreditHtml(credit),true));
    additional.forEach(credit=>v.creditDisplay.addStaticCredit(credit));v.scene.requestRender();
    return()=>{if(!v.isDestroyed()){additional.forEach(credit=>v.creditDisplay.removeStaticCredit(credit));v.scene.requestRender();}};
  },[creditSignature,revision]);
  useEffect(()=>{
    const v=viewer.current,tileset=tiles.current;if(!v||!tileset||!props.active)return;
    props.onRasterError?.(undefined);
    if(!compositeRasterStack(props.rasterLayers??[],props.rasterStates??[]).length)return;
    const provider=new CompositeRasterProvider(props.rasterLayers??[],props.rasterStates??[],message=>latest.current.onRasterError?.(message));
    const layer=tileset.imageryLayers.addImageryProvider(provider);v.scene.requestRender();
    return()=>{provider.destroy();if(!tileset.isDestroyed())tileset.imageryLayers.remove(layer,true);if(!v.isDestroyed())v.scene.requestRender();};
  },[rasterSignature,revision,props.active]);
  useEffect(()=>{
    if(!viewer.current||!handles.current||!props.active)return;
    return attachCesiumEditHandles(viewer.current,handles.current,props,()=>setMessage(missingSurface));
  },[props.approachDraft,props.draftMarker,props.active,revision]);
  useEffect(()=>{
    if(!viewer.current||!props.active||!props.selectingScanCells)return;
    return attachCesiumPrioritySelection(viewer.current,()=>latest.current.selectionMode??'REPLACE',
      gesture=>latest.current.onSelectionGesture?.(gesture),()=>setMessage(missingSurface),camera.current);
  },[props.active,props.selectingScanCells,revision]);
  useEffect(()=>{profileStart.current=undefined;measurement.current++;setProfile([]);},[props.terrainTool]);
  const osmSignature=JSON.stringify([props.overlaySourceIds,props.poiCategories]);
  useEffect(()=>{
    if(!renderReady.current||!overlays.current||!props.active||!props.mapCatalog||!view)return;
    const abort=new AbortController();setOsmMessage(undefined);
    void loadOsmSceneFeatures(props.mapCatalog,view,props.overlaySourceIds,{pois:props.poisEnabled!==false,
      names:props.namesEnabled!==false,buildings:props.buildingsEnabled===true,...(props.poiCategories?{poiCategories:props.poiCategories}:{})},abort.signal)
      .then(result=>{if(!abort.signal.aborted){overlays.current?.syncOsm(result.features,latest.current);
        if(result.limited)setOsmMessage('Zoom in to see more OSM detail.');}})
      .catch(()=>{if(!abort.signal.aborted)setOsmMessage('OSM overlays could not load. Move the map to retry.');});
    return()=>abort.abort();
  },[props.active,props.mapCatalog,view,osmSignature,props.namesEnabled,props.poisEnabled,props.buildingsEnabled,revision]);
  useEffect(()=>{
    const v=viewer.current,node=props.exploreNode?.node;if(!v||!props.active||!node)return;
    if(focused.current.explore===props.exploreNode?.revision)return;focused.current.explore=props.exploreNode?.revision;
    if(node.nextExpansionZoom!==null)moveCamera({...camera.current,center:node.point,zoom:Math.max(camera.current.zoom,node.nextExpansionZoom)});
  },[props.exploreNode?.revision,props.active,revision]);
  useEffect(()=>{
    const v=viewer.current,request=props.candidateGroupExplore;if(!v||!props.active||!request||focused.current.group===request.revision)return;
    focused.current.group=request.revision;moveCamera({...camera.current,center:request.coordinate,zoom:request.zoom});
  },[props.candidateGroupExplore?.revision,props.active,revision]);
  const lastLocate=useRef<string|undefined>(undefined),lastReveal=useRef(props.mapRevealRevision??0);
  useEffect(()=>{
    const v=viewer.current;if(!v||!props.active)return;
    const key=JSON.stringify([props.discoveryLocate?.revision,props.geographicSelection?.featureId,props.geographicLocateRevision,
      props.selectedDetectorCandidateId,props.mapRevealRevision]);
    if(lastLocate.current===key)return;
    if(lastLocate.current===undefined&&props.cameraRequest&&lastReveal.current===(props.mapRevealRevision??0)){lastLocate.current=key;return;}
    lastLocate.current=key;lastReveal.current=props.mapRevealRevision??0;
    const place=props.hierarchyPlaces.find(p=>p.placeId===props.selectedPlaceId);
    const target=props.discoveryLocate?.coordinate??props.geographicSelection?.location.coordinates??
      props.detectorCandidates?.find(c=>c.candidateId===props.selectedDetectorCandidateId)?.location.coordinates??
      (place?.kind==='BOULDER'?place.location?.coordinates:place?.labelPoint?.coordinates);
    if(target)moveCamera({...camera.current,center:target,zoom:Math.max(camera.current.zoom,props.discoveryLocate?17:15)});
  },[props.active,props.discoveryLocate?.revision,props.geographicSelection,props.geographicLocateRevision,
    props.selectedDetectorCandidateId,props.mapRevealRevision,revision]);
  useEffect(()=>{
    if(!viewer.current||!props.active||!props.geometryFrame||focused.current.geometry===props.geometryFrame.key)return;
    focused.current.geometry=props.geometryFrame.key;fitSceneCoordinates(viewer.current,props.geometryFrame.coordinates,props.mapBottomInset);
  },[props.geometryFrame?.key,props.active,revision]);
  useEffect(()=>{
    if(!viewer.current||!props.active||!props.selectedFootprint||!(props.footprintFocusRevision??0)||focused.current.footprint===props.footprintFocusRevision)return;
    focused.current.footprint=props.footprintFocusRevision;
    fitSceneCoordinates(viewer.current,props.selectedFootprint.footprint.coordinates.flat(),props.mapBottomInset);
  },[props.footprintFocusRevision,props.active,revision]);
  useEffect(()=>{
    if(!viewer.current||!props.active||!props.accessOverlay||!(props.accessFitRevision??0)||focused.current.access===props.accessFitRevision)return;
    focused.current.access=props.accessFitRevision;
    fitSceneCoordinates(viewer.current,[...props.accessOverlay.parkings.map(p=>p.coordinate),
      ...props.accessOverlay.lines.flatMap(l=>l.coordinates),...(props.selectedFootprint?.footprint.coordinates.flat()??[])],props.mapBottomInset);
  },[props.accessFitRevision,props.active,revision]);
  const navigate=(delta:number,north=false)=>{if(viewer.current)moveCamera(
    {...camera.current,zoom:Math.max(0,Math.min(22,camera.current.zoom+delta)),bearing:north?0:camera.current.bearing});};
  return <div className="cesium-map-wrapper"><div className="site-map cesium-place-map" role="region" aria-label={t('Cesium 3D locations map')}
    onPointerDown={touch.onPointerDown} onPointerMove={touch.onPointerMove} onPointerUp={touch.onPointerUp}
    onPointerCancel={touch.onPointerCancel} onContextMenu={event=>event.preventDefault()}>
    <div ref={host} className="cesium-map-host"/><div ref={handles} className="cesium-edit-handles"/>
    <div className="cesium-map-navigation maplibregl-ctrl-group" aria-label={t('Map navigation')}>
      <button type="button" aria-label={t('Zoom in')} onClick={()=>navigate(1)}>+</button>
      <button type="button" aria-label={t('Zoom out')} onClick={()=>navigate(-1)}>−</button>
      <button type="button" aria-label={t('Reset bearing to north')} onClick={()=>navigate(0,true)}>▲</button>
    </div>
    {message||osmMessage?<div className="cesium-map-status" role="status">{t(message??osmMessage!)}</div>:null}
  </div>{!props.creditContainer&&<div ref={credits} className="cesium-map-credits"/>}</div>;
}
