import {accessSelection} from '@topomare/rockexplorer/map/selection-camera';
import {useDiscoveryMapModel} from './discovery-map.js';
import {Minus,Navigation2,Plus} from 'lucide-react';
import {attachCesiumLocation} from './cesium-location-overlay.js';
import {useMapPickInput} from './use-map-pick-input.js';
import {startTransition,useEffect,useRef,useState} from 'react';
import {Cartesian2,Cartographic,KeyboardEventModifier,Cesium3DTileset,Credit,Resource,ScreenSpaceEventHandler,ScreenSpaceEventType,Viewer} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import './cesium-map.css';
import type {Cesium3DEndpoint,Cesium3DObservation} from '@topomare/rockdev-contracts';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import {DEFAULT_MAP_CAMERA,type MapCamera,type MapViewport} from './map-view-policy.js';
import {sectorOpeningViewport} from '@topomare/rockexplorer/map/selection-camera';
import {containerCamera} from '@topomare/rockexplorer/map/container-zoom';
import {OBJECT_SELECTION_ZOOM,mapPanelRightInset} from '@topomare/rockexplorer/map/selection-camera';
import {moveSceneCamera,viewCamera,sceneViewport,pickSceneCoordinateAfterRender,fitSceneCoordinates,zoomSceneCamera,type SceneRayPicker} from './cesium-map-camera.js';
import {attach3DZoomInput,MAP_3D_ZOOM_STEP} from './map-3d-zoom.js';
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
import {retainCesiumRefinementPicking} from './cesium-refinement-picking.js';
import {attachCesiumMotionQuality} from './cesium-motion-quality.js';
import {attachCesiumCameraSurface} from './cesium-camera-surface.js';
import {attachCesiumOrbitCollision} from './cesium-orbit-collision.js';
import {attachCesiumTouchInput} from './cesium-touch-input.js';
import {observeCesiumCameraMotion} from './cesium-camera-motion.js';
import {attachCesiumCameraAnchor} from './cesium-camera-anchor.js';
import type {CesiumRuntimeState} from './cesium-runtime-state.js';
import {MapResourceError,httpMapError,mapRetryDelay,transientMapError} from './map-resource-error.js';
import {AdmittedRootResource} from './cesium-admitted-root.js';
import {COMPACT_WORKSPACE_QUERY} from './compact-layout.js';
import {AREA_SELECTION_MAX_ZOOM,candidateFramingBounds} from './detector-map-policy.js';
import {geometryCoordinates} from '@topomare/rockexplorer/map/map-hits';

export type CesiumPlaceMapProps=WorkspaceMapProps&{
  endpoint:Cesium3DEndpoint;admittedRoot?:object;runtime:CesiumRuntimeState;onReady?:()=>void;onLoading:(loading:boolean)=>void;
  onFailure:(message:string,result?:Cesium3DObservation['result'])=>void;
  onRetry?:()=>void;
};
const missingSurface='The 3D surface is not ready here. Zoom in or wait for tiles before placing a point.';
const failed='Cesium 3D could not render this view. Continue in 2D.';
export function CesiumPlaceMap(input:CesiumPlaceMapProps){
  const {t,language}=useLanguage();
  const discovery=useDiscoveryMapModel(input,language),props={...input,hierarchyPlaces:discovery.places,discoveryModel:discovery};
  const host=useRef<HTMLDivElement>(null),handles=useRef<HTMLDivElement>(null),credits=useRef<HTMLDivElement>(null);
  const pickInput=useMapPickInput(host);
  const renderReady=useRef(false);
  const pendingReport=useRef<(()=>void)|undefined>(undefined);
  const latest=useRef(props);latest.current=props;
  const viewer=useRef<Viewer|undefined>(undefined),tiles=useRef<Cesium3DTileset|undefined>(undefined),overlays=useRef<CesiumSceneOverlays|undefined>(undefined);
  const camera=useRef<MapCamera>(props.cameraRequest??DEFAULT_MAP_CAMERA),handedOff=useRef<number|undefined>(undefined);
  const cameraSurface=useRef<SceneRayPicker|undefined>(undefined);
  const cameraAnchor=useRef<ReturnType<typeof attachCesiumCameraAnchor>|undefined>(undefined);
  useEffect(()=>{
    props.registerCameraReader?.(()=>{const v=viewer.current;if(!v||v.isDestroyed()||!renderReady.current)return camera.current;
      // Flush a main-view render at the explicit transition boundary; stale
      // picking/debounced reports are not authoritative camera snapshots.
      v.render();return viewCamera(v,camera.current,cameraSurface.current);});
    return()=>props.registerCameraReader?.(undefined);
  },[props.registerCameraReader]);
  const [revision,setRevision]=useState(0),[view,setView]=useState<MapViewport>();
  useEffect(()=>{
    const canvas=viewer.current?.canvas;if(!canvas)return;
    // Finishing a form changes the tool while the pointer is over the panel.
    // Do not leave the last hover cursor painted until another map movement.
    canvas.style.cursor=props.selectingScanCells||props.coordinatePicking||props.markerPlacementEnabled||props.inspectCoordinate||props.terrainTool!=='NONE'?'crosshair':'';
  },[revision,props.selectingScanCells,props.coordinatePicking,props.markerPlacementEnabled,props.inspectCoordinate,props.terrainTool]);
  const [message,setMessage]=useState<string>(),[osmMessage,setOsmMessage]=useState<string>();
  const [streamMessage,setStreamMessage]=useState<string>();
  const rasterProvider=useRef<CompositeRasterProvider|undefined>(undefined);
  const [profile,setProfile]=useState<[number,number][]>([]),profileStart=useRef<[number,number]|undefined>(undefined);
  const measurement=useRef(0);
  // Handoff already contains the camera reached by the other renderer. Only
  // new explicit actions may recenter it; old focus revisions must not replay.
  const focused=useRef({explore:props.exploreNode?.revision,group:props.candidateGroupExplore?.revision,
    geometry:props.geometryFrame?.key,footprint:props.footprintFocusRevision,access:props.accessFitRevision,accessRequest:props.accessRequest?.key});
  const moveCamera=(next:MapCamera,pitch?:number,height?:number)=>{
    focused.current.accessRequest=latest.current.accessRequest?.key;
    const v=viewer.current;if(!v||v.isDestroyed())return;
    const exactHeight=tiles.current?.getHeight(Cartographic.fromDegrees(...next.center),v.scene);
    camera.current=next;const placement=moveSceneCamera(v,next,pitch??(next.tilt===undefined?undefined:(next.tilt-90)*Math.PI/180),exactHeight??height);cameraAnchor.current?.set(placement);
  };
  const fitCamera=(coordinates:readonly (readonly number[])[],maximumZoom=18)=>{
    focused.current.accessRequest=latest.current.accessRequest?.key;
    const v=viewer.current;if(!v||v.isDestroyed())return;
    cameraAnchor.current?.cancel();
    const rightInset=window.matchMedia(COMPACT_WORKSPACE_QUERY).matches?0:Math.min(440,v.canvas.clientWidth*.4);
    const placement=fitSceneCoordinates(v,coordinates,latest.current.mapBottomInset,maximumZoom,rightInset);
    if(placement)cameraAnchor.current?.set(placement);
  };
  const report=()=>{
    const v=viewer.current;if(!v||v.isDestroyed()||!latest.current.active)return;
    if(pendingReport.current)return;
    const remove=v.scene.postRender.addEventListener(()=>{
      remove();pendingReport.current=undefined;
      if(v.isDestroyed()||!latest.current.active)return;
      // Camera moves/height sampling may leave offscreen depth buffers active.
      // Publish only a fresh main-frame camera, never that transient depth.
      if(renderReady.current)camera.current=viewCamera(v,camera.current,cameraSurface.current);
      const bounds=sectorOpeningViewport(sceneViewport(v,camera.current),latest.current.hierarchyPlaces,{width:v.canvas.clientWidth,height:v.canvas.clientHeight,bottomInset:latest.current.mapBottomInset,bearing:camera.current.bearing});
      // Sidebar/query updates are not input work. Let React yield if a fresh
      // gesture starts while the settled viewport propagates through the app.
      startTransition(()=>{if(renderReady.current)latest.current.onCameraChange?.(camera.current);
        latest.current.onViewportChange?.(bounds);setView(bounds);});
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
    let resize:ResizeObserver|undefined,failedOnce=false,ready=false;
    const navigationAbort=new AbortController(),heightAbort=new AbortController();renderReady.current=false;
    const disposeListeners:(()=>void)[]=[];
    const fail=(result:Cesium3DObservation['result']='UNKNOWN_ERROR')=>{
      if(disposed||failedOnce)return;failedOnce=true;props.runtime.enter('failed');latest.current.onLoading(false);
      latest.current.onFailure(result==='BROWSER_UNSUPPORTED'?'This browser cannot render the 3D map. Continue in 2D.':failed,result);
    };
    const suspend=()=>{if(!v||v.isDestroyed())return;const active=!!latest.current.active&&!document.hidden;
      v.useDefaultRenderLoop=active;overlays.current?.setActive(active);if(tiles.current)tiles.current.show=active;if(active){v.resize();v.scene.requestRender();}};
    latest.current.onLoading(true);
    void (async()=>{
      try{
        props.runtime.enter('engine');
        v=new Viewer(host.current!,{baseLayer:false,globe:false,geocoder:false,baseLayerPicker:false,creditContainer:props.creditContainer??credits.current!,
          animation:false,timeline:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,
          fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false,
          msaaSamples:1,
          requestRenderMode:true,maximumRenderTimeChange:Infinity,showRenderLoopErrors:false,
          // FXAA is applied once below. Native canvas MSAA would add another
          // multisampled resolve even when scene.msaaSamples is already one.
          contextOptions:{webgl:{alpha:false,antialias:false}}});
        viewer.current=v;
        cameraAnchor.current=attachCesiumCameraAnchor(v,point=>tiles.current?.getHeight(point,v!.scene),
          ()=>!!latest.current.active&&!document.hidden,report);
        disposeListeners.push(()=>{cameraAnchor.current?.destroy();cameraAnchor.current=undefined;});
        v.scene.postProcessStages.fxaa.enabled=true;
        v.scene.screenSpaceCameraController.enableInputs=false;
        disposeListeners.push(attachCesiumTouchInput(v));
        disposeListeners.push(attach3DZoomInput(v.canvas,(delta,event)=>{
          cameraAnchor.current?.cancel();const rect=v!.canvas.getBoundingClientRect();
          zoomSceneCamera(v!,delta,camera.current,cameraSurface.current,event?new Cartesian2(event.clientX-rect.left,event.clientY-rect.top):undefined);
        },()=>!!latest.current.active&&renderReady.current&&!latest.current.selectingScanCells));
        if(!v.scene.pickPositionSupported){fail('BROWSER_UNSUPPORTED');return;}
        v.canvas.setAttribute('aria-label','Cesium 3D map canvas');v.canvas.tabIndex=0;
        v.scene.requestRenderMode=true;v.camera.percentageChanged=.02;
        disposeListeners.push(v.scene.renderError.addEventListener(()=>{props.runtime.fault(new MapResourceError('DECODE'));fail();}));
        disposeListeners.push(observeCesiumCameraMotion(v,moving=>{
          if(moving)latest.current.onMapContextMenu?.(undefined);else report();
        }));
        const lost=(event:Event)=>{event.preventDefault();fail('BROWSER_UNSUPPORTED');};
        v.canvas.addEventListener('webglcontextlost',lost);disposeListeners.push(()=>v?.canvas.removeEventListener('webglcontextlost',lost));
        moveCamera(camera.current,-Math.PI/4);
        overlays.current=new CesiumSceneOverlays(v,point=>tiles.current?.getHeight(point,v!.scene));
        handler=new ScreenSpaceEventHandler(v.canvas);
        const leftClick=async(event:{position:Cartesian2})=>{
          const input={...pickInput.current};
          const p=latest.current;if(!p.active||touchRef.current.suppressNative()||p.selectingScanCells)return;
          p.onMapContextMenu?.(undefined);
          if(p.inspectCoordinate||p.markerPlacementEnabled||p.coordinatePicking||p.terrainTool!=='NONE'){
            const coordinate=await pickSceneCoordinateAfterRender(v!,Cartesian2.clone(event.position));
            if(disposed||!latest.current.active)return;
            if(!coordinate){setMessage(missingSurface);return;}
            setMessage(undefined);
            if(p.inspectCoordinate){p.onInspectCoordinate?.(coordinate,input);return;}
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
          overlays.current?.action(v!.scene.drillPick(event.position,64))?.run();
        };
        handler.setInputAction(leftClick,ScreenSpaceEventType.LEFT_CLICK);
        for(const modifier of [KeyboardEventModifier.CTRL,KeyboardEventModifier.SHIFT,KeyboardEventModifier.ALT])
          handler.setInputAction((event:{position:Cartesian2})=>{if(latest.current.inspectCoordinate)void leftClick(event);},ScreenSpaceEventType.LEFT_CLICK,modifier);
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
        resize=new ResizeObserver(()=>{if(v&&!v.isDestroyed()&&latest.current.active){v.resize();report();}});
        resize.observe(host.current!);document.addEventListener('visibilitychange',suspend);suspend();
        const mobile=window.matchMedia(COMPACT_WORKSPACE_QUERY).matches;
        // Resource supports credits in pinned Cesium 1.146 (as used by
        // IonResource); its ConstructorOptions declaration omits that field.
        const retries=new WeakMap<Resource,number>();
        const resourceOptions={url:props.endpoint.url,credits:props.endpoint.attributions.map(a=>new Credit(cesiumCreditHtml(a.html),a.showOnScreen)),
          retryAttempts:2,retryCallback:async(resource:Resource|undefined,error:unknown)=>{
            const failure=props.runtime.fault(error);
            if(!resource||disposed||navigationAbort.signal.aborted||!transientMapError(failure))return false;
            const count=(retries.get(resource)??0)+1;retries.set(resource,count);
            try{await mapRetryDelay(count===1?500:1500,navigationAbort.signal);return !disposed;}catch{return false;}
          }};
        const resource=props.admittedRoot?new AdmittedRootResource(resourceOptions,props.endpoint.url,props.admittedRoot):new Resource(resourceOptions);
        disposeListeners.push(()=>resource.request.cancelFunction?.());props.runtime.enter('root');
        const tileset=await Cesium3DTileset.fromUrl(resource,
          {showCreditsOnScreen:true,enableCollision:true,skipLevelOfDetail:true,cacheBytes:(mobile?256:512)*1024**2,
            maximumCacheOverflowBytes:128*1024**2,maximumScreenSpaceError:mobile?24:16,dynamicScreenSpaceError:false,foveatedScreenSpaceError:false,asynchronouslyLoadImagery:true});
        if(disposed||props.runtime.abort.signal.aborted){tileset.destroy();return;}
        const releaseRefinementPicking=retainCesiumRefinementPicking(tileset);
        const releaseCollisionReads=retainCesiumCollisionReads(tileset,(mobile?32:64)*1024**2);
        cameraSurface.current=releaseCollisionReads.pick;
        const releaseCameraSurface=attachCesiumCameraSurface(v,releaseCollisionReads.pick);
        const releaseOrbitCollision=attachCesiumOrbitCollision(v,point=>tileset.getHeight(point,v!.scene));
        const releaseFrameHeights=shareCesiumFrameHeights(tileset,v.scene);
        disposeListeners.push(()=>{releaseOrbitCollision();releaseCameraSurface();releaseFrameHeights();releaseCollisionReads();releaseRefinementPicking();});
        tiles.current=tileset;v.scene.primitives.add(tileset);
        const releaseMotion=attachCesiumMotionQuality(v,tileset,mobile,()=>viewCamera(v!,camera.current,cameraSurface.current).zoom);disposeListeners.push(releaseMotion);
        let pendingTiles=0,processingTiles=0;
        disposeListeners.push(tileset.loadProgress.addEventListener((pending:number,processing:number)=>{pendingTiles=pending;processingTiles=processing;}));
        // Statistics are a read-only private diagnostic seam in pinned 1.146.
        const statistics=()=> (tileset as Cesium3DTileset&{statistics:{texturesByteLength:number;selected:number}}).statistics;
        props.runtime.inspect=()=>!v||v.isDestroyed()?{}:{
          resolutionScale:v.resolutionScale,maximumScreenSpaceError:tileset.maximumScreenSpaceError,
          motion:releaseMotion.snapshot(),
          cameraSurface:releaseCameraSurface.stats,
          orbit:releaseOrbitCollision.stats,
          collision:{...releaseCollisionReads.stats,enabled:tileset.enableCollision&&v.scene.screenSpaceCameraController.enableCollisionDetection},
          raster:rasterProvider.current?{...rasterProvider.current.diagnostics,...rasterProvider.current.tileDiagnostics(),lastFailure:rasterProvider.current.diagnostics.lastFailure?
            {kind:rasterProvider.current.diagnostics.lastFailure.kind,status:rasterProvider.current.diagnostics.lastFailure.status}:undefined}:undefined,
          imageryLayers:tileset.imageryLayers.length,textureBytes:statistics().texturesByteLength,
          selectedTiles:statistics().selected,pitch:v.camera.pitch,
          pendingTiles,processingTiles,cacheBytes:tileset.cacheBytes,maximumCacheOverflowBytes:tileset.maximumCacheOverflowBytes,
          totalMemoryUsageInBytes:tileset.totalMemoryUsageInBytes,
          skipLevelOfDetail:tileset.skipLevelOfDetail,
        };
        disposeListeners.push(tileset.allTilesLoaded.addEventListener(()=>{
          overlays.current?.refineHeights();
        }));
        disposeListeners.push(tileset.tileFailed.addEventListener((error:{message?:string})=>{
          // Never log or display Cesium's credential-bearing URL/error object.
          const status=/(?:Status Code:\s*|HTTP\s+)([45]\d{2})\b/iu.exec(error.message??'');
          const failure=props.runtime.tileFault(status?httpMapError(Number(status[1])):new MapResourceError('NETWORK'));
          setStreamMessage(failure.kind==='QUOTA'?
            '3D tile quota reached. Loaded detail remains visible; accounts will not be rotated.':
            failure.kind==='AUTH'?'Some 3D tiles could not be authorized. Loaded detail remains visible.':
            'Some 3D detail could not load. Loaded detail remains visible. Retry 3D to recover missing detail.');
          if(!ready&&(failure.kind==='QUOTA'||failure.kind==='AUTH'))fail(failure.kind==='QUOTA'?'QUOTA_EXCEEDED':'NETWORK_ERROR');
        }));
        props.runtime.enter('surface');
        let positioned=false;
        const position=(height:number)=>{if(positioned)return;positioned=true;
          moveCamera(camera.current,latest.current.selectingScanCells?-Math.PI/2:-Math.PI/4,height);props.runtime.enter('frame');};
        const complete=()=>{
          if(disposed||ready||failedOnce)return;ready=true;renderReady.current=true;heightAbort.abort();
          v!.scene.screenSpaceCameraController.enableInputs=!latest.current.selectingScanCells;
          report();latest.current.onLoading(false);latest.current.onReady?.();
        };
        disposeListeners.push(attachCesiumReadiness(v,tileset,()=>!!latest.current.active&&!document.hidden,height=>{
          if(disposed||failedOnce)return;
          if(positioned){complete();return;}
          position(height);
          // Validate another real frame after correcting the initial camera.
          disposeListeners.push(attachCesiumReadiness(v!,tileset,()=>!!latest.current.active&&!document.hidden,complete));
        }));
        void sampleCameraHeight(v,camera.current.center,heightAbort.signal,()=>!!latest.current.active&&!document.hidden).then(height=>{
          if(!disposed&&!failedOnce&&!ready&&height!==undefined)position(height);
          // An unavailable maximum-detail anchor is not a failed visible mesh.
        });
        setRevision(n=>n+1);suspend();report();
      }catch(error){props.runtime.fault(error);if(!props.runtime.abort.signal.aborted)fail(v?'NETWORK_ERROR':'BROWSER_UNSUPPORTED');}
    })();
    return()=>{disposed=true;navigationAbort.abort();heightAbort.abort();props.runtime.inspect=undefined;
      renderReady.current=false;pendingReport.current?.();pendingReport.current=undefined;
      measurement.current++;resize?.disconnect();
      document.removeEventListener('visibilitychange',suspend);disposeListeners.forEach(remove=>remove());handler?.destroy();
      overlays.current?.destroy();overlays.current=undefined;
      if(v&&!v.isDestroyed())v.destroy();viewer.current=undefined;tiles.current=undefined;cameraSurface.current=undefined;};
  },[props.endpoint.url]);
  useEffect(()=>{
    const v=viewer.current;if(!v||v.isDestroyed())return;
    const active=!!props.active&&!document.hidden;v.useDefaultRenderLoop=active;overlays.current?.setActive(active);if(tiles.current)tiles.current.show=active;
    if(active){v.resize();v.scene.requestRender();report();}
  },[props.active,revision]);
  useEffect(()=>{
    const v=viewer.current,request=props.cameraRequest;if(!v||!props.active||!request||handedOff.current===request.revision)return;
    handedOff.current=request.revision;moveCamera(request);report();
    if(!renderReady.current)return;
    // Re-resolve the destination's own surface without changing longitude or
    // latitude. A retained map may not have the newly requested terrain loaded.
    const abort=new AbortController(),pitch=v.camera.pitch;
    const cancel=()=>abort.abort();v.canvas.addEventListener('pointerdown',cancel,{once:true});v.canvas.addEventListener('wheel',cancel,{once:true});
    void sampleCameraHeight(v,request.center,abort.signal,()=>!!latest.current.active&&!document.hidden).then(height=>{
      if(!abort.signal.aborted&&height!==undefined&&latest.current.active&&handedOff.current===request.revision){moveCamera(request,pitch,height);report();}
    });
    return()=>{abort.abort();v.canvas.removeEventListener('pointerdown',cancel);v.canvas.removeEventListener('wheel',cancel);};
  },[props.active,props.cameraRequest?.revision,revision]);
  useEffect(()=>{const v=viewer.current;if(!v||v.isDestroyed()||!props.active||!props.locationSource)return;
    return attachCesiumLocation(v,props.locationSource,point=>tiles.current?.getHeight(point,v.scene));
  },[revision,props.active,props.locationSource]);
  useEffect(()=>{overlays.current?.setInteractionProps(props);});
  useEffect(()=>{const v=viewer.current;if(!renderReady.current||!props.active||!view||!v||v.isDestroyed())return;
    props.onViewportChange?.(sectorOpeningViewport(view,props.hierarchyPlaces,{width:v.canvas.clientWidth,height:v.canvas.clientHeight,bottomInset:props.mapBottomInset,bearing:camera.current.bearing}));
  },[props.active,props.hierarchyPlaces,props.mapBottomInset]);
  useEffect(()=>{
    if(!renderReady.current||!props.active||!overlays.current||!view||!viewer.current)return;
    // A reloaded feed brings sectors the last camera report could not fit.
    const fitted=sectorOpeningViewport(view,props.hierarchyPlaces,{width:viewer.current.canvas.clientWidth,height:viewer.current.canvas.clientHeight,bottomInset:props.mapBottomInset,bearing:camera.current.bearing});
    overlays.current.sync(props,fitted,profile);
  },[revision,props.active,view,profile,props.hierarchyPlaces,props.hierarchyExpansion,props.containerFootprints,props.containerColors,props.selectedPlaceId,props.selectedNodeKey,props.selectedNodePlaceIds,
    discovery,props.fanNode,props.detectorCandidates,props.showDetectorCandidates,props.selectedDetectorCandidateId,props.geographicSelection,
    props.scanningOrigin,props.draftMarker,props.selectedFootprint,props.scanCoverage,props.showScanCoverage,props.scanCoverageStale,
    props.selectedScanCellIds,props.coverageMode,props.coverageOpacity,props.prioritySelection,props.priorityRulePreview,
    props.priorityRuleArea,props.geologyOutline,props.scanningCells,props.geometryDraft,props.approachDraft,props.accessOverlay,props.namesEnabled,props.thematicFeatures]);
  useEffect(()=>{if(props.active)overlays.current?.highlight(props.highlightedHit);},[props.active,props.highlightedHit,props.containerColors,revision]);
  const rasterSignature=JSON.stringify([compositeRasterStack(props.rasterLayers??[],props.rasterStates??[]),props.imageryRefresh]);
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
    let refresh:ReturnType<typeof setTimeout>|undefined;
    const provider=new CompositeRasterProvider(props.rasterLayers??[],props.rasterStates??[],message=>latest.current.onRasterError?.(message),()=>{
      if(refresh!==undefined)return;
      refresh=setTimeout(()=>{refresh=undefined;if(v.isDestroyed()||tileset.isDestroyed()||rasterProvider.current!==provider)return;
        // Refresh only this imagery layer. The admitted viewer and Google
        // tileset, native camera and healthy decoded imagery stay resident.
        const previous=layer;layer=tileset.imageryLayers.addImageryProvider(provider);tileset.imageryLayers.remove(previous,true);v.scene.requestRender();
      },250);
    });
    provider.updateViewport(view);
    rasterProvider.current=provider;
    let layer=tileset.imageryLayers.addImageryProvider(provider);v.scene.requestRender();
    return()=>{if(rasterProvider.current===provider)rasterProvider.current=undefined;
      clearTimeout(refresh);provider.destroy();if(!tileset.isDestroyed())tileset.imageryLayers.remove(layer,true);if(!v.isDestroyed())v.scene.requestRender();};
  },[rasterSignature,revision,props.active]);
  useEffect(()=>{rasterProvider.current?.updateViewport(view);},[view]);
  useEffect(()=>{
    if(!viewer.current||!handles.current||!props.active)return;
    return attachCesiumEditHandles(viewer.current,handles.current,props,()=>setMessage(missingSurface));
  },[props.approachDraft,props.draftMarker,props.active,revision]);
  useEffect(()=>{
    if(!viewer.current||!props.active||!props.selectingScanCells)return;
    cameraAnchor.current?.cancel();
    return attachCesiumPrioritySelection(viewer.current,()=>latest.current.selectionMode??'REPLACE',
      gesture=>latest.current.onSelectionGesture?.(gesture),()=>setMessage(missingSurface),camera.current);
  },[props.active,props.selectingScanCells,revision]);
  useEffect(()=>{profileStart.current=undefined;measurement.current++;setProfile([]);},[props.terrainTool]);
  const osmSignature=JSON.stringify([props.overlaySourceIds,props.poiCategories]);
  useEffect(()=>{
    overlays.current?.setRoadsVisible(!!props.roadsEnabled);
    if(!renderReady.current||!overlays.current||!props.active||!props.mapCatalog||!view)return;
    const abort=new AbortController();setOsmMessage(undefined);
    void loadOsmSceneFeatures(props.mapCatalog,view,props.overlaySourceIds,{water:true,pois:props.poisEnabled!==false,
      roads:!!props.roadsEnabled,
      ...(props.trailsEnabled===undefined?{}:{trails:props.trailsEnabled}),...(props.viaFerratasEnabled===undefined?{}:{viaFerratas:props.viaFerratasEnabled}),
      names:props.namesEnabled!==false,buildings:props.buildingsEnabled===true,...(props.poiCategories?{poiCategories:props.poiCategories}:{})},abort.signal,
      ()=>overlays.current?.yieldForOsm(abort.signal)??Promise.resolve())
      .then(async result=>{if(!abort.signal.aborted){await overlays.current?.syncOsm(result.features,latest.current,abort.signal);
        if(result.limited)setOsmMessage('Zoom in to see more OSM detail.');}})
      .catch(()=>{if(!abort.signal.aborted)setOsmMessage('OSM overlays could not load. Move the map to retry.');});
    return()=>abort.abort();
  },[props.active,props.mapCatalog,view,osmSignature,props.namesEnabled,props.roadsEnabled,props.trailsEnabled,props.viaFerratasEnabled,props.poisEnabled,props.buildingsEnabled,revision]);
  useEffect(()=>{
    const v=viewer.current,node=props.exploreNode?.node;if(!v||!props.active||!node)return;
    if(focused.current.explore===props.exploreNode?.revision)return;focused.current.explore=props.exploreNode?.revision;
    if(node.kind==='PLACE'||node.area||props.exploreNode?.fitBounds){const target=containerCamera(node,
      {width:v.canvas.clientWidth,height:Math.max(1,v.canvas.clientHeight-(props.mapBottomInset??0)),bearing:camera.current.bearing,rightInset:mapPanelRightInset(v.canvas)},props.exploreNode?.direction,props.exploreNode?.maximumZoom,props.exploreNode?.intent==='access'?undefined:camera.current.zoom);
      if(target){moveCamera({...camera.current,...target});return;}}
    if(props.exploreNode?.fitBounds){const [[w,s],[e,n]]=node.bounds;fitCamera([[w,s],[e,s],[e,n],[w,n]],props.exploreNode.maximumZoom??node.nextExpansionZoom??18);}
    else if(node.nextExpansionZoom!==null)moveCamera({...camera.current,center:node.point,zoom:Math.max(camera.current.zoom,node.nextExpansionZoom)});
  },[props.exploreNode?.revision,props.active,revision]);
  useEffect(()=>{
    const v=viewer.current,request=props.candidateGroupExplore;if(!v||!props.active||!request||focused.current.group===request.revision)return;
    focused.current.group=request.revision;moveCamera({...camera.current,center:request.coordinate,zoom:request.zoom});
  },[props.candidateGroupExplore?.revision,props.active,revision]);
  const lastLocate=useRef<string|undefined>(undefined),lastReveal=useRef(props.mapRevealRevision??0);
  useEffect(()=>{
    const v=viewer.current;if(!v||!props.active)return;
    const selectedCandidate=props.detectorCandidates?.find(c=>c.candidateId===props.selectedDetectorCandidateId);
    const key=JSON.stringify([props.discoveryLocate?.revision,props.geographicSelection?.featureId,props.geographicLocateRevision,
      props.selectedDetectorCandidateId,Boolean(candidateFramingBounds(selectedCandidate)),props.mapRevealRevision]);
    if(lastLocate.current===key)return;
    if(lastLocate.current===undefined&&props.cameraRequest&&lastReveal.current===(props.mapRevealRevision??0)){lastLocate.current=key;return;}
    const exploreFitted=props.exploreNode?.fitBounds===true&&props.exploreNode.node.kind==='PLACE'&&
      props.exploreNode.node.placeId===props.selectedPlaceId&&!props.discoveryLocate&&!props.geographicSelection&&!props.selectedDetectorCandidateId;
    if(exploreFitted){lastLocate.current=key;return;}
    lastLocate.current=key;lastReveal.current=props.mapRevealRevision??0;
    const ring=candidateFramingBounds(selectedCandidate)?selectedCandidate?.footprint?.coordinates[0]:undefined;
    if(ring?.length&&!props.discoveryLocate&&!props.geographicSelection){fitCamera(ring,AREA_SELECTION_MAX_ZOOM);return;}
    const place=props.hierarchyPlaces.find(p=>p.placeId===props.selectedPlaceId);
    const target=props.discoveryLocate?.coordinate??props.geographicSelection?.location.coordinates??
      selectedCandidate?.location.coordinates??
      (place?.kind==='BOULDER'?place.location?.coordinates:place?.labelPoint?.coordinates);
    if(target)moveCamera({...camera.current,center:target,zoom:selectedCandidate?OBJECT_SELECTION_ZOOM:Math.max(camera.current.zoom,props.discoveryLocate?17:15)});
  },[props.active,props.discoveryLocate?.revision,props.geographicSelection,props.geographicLocateRevision,
    props.selectedDetectorCandidateId,props.detectorCandidates,props.exploreNode?.revision,props.mapRevealRevision,revision]);
  useEffect(()=>{
    if(!viewer.current||!props.active||!props.geometryFrame||focused.current.geometry===props.geometryFrame.key)return;
    focused.current.geometry=props.geometryFrame.key;fitCamera(props.geometryFrame.coordinates);
  },[props.geometryFrame?.key,props.active,revision]);
  useEffect(()=>{
    if(!viewer.current||!props.active||!props.selectedFootprint?.footprint||!(props.footprintFocusRevision??0)||focused.current.footprint===props.footprintFocusRevision)return;
    focused.current.footprint=props.footprintFocusRevision;
    fitCamera(geometryCoordinates(props.selectedFootprint.footprint));
  },[props.footprintFocusRevision,props.active,revision]);
  useEffect(()=>{
    const v=viewer.current,request=props.accessRequest;if(!v||!props.active||!request||request.placeId!==props.selectedPlaceId||!request.place||focused.current.accessRequest===request.key)return;
    const selection=accessSelection(request.place);if(!selection)return;
    const target=containerCamera(selection.node,{width:v.canvas.clientWidth,height:Math.max(1,v.canvas.clientHeight-(props.mapBottomInset??0)),bearing:camera.current.bearing,rightInset:mapPanelRightInset(v.canvas)},'open',selection.maximumZoom);
    focused.current.accessRequest=request.key;if(target)moveCamera({...camera.current,...target});
  },[props.accessRequest,props.selectedPlaceId,props.active,revision]);
  useEffect(()=>{
    const element=viewer.current?.canvas;if(!element)return;
    const cancel=()=>{focused.current.accessRequest=latest.current.accessRequest?.key;};
    for(const event of ['pointerdown','wheel','keydown'])element.addEventListener(event,cancel,{capture:true,passive:true});
    return()=>{for(const event of ['pointerdown','wheel','keydown'])element.removeEventListener(event,cancel,true);};
  },[revision]);
  useEffect(()=>{
    if(!viewer.current||!props.active||!props.accessOverlay||!(props.accessFitRevision??0)||focused.current.access===props.accessFitRevision)return;
    focused.current.access=props.accessFitRevision;
    fitCamera([...props.accessOverlay.parkings.map(p=>p.coordinate),
      ...props.accessOverlay.lines.flatMap(l=>l.coordinates),...(props.selectedFootprint?.footprint?geometryCoordinates(props.selectedFootprint.footprint):[])]);
  },[props.accessFitRevision,props.active,revision]);
  const navigate=(delta:number,north=false)=>{
    const v=viewer.current;if(!v||v.isDestroyed())return;
    // A sidebar resize changes the frustum, and a wheel gesture may precede
    // the debounced report. Step from the rendered camera, not that old report.
    v.render();const current=viewCamera(v,camera.current,cameraSurface.current);
    if(north)moveCamera({...current,bearing:0});
    else {cameraAnchor.current?.cancel();zoomSceneCamera(v,delta,current,cameraSurface.current);}
  };
  return <div className="cesium-map-wrapper"><div className="site-map cesium-place-map" role="region" aria-label={t('Cesium 3D locations map')}
    onPointerDown={touch.onPointerDown} onPointerMove={touch.onPointerMove} onPointerUp={touch.onPointerUp}
    onPointerCancel={touch.onPointerCancel} onContextMenu={event=>event.preventDefault()}>
    <div ref={host} className="cesium-map-host"/><div ref={handles} className="cesium-edit-handles"/>
    <div className="cesium-map-navigation maplibregl-ctrl-group" aria-label={t('Map navigation')}>
      <button type="button" aria-label={t('Zoom in')} onClick={()=>navigate(MAP_3D_ZOOM_STEP)}><Plus size={18} aria-hidden="true"/></button>
      <button type="button" aria-label={t('Zoom out')} onClick={()=>navigate(-MAP_3D_ZOOM_STEP)}><Minus size={18} aria-hidden="true"/></button>
      <button type="button" aria-label={t('Reset bearing to north')} onClick={()=>navigate(0,true)}><Navigation2 size={16} aria-hidden="true"/></button>
    </div>
    {message||osmMessage||streamMessage?<div className="cesium-map-status" role="status">{t(message??osmMessage??streamMessage!)}
      {streamMessage&&props.onRetry&&<button type="button" onClick={props.onRetry}>{t('Retry 3D')}</button>}</div>:null}
  </div>{!props.creditContainer&&<div ref={credits} className="cesium-map-credits"/>}</div>;
}
