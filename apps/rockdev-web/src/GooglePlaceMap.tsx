import {useLanguage} from './language.js';
import {loadOsmFeatures,type OsmViewport} from './osm-overlay-features.js';
import {trailPresentation,RESTRICTED_TRAIL_CASING} from './presentation-registry.js';
import { useEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent as ReactMouseEvent } from "react";
import {useMobileMapContextMenu} from './useMobileMapContextMenu.js';
import { PlaceMap } from "./PlaceMap.js";
import {buildMapNodesV1,mapNodeSelectionAncestors,mapPlaceOverlapV1} from '@topomare/rockdev-contracts';
import { GoogleMapSession } from "./google-map-session.js";
import type {Google3DObservation} from '@topomare/rockdev-contracts';
import { GOOGLE_AUTH_FAILURE, loadGoogleMaps3D, type GoogleMapElement, type GoogleMarkerElement,
  type GoogleMaps3DLibrary } from "./google-maps-loader.js";
import { DEFAULT_MAP_CAMERA, GOOGLE_FOV, GOOGLE_INITIAL_TILT, googleGroundCoordinate, googleRange, googleViewport, googleZoom, preserveCameraHandoffSelection,
  type MapCamera, type MapCameraRequest } from "./map-view-policy.js";
import { candidateGroupPresentation, candidatePresentation, candidateStatusPresentation, candidateClusterColor, lifecyclePresentation, markerImage } from "./presentation-registry.js";
import { discoveryMarkerImage } from "./discovery-marker.js";
import { isCurrentDetectorCandidate } from "./detector-map-policy.js";
import {discoveryCoverageGeoJson} from './discovery-coverage-layer.js';
import {isHumanMapPlace,mapPlacePriority} from './map-place-priority.js';
import { createGoogleCoveragePolygon, googleCoverageFillColor } from "./google-coverage-polygons.js";
import {GoogleClusterIdentity} from './google-cluster-identity.js';
import {
  GOOGLE_CANDIDATE_CLUSTER_MAX_ZOOM, GOOGLE_CANDIDATE_CLUSTER_RADIUS,
  googleClusterLeafIds, googleMarkerClusterIndex, googleMarkerClusters,
  type GoogleClusterPointProperties,
} from "./google-map-clusters.js";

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
  id:string;coordinate:[number,number];selected:boolean;title:string;icon:string;image:()=>ImageData;size:number;
  collisionBehavior:"REQUIRED_AND_HIDES_OPTIONAL"|"OPTIONAL_AND_HIDES_LOWER_PRIORITY";
  sizePreserved:boolean;zIndex:number;activate:()=>void;
};

export function GooglePlaceMap(props: Props) {
  const {t}=useLanguage();
  const container = useRef<HTMLDivElement>(null);
  const mapHost = useRef<HTMLDivElement>(null);
  const latest = useRef(props); latest.current = props;
  const map = useRef<GoogleMapElement | undefined>(undefined);
  const library = useRef<GoogleMaps3DLibrary | undefined>(undefined);
  const session = useRef<GoogleMapSession | undefined>(undefined);
  const camera = useRef<MapCamera>(DEFAULT_MAP_CAMERA);
  const [revision, setRevision] = useState(0);
  const [sceneReady,setSceneReady]=useState(false);
  const [zoom, setZoom] = useState(11);
  const [osmViewport,setOsmViewport]=useState<OsmViewport>();
  const [osmMessage,setOsmMessage]=useState<string>();
  const [coverageMessage,setCoverageMessage]=useState<string>();
  const osmElements=useRef(new Map<string,{element:HTMLElement;signature:string}>());
  const markers = useRef(new Map<string, { element: GoogleMarkerElement; signature: string; item:GoogleMarkerItem; activate: () => void }>());
  const clusterIdentity=useRef(new GoogleClusterIdentity());
  const polygons=useRef(new Map<string,{element:HTMLElement;signature:string;interactive:boolean}>());
  const selectedPolygons=useRef<HTMLElement[]>([]);
  const accessElements=useRef<HTMLElement[]>([]);
  const fanLines=useRef<HTMLElement[]>([]);
  const icons = useRef(new Map<string, URL>());
  const centered = useRef<string | undefined>(undefined);
  const handedOff = useRef<number | undefined>(undefined);
  const lastMapReveal = useRef(0);
  const lastLocate = useRef<number | undefined>(undefined);
  const sceneIsSteady=useRef(false);
  const pendingGroundTarget=useRef<MapCamera|undefined>(undefined);
  const cameraFrame=useRef<number|undefined>(undefined);
  const parentPoint=(x:number,y:number)=>{const rect=props.frameWindow?.frameElement?.getBoundingClientRect();
    return {x:x+(rect?.left??0),y:y+(rect?.top??0)};};
  const touchContext=useMobileMapContextMenu((x,y)=>{
    const instance=map.current,rect=container.current?.getBoundingClientRect();
    if(!instance||!rect||!latest.current.onMapContextMenu)return;
    latest.current.onMapContextMenu({coordinate:googleGroundCoordinate(camera.current,instance.range,instance.tilt,
      rect.width,rect.height,x-rect.left,y-rect.top),...parentPoint(x,y)});
  },target=>!!mapHost.current?.contains(target));

  const currentCandidates=useMemo(()=>props.showDetectorCandidates
    ?(props.detectorCandidates??[]).filter(isCurrentDetectorCandidate):[],[props.detectorCandidates,props.showDetectorCandidates]);
  const candidatesById=useMemo(()=>new Map(currentCandidates.map(candidate=>[candidate.candidateId,candidate])),[currentCandidates]);
  const candidateClusterIndex=useMemo(()=>googleMarkerClusterIndex(currentCandidates.map(candidate=>({
    type:'Feature' as const,geometry:candidate.location,properties:{id:candidate.candidateId,
      selected:false} satisfies GoogleClusterPointProperties,
  })),GOOGLE_CANDIDATE_CLUSTER_RADIUS,GOOGLE_CANDIDATE_CLUSTER_MAX_ZOOM),[currentCandidates]);
  const mapNodes=useMemo(()=>buildMapNodesV1(props.hierarchyPlaces,zoom,osmViewport),[props.hierarchyPlaces,zoom,osmViewport]);
  const selectedAncestors=useMemo(()=>mapNodeSelectionAncestors(
    [...(props.selectedNodePlaceIds??[]),...(props.selectedPlaceId?[props.selectedPlaceId]:[])],props.hierarchyPlaces),
    [props.hierarchyPlaces,props.selectedPlaceId,props.selectedNodePlaceIds]);
  const placesById=useMemo(()=>new Map(props.hierarchyPlaces.map(place=>[place.placeId,place])),[props.hierarchyPlaces]);

  function moveCamera(next: MapCamera) {
    const instance = map.current;
    if (!instance) return;
    cancelGroundTarget();
    camera.current = next;
    pendingGroundTarget.current=next;
    // The quarterly SDK can ignore a relative-ground flight to terrain that
    // has not rendered yet. Move to the requested view first, then resolve its
    // ground altitude when that scene is ready.
    instance.center={lng:next.center[0],lat:next.center[1]};
    instance.heading=next.bearing;
    instance.range=googleRange(next,container.current?.clientHeight||700);
    cameraFrame.current=requestAnimationFrame(()=>{
      cameraFrame.current=undefined;
      finishGroundTarget();
    });
  }

  function cancelGroundTarget(){
    if(cameraFrame.current!==undefined)cancelAnimationFrame(cameraFrame.current);
    cameraFrame.current=undefined;
    pendingGroundTarget.current=undefined;
  }

  function finishGroundTarget(){
    const instance=map.current,next=pendingGroundTarget.current;
    if(!instance||!next||!sceneIsSteady.current||!latest.current.active)return;
    pendingGroundTarget.current=undefined;
    // Camera animations support RELATIVE_TO_GROUND, unlike marker clamping.
    // Zero relative altitude keeps the target on the terrain in mountain areas.
    instance.flyCameraTo({ endCamera: { center: { lng: next.center[0], lat: next.center[1], altitude: 0 },
      altitudeMode: library.current!.AltitudeMode.RELATIVE_TO_GROUND, heading: next.bearing,
      range: googleRange(next, container.current?.clientHeight || 700), tilt: instance.tilt }, durationMillis: 0 });
  }

  function changeZoom(delta: number) {
    const instance = map.current;
    if (!instance) return;
    cancelGroundTarget();
    const next = { ...camera.current, zoom: Math.max(0, Math.min(22, camera.current.zoom + delta)) };
    camera.current = next;
    // Preserve the SDK's terrain-resolved target, including its altitude.
    // Flying to relative altitude zero solves that target again and can move
    // the latitude even when only a different viewing distance was requested.
    instance.range = googleRange(next, container.current?.clientHeight || 700);
  }

  function openContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    if(touchContext.suppressNative())return;
    if (!props.onMapContextMenu || !map.current || !container.current ||
        (event.target as Element).closest(".google-map-navigation")) return;
    const rect = container.current.getBoundingClientRect();
    props.onMapContextMenu({
      coordinate: googleGroundCoordinate(camera.current, map.current.range, map.current.tilt,
        rect.width, rect.height, event.clientX - rect.left, event.clientY - rect.top),
      ...parentPoint(event.clientX,event.clientY),
    });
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
      camera.current = { center, zoom: googleZoom(center[1], instance.range, element.clientHeight), bearing: instance.heading };
      latest.current.onCameraChange(camera.current);
      const viewport=googleViewport(camera.current, instance.range, instance.tilt, element.clientWidth, element.clientHeight);
      latest.current.onViewportChange?.(viewport);setOsmViewport(viewport);
      setZoom(camera.current.zoom);
    };
    const scheduleReport = () => {
      latest.current.onMapContextMenu?.(undefined);
      clearTimeout(reportTimer); reportTimer = setTimeout(report, 180);
    };
    const initialSceneReady=(event:Event)=>{
      sceneIsSteady.current=(event as Event & {isSteady?:boolean}).isSteady===true;
      if(sceneIsSteady.current){setSceneReady(true);finishGroundTarget();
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
          range: googleRange(next, container.current?.clientHeight || 700), heading: next.bearing,
          tilt: GOOGLE_INITIAL_TILT, maxTilt: 65, fov: GOOGLE_FOV,
          mode: latest.current.labelsEnabled ? "HYBRID" : "SATELLITE",
          bounds: { west: -32.5, south: 28.5, east: -5.2, north: 43 },
          gestureHandling: "GREEDY", defaultUIHidden: true });
      },
      attach: (instance, sdk) => {
        map.current = instance; library.current = sdk;
        instance.style.width = "100%"; instance.style.height = "100%";
        for (const event of cameraEvents) instance.addEventListener(event, scheduleReport);
        instance.addEventListener('gmp-steadychange',initialSceneReady);
        instance.addEventListener('pointerdown',cancelGroundTarget);
        // Google POI labels are for orientation. No Places requests are needed.
        instance.addEventListener("gmp-click", event => {
          if(touchContext.suppressNative())return;
          event.preventDefault(); latest.current.onMapContextMenu?.(undefined);
        });
        mapHost.current!.append(instance);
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
      cancelGroundTarget();
      frame.removeEventListener(GOOGLE_AUTH_FAILURE, authFailure);
      for (const event of cameraEvents) map.current?.removeEventListener(event, scheduleReport);
      map.current?.removeEventListener('gmp-steadychange',initialSceneReady);
      map.current?.removeEventListener('pointerdown',cancelGroundTarget);
      markers.current.clear(); icons.current.clear();clusterIdentity.current.clear();
      for (const value of osmElements.current.values()) value.element.remove();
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
  useEffect(()=>{
    const c=new AbortController(),sdk=library.current,instance=map.current;
    const clear=()=>{for(const value of osmElements.current.values())value.element.remove();osmElements.current.clear();};
    setOsmMessage(undefined);
    if(!props.active){clear();return ()=>c.abort();}
    if(!sceneReady||!props.mapCatalog||!osmViewport||!sdk||!instance)return ()=>c.abort();
    void loadOsmFeatures(props.mapCatalog,osmViewport,osmIds?osmIds.split(','):[],props.poisEnabled!==false,c.signal).then(result=>{
      if(c.signal.aborted)return;
      let poiCount=0;const keep=new Set<string>(),added:Array<{key:string;element:HTMLElement;signature:string}>=[];
      for(const feature of result.features){
        const p=feature.properties,key=feature.key,signature=JSON.stringify([feature.geometry,p]);
        keep.add(key);
        if(osmElements.current.get(key)?.signature===signature)continue;
        let element:HTMLElement;
        if(feature.geometry.type==='LineString'){
          if(!sdk.Polyline3DElement){setOsmMessage('OSM trails are unavailable in this Google 3D version. Use 2D to view them.');continue;}
          const trail=trailPresentation[String(p.trailClass) as keyof typeof trailPresentation]??trailPresentation.PATH;
          element=new sdk.Polyline3DElement({path:feature.geometry.coordinates.map(c=>({lng:c[0],lat:c[1]})),
            altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,strokeColor:trail.color,strokeWidth:3,
            outerColor:['PRIVATE','PROHIBITED'].includes(String(p.accessClass))?RESTRICTED_TRAIL_CASING:'#402c16',outerWidth:0.4,zIndex:0});
          element.setAttribute('aria-label',`OSM trail: ${p.name??trail.label}`);
        }else{
          if(++poiCount>250){setOsmMessage('Zoom in to see more OSM points of interest.');continue;}
          element=new sdk.Marker3DInteractiveElement({position:{lng:feature.geometry.coordinates[0],lat:feature.geometry.coordinates[1]},
            altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,label:String(p.name??p.kind??'OSM point of interest'),
            sizePreserved:true,drawsWhenOccluded:true,zIndex:0});
          element.append(new sdk.PinElement({background:'#fffdf7',borderColor:'#4a6674',glyphColor:'#27434d',glyphText:'·',scale:0.5}));
          element.setAttribute('aria-label',`OSM point of interest: ${p.name??p.kind??''}`);
        }
        added.push({key,element,signature});
      }
      if(added.length)instance.append(...added.map(value=>value.element));
      for(const value of added){const previous=osmElements.current.get(value.key)?.element;
        osmElements.current.set(value.key,value);previous?.remove();}
      for(const [key,value] of osmElements.current)if(!keep.has(key)){value.element.remove();osmElements.current.delete(key);}
      if(result.limited)setOsmMessage('Zoom in to see more OSM detail.');
    }).catch(()=>{if(!c.signal.aborted)setOsmMessage('OSM overlays could not load. Move the map to retry.');});
    return ()=>c.abort();
  },[props.active,props.mapCatalog,osmIds,props.poisEnabled,osmViewport,revision,sceneReady]);

  useEffect(()=>{
    const instance=map.current,sdk=library.current;
    const clear=()=>{for(const value of polygons.current.values())value.element.remove();polygons.current.clear();};
    if(!instance||!sdk||!props.active){clear();setCoverageMessage(undefined);return;}
    const coverage=discoveryCoverageGeoJson(props.scanCoverage,props.showScanCoverage===true,props.scanCoverageStale===true,
      props.selectedScanCellIds,props.coverageMode,props.coverageOpacity);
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
          if(retained?.signature===signature){if(!retained.interactive)usedFallback=true;return;}
          const color=String(feature.properties!.color),opacity=Math.max(0,Math.min(1,Number(feature.properties!.opacity)));
          const polygon=createGoogleCoveragePolygon(sdk,rings,{
            strokeColor:feature.properties!.selected?'#facc15':String(feature.properties!.borderColor),
            strokeWidth:feature.properties!.selected?5:Number(feature.properties!.borderWidth??1.5),
            fillColor:googleCoverageFillColor(color,opacity),
          });
          polygon.element.setAttribute('aria-label',`Scan coverage: ${feature.properties!.stage}`);
          if(polygon.interactive)polygon.element.addEventListener('gmp-click',()=>latest.current.onScanCoverageSelect?.(String(feature.id)));
          else usedFallback=true;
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

  useEffect(()=>{
    for(const polygon of selectedPolygons.current)polygon.remove();selectedPolygons.current=[];
    const instance=map.current,sdk=library.current,place=props.selectedFootprint;
    if(!instance||!sdk||!props.active||!place)return;
    for(const rings of [place.footprint.coordinates]){
      const polygon=createGoogleCoveragePolygon(sdk,rings,{fillColor:googleCoverageFillColor('#facc15',0.16),
        strokeColor:'#facc15',strokeWidth:4});
      polygon.element.setAttribute('aria-label',`${place.name} footprint`);
      instance.append(polygon.element);selectedPolygons.current.push(polygon.element);
    }
    return()=>{for(const polygon of selectedPolygons.current)polygon.remove();selectedPolygons.current=[];};
  },[props.active,props.selectedFootprint,revision]);

  useEffect(()=>{
    for(const element of accessElements.current)element.remove();accessElements.current=[];
    const instance=map.current,sdk=library.current,overlay=props.accessOverlay;
    if(!instance||!sdk||!props.active||!overlay)return;
    const created:HTMLElement[]=[];
    if(sdk.Polyline3DElement)for(const line of overlay.lines){const element=new sdk.Polyline3DElement({
      path:line.coordinates.map(coordinate=>({lng:coordinate[0],lat:coordinate[1]})),altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,
      drawsOccludedSegments:true,strokeColor:line.preferred?'#f59e0b':'#2f855a',strokeWidth:line.preferred?7:4,zIndex:line.preferred?320:300});
      element.setAttribute('aria-label',line.choices.map(choice=>choice.name).join(', '));
      if(!props.approachDraft)element.addEventListener('gmp-click',event=>{event.stopPropagation();overlay.onPaths(line.choices);});created.push(element);}
    const frameDocument=(props.frameWindow??window).document;
    for(const parking of overlay.parkings){const element=new sdk.Marker3DInteractiveElement({altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,
      collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',sizePreserved:true,drawsWhenOccluded:true});
      element.position={lng:parking.coordinate[0],lat:parking.coordinate[1]};element.title=parking.name;element.zIndex=340;
      const badge=frameDocument.createElement('div');badge.textContent='P';badge.title=parking.name;badge.setAttribute('aria-label',`Parking: ${parking.name}`);
      Object.assign(badge.style,{width:'30px',height:'30px',border:'2px solid white',borderRadius:'50%',background:'#1f2937',color:'white',
        fontWeight:'800',display:'grid',placeItems:'center',boxShadow:'0 2px 7px #0008'});element.append(badge);
      if(!props.approachDraft)element.addEventListener('gmp-click',event=>{event.stopPropagation();overlay.onParking(parking.parkingId);});created.push(element);}
    if(created.length)instance.append(...created);accessElements.current=created;
    return()=>{for(const element of created)element.remove();accessElements.current=[];};
  },[props.active,props.accessOverlay,props.approachDraft,props.frameWindow,revision]);

  useEffect(()=>{
    const overlay=props.accessOverlay;if(!props.active||!map.current||!overlay||(props.accessFitRevision??0)<=0)return;
    const coordinates=[...overlay.parkings.map(value=>value.coordinate),...overlay.lines.flatMap(value=>value.coordinates)];
    if(props.selectedFootprint)coordinates.push(...props.selectedFootprint.footprint.coordinates.flat() as [number,number][]);if(!coordinates.length)return;
    const west=Math.min(...coordinates.map(value=>value[0])),east=Math.max(...coordinates.map(value=>value[0])),
      south=Math.min(...coordinates.map(value=>value[1])),north=Math.max(...coordinates.map(value=>value[1])),
      span=Math.max(east-west,(north-south)/Math.max(.2,Math.cos((south+north)/2*Math.PI/180)),1e-5),zoom=Math.max(3,Math.min(18,Math.log2(360/span)-1.5));
    moveCamera({...camera.current,center:[(west+east)/2,(south+north)/2],zoom});
  },[props.active,props.accessFitRevision,props.accessOverlay,props.selectedFootprint,revision]);

  useEffect(()=>{
    const request=props.candidateGroupExplore;
    if(props.active&&map.current&&request)moveCamera({...camera.current,center:request.coordinate,zoom:request.zoom});
  },[props.active,props.candidateGroupExplore?.revision,revision]);

  useEffect(()=>{
    const node=props.exploreNode?.node;
    if(!props.active||!map.current||!node||node.nextExpansionZoom===null)return;
    const height=container.current?.clientHeight||700;
    const targetZoom=Math.max(camera.current.zoom,node.nextExpansionZoom);
    const mobile=window.matchMedia('(max-width: 800px)').matches;
    const latitudeSpan=360*height/(512*2**targetZoom)*Math.cos(node.point[1]*Math.PI/180);
    const panelShift=mobile?latitudeSpan*Math.min(.25,(props.mapBottomInset??0)/(2*height)):0;
    const width=container.current?.clientWidth||1000;
    const longitudeShift=mobile?0:360/(512*2**targetZoom)*Math.min(200,width*.2);
    moveCamera({...camera.current,center:[node.point[0]+longitudeShift,node.point[1]-panelShift],zoom:targetZoom});
  },[props.active,props.exploreNode?.revision,props.mapBottomInset,revision]);
  useEffect(() => { if (map.current) map.current.mode = props.labelsEnabled ? "HYBRID" : "SATELLITE"; }, [props.labelsEnabled, revision]);
  useEffect(() => {
    if (!props.active || !map.current || handedOff.current === props.cameraRequest.revision) return;
    handedOff.current = props.cameraRequest.revision;
    moveCamera(props.cameraRequest);
    // A view change keeps the viewed area, even when a previously selected item
    // has since been panned out of view. New selections still recenter below.
    if(!preserveCameraHandoffSelection(lastMapReveal.current,props.mapRevealRevision??0)){lastMapReveal.current=props.mapRevealRevision??0;}
    else {centered.current = selectionKey(props);lastLocate.current = props.discoveryLocate?.revision;}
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
      coordinate = props.detectorCandidates?.find(item => item.candidateId === props.selectedDetectorCandidateId)?.location.coordinates;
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
    for(const node of mapNodes){
      if(node.bounds[1][0]<bounds[0]!||node.bounds[0][0]>bounds[2]!||node.bounds[1][1]<bounds[1]!||node.bounds[0][1]>bounds[3]!)continue;
      if(node.kind!=='PLACE')continue;
      const place=placesById.get(node.placeId);if(!place)continue;
      const selected=selectedAncestors.has(place.placeId);
      items.push({id:`place:${place.placeId}`,coordinate:node.point,selected,
        title:`${place.name} · ${lifecyclePresentation[place.lifecycle].label}`,
        icon:`place:${place.kind==='BOULDER'?place.featureKind:place.kind}:${place.lifecycle}`,
        image:()=>markerImage(place.kind==='BOULDER'?place.featureKind:place.kind,place.lifecycle),size:selected?44:36,sizePreserved:true,
        collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:mapPlacePriority(place,selected),
        activate:()=>{
          const peers=isHumanMapPlace(place)?mapNodes.filter(n=>n.kind==='PLACE'&&isHumanMapPlace(placesById.get(n.placeId)!)):mapNodes;
          const overlap=mapPlaceOverlapV1(peers,node.key,zoom,props.hierarchyPlaces);
          if(latest.current.onNodeSelect)latest.current.onNodeSelect(overlap??node);
          else latest.current.onSelect(place.placeId);
        }});
    }
    const clustered=googleMarkerClusters(candidateClusterIndex,bounds,zoom);
    const groups=clustered.filter(result=>result.kind==='cluster').map(result=>({result,members:googleClusterLeafIds(candidateClusterIndex,result.clusterId)}));
    const stableIds=clusterIdentity.current.reconcile(groups);
    const groupsById=new Map(groups.map((group,index)=>[group.result.clusterId,{...group,id:stableIds[index]!}]));
    for(const result of clustered){
      if(result.kind==='cluster'){
        const group=groupsById.get(result.clusterId)!,selected=group.members.includes(props.selectedDetectorCandidateId??'');
        const nextZoom=candidateClusterIndex.getClusterExpansionZoom(result.clusterId),size=clusterMarkerSize(result.count);
        items.push({id:group.id,coordinate:result.coordinate,selected,
          title:`${result.count.toLocaleString()} discovery candidates`,
          icon:`cluster:candidate:${result.abbreviatedCount}:${size}:${selected}`,
          image:()=>clusterMarkerImage(result.count,result.abbreviatedCount,selected),size,sizePreserved:true,
          collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',zIndex:selected?110:30,
          activate:()=>latest.current.onCandidateGroupSelect?.({ids:group.members,
            coordinate:result.coordinate,zoom:nextZoom})});
        continue;
      }
      const candidate=candidatesById.get(result.id);if(!candidate)continue;
      const selected=candidate.candidateId===props.selectedDetectorCandidateId;
      items.push({id:`candidate:${candidate.candidateId}`,coordinate:candidate.location.coordinates,selected,
        title:`${candidatePresentation[candidate.candidateKind].label} · ${candidateGroupPresentation[candidatePresentation[candidate.candidateKind].group].label} · ${candidateStatusPresentation[candidate.status].label}`,
        icon:`candidate:${candidate.candidateKind}:${candidate.status}`,image:()=>discoveryMarkerImage(candidate.candidateKind,candidate.status),
        size:selected?44:36,sizePreserved:true,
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
        const markerKind=place?.kind==='BOULDER'?place.featureKind:child.kind;
        const lifecycle=place?.lifecycle??'POTENTIAL_UNVISITED';
        items.push({id:`fan:${child.placeId}`,coordinate,selected:true,title:child.name,
          icon:`fan:${markerKind}:${lifecycle}`,image:()=>markerImage(markerKind,lifecycle),size:36,sizePreserved:true,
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
      const signature = JSON.stringify([item.coordinate,item.title,item.icon,item.selected,item.size,item.sizePreserved,item.collisionBehavior,item.zIndex]);
      if(marker?.signature===signature){marker.activate=item.activate;continue;}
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
        const element = new sdk.Marker3DInteractiveElement({ altitudeMode: sdk.AltitudeMode.CLAMP_TO_GROUND,
          collisionBehavior:item.collisionBehavior,sizePreserved:true,drawsWhenOccluded:true });
        const record={element,signature,item,activate:item.activate};
        element.position={lng:item.coordinate[0],lat:item.coordinate[1]};element.title=item.title;
        element.zIndex=item.zIndex;
        element.addEventListener("gmp-click",event=>{event.stopPropagation();record.activate();});
        // The optimized renderer requires images inside a frame-owned template.
        // A direct <img> is silently ignored. This keeps the shared MapLibre
        // artwork without thousands of custom-HTML overlays in Google's scene.
        element.append(googleMarkerTemplate((props.frameWindow??window).document,icon.href,item.size));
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
      if(previous.zIndex!==item.zIndex)marker.element.zIndex=item.zIndex;
      if(previous.collisionBehavior!==item.collisionBehavior)marker.element.collisionBehavior=item.collisionBehavior;
      if(previous.icon!==item.icon||previous.size!==item.size)
        marker.element.replaceChildren(googleMarkerTemplate((props.frameWindow??window).document,icon.href,item.size));
      marker.item=item;
    }
    if(added.length)instance.append(...added);
  },[props.active,props.selectedPlaceId,props.selectedDetectorCandidateId,props.geographicSelection,props.scanningOrigin,t,
    candidateClusterIndex,candidatesById,mapNodes,placesById,osmViewport,revision,zoom,props.selectedNodeKey,props.fanNode,selectedAncestors]);

  return <div ref={container} className="site-map google-place-map" role="region" aria-label={t("Google 3D locations map")}
    onPointerDown={touchContext.onPointerDown} onPointerMove={touchContext.onPointerMove}
    onPointerUp={touchContext.onPointerUp} onPointerCancel={touchContext.onPointerCancel}
    onContextMenu={openContextMenu}>
    <div ref={mapHost} className="google-map-host"/>
    <div className="google-map-navigation maplibregl-ctrl maplibregl-ctrl-group" aria-label={t("Map navigation")}>
      <button type="button" aria-label={t("Zoom in")} title={t("Zoom in")} onClick={()=>changeZoom(1)}>+</button>
      <button type="button" aria-label={t("Zoom out")} title={t("Zoom out")} onClick={()=>changeZoom(-1)}>−</button>
      <button type="button" aria-label={t("Reset bearing to north")} title={t("Reset bearing to north")}
        onClick={()=>moveCamera({...camera.current,bearing:0})}><span aria-hidden="true">▲</span></button>
    </div>
    {osmMessage||coverageMessage?<div className="google-map-error" role="status">{[osmMessage,coverageMessage].filter((value):value is string=>Boolean(value)).map(value=>t(value)).join(' ')}</div>:null}
  </div>;
}

function googleMarkerTemplate(document:Document,url:string,size:number):HTMLTemplateElement{
  const image=document.createElement('img');image.src=url;image.alt='';image.width=size;image.height=size;
  const template=document.createElement('template');template.content.append(image);return template;
}

function selectionKey(props: Props): string | undefined {
  if (props.geographicSelection) return `geo:${props.geographicSelection.featureId}:${props.geographicLocateRevision}`;
  if (props.selectedPlaceId) return `place:${props.selectedPlaceId}`;
  if (props.selectedDetectorCandidateId) return `candidate:${props.selectedDetectorCandidateId}`;
  return undefined;
}

function geographicMarkerImage(): ImageData {
  const canvas = document.createElement("canvas"); canvas.width = 32; canvas.height = 32;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#ffffff"; context.font = "24px sans-serif";
  context.textAlign = "center"; context.textBaseline = "middle"; context.fillText("⌖", 16, 16);
  return context.getImageData(0, 0, 32, 32);
}

function clusterMarkerSize(count:number):number{return count<25?32:count<100?42:54;}

function clusterMarkerImage(count:number,label:string,selected:boolean):ImageData{
  const size=clusterMarkerSize(count),scale=2,canvas=document.createElement('canvas');canvas.width=size*scale;canvas.height=size*scale;
  const context=canvas.getContext('2d',{willReadFrequently:true});if(!context)throw new Error('Browser cannot draw map clusters');
  context.scale(scale,scale);context.beginPath();context.arc(size/2,size/2,size/2-(selected?2:1),0,Math.PI*2);
  context.fillStyle=candidateClusterColor(count);context.fill();
  context.strokeStyle=selected?'#102a43':'#ffffff';context.lineWidth=selected?4:2;context.stroke();
  context.fillStyle='#102a43';context.font='bold 14px sans-serif';context.textAlign='center';context.textBaseline='middle';
  context.fillText(label,size/2,size/2+.5);
  return context.getImageData(0,0,canvas.width,canvas.height);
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
