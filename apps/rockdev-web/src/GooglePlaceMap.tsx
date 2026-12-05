import {accessSelection} from '@topomare/rockexplorer/map/selection-camera';
import {useDiscoveryMapModel} from './discovery-map.js';
import {Minus,Navigation2,Plus} from 'lucide-react';
import {authoredTrailHit} from './trail-map.js';
import {authorityRouteHit,placeNameVerification} from './map-hits.js';
import {unverifiedAccessibleName} from '@topomare/rockexplorer';
import {attachGoogleLocation} from './google-location-overlay.js';
import {useMapPickInput} from './use-map-pick-input.js';
import {attach3DZoomInput,MAP_3D_ZOOM_STEP} from './map-3d-zoom.js';
import {GoogleThematicScene} from './google-thematic-features.js';
import {useLanguage} from './language.js';
import {loadOsmSceneFeatures,type OsmViewport} from './osm-overlay-features.js';
import {createGoogleOsmElements,googleDashUnitMetres} from './google-osm-elements.js';
import { useEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent as ReactMouseEvent } from "react";
import {useMobileMapContextMenu} from './useMobileMapContextMenu.js';
import { PlaceMap } from "./PlaceMap.js";
import {buildMapNodesV1,isCountGroup,isGymGroup,mapNodeSelectionAncestors,mapPlaceOverlapV1} from '@topomare/rockexplorer/map/hierarchy';
import {discoveryGroupImage,discoveryGroupImageId,groupImageFactory,groupImageId} from '@topomare/rockexplorer/map/group-artwork';
import {disciplineMixes,placeIcon} from './map-icons.js';
import {sectorOpeningViewport,OBJECT_SELECTION_ZOOM,mapPanelRightInset} from '@topomare/rockexplorer/map/selection-camera';
import {containerCamera} from '@topomare/rockexplorer/map/container-zoom';
import {placeNameOnMap} from './map-overlay-policy.js';
import { GoogleMapSession } from "./google-map-session.js";
import {createGoogleParkingMarker} from './google-parking-marker.js';
import {createGoogleAccessLines,createGoogleAccessLabel} from './google-access-line.js';
import {googleAccessOverlaySupported} from './access-line-pieces.js';
import type {Google3DObservation} from '@topomare/rockdev-contracts';
import { GOOGLE_AUTH_FAILURE, loadGoogleMaps3D, type GoogleMapElement, type GoogleMarkerElement,
  type GoogleMaps3DLibrary } from "./google-maps-loader.js";
import { DEFAULT_MAP_CAMERA, GOOGLE_FOV, GOOGLE_INITIAL_TILT, googleRange, googleViewport, googleZoom, preserveCameraHandoffSelection,
  type MapCamera, type MapCameraRequest } from "./map-view-policy.js";
import { candidateDisplay, candidateGroupPresentation, candidatePresentation, candidateStageLabel, lifecyclePresentation, markerImage, placeMarkerKey } from "./presentation-registry.js";
import {placePendingReview} from './pending-review.js';
import { artworkRevision, markerDisplaySize } from "./place-artwork.js";
import { candidateMarkerImageId, discoveryMarkerImage } from "./discovery-marker.js";
import { areaFitZoom, detectorAreaVisible, isCurrentDetectorCandidate, candidateFramingBounds } from "./detector-map-policy.js";
import {discoveryCoverageGeoJson} from './discovery-coverage-layer.js';
import {mapPlacePriority} from './map-place-priority.js';
import { createGoogleCoveragePolygon, googleCoverageFillColor,createGoogleContainerPolygons } from "./google-coverage-polygons.js";
import {orderedContainerFootprints} from './container-footprint-style.js';
import {opportunityHit} from './map-opportunities.js';
import {PublishedTerrainSampler} from './published-terrain-sampler.js';
import {markerHit,placeMapHit,candidateMapHit,osmMapHit,accessMapHits,scanMapHit,geometryCoordinates,type MapHit} from './map-hits.js';
import {collectSpatialMapHits,type MapHitTarget} from './map-hit-spatial.js';
import {googleMapHitProjection} from './google-map-hit-projection.js';
import {googleHitHighlight} from './google-hit-highlight.js';
import {preserveGoogleGroundTarget} from './google-camera-anchor.js';
import {attachGoogleOrbitInput} from './google-orbit-input.js';
import {attachGoogleTouchInput} from './google-touch-input.js';
import {COMPACT_WORKSPACE_QUERY} from './compact-layout.js';

type Props = ComponentProps<typeof PlaceMap> & {
  apiKey?: string;
  frameWindow?: Window;
  onReady?: () => void;
  active: boolean;
  labelsEnabled: boolean;
  cameraRequest: MapCameraRequest;
  onCameraChange: (camera: MapCamera) => void;
  onLoading: (loading: boolean) => void;
  onFailure: (message: string,result?:Google3DObservation['result']) => void;
};
const cameraEvents = ["gmp-camerapositionchange", "gmp-centerchange", "gmp-rangechange", "gmp-headingchange", "gmp-tiltchange", "gmp-steadychange"];
type GoogleViewState={lat:number;lng:number;altitude:number;heading:number;tilt:number;width:number;height:number};
const sameGoogleView=(a:GoogleViewState,b:GoogleViewState)=>
  Math.abs(a.lat-b.lat)<1e-8&&Math.abs(a.lng-b.lng)<1e-8&&Math.abs(a.altitude-b.altitude)<.001&&
  Math.abs(((a.heading-b.heading+540)%360)-180)<.001&&Math.abs(a.tilt-b.tilt)<.001&&
  a.width===b.width&&a.height===b.height;
type GoogleMarkerItem = {
  id:string;coordinate:[number,number];selected:boolean;title:string;label?:string;icon:string;image:()=>ImageData;size:number;
  collisionBehavior:"REQUIRED_AND_HIDES_OPTIONAL"|"OPTIONAL_AND_HIDES_LOWER_PRIORITY";
  sizePreserved:boolean;zIndex:number;offset?:[number,number];activate:()=>void;hits?:()=>MapHit[];
};

export function GooglePlaceMap(input: Props) {
  const {t,language}=useLanguage();
  const discovery=useDiscoveryMapModel(input,language);
  const props={...input,hierarchyPlaces:discovery.places};
  const container = useRef<HTMLDivElement>(null);
  const pickInput=useMapPickInput(container);
  useEffect(()=>{
    props.registerCameraReader?.(()=>{
      const instance=map.current;if(!instance)return camera.current;
      const {lat,lng}=instance.center;
      if(![lat,lng,instance.range,instance.heading].every(Number.isFinite))return camera.current;
      return {center:[lng,lat],zoom:googleZoom(lat,instance.range,cameraHeight()),bearing:instance.heading,tilt:instance.tilt};
    });
    return()=>props.registerCameraReader?.(undefined);
  },[props.registerCameraReader]);
  const mapHost = useRef<HTMLDivElement>(null);
  const latest = useRef(props); latest.current = props;
  const map = useRef<GoogleMapElement | undefined>(undefined);
  const [revision, setRevision] = useState(0);
  const [thematicScene]=useState(()=>new GoogleThematicScene());
  useEffect(()=>()=>thematicScene.clear(),[thematicScene]);
  useEffect(()=>{
    const instance=map.current;if(!instance||!props.active)return;const doc=instance.ownerDocument;let start:[number,number]|undefined;
    const down=(event:PointerEvent)=>{start=[event.clientX,event.clientY];};
    const move=(event:PointerEvent)=>{if(start&&Math.hypot(event.clientX-start[0],event.clientY-start[1])>3){latest.current.onUserCameraGesture?.();start=undefined;}};
    const up=()=>{start=undefined;},wheel=()=>latest.current.onUserCameraGesture?.();
    doc.addEventListener('pointerdown',down,true);doc.addEventListener('pointermove',move,true);doc.addEventListener('pointerup',up,true);doc.addEventListener('wheel',wheel,{capture:true,passive:true});
    return()=>{doc.removeEventListener('pointerdown',down,true);doc.removeEventListener('pointermove',move,true);doc.removeEventListener('pointerup',up,true);doc.removeEventListener('wheel',wheel,true);};
  },[props.active,revision]);

  // The SDK host fills the map's border box; the wrapper's clientHeight can
  // differ. Camera conversions must use the actual native viewport.
  const cameraHeight=()=>map.current?.clientHeight||mapHost.current?.clientHeight||container.current?.clientHeight||700;
  const library = useRef<GoogleMaps3DLibrary | undefined>(undefined);
  const session = useRef<GoogleMapSession | undefined>(undefined);
  const camera = useRef<MapCamera>(DEFAULT_MAP_CAMERA);
  const [sceneReady,setSceneReady]=useState(false);
  const [zoom, setZoom] = useState(11);
  const [osmViewport,setOsmViewport]=useState<OsmViewport>();
  const dashUnitMetres=googleDashUnitMetres(osmViewport);
  const [osmMessage,setOsmMessage]=useState<string>();
  const [coverageMessage,setCoverageMessage]=useState<string>();
  const osmElements=useRef(new Map<string,{elements:HTMLElement[];signature:string;road:boolean;hit?:MapHit}>());
  const coverageHits=useRef<MapHit[]>([]);
  const markers = useRef(new Map<string, { element: GoogleMarkerElement; signature: string; item:GoogleMarkerItem; activate: () => void }>());
  const polygons=useRef(new Map<string,{element:HTMLElement;signature:string;interactive:boolean}>());
  const selectedPolygons=useRef<HTMLElement[]>([]);
  const accessElements=useRef<HTMLElement[]>([]);
  const fanLines=useRef<HTMLElement[]>([]);
  const icons = useRef(new Map<string, URL>());
  const centered = useRef<string | undefined>(undefined);
  const handedOff = useRef<number | undefined>(undefined);
  const lastMapReveal = useRef(0);
  const lastLocate = useRef<number | undefined>(undefined);
  const focused=useRef({accessRequest:props.accessRequest?.key,access:props.accessFitRevision,group:props.candidateGroupExplore?.revision,explore:props.exploreNode?.revision});
  const sceneIsSteady=useRef(false);
  const pendingGroundTarget=useRef<MapCamera|undefined>(undefined);
  const resolvedGroundTarget=useRef<MapCamera|undefined>(undefined);
  const cameraFrame=useRef<number|undefined>(undefined);
  const touchContext=useMobileMapContextMenu(()=>{
    latest.current.onRequireMapLibre?.('Google 3D cannot pick a terrain coordinate for a long press. Continue in MapLibre; the 3D map stays loaded.');
  },target=>!!mapHost.current?.contains(target));
  const profileStart=useRef<[number,number]|undefined>(undefined),measurement=useRef(0);
  function dispatchGoogleHits(event:Event|undefined,extra:readonly MapHit[]=[],fallback?:[number,number]){
    const p=latest.current,instance=map.current;if(!p.active||!instance)return;
    const native=(event as Event&{position?:{lng:number;lat:number}}|undefined)?.position;
    const coordinate:[number,number]|undefined=native&&Number.isFinite(native.lng)&&Number.isFinite(native.lat)?[native.lng,native.lat]:fallback;
    if(!coordinate)return;
    if(p.inspectCoordinate||p.markerPlacementEnabled||p.coordinatePicking||p.terrainTool!=='NONE'){
      void primaryCoordinate({position:{lng:coordinate[0],lat:coordinate[1]}} as unknown as Event);return;
    }
    if(p.approachDraft||p.geometryDraft||p.selectingScanCells)return;
    if(!p.onMapHits)return;
    const targets:MapHitTarget[]=[];
    for(const {item} of markers.current.values())if(item.hits)targets.push({geometry:{type:'Point',coordinates:item.coordinate},pointRadius:item.size/2,hits:item.hits});
    for(const feature of p.thematicFeatures??[])if(feature.authorityRoute){const hit=authorityRouteHit(feature.authorityRoute,feature.geometry);targets.push({geometry:feature.geometry,hits:()=>[hit]});}
    for(const {hit} of osmElements.current.values())if(hit)targets.push({geometry:hit.geometry,hits:()=>[hit]});
    for(const footprint of p.containerFootprints??[])if(footprint.interactive&&footprint.place.footprint)targets.push({geometry:footprint.place.footprint,hits:()=>[placeMapHit(footprint.place)!]});
    for(const hit of coverageHits.current)targets.push({geometry:hit.geometry,hits:()=>[hit]});
    for(const feature of p.thematicFeatures??[])if(feature.authoredTrail){const hit=authoredTrailHit(feature.authoredTrail,feature.geometry);targets.push({geometry:feature.geometry,hits:()=>[hit]});}
    if(p.accessOverlay)for(const hit of accessMapHits(p.accessOverlay))targets.push({geometry:hit.geometry,hits:()=>[hit]});
    p.onMapHits(collectSpatialMapHits(targets,coordinate,googleMapHitProjection(instance,container.current?.clientHeight||700),extra,Math.min(22,Math.ceil(camera.current.zoom)+2)));
  }
  useEffect(()=>{profileStart.current=undefined;measurement.current++;},[props.terrainTool,props.active]);
  useEffect(()=>{
    const instance=map.current,sdk=library.current,coordinate=props.draftMarker;
    if(!instance||!sdk||!props.active||!coordinate)return;
    const marker=new sdk.Marker3DInteractiveElement({position:{lng:coordinate[0],lat:coordinate[1]},
      altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,label:'Draft marker',collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',drawsWhenOccluded:true});
    instance.append(marker);return()=>marker.remove();
  },[props.active,props.draftMarker,revision]);
  async function primaryCoordinate(event:Event){
    const p=latest.current;if(!p.active)return;
    const point=(event as Event&{position?:{lng:number;lat:number}}).position;
    if(!point||![point.lng,point.lat].every(Number.isFinite))return;
    const coordinate:[number,number]=[point.lng,point.lat];
    if(p.inspectCoordinate){p.onInspectCoordinate?.(coordinate,{...pickInput.current});return;}
    if(p.markerPlacementEnabled){p.onDraftMarkerChange?.(coordinate);return;}
    if(p.coordinatePicking){p.onCoordinatePick(...coordinate);return;}
    if(p.terrainTool==='NONE'){dispatchGoogleHits(event);return;}
    // Google's click supplies only the location. All analytical elevation
    // values come from Rockdev's retained numeric product, never Google's mesh.
    const sampler=new PublishedTerrainSampler(p.rasterLayers?.find(layer=>layer.kind==='ELEVATION'),p.online!==false),issued=++measurement.current;
    if(p.terrainTool==='ELEVATION'){
      const sample=await sampler.point(coordinate);
      if(issued===measurement.current&&latest.current.active)latest.current.onTerrainMeasurement?.({kind:'ELEVATION',...sample});
    }else if(!profileStart.current)profileStart.current=coordinate;
    else{const from=profileStart.current;profileStart.current=undefined;const sample=await sampler.profile(from,coordinate);
      if(issued===measurement.current&&latest.current.active)latest.current.onTerrainMeasurement?.({kind:'PROFILE',from,to:coordinate,...sample});}
  }

  const currentCandidates=useMemo(()=>props.showDetectorCandidates
    ?(props.detectorCandidates??[]).filter(isCurrentDetectorCandidate):[],[props.detectorCandidates,props.showDetectorCandidates]);
  const openingViewport=osmViewport&&sectorOpeningViewport(osmViewport,props.hierarchyPlaces,{width:container.current?.clientWidth||1000,height:container.current?.clientHeight||700,bottomInset:props.mapBottomInset,bearing:camera.current.bearing});
  const mapNodes=useMemo(()=>buildMapNodesV1(props.hierarchyPlaces,zoom,openingViewport,props.hierarchyExpansion,discovery.hierarchyOptions),[props.hierarchyPlaces,zoom,osmViewport,props.hierarchyExpansion,props.mapBottomInset,discovery]);
  const containerTarget=(node:Parameters<typeof containerCamera>[0],direction:'open'|'close'='open',maximumZoom=22,exact=false)=>containerCamera(node,
    {width:container.current?.clientWidth||1000,height:Math.max(1,(container.current?.clientHeight||700)-(props.mapBottomInset??0)),bearing:camera.current.bearing,rightInset:mapPanelRightInset(container.current)},direction,maximumZoom,exact?undefined:camera.current.zoom);
  // A reloaded feed brings sectors the last camera report could not fit.
  useEffect(()=>{if(!props.active||!osmViewport)return;
    props.onViewportChange?.(sectorOpeningViewport(osmViewport,props.hierarchyPlaces,{width:container.current?.clientWidth||1000,height:container.current?.clientHeight||700,bottomInset:props.mapBottomInset,bearing:camera.current.bearing}));
  },[props.active,props.hierarchyPlaces,props.mapBottomInset]);
  const selectedAncestors=useMemo(()=>mapNodeSelectionAncestors(
    [...(props.selectedNodePlaceIds??[]),...(props.selectedPlaceId?[props.selectedPlaceId]:[])],props.hierarchyPlaces),
    [props.hierarchyPlaces,props.selectedPlaceId,props.selectedNodePlaceIds]);
  const placesById=useMemo(()=>new Map(props.hierarchyPlaces.map(place=>[place.placeId,place])),[props.hierarchyPlaces]);

  useEffect(()=>{const instance=map.current,sdk=library.current;if(!instance||!sdk||!props.active||!props.locationSource)return;
    return attachGoogleLocation(instance,sdk,props.locationSource);
  },[revision,props.active,props.locationSource]);
  function moveCamera(next: MapCamera) {
    focused.current.accessRequest=latest.current.accessRequest?.key;
    const instance = map.current;
    if (!instance) return;
    cancelGroundTarget();
    camera.current = next;
    pendingGroundTarget.current=next;
    sceneIsSteady.current=false;
    // The quarterly SDK can ignore a relative-ground flight to terrain that
    // has not rendered yet. Move to the requested view first, then resolve its
    // ground altitude when that scene is ready.
    instance.center={lng:next.center[0],lat:next.center[1]};
    instance.heading=next.bearing;if(next.tilt!==undefined)instance.tilt=next.tilt;
    instance.range=googleRange(next,cameraHeight());
    cameraFrame.current=requestAnimationFrame(()=>{
      cameraFrame.current=undefined;
      finishGroundTarget();
    });
  }

  function cancelGroundTarget(){
    if(cameraFrame.current!==undefined)cancelAnimationFrame(cameraFrame.current);
    cameraFrame.current=undefined;
    pendingGroundTarget.current=undefined;
    resolvedGroundTarget.current=undefined;
  }

  function finishGroundTarget(){
    const instance=map.current,next=pendingGroundTarget.current;
    if(!instance||!next||!sceneIsSteady.current||!latest.current.active)return;
    pendingGroundTarget.current=undefined;
    resolvedGroundTarget.current=next;
    // Camera animations support RELATIVE_TO_GROUND, unlike marker clamping.
    // Zero relative altitude keeps the target on the terrain in mountain areas.
    instance.flyCameraTo({ endCamera: { center: { lng: next.center[0], lat: next.center[1], altitude: 0 },
      altitudeMode: library.current!.AltitudeMode.RELATIVE_TO_GROUND, heading: next.bearing,
      range: googleRange(next, cameraHeight()), tilt: instance.tilt }, durationMillis: 0 });
  }

  function changeZoom(delta: number) {
    const instance = map.current;
    if (!instance) return;
    cancelGroundTarget();
    // Use the current SDK distance, including wheel/pinch and resize changes
    // that have not reached the debounced workspace camera report yet.
    const height=cameraHeight(),{lat,lng}=instance.center;
    const next:MapCamera = {center:[lng,lat],bearing:instance.heading,
      zoom:Math.max(0,Math.min(22,googleZoom(lat,instance.range,height)+delta))};
    camera.current = next;
    // Preserve the SDK's terrain-resolved target, including its altitude.
    // Flying to relative altitude zero solves that target again and can move
    // the latitude even when only a different viewing distance was requested.
    instance.range = googleRange(next, height);
  }

  function openContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    if(touchContext.suppressNative())return;
    if (!props.onMapContextMenu || !map.current || !container.current ||
        (event.target as Element).closest(".google-map-navigation")) return;
    props.onRequireMapLibre?.('Google 3D cannot pick an exact terrain coordinate for a secondary click. Continue in MapLibre; the 3D map stays loaded.');
  }

  useEffect(() => {
    if (!props.apiKey) return;
    setSceneReady(false);
    sceneIsSteady.current=false;
    let reportedReady=false;
    let lastView:GoogleViewState|undefined;
    let lastSdkTarget:[number,number]|undefined;
    let reportTimer: ReturnType<typeof setTimeout> | undefined;
    let observer: ResizeObserver | undefined;
    let removeZoomInput:(()=>void)|undefined;
    let removeOrbitInput:(()=>void)|undefined;
    let removeTouchInput:(()=>void)|undefined;
    const report = () => {
      const instance = map.current, element = container.current;
      if (!instance || !element || !latest.current.active || !element.clientHeight) return;
      const { lat, lng } = instance.center;
      if (![lat, lng, instance.range, instance.heading, instance.tilt].every(Number.isFinite)) return;
      const targetUnchanged=lastSdkTarget&&Math.abs(lastSdkTarget[0]-lng)<1e-8&&Math.abs(lastSdkTarget[1]-lat)<1e-8;
      lastSdkTarget=[lng,lat];
      const eye=instance.cameraPosition;
      if(eye&&[eye.lat,eye.lng,eye.altitude].every(Number.isFinite)){
        const view={lat:eye.lat,lng:eye.lng,altitude:eye.altitude,heading:instance.heading,tilt:instance.tilt,
          width:element.clientWidth,height:element.clientHeight};
        // Google can resolve a different ground target on a pointer action
        // while the actual camera stays fixed. Keep the logical map location
        // and grouping zoom for that unchanged view. Tolerances cover only
        // millimetres and subpixel SDK rounding.
        if(lastView&&sameGoogleView(lastView,view))return;
        lastView=view;
      }
      // Zooming around an unchanged SDK target retains the logical location,
      // including after an internal terrain adjustment during inspection.
      const center: [number,number]=targetUnchanged?camera.current.center:[lng,lat];
      camera.current = { center, zoom: googleZoom(center[1], instance.range, cameraHeight()), bearing: instance.heading };
      latest.current.onCameraChange(camera.current);
      const viewport=googleViewport(camera.current, instance.range, instance.tilt, instance.clientWidth||element.clientWidth, cameraHeight());
      latest.current.onViewportChange?.(sectorOpeningViewport(viewport,latest.current.hierarchyPlaces,{width:instance.clientWidth||element.clientWidth,height:cameraHeight(),bottomInset:latest.current.mapBottomInset,bearing:camera.current.bearing}));setOsmViewport(viewport);
      setZoom(camera.current.zoom);
    };
    const scheduleReport = () => {
      latest.current.onMapContextMenu?.(undefined);
      clearTimeout(reportTimer); reportTimer = setTimeout(report, 180);
    };
    const initialSceneReady=(event:Event)=>{
      sceneIsSteady.current=(event as Event & {isSteady?:boolean}).isSteady===true;
      if(sceneIsSteady.current){setSceneReady(true);
        if(resolvedGroundTarget.current&&map.current)preserveGoogleGroundTarget(map.current,
          resolvedGroundTarget.current.center,googleRange(resolvedGroundTarget.current,cameraHeight()));
        finishGroundTarget();
        if(!reportedReady){reportedReady=true;latest.current.onReady?.();}}
    };
    const retained = new GoogleMapSession({
      load: () => loadGoogleMaps3D(props.apiKey!,props.frameWindow??window),
      create: sdk => {
        const next = latest.current.cameraRequest;
        camera.current=next;
        handedOff.current=next.revision;
        setZoom(next.zoom);
        return new sdk.Map3DElement({ center: { lng: next.center[0], lat: next.center[1] },
          range: googleRange(next, cameraHeight()), heading: next.bearing,
          tilt: GOOGLE_INITIAL_TILT, maxTilt: 75, minAltitude: 2, fov: GOOGLE_FOV,
          // Rockdev's OSM-label switch controls its own retained source data.
          // Google's native POI labels are not equivalent to those preferences.
          mode: "SATELLITE",
          gestureHandling: "GREEDY", defaultUIHidden: true });
      },
      attach: (instance, sdk) => {
        map.current = instance; library.current = sdk;
        instance.style.width = "100%"; instance.style.height = "100%";
        for (const event of cameraEvents) instance.addEventListener(event, scheduleReport);
        instance.addEventListener('gmp-steadychange',initialSceneReady);
        for(const event of ['pointerdown','wheel','keydown'])instance.addEventListener(event,cancelGroundTarget,{capture:true,passive:true});
        removeOrbitInput=attachGoogleOrbitInput(instance,()=>!!latest.current.active&&!latest.current.selectingScanCells);
        removeTouchInput=attachGoogleTouchInput(instance,()=>!!latest.current.active&&!latest.current.selectingScanCells,()=>{cancelGroundTarget();touchContext.cancel();});
        // Google POI labels are for orientation. No Places requests are needed.
        instance.addEventListener("gmp-click", event => {
          if(touchContext.suppressNative())return;
          event.preventDefault(); latest.current.onMapContextMenu?.(undefined);
          void primaryCoordinate(event);
        });
        mapHost.current!.append(instance);
        mapHost.current!.tabIndex=0;
        removeZoomInput=attach3DZoomInput(mapHost.current!,delta=>changeZoom(delta),()=>!!latest.current.active&&!latest.current.selectingScanCells);
        observer = new ResizeObserver(scheduleReport); observer.observe(container.current!);
        setRevision(value => value + 1);
      },
      onLoading: loading => latest.current.onLoading(loading),
      onFailure: (message,result) => latest.current.onFailure(message,result),
    });
    session.current = retained;
    const frame=props.frameWindow??window;
    const authFailure = () => retained.fail("Google 3D could not be authorized. Continue in 2D.",'INVALID');
    frame.addEventListener(GOOGLE_AUTH_FAILURE, authFailure);
    retained.setActive(latest.current.active);
    return () => {
      clearTimeout(reportTimer); observer?.disconnect();
      removeZoomInput?.();
      removeOrbitInput?.();
      removeTouchInput?.();
      cancelGroundTarget();
      frame.removeEventListener(GOOGLE_AUTH_FAILURE, authFailure);
      for (const event of cameraEvents) map.current?.removeEventListener(event, scheduleReport);
      map.current?.removeEventListener('gmp-steadychange',initialSceneReady);
      for(const event of ['pointerdown','wheel','keydown'])map.current?.removeEventListener(event,cancelGroundTarget,true);
      markers.current.clear(); icons.current.clear();
      for (const value of osmElements.current.values()) for(const element of value.elements)element.remove();
      osmElements.current.clear();
      for(const polygon of polygons.current.values())polygon.element.remove();polygons.current.clear();
      for(const polygon of selectedPolygons.current)polygon.remove();selectedPolygons.current=[];
      for(const line of fanLines.current)line.remove();fanLines.current=[];
      retained.dispose(); map.current = undefined; library.current = undefined;
      session.current = undefined;
    };
  }, [props.apiKey,props.frameWindow]);

  useEffect(() => {
    if(!props.active)cancelGroundTarget();
    session.current?.setActive(props.active);
  }, [props.active]);
  const osmIds=(props.overlaySourceIds??[]).join(',');
  const osmCategories=(props.poiCategories??[]).join(',');
  useEffect(()=>{
    const c=new AbortController(),sdk=library.current,instance=map.current;
    const clear=()=>{for(const value of osmElements.current.values())for(const element of value.elements)element.remove();osmElements.current.clear();};
    setOsmMessage(undefined);
    if(!props.active){clear();return ()=>c.abort();}
    if(!props.roadsEnabled)for(const [key,value] of osmElements.current)if(value.road){
      for(const element of value.elements)element.remove();osmElements.current.delete(key);
    }
    if(!sceneReady||!props.mapCatalog||!osmViewport||!sdk||!instance)return ()=>c.abort();
    void loadOsmSceneFeatures(props.mapCatalog,osmViewport,osmIds?osmIds.split(','):[],{
      roads:!!props.roadsEnabled,
      ...(props.trailsEnabled===undefined?{}:{trails:props.trailsEnabled}),...(props.viaFerratasEnabled===undefined?{}:{viaFerratas:props.viaFerratasEnabled}),
      water:true,pois:props.poisEnabled!==false,names:props.labelsEnabled,buildings:!!props.buildingsEnabled,
      ...(props.poiCategories?{poiCategories:props.poiCategories}:{}),
    },c.signal).then(async result=>{
      if(c.signal.aborted)return;
      await Promise.all([document.fonts.load('13px "Noto Sans"'),document.fonts.load('italic 13px "Noto Sans"')]);c.signal.throwIfAborted();
      let markerCount=0,operations=0,sliceStarted=performance.now();const keep=new Set<string>();
      const lineCount=result.features.filter(f=>f.geometry.type==='LineString').length;
      const fragmentBudget=Math.max(3,Math.min(48,Math.floor(6000/Math.max(1,lineCount)/3)));
      let elementCount=0;
      for(const feature of result.features){
        c.signal.throwIfAborted();
        if(++operations>=24||performance.now()-sliceStarted>=4){await new Promise(resolve=>setTimeout(resolve,0));
          c.signal.throwIfAborted();operations=0;sliceStarted=performance.now();}
        if((feature.kind==='LABEL'||feature.kind==='POI')&&++markerCount>250){setOsmMessage('Zoom in to see more OSM detail.');continue;}
        const key=feature.key,signature=JSON.stringify([feature.kind,feature.geometry,feature.properties,props.labelsEnabled,fragmentBudget,dashUnitMetres]);keep.add(key);
        const retained=osmElements.current.get(key);
        if(retained?.signature===signature){
          if(elementCount+retained.elements.length>12000){keep.delete(key);setOsmMessage('Zoom in to see more OSM detail.');}
          else elementCount+=retained.elements.length;
          continue;
        }
        const hit=feature.kind==='WATER'?undefined:osmMapHit(feature.kind==='LABEL'?(feature.properties.label_group==='roads'?'ROAD':feature.properties.label_group==='trails'?'TRAIL':'POI'):feature.kind,feature.key,feature.geometry,feature.properties);
        const elements=createGoogleOsmElements(sdk,feature,{names:props.labelsEnabled,
          ...(hit?{onHit:(event:Event)=>dispatchGoogleHits(event,[hit],geometryCoordinates(hit.geometry)[0])}:{}),
          onTrail:properties=>latest.current.onTrailSegment?.(properties),onBuilding:facts=>latest.current.onBuildingSelect?.(facts)},fragmentBudget,dashUnitMetres);
        if(!elements.length){keep.delete(key);continue;}
        if(elementCount+elements.length>12000){for(const element of elements)element.remove();keep.delete(key);setOsmMessage('Zoom in to see more OSM detail.');continue;}
        elementCount+=elements.length;
        const previous=osmElements.current.get(key)?.elements;instance.append(...elements);
        osmElements.current.set(key,{elements,signature,road:feature.kind==='ROAD',...(hit?{hit}:{})});previous?.forEach(element=>element.remove());
      }
      for(const [key,value] of osmElements.current)if(!keep.has(key)){for(const element of value.elements)element.remove();osmElements.current.delete(key);}
      if(result.limited)setOsmMessage('Zoom in to see more OSM detail.');
    }).catch(()=>{if(!c.signal.aborted)setOsmMessage('OSM overlays could not load in this 3D view. Use 2D for the complete layer.');});
    return ()=>c.abort();
  },[props.active,props.mapCatalog,osmIds,osmCategories,props.roadsEnabled,props.trailsEnabled,props.viaFerratasEnabled,props.poisEnabled,props.labelsEnabled,props.buildingsEnabled,osmViewport,revision,sceneReady,dashUnitMetres]);

  useEffect(()=>{
    const instance=map.current,sdk=library.current;if(!instance||!sdk||!props.active){thematicScene.clear();return;}
    try{thematicScene.sync(sdk,instance,props.thematicFeatures??[],point=>{
      if(latest.current.inspectCoordinate)latest.current.onInspectCoordinate?.(point,{...pickInput.current});},(event,feature)=>{
        if(feature.authoredTrail)dispatchGoogleHits(event,[authoredTrailHit(feature.authoredTrail,feature.geometry)],geometryCoordinates(feature.geometry)[0]);
        else if(feature.authorityRoute)dispatchGoogleHits(event,[authorityRouteHit(feature.authorityRoute,feature.geometry)],geometryCoordinates(feature.geometry)[0]);},dashUnitMetres);}
    catch(error){props.onRasterError?.(error instanceof Error?error.message:'Map layers could not render');}
  },[props.active,props.thematicFeatures,revision,thematicScene,dashUnitMetres]);

  useEffect(()=>{
    const instance=map.current,sdk=library.current;
    const clear=()=>{for(const value of polygons.current.values())value.element.remove();polygons.current.clear();coverageHits.current=[];};
    if(!instance||!sdk||!props.active){clear();setCoverageMessage(undefined);return;}
    const coverage=discoveryCoverageGeoJson(props.scanCoverage,props.showScanCoverage===true,props.scanCoverageStale===true,
      props.selectedScanCellIds,props.coverageMode,props.coverageOpacity);
    coverageHits.current=coverage.features.map(scanMapHit);
    if(props.geologyOutline)coverage.features.push({type:'Feature',id:'geology-outline',geometry:props.geologyOutline,properties:{selected:false,color:'#e11d48',opacity:0,stage:'Selected geological unit',borderColor:'#e11d48',borderWidth:3}});
    for(const cell of props.scanningCells??[]){
      coverage.features.push({type:'Feature',id:`plan:${cell.x}:${cell.y}`,geometry:cell.geometry,
        properties:{selected:false,color:'#0891b2',opacity:0,stage:'Scanning plan',borderColor:cell.unknown.length?'#d97706':cell.stageId?'#0891b2':'#64748b',borderWidth:2}});
      for(const part of cell.mask.components)if(part.geometry)coverage.features.push({type:'Feature',id:`mask:${cell.x}:${cell.y}:${part.kind}`,
        geometry:part.geometry,properties:{selected:false,color:part.kind==='URBAN'?'#b45309':'#7e22ce',opacity:.25,
          stage:part.kind==='URBAN'?'Urban exclusion':'Geology exclusion',borderColor:'#64748b',borderWidth:0}});
    }
    for(const cell of props.prioritySelection??[])if(!coverage.features.some(f=>f.id===cell.id))coverage.features.push({type:'Feature',id:cell.id,
      geometry:cell.geometry,properties:{selected:true,color:'#facc15',opacity:0,stage:'',borderColor:'#facc15',borderWidth:5}});
    if(!coverage.features.length){clear();setCoverageMessage(undefined);return;}
    if(!sdk.Polygon3DInteractiveElement&&!sdk.Polygon3DElement){
      clear();setCoverageMessage('Scan coverage is unavailable in this Google 3D version. Use 2D to view it.');return;
    }
    const keep=new Set<string>(),created:Array<{key:string;signature:string;element:HTMLElement;interactive:boolean}>=[];
    let usedFallback=false;
    try {
      for(const feature of coverage.features){
        if(feature.geometry.type!=='Polygon'&&feature.geometry.type!=='MultiPolygon')continue;
        const parts=feature.geometry.type==='Polygon'?[feature.geometry.coordinates]:feature.geometry.coordinates;
        parts.forEach((rings,index)=>{
          const key=`${feature.id}:${index}`,signature=JSON.stringify([rings,feature.properties]);keep.add(key);
          const retained=polygons.current.get(key);
          const selectable=coverageHits.current.some(hit=>hit.id===String(feature.id));
          if(retained?.signature===signature){if(selectable&&!retained.interactive)usedFallback=true;return;}
          const color=String(feature.properties!.color),opacity=Math.max(0,Math.min(1,Number(feature.properties!.opacity)));
          const polygon=createGoogleCoveragePolygon(sdk,rings,{
            strokeColor:feature.properties!.selected?'#facc15':String(feature.properties!.borderColor),
            strokeWidth:feature.properties!.selected?5:Number(feature.properties!.borderWidth??1.5),
            fillColor:googleCoverageFillColor(color,opacity),
          });
          polygon.element.setAttribute('aria-label',`Scan coverage: ${feature.properties!.stage}`);
          if(polygon.interactive&&selectable)polygon.element.addEventListener('gmp-click',event=>{
            event.stopPropagation();if(latest.current.onMapHits)dispatchGoogleHits(event,[scanMapHit(feature)],geometryCoordinates(feature.geometry)[0]);
            else latest.current.onScanCoverageSelect?.(String(feature.id));});
          else if(selectable)usedFallback=true;
          created.push({key,signature,...polygon});
        });
      }
      if(created.length)instance.append(...created.map(replacement=>replacement.element));
      for(const replacement of created){
        const previous=polygons.current.get(replacement.key)?.element;
        polygons.current.set(replacement.key,replacement);previous?.remove();
      }
      for(const [key,value] of polygons.current)if(!keep.has(key)){value.element.remove();polygons.current.delete(key);}
      setCoverageMessage(usedFallback?'Scan coverage is visible, but cell selection is unavailable in this Google 3D version.':undefined);
    } catch(caught) {
      for(const replacement of created)replacement.element.remove();clear();
      console.warn('Google 3D scan coverage failure',caught);
      setCoverageMessage('Scan coverage could not render in 3D. The 3D map remains available; toggle coverage to retry or use 2D.');
    }
  },[props.active,props.scanCoverage,props.showScanCoverage,props.scanCoverageStale,props.selectedScanCellIds,props.prioritySelection,props.scanningCells,props.geologyOutline,props.coverageMode,props.coverageOpacity,revision]);

  const areaPolygons=useRef<HTMLElement[]>([]);
  const areaCandidates=useMemo(()=>currentCandidates.filter(candidate=>candidate.footprint&&
    detectorAreaVisible(candidate.candidateId===props.selectedDetectorCandidateId)),
    [currentCandidates,props.selectedDetectorCandidateId]);
  // Geometry and hit details can change under the same ID. Identical snapshots
  // and camera motion must still retain the existing SDK polygons.
  const areaSignature=useMemo(()=>JSON.stringify(areaCandidates),[areaCandidates]);
  useEffect(()=>{
    for(const polygon of areaPolygons.current)polygon.remove();areaPolygons.current=[];
    const instance=map.current,sdk=library.current;
    if(!instance||!sdk||!props.active)return;
    for(const candidate of areaCandidates){
      const color=candidateDisplay(candidate).color,selected=candidate.candidateId===props.selectedDetectorCandidateId;
      const polygon=createGoogleCoveragePolygon(sdk,candidate.footprint!.coordinates,{fillColor:googleCoverageFillColor(color,selected?.22:.1),
        strokeColor:color,strokeWidth:selected?3:1.6,zIndex:1});
      polygon.element.setAttribute('aria-label',candidateDisplay(candidate).label);
      if(polygon.interactive)polygon.element.addEventListener('gmp-click',event=>{
        event.stopPropagation();
        const hit=markerHit(candidateMapHit(candidate));
        if(latest.current.onMapHits)dispatchGoogleHits(event,[hit],candidate.location.coordinates);
        else latest.current.onDetectorCandidateSelect?.(candidate.candidateId);
      });
      instance.append(polygon.element);areaPolygons.current.push(polygon.element);
    }
    return()=>{for(const polygon of areaPolygons.current)polygon.remove();areaPolygons.current=[];};
  },[props.active,areaSignature,props.selectedDetectorCandidateId,revision]);
  useEffect(()=>{
    for(const polygon of selectedPolygons.current)polygon.remove();selectedPolygons.current=[];
    const instance=map.current,sdk=library.current;
    if(!instance||!sdk||!props.active)return;
    const footprints=props.containerFootprints??(props.selectedFootprint?[{place:props.selectedFootprint,active:true,interactive:false}]:[]);
    for(const {place,active,interactive,faded} of orderedContainerFootprints(footprints)){
      if(!place.footprint)continue;
      const parts=place.footprint.type==='Polygon'?[place.footprint.coordinates]:place.footprint.coordinates;
      for(const rings of parts){
      const {polygon,casing}=createGoogleContainerPolygons(sdk,rings,place.kind,active,props.containerColors,faded);
      if(casing){instance.append(casing.element);selectedPolygons.current.push(casing.element);}
      polygon.element.setAttribute('aria-label',`${unverifiedAccessibleName(place.name,placeNameVerification(place),t)} footprint`);
      if(interactive&&polygon.interactive)polygon.element.addEventListener('gmp-click',event=>{
        event.stopPropagation();if(latest.current.onMapHits)dispatchGoogleHits(event,[markerHit(placeMapHit(place)!)],place.labelPoint?.coordinates??rings[0]?.[0]);
        else latest.current.onSelect(place.placeId);});
      instance.append(polygon.element);selectedPolygons.current.push(polygon.element);
      }
    }
    return()=>{for(const polygon of selectedPolygons.current)polygon.remove();selectedPolygons.current=[];};
  },[props.active,props.selectedFootprint,props.containerFootprints,props.containerColors,revision]);

  useEffect(()=>{
    for(const element of accessElements.current)element.remove();accessElements.current=[];
    const instance=map.current,sdk=library.current,overlay=props.accessOverlay;
    if(!instance||!sdk||!props.active||!overlay||!googleAccessOverlaySupported(overlay.lines,overlay.parkings.length))return;
    const created:HTMLElement[]=[];
    const hits=accessMapHits(overlay);
    for(const line of overlay.lines){const elements=createGoogleAccessLines(sdk,line,props.approachDraft?undefined:overlay.onPaths,
      props.onMapHits?event=>dispatchGoogleHits(event,hits.filter(hit=>line.choices.some(choice=>hit.key===`approach:${choice.approachId}:${choice.pathId}`)),line.coordinates[0]):undefined);
      created.push(...elements);
      created.push(createGoogleAccessLabel(sdk,line,props.approachDraft?undefined:overlay.onPaths,
        props.onMapHits?event=>dispatchGoogleHits(event,hits.filter(hit=>line.choices.some(choice=>hit.key===`approach:${choice.approachId}:${choice.pathId}`)),line.coordinates[Math.floor(line.coordinates.length/2)]):undefined));}
    for(const parking of overlay.parkings){const element=createGoogleParkingMarker(sdk,parking,props.frameWindow??window);
      if(!props.approachDraft)element.addEventListener('gmp-click',event=>{event.stopPropagation();
        if(latest.current.onMapHits)dispatchGoogleHits(event,hits.filter(hit=>hit.key==='parking:'+parking.parkingId),parking.coordinate);
        else overlay.onParking(parking.parkingId);});created.push(element);}
    if(created.length)instance.append(...created);accessElements.current=created;
    return()=>{for(const element of created)element.remove();accessElements.current=[];};
  },[props.active,props.accessOverlay,props.approachDraft,props.frameWindow,revision]);
  useEffect(()=>{
    const instance=map.current,sdk=library.current;if(!instance||!sdk||!props.active||!props.highlightedHit)return;
    const elements=googleHitHighlight(sdk,props.highlightedHit,props.containerColors);instance.append(...elements);return()=>elements.forEach(element=>element.remove());
  },[props.active,props.highlightedHit,props.containerColors,revision]);

  useEffect(()=>{
    const request=props.accessRequest;if(!props.active||!map.current||!request||request.placeId!==props.selectedPlaceId||!request.place||focused.current.accessRequest===request.key)return;
    const selection=accessSelection(request.place);if(!selection)return;
    const target=containerTarget(selection.node,'open',selection.maximumZoom,true);
    focused.current.accessRequest=request.key;if(target)moveCamera({...camera.current,...target});
  },[props.accessRequest,props.selectedPlaceId,props.active,revision]);
  useEffect(()=>{
    const element=container.current;if(!element)return;
    const cancel=()=>{focused.current.accessRequest=latest.current.accessRequest?.key;};
    for(const event of ['pointerdown','wheel','keydown'])element.addEventListener(event,cancel,{capture:true,passive:true});
    return()=>{for(const event of ['pointerdown','wheel','keydown'])element.removeEventListener(event,cancel,true);};
  },[revision]);
  useEffect(()=>{
    const overlay=props.accessOverlay;if(!props.active||!map.current||!overlay||(props.accessFitRevision??0)<=0||focused.current.access===props.accessFitRevision)return;
    focused.current.access=props.accessFitRevision;
    const coordinates=[...overlay.parkings.map(value=>value.coordinate),...overlay.lines.flatMap(value=>value.coordinates)];
    if(props.selectedFootprint?.footprint)coordinates.push(...geometryCoordinates(props.selectedFootprint.footprint));if(!coordinates.length)return;
    const west=Math.min(...coordinates.map(value=>value[0])),east=Math.max(...coordinates.map(value=>value[0])),
      south=Math.min(...coordinates.map(value=>value[1])),north=Math.max(...coordinates.map(value=>value[1])),
      span=Math.max(east-west,(north-south)/Math.max(.2,Math.cos((south+north)/2*Math.PI/180)),1e-5),zoom=Math.max(3,Math.min(18,Math.log2(360/span)-1.5));
    moveCamera({...camera.current,center:[(west+east)/2,(south+north)/2],zoom});
  },[props.active,props.accessFitRevision,props.accessOverlay,props.selectedFootprint,revision]);

  useEffect(()=>{
    const request=props.candidateGroupExplore;
    if(props.active&&map.current&&request&&focused.current.group!==request.revision){focused.current.group=request.revision;moveCamera({...camera.current,center:request.coordinate,zoom:request.zoom});}
  },[props.active,props.candidateGroupExplore?.revision,revision]);

  useEffect(()=>{
    const node=props.exploreNode?.node;
    if(!props.active||!map.current||!node||node.nextExpansionZoom===null||focused.current.explore===props.exploreNode?.revision)return;
    focused.current.explore=props.exploreNode?.revision;
    if(node.kind==='PLACE'||node.area||props.exploreNode?.fitBounds){const target=containerTarget(node,props.exploreNode?.direction,props.exploreNode?.maximumZoom,props.exploreNode?.intent==='access');
      if(target){moveCamera({...camera.current,...target});return;}}
    const height=container.current?.clientHeight||700;
    const mobile=window.matchMedia(COMPACT_WORKSPACE_QUERY).matches;
    const width=container.current?.clientWidth||1000;
    const [[west,south],[east,north]]=node.bounds;
    const usableWidth=Math.max(100,width-(mobile?48:Math.min(440,width*.4)+48));
    const usableHeight=Math.max(100,height-(mobile?Math.min((props.mapBottomInset??0)+64,height*.45):112));
    const cosine=Math.max(.2,Math.cos(node.point[1]*Math.PI/180));
    const fitScale=Math.min(usableWidth*360/(512*Math.max(east-west,1e-5)),usableHeight*360*cosine/(512*Math.max(north-south,1e-5)));
    const fitZoom=Math.max(3,Math.min(20,Math.log2(fitScale)-1));
    const targetZoom=props.exploreNode?.fitBounds?Math.min(fitZoom,props.exploreNode.maximumZoom??node.nextExpansionZoom):Math.max(camera.current.zoom,node.nextExpansionZoom);
    const latitudeSpan=360*height/(512*2**targetZoom)*Math.cos(node.point[1]*Math.PI/180);
    const panelShift=mobile?latitudeSpan*Math.min(.25,(props.mapBottomInset??0)/(2*height)):0;
    const longitudeShift=mobile?0:360/(512*2**targetZoom)*Math.min(200,width*.2);
    moveCamera({...camera.current,center:[node.point[0]+longitudeShift,node.point[1]-panelShift],zoom:targetZoom});
  },[props.active,props.exploreNode?.revision,props.mapBottomInset,revision]);
  useEffect(() => {
    if (!props.active || !map.current || handedOff.current === props.cameraRequest.revision) return;
    handedOff.current = props.cameraRequest.revision;
    moveCamera(props.cameraRequest);
    // A view change keeps the viewed area, even when a previously selected item
    // has since been panned out of view. New selections still recenter below.
    if(!preserveCameraHandoffSelection(lastMapReveal.current,props.mapRevealRevision??0)){lastMapReveal.current=props.mapRevealRevision??0;}
    else {centered.current = selectionKey(props);lastLocate.current = props.discoveryLocate?.revision;
      focused.current={accessRequest:props.accessRequest?.key,access:props.accessFitRevision,group:props.candidateGroupExplore?.revision,explore:props.exploreNode?.revision};}
  }, [props.active, props.cameraRequest, props.mapRevealRevision, revision]);

  useEffect(() => {
    if (!props.active || !map.current) return;
    const key = selectionKey(props);
    if (key === centered.current) return;
    let coordinate: [number, number] | undefined;
    let nextZoom = camera.current.zoom;
    if (props.geographicSelection) {
      coordinate = props.geographicSelection.location.coordinates; nextZoom = Math.max(15, nextZoom);
    } else if (props.selectedDetectorCandidateId) {
      const candidate = props.detectorCandidates?.find(item => item.candidateId === props.selectedDetectorCandidateId);
      const bounds = candidateFramingBounds(candidate);
      if (candidate && bounds) {
        const height = container.current?.clientHeight || 700;
        const width = container.current?.clientWidth || 1000;
        const mobile = window.matchMedia(COMPACT_WORKSPACE_QUERY).matches;
        const usableWidth = Math.max(100, width - (mobile ? 48 : Math.min(440, width * .4) + 48));
        const usableHeight = Math.max(100, height - (mobile ? Math.min((props.mapBottomInset ?? 0) + 64, height * .45) : 112));
        const targetZoom = areaFitZoom(bounds, usableWidth, usableHeight, candidate.location.coordinates[1] ?? 0);
        centered.current = key;
        moveCamera({ ...camera.current, center: [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2], zoom: targetZoom });
        return;
      }
      coordinate = candidate?.location.coordinates; nextZoom = OBJECT_SELECTION_ZOOM;
    }
    if (coordinate) { centered.current = key; moveCamera({ ...camera.current, center: coordinate, zoom: nextZoom }); }
    else if (!key) centered.current = undefined;
  }, [props.active, props.geographicSelection, props.geographicLocateRevision, props.selectedPlaceId,props.selectedFootprint,
    props.selectedDetectorCandidateId, props.discoveryLocate, props.hierarchyPlaces, props.detectorCandidates, revision]);

  useEffect(() => {
    if (!props.active || !map.current || !props.discoveryLocate || lastLocate.current === props.discoveryLocate.revision) return;
    lastLocate.current = props.discoveryLocate.revision;
    moveCamera({ ...camera.current, center: props.discoveryLocate.coordinate, zoom: Math.max(17, camera.current.zoom) });
  }, [props.active, props.discoveryLocate, revision]);

  useEffect(() => {
    const instance = map.current, sdk = library.current;
    if (!instance || !sdk || !props.active) return;
    const bounds:GeoJSON.BBox=osmViewport?[osmViewport.west,osmViewport.south,osmViewport.east,osmViewport.north]:[-180,-85,180,85];
    const items:GoogleMarkerItem[]=[];
    if(props.scanningOrigin)items.push({id:'scanning-origin',coordinate:props.scanningOrigin,selected:true,title:t('Scanning plan expansion center'),
      icon:'scanning-origin',image:geographicMarkerImage,size:32,sizePreserved:true,collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:130,activate:()=>undefined});
    // Groups and containers are ringed by the disciplines they hold, as on the 2D map (Rockexplorer 1.21.0).
    const mixes=disciplineMixes(props.hierarchyPlaces);
    for(const node of mapNodes){
      if(node.bounds[1][0]<bounds[0]!||node.bounds[0][0]>bounds[2]!||node.bounds[1][1]<bounds[1]!||node.bounds[0][1]>bounds[3]!)continue;
      // Every group the shared collision pass makes (Rockexplorer marker-collapse pipeline), not only gyms.
      if(isCountGroup(node)){
        const selected=node.children.some(child=>selectedAncestors.has(child.placeId)),icon=groupImageId(node,mixes);
        items.push({id:node.key,coordinate:node.point,selected,
          title:isGymGroup(node)?t('{count} climbing gyms',{count:node.immediateMemberCount}):t('{count} places',{count:node.immediateMemberCount}),
          icon:`${icon}:${artworkRevision()}`,image:groupImageFactory(icon)!,
          size:markerDisplaySize(zoom,selected),sizePreserved:true,collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:selected?320:300,
          activate:()=>node.nextExpansionZoom!==null?moveCamera({...camera.current,...(node.kind==='COUNT_GROUP'&&node.area?containerTarget(node):undefined)??{center:node.point,zoom:node.nextExpansionZoom}}):latest.current.onNodeSelect?.(node)});
        continue;
      }
      if(node.kind!=='PLACE')continue;
      const place=placesById.get(node.placeId);if(!place||place.kind==='SEARCH_AREA')continue;
      const selected=selectedAncestors.has(place.placeId);
      items.push({id:`place:${place.placeId}`,coordinate:node.point,selected,
        hits:()=>[markerHit(placeMapHit(place,undefined,place.parentPlaceId?placesById.get(place.parentPlaceId)?.name:undefined)!)],
        title:`${unverifiedAccessibleName(place.name,placeNameVerification(place),t)} · ${lifecyclePresentation[place.lifecycle].label}${placePendingReview(place)?' · Pending review':''}`,
        ...(placeNameOnMap(place.kind,zoom,props.labelsEnabled)?{label:place.name}:{}),
        icon:`${placeIcon(place,mixes).id}:${artworkRevision()}`,
        image:placeIcon(place,mixes).image,size:markerDisplaySize(zoom,selected),sizePreserved:true,
        collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:mapPlacePriority(place,selected),
        activate:()=>{
          const peers=mapNodes.filter(n=>n.kind==='PLACE');
          const overlap=mapPlaceOverlapV1(peers,node.key,zoom,props.hierarchyPlaces);
          if(latest.current.onNodeSelect)latest.current.onNodeSelect(overlap??node);
          else latest.current.onSelect(place.placeId);
        }});
    }
    for(const node of discovery.nodes(zoom,props.hierarchyExpansion,openingViewport)){
      const family=discovery.family(node);
      if(node.kind==='GROUP'){
        const selected=discovery.selected(node,props.selectedPlaceId,props.selectedDetectorCandidateId),label=discovery.label(node),size=markerDisplaySize(zoom,selected),icon=discoveryGroupImageId(family,label,selected);
        items.push({id:node.key,coordinate:node.point,selected,offset:node.offset,
          ...(node.nextExpansionZoom===null?{hits:()=>discovery.members(node).slice(0,1001).map(opportunityHit)}:{}),
          title:t(family==='SEARCH_AREA'?'{count} search areas':'{count} opportunities',{count:node.count.toLocaleString()}),
          icon:`${icon}:${size}`,image:()=>discoveryGroupImage(family,label,selected),size,sizePreserved:true,
          collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:selected?110:family==='SEARCH_AREA'?40:30,
          activate:()=>node.nextExpansionZoom!==null?moveCamera({...camera.current,...(node.area?containerTarget(node):undefined)??{center:node.point,zoom:node.nextExpansionZoom}}):latest.current.onCandidateGroupSelect?.(discovery.choice(node))});
        continue;
      }
      const opportunity=discovery.byKey.get(node.key);if(!opportunity)continue;
      if(opportunity.kind==='PLACE'){
        const place=opportunity.place,selected=place.placeId===props.selectedPlaceId;
        items.push({id:opportunity.key,coordinate:opportunity.coordinate,selected,hits:()=>[opportunityHit(opportunity)],
          title:`${unverifiedAccessibleName(place.name,placeNameVerification(place),t)} · ${lifecyclePresentation[place.lifecycle].label}${placePendingReview(place)?' · Pending review':''}`,
          ...(placeNameOnMap(place.kind,zoom,props.labelsEnabled)?{label:place.name}:{}),
          icon:`place:${placeMarkerKey(place)}:${place.lifecycle}:${artworkRevision()}`,
          image:()=>markerImage(placeMarkerKey(place),place.lifecycle),size:markerDisplaySize(zoom,selected),sizePreserved:true,
          collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:selected?100:1,
          activate:()=>latest.current.onSelect(place.placeId)});
        continue;
      }
      const candidate=opportunity.candidate;
      const selected=candidate.candidateId===props.selectedDetectorCandidateId;
      items.push({id:`candidate:${candidate.candidateId}`,coordinate:candidate.location.coordinates,selected,
        hits:()=>[markerHit(candidateMapHit(candidate))],
        title:`${candidateDisplay(candidate).label} · ${candidateGroupPresentation[candidatePresentation[candidate.candidateKind].group].item} · ${candidateStageLabel(candidate.status)}`,
        icon:`${candidateMarkerImageId(candidate)}:${artworkRevision()}`,image:()=>discoveryMarkerImage(candidateDisplay(candidate).artwork,candidate.status),
        size:markerDisplaySize(zoom,selected),sizePreserved:true,
        collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:selected?100:1,
        activate:()=>latest.current.onDetectorCandidateSelect?.(candidate.candidateId)});
    }
    if (props.geographicSelection) items.push({ id: "geographic-selection",
      coordinate: props.geographicSelection.location.coordinates, selected: true,
      title: props.geographicSelection.name, icon: "geographic-selection",image: geographicMarkerImage,size:44,sizePreserved:true,
      collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:500,activate:()=>undefined });
    for(const line of fanLines.current)line.remove();fanLines.current=[];
    if(props.fanNode?.kind==='COUNT_GROUP'){
      const members=props.fanNode.children.slice(0,32);
      const radius=Math.min(110,Math.max(48,members.length*12));
      const longitudePerPixel=360/(512*2**zoom),latitudePerPixel=longitudePerPixel*Math.cos(props.fanNode.point[1]*Math.PI/180);
      members.forEach((child,index)=>{
        const angle=-Math.PI/2+index*2*Math.PI/members.length;
        const coordinate:[number,number]=[props.fanNode!.point[0]+Math.cos(angle)*radius*longitudePerPixel,
          props.fanNode!.point[1]-Math.sin(angle)*radius*latitudePerPixel];
        const place=placesById.get(child.placeId);
        const markerKind=placeMarkerKey(place??{kind:child.kind});
        const lifecycle=place?.lifecycle??'DEVELOPMENT_STARTED';
        items.push({id:`fan:${child.placeId}`,coordinate,selected:true,title:unverifiedAccessibleName(child.name,placeNameVerification(place),t),
          ...(place?{hits:()=>[markerHit(placeMapHit(place)!)]}:{}),
          icon:`fan:${markerKind}:${lifecycle}:${artworkRevision()}`,image:()=>markerImage(markerKind,lifecycle),size:markerDisplaySize(zoom),sizePreserved:true,
          collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:600,
          activate:()=>latest.current.onSelect(child.placeId)});
        if(sdk.Polyline3DElement){
          const line=new sdk.Polyline3DElement({path:[{lng:child.point[0],lat:child.point[1]},
            {lng:coordinate[0],lat:coordinate[1]}],altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,
            drawsOccludedSegments:true,strokeColor:'#102a43',strokeWidth:2,zIndex:190});
          instance.append(line);fanLines.current.push(line);
        }
      });
    }
    const desired = new Set(items.map(item => item.id));
    for (const [id, marker] of markers.current) if (!desired.has(id)) { marker.element.remove(); markers.current.delete(id); }
    const added:GoogleMarkerElement[]=[];
    for (const item of items) {
      let marker = markers.current.get(item.id);
      const signature = JSON.stringify([item.coordinate,item.title,item.label,item.icon,item.selected,item.size,item.sizePreserved,item.collisionBehavior,item.zIndex,item.offset]);
      if(marker?.signature===signature){marker.activate=item.activate;marker.item=item;continue;}
      const iconKey=`${item.icon}:${item.size}`;
      let icon = icons.current.get(iconKey);
      if (!icon) {
        const pixels=normalizeGoogleMarkerImage(item.image(),item.size);
        const frameGlobal=(props.frameWindow??window) as Window&typeof globalThis;
        const canvas=frameGlobal.document.createElement("canvas");
        canvas.width = pixels.width; canvas.height = pixels.height;
        canvas.getContext("2d")!.putImageData(new frameGlobal.ImageData(
          new Uint8ClampedArray(pixels.data),pixels.width,pixels.height),0,0);
        // Keep every DOM value owned by the isolated Google frame. Firefox
        // enforces Web IDL realms even when cross-frame values serialize alike.
        const created=new frameGlobal.URL(canvas.toDataURL());icons.current.set(iconKey,created);icon=created;
      }
      if(!marker){
        const slotted=Boolean(item.offset?.some(Boolean));
        const element = slotted?new sdk.MarkerElement({altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,
          anchorLeft:`calc(-50% + ${item.offset![0]}px)`,anchorTop:`calc(-100% + ${item.offset![1]}px)`,collisionBehavior:item.collisionBehavior}):
          new sdk.Marker3DInteractiveElement({ altitudeMode: sdk.AltitudeMode.CLAMP_TO_GROUND,
          collisionBehavior:item.collisionBehavior,sizePreserved:true,drawsWhenOccluded:true });
        const record={element,signature,item,activate:item.activate};
        element.position={lng:item.coordinate[0],lat:item.coordinate[1]};element.title=item.title;
        if(item.label)element.label=item.label;
        element.zIndex=item.zIndex;
        element.addEventListener("gmp-click",event=>{event.stopPropagation();
          if(latest.current.onMapHits&&record.item.hits)dispatchGoogleHits(event,record.item.hits(),record.item.coordinate);else record.activate();});
        // The optimized renderer requires images inside a frame-owned template.
        // A direct <img> is silently ignored. This keeps the shared MapLibre
        // artwork without thousands of custom-HTML overlays in Google's scene.
        if(slotted){const button=googleSlotButton((props.frameWindow??window).document,icon.href,item.size,item.title);
          button.addEventListener('click',event=>{event.stopPropagation();record.activate();});element.append(button);
        }else element.append(googleMarkerTemplate((props.frameWindow??window).document,icon.href,item.size));
        marker=record;markers.current.set(item.id,marker);added.push(element);
        continue;
      }
      const previous=marker.item;
      marker.activate=item.activate;marker.signature=signature;
      // Each SDK property write invalidates its overlay. A changed count must
      // not re-clamp every marker, reset its image, or repeat collision layout.
      if(previous.coordinate[0]!==item.coordinate[0]||previous.coordinate[1]!==item.coordinate[1])
        marker.element.position={lng:item.coordinate[0],lat:item.coordinate[1]};
      if(previous.title!==item.title)marker.element.title=item.title;
      if(previous.label!==item.label)marker.element.label=item.label??'';
      if(previous.zIndex!==item.zIndex)marker.element.zIndex=item.zIndex;
      if(previous.collisionBehavior!==item.collisionBehavior)marker.element.collisionBehavior=item.collisionBehavior;
      if(previous.icon!==item.icon||previous.size!==item.size){
        if(item.offset?.some(Boolean)){const button=googleSlotButton((props.frameWindow??window).document,icon.href,item.size,item.title);
          const current=marker;button.addEventListener('click',event=>{event.stopPropagation();current.activate();});marker.element.replaceChildren(button);
        }else marker.element.replaceChildren(googleMarkerTemplate((props.frameWindow??window).document,icon.href,item.size));
      }
      marker.item=item;
    }
    if(added.length)instance.append(...added);
  },[props.active,props.selectedPlaceId,props.selectedDetectorCandidateId,props.geographicSelection,props.scanningOrigin,t,
    discovery,mapNodes,placesById,osmViewport,revision,zoom,props.selectedNodeKey,props.fanNode,selectedAncestors]);

  return <div ref={container} className="site-map google-place-map" role="region" aria-label={t("Google 3D locations map")}
    onPointerDown={touchContext.onPointerDown} onPointerMove={touchContext.onPointerMove}
    onPointerUp={touchContext.onPointerUp} onPointerCancel={touchContext.onPointerCancel}
    onContextMenu={openContextMenu}>
    <div ref={mapHost} className="google-map-host"/>
    <div className="google-map-navigation maplibregl-ctrl maplibregl-ctrl-group" aria-label={t("Map navigation")}>
      <button type="button" aria-label={t("Zoom in")} title={t("Zoom in")} onClick={()=>changeZoom(MAP_3D_ZOOM_STEP)}><Plus size={18} aria-hidden="true"/></button>
      <button type="button" aria-label={t("Zoom out")} title={t("Zoom out")} onClick={()=>changeZoom(-MAP_3D_ZOOM_STEP)}><Minus size={18} aria-hidden="true"/></button>
      <button type="button" aria-label={t("Reset bearing to north")} title={t("Reset bearing to north")}
        onClick={()=>moveCamera({...camera.current,bearing:0})}><Navigation2 size={16} aria-hidden="true"/></button>
    </div>
    {osmMessage||coverageMessage?<div className="google-map-error" role="status">{[osmMessage,coverageMessage].filter((value):value is string=>Boolean(value)).map(value=>t(value)).join(' ')}</div>:null}
  </div>;
}

function googleSlotButton(document:Document,url:string,size:number,title:string):HTMLButtonElement{
  const button=document.createElement('button');button.type='button';button.ariaLabel=title;
  button.style.cssText='padding:0;border:0;background:transparent;cursor:pointer;display:block;line-height:0';
  const image=document.createElement('img');image.src=url;image.alt='';image.width=size;image.height=size;button.append(image);return button;
}

function googleMarkerTemplate(document:Document,url:string,size:number):HTMLTemplateElement{
  const image=document.createElement('img');image.src=url;image.alt='';image.width=size;image.height=size;
  const template=document.createElement('template');template.content.append(image);return template;
}

function selectionKey(props: Props): string | undefined {
  if (props.geographicSelection) return `geo:${props.geographicSelection.featureId}:${props.geographicLocateRevision}`;
  if (props.selectedDetectorCandidateId) {
    const footprint = candidateFramingBounds(props.detectorCandidates?.find(item => item.candidateId === props.selectedDetectorCandidateId));
    return `candidate:${props.selectedDetectorCandidateId}${footprint ? ":footprint" : ""}`;
  }
  if (props.selectedPlaceId) return `place:${props.selectedPlaceId}`;
  return undefined;
}

function geographicMarkerImage(): ImageData {
  const canvas = document.createElement("canvas"); canvas.width = 32; canvas.height = 32;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#ffffff"; context.font = "24px sans-serif";
  context.textAlign = "center"; context.textBaseline = "middle"; context.fillText("⌖", 16, 16);
  return context.getImageData(0, 0, 32, 32);
}

function normalizeGoogleMarkerImage(pixels:ImageData,size:number):ImageData{
  if(pixels.width===size&&pixels.height===size)return pixels;
  const source=document.createElement('canvas'),target=document.createElement('canvas');
  source.width=pixels.width;source.height=pixels.height;source.getContext('2d')!.putImageData(pixels,0,0);
  target.width=size;target.height=size;
  const context=target.getContext('2d',{willReadFrequently:true});if(!context)throw new Error('Browser cannot size Google map markers');
  context.imageSmoothingEnabled=true;context.imageSmoothingQuality='high';context.drawImage(source,0,0,size,size);
  return context.getImageData(0,0,size,size);
}
