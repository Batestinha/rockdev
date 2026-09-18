import {loadOsmFeatures,type OsmViewport} from './osm-overlay-features.js';
import {trailPresentation,RESTRICTED_TRAIL_CASING} from './presentation-registry.js';
import { useEffect, useRef, useState, type ComponentProps, type MouseEvent as ReactMouseEvent } from "react";
import { PlaceMap, mapPointsGeoJson } from "./PlaceMap.js";
import { GoogleMapSession } from "./google-map-session.js";
import { reserveGoogle3DLoad } from "./google-3d-load-api.js";
import { GOOGLE_AUTH_FAILURE, loadGoogleMaps3D, type GoogleMapElement, type GoogleMarkerElement,
  type GoogleMaps3DLibrary } from "./google-maps-loader.js";
import { DEFAULT_MAP_CAMERA, GOOGLE_FOV, GOOGLE_INITIAL_TILT, googleGroundCoordinate, googleRange, googleViewport, googleZoom,
  type MapCamera, type MapCameraRequest } from "./map-view-policy.js";
import { candidateGroupPresentation, candidatePresentation, candidateStatusPresentation, lifecyclePresentation, markerImage } from "./presentation-registry.js";
import { discoveryMarkerImage } from "./discovery-marker.js";
import { isCurrentDetectorCandidate } from "./detector-map-policy.js";
import {discoveryCoverageGeoJson} from './discovery-coverage-layer.js';

type Props = ComponentProps<typeof PlaceMap> & {
  apiKey?: string;
  active: boolean;
  labelsEnabled: boolean;
  cameraRequest: MapCameraRequest;
  onCameraChange: (camera: MapCamera) => void;
  onLoading: (loading: boolean) => void;
  onFailure: (message: string) => void;
};
const cameraEvents = ["gmp-centerchange", "gmp-rangechange", "gmp-headingchange", "gmp-tiltchange", "gmp-steadychange"];

export function GooglePlaceMap(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapHost = useRef<HTMLDivElement>(null);
  const latest = useRef(props); latest.current = props;
  const map = useRef<GoogleMapElement | undefined>(undefined);
  const library = useRef<GoogleMaps3DLibrary | undefined>(undefined);
  const session = useRef<GoogleMapSession | undefined>(undefined);
  const camera = useRef<MapCamera>(DEFAULT_MAP_CAMERA);
  const [revision, setRevision] = useState(0);
  const [zoom, setZoom] = useState(11);
  const [osmViewport,setOsmViewport]=useState<OsmViewport>();
  const [osmMessage,setOsmMessage]=useState<string>();
  const osmElements=useRef(new Map<string,{element:HTMLElement;signature:string}>());
  const markers = useRef(new Map<string, { element: GoogleMarkerElement; signature: string }>());
  const polygons=useRef(new Map<string,{element:HTMLElement;signature:string}>());
  const icons = useRef(new Map<string, URL>());
  const centered = useRef<string | undefined>(undefined);
  const handedOff = useRef<number | undefined>(undefined);
  const lastLocate = useRef<number | undefined>(undefined);

  function moveCamera(next: MapCamera) {
    const instance = map.current;
    if (!instance) return;
    camera.current = next;
    // Camera animations support RELATIVE_TO_GROUND, unlike marker clamping.
    // Zero relative altitude keeps the target on the terrain in mountain areas.
    instance.flyCameraTo({ endCamera: { center: { lng: next.center[0], lat: next.center[1], altitude: 0 },
      altitudeMode: library.current!.AltitudeMode.RELATIVE_TO_GROUND, heading: next.bearing,
      range: googleRange(next, container.current?.clientHeight || 700), tilt: instance.tilt }, durationMillis: 0 });
  }

  function changeZoom(delta: number) {
    moveCamera({ ...camera.current, zoom: Math.max(0, Math.min(22, camera.current.zoom + delta)) });
  }

  function openContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!props.onMapContextMenu || !map.current || !container.current ||
        (event.target as Element).closest(".google-map-navigation")) return;
    const rect = container.current.getBoundingClientRect();
    props.onMapContextMenu({
      coordinate: googleGroundCoordinate(camera.current, map.current.range, map.current.tilt,
        rect.width, rect.height, event.clientX - rect.left, event.clientY - rect.top),
      x: event.clientX, y: event.clientY,
    });
  }

  useEffect(() => {
    if (!props.apiKey) return;
    let reportTimer: ReturnType<typeof setTimeout> | undefined;
    let observer: ResizeObserver | undefined;
    const report = () => {
      const instance = map.current, element = container.current;
      if (!instance || !element || !latest.current.active || !element.clientHeight) return;
      const { lat, lng } = instance.center;
      if (![lat, lng, instance.range, instance.heading, instance.tilt].every(Number.isFinite)) return;
      camera.current = { center: [lng, lat], zoom: googleZoom(lat, instance.range, element.clientHeight), bearing: instance.heading };
      latest.current.onCameraChange(camera.current);
      const viewport=googleViewport(camera.current, instance.range, instance.tilt, element.clientWidth, element.clientHeight);
      latest.current.onViewportChange?.(viewport);setOsmViewport(viewport);
      setZoom(camera.current.zoom);
    };
    const scheduleReport = () => {
      latest.current.onMapContextMenu?.(undefined);
      clearTimeout(reportTimer); reportTimer = setTimeout(report, 180);
    };
    const retained = new GoogleMapSession({
      load: () => loadGoogleMaps3D(props.apiKey!),
      authorize: reserveGoogle3DLoad,
      create: sdk => {
        const next = latest.current.cameraRequest;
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
        // Google POI labels are for orientation. No Places requests are needed.
        instance.addEventListener("gmp-click", event => {
          event.preventDefault(); latest.current.onMapContextMenu?.(undefined);
        });
        mapHost.current!.append(instance);
        observer = new ResizeObserver(scheduleReport); observer.observe(container.current!);
        setRevision(value => value + 1);
      },
      onLoading: loading => latest.current.onLoading(loading),
      onFailure: message => latest.current.onFailure(message),
    });
    session.current = retained;
    const authFailure = () => retained.fail("Google 3D could not be authorized. Continue in 2D.");
    window.addEventListener(GOOGLE_AUTH_FAILURE, authFailure);
    retained.setActive(latest.current.active);
    return () => {
      clearTimeout(reportTimer); observer?.disconnect();
      window.removeEventListener(GOOGLE_AUTH_FAILURE, authFailure);
      for (const event of cameraEvents) map.current?.removeEventListener(event, scheduleReport);
      markers.current.clear(); icons.current.clear();
      for (const value of osmElements.current.values()) value.element.remove();
      osmElements.current.clear();
      for(const polygon of polygons.current.values())polygon.element.remove();polygons.current.clear();
      retained.dispose(); map.current = undefined; library.current = undefined;
      session.current = undefined;
    };
  }, [props.apiKey]);

  useEffect(() => { session.current?.setActive(props.active); }, [props.active]);
  const osmIds=(props.overlaySourceIds??[]).join(',');
  useEffect(()=>{
    const c=new AbortController(),sdk=library.current,instance=map.current;
    const clear=()=>{for(const value of osmElements.current.values())value.element.remove();osmElements.current.clear();};
    setOsmMessage(undefined);
    if(!props.active){clear();return ()=>c.abort();}
    if(!props.mapCatalog||!osmViewport||!sdk||!instance)return ()=>c.abort();
    void loadOsmFeatures(props.mapCatalog,osmViewport,osmIds?osmIds.split(','):[],props.poisEnabled!==false,c.signal).then(result=>{
      if(c.signal.aborted)return;
      let poiCount=0;const keep=new Set<string>();
      for(const feature of result.features){
        const p=feature.properties,key=feature.key,signature=JSON.stringify([feature.geometry,p]);
        keep.add(key);
        if(osmElements.current.get(key)?.signature===signature)continue;
        let element:HTMLElement;
        if(feature.geometry.type==='LineString'){
          if(!sdk.Polyline3DElement){setOsmMessage('OSM trails are unavailable in this Google 3D version. Use 2D to view them.');continue;}
          const trail=trailPresentation[String(p.trailClass) as keyof typeof trailPresentation]??trailPresentation.PATH;
          element=new sdk.Polyline3DElement({path:feature.geometry.coordinates.map(c=>({lng:c[0],lat:c[1]})),
            altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,strokeColor:trail.color,strokeWidth:3,
            outerColor:['PRIVATE','PROHIBITED'].includes(String(p.accessClass))?RESTRICTED_TRAIL_CASING:'#402c16',outerWidth:0.4,zIndex:0});
          element.setAttribute('aria-label',`OSM trail: ${p.name??trail.label}`);
        }else{
          if(++poiCount>250){setOsmMessage('Zoom in to see more OSM points of interest.');continue;}
          element=new sdk.Marker3DInteractiveElement({position:{lng:feature.geometry.coordinates[0],lat:feature.geometry.coordinates[1]},
            altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,label:String(p.name??p.kind??'OSM point of interest'),zIndex:-1});
          element.append(new sdk.PinElement({background:'#fffdf7',borderColor:'#4a6674',glyphColor:'#27434d',glyphText:'·',scale:0.5}));
          element.setAttribute('aria-label',`OSM point of interest: ${p.name??p.kind??''}`);
        }
        const previous=osmElements.current.get(key)?.element;
        instance.append(element);osmElements.current.set(key,{element,signature});previous?.remove();
      }
      for(const [key,value] of osmElements.current)if(!keep.has(key)){value.element.remove();osmElements.current.delete(key);}
      if(result.limited)setOsmMessage('Zoom in to see more OSM detail.');
    }).catch(()=>{if(!c.signal.aborted)setOsmMessage('OSM overlays could not load. Move the map to retry.');});
    return ()=>c.abort();
  },[props.active,props.mapCatalog,osmIds,props.poisEnabled,osmViewport,revision]);

  useEffect(()=>{
    const instance=map.current,sdk=library.current;if(!instance||!sdk?.Polygon3DInteractiveElement||!props.active)return;
    const keep=new Set<string>();
    const coverage=discoveryCoverageGeoJson(props.scanCoverage,props.showScanCoverage===true,props.scanCoverageStale===true,props.selectedScanCellIds,props.coverageMode,props.coverageOpacity);
    for(const cell of props.prioritySelection??[])if(!coverage.features.some(f=>f.id===cell.id))coverage.features.push({type:'Feature',id:cell.id,geometry:cell.geometry,properties:{selected:true,color:'#facc15',opacity:0,stage:'',borderColor:'#facc15'}});
    for(const f of coverage.features){
      if(f.geometry.type!=='Polygon'&&f.geometry.type!=='MultiPolygon')continue;
      const parts=f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates;
      parts.forEach((rings,i)=>{
        const key=`${f.id}:${i}`,signature=JSON.stringify([rings,f.properties]);keep.add(key);
        if(polygons.current.get(key)?.signature===signature)return;
        polygons.current.get(key)?.element.remove();
        const path=(ring:GeoJSON.Position[])=>ring.map(p=>({lng:p[0],lat:p[1]}));
        const color=String(f.properties!.color),opacity=Number(f.properties!.opacity);
        const element=new sdk.Polygon3DInteractiveElement!({path:path(rings[0]!),innerPaths:rings.slice(1).map(path),
          altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,strokeColor:f.properties!.selected?'#facc15':String(f.properties!.borderColor),strokeWidth:f.properties!.selected?5:f.properties!.stage==='SCANNING'?4:1.5,
          fillColor:`${color}${Math.round(opacity*255).toString(16).padStart(2,'0')}`,zIndex:0});
        element.setAttribute('aria-label',`Scan coverage: ${f.properties!.stage}`);
        element.addEventListener('gmp-click',()=>latest.current.onScanCoverageSelect?.(String(f.id)));
        instance.append(element);polygons.current.set(key,{element,signature});
      });
    }
    for(const [key,value] of polygons.current)if(!keep.has(key)){value.element.remove();polygons.current.delete(key);}
  },[props.active,props.scanCoverage,props.showScanCoverage,props.scanCoverageStale,props.selectedScanCellIds,props.prioritySelection,props.coverageMode,props.coverageOpacity,revision]);
  useEffect(() => { if (map.current) map.current.mode = props.labelsEnabled ? "HYBRID" : "SATELLITE"; }, [props.labelsEnabled, revision]);
  useEffect(() => {
    if (!props.active || !map.current || handedOff.current === props.cameraRequest.revision) return;
    handedOff.current = props.cameraRequest.revision;
    moveCamera(props.cameraRequest);
    // A view change keeps the viewed area, even when a previously selected item
    // has since been panned out of view. New selections still recenter below.
    centered.current = selectionKey(props);
    lastLocate.current = props.discoveryLocate?.revision;
  }, [props.active, props.cameraRequest, revision]);

  useEffect(() => {
    if (!props.active || !map.current) return;
    const key = selectionKey(props);
    if (key === centered.current) return;
    let coordinate: [number, number] | undefined;
    let nextZoom = camera.current.zoom;
    if (props.geographicSelection) {
      coordinate = props.geographicSelection.location.coordinates; nextZoom = Math.max(15, nextZoom);
    } else if (props.selectedPlaceId) {
      const place = props.hierarchyPlaces.find(item => item.placeId === props.selectedPlaceId);
      coordinate = place?.kind === "BOULDER" ? place.location?.coordinates : place?.labelPoint?.coordinates;
    } else if (props.selectedDetectorCandidateId) {
      coordinate = props.detectorCandidates?.find(item => item.candidateId === props.selectedDetectorCandidateId)?.location.coordinates;
    }
    if (coordinate) { centered.current = key; moveCamera({ ...camera.current, center: coordinate, zoom: nextZoom }); }
    else if (!key) centered.current = undefined;
  }, [props.active, props.geographicSelection, props.geographicLocateRevision, props.selectedPlaceId,
    props.selectedDetectorCandidateId, props.discoveryLocate, props.hierarchyPlaces, props.detectorCandidates, revision]);

  useEffect(() => {
    if (!props.active || !map.current || !props.discoveryLocate || lastLocate.current === props.discoveryLocate.revision) return;
    lastLocate.current = props.discoveryLocate.revision;
    moveCamera({ ...camera.current, center: props.discoveryLocate.coordinate, zoom: Math.max(17, camera.current.zoom) });
  }, [props.active, props.discoveryLocate, revision]);

  useEffect(() => {
    const instance = map.current, sdk = library.current;
    if (!instance || !sdk || !props.active) return;
    const visiblePlaces = new Set(mapPointsGeoJson(props.hierarchyPlaces, props.selectedPlaceId, zoom).features.map(feature => feature.id));
    const items = props.hierarchyPlaces.flatMap(place => {
      const point = place.kind === "BOULDER" ? place.location : place.labelPoint;
      if (!point || !visiblePlaces.has(place.placeId)) return [];
      return [{ id: `place:${place.placeId}`, coordinate: point.coordinates, selected: place.placeId === props.selectedPlaceId,
        title: `${place.name} · ${lifecyclePresentation[place.lifecycle].label}`, color: lifecyclePresentation[place.lifecycle].color,
        icon: `place:${place.kind==="BOULDER"?place.featureKind:place.kind}:${place.lifecycle}`, image: () => markerImage(place.kind==="BOULDER"?place.featureKind:place.kind, place.lifecycle),
        select: () => latest.current.onSelect(place.placeId) }];
    });
    if (props.showDetectorCandidates) for (const candidate of (props.detectorCandidates ?? []).filter(isCurrentDetectorCandidate)) {
      items.push({ id: `candidate:${candidate.candidateId}`, coordinate: candidate.location.coordinates,
        selected: candidate.candidateId === props.selectedDetectorCandidateId,
        title: `${candidatePresentation[candidate.candidateKind].label} · ${candidateGroupPresentation[candidatePresentation[candidate.candidateKind].group].label} · ${candidateStatusPresentation[candidate.status].label}`,
        color: candidatePresentation[candidate.candidateKind].color, icon: `candidate:${candidate.candidateKind}:${candidate.status}`,
        image: () => discoveryMarkerImage(candidate.candidateKind, candidate.status),
        select: () => latest.current.onDetectorCandidateSelect?.(candidate.candidateId) });
    }
    if (props.geographicSelection) items.push({ id: "geographic-selection",
      coordinate: props.geographicSelection.location.coordinates, selected: true,
      title: props.geographicSelection.name, color: "#315c85", icon: "geographic-selection",
      image: geographicMarkerImage, select: () => undefined });
    const desired = new Set(items.map(item => item.id));
    for (const [id, marker] of markers.current) if (!desired.has(id)) { marker.element.remove(); markers.current.delete(id); }
    for (const item of items) {
      let marker = markers.current.get(item.id);
      if (!marker) {
        const element = new sdk.Marker3DInteractiveElement({ altitudeMode: sdk.AltitudeMode.CLAMP_TO_GROUND,
          collisionBehavior: "REQUIRED", drawsWhenOccluded: false, sizePreserved: true });
        element.addEventListener("gmp-click", event => { event.stopPropagation(); item.select(); });
        marker = { element, signature: "" }; markers.current.set(item.id, marker); instance.append(element);
      }
      const signature = JSON.stringify([item.coordinate, item.title, item.icon, item.selected]);
      if (marker.signature === signature) continue;
      marker.signature = signature;
      marker.element.position = { lng: item.coordinate[0], lat: item.coordinate[1] };
      marker.element.title = item.title;
      marker.element.zIndex = item.selected ? 10 : 0;
      let icon = icons.current.get(item.icon);
      if (!icon) {
        const pixels = item.image(), canvas = document.createElement("canvas");
        canvas.width = pixels.width; canvas.height = pixels.height;
        canvas.getContext("2d")!.putImageData(pixels, 0, 0);
        icon = new URL(canvas.toDataURL()); icons.current.set(item.icon, icon);
      }
      // Google rasterizes image marker children from a template. This keeps the
      // exact shared RockDev artwork without relying on transparent PinElement
      // colors or its deprecated glyph option.
      const template=document.createElement('template'),image=document.createElement('img');
      image.src=icon.href;image.alt='';image.width=item.selected?48:40;image.height=item.selected?48:40;
      template.content.append(image);marker.element.replaceChildren(template);
    }
  }, [props.active, props.hierarchyPlaces, props.detectorCandidates, props.showDetectorCandidates,
    props.selectedPlaceId, props.selectedDetectorCandidateId, props.geographicSelection, revision, zoom]);

  return <div ref={container} className="site-map google-place-map" role="region" aria-label="Google 3D locations map"
    onContextMenu={openContextMenu}>
    <div ref={mapHost} className="google-map-host"/>
    <div className="google-map-navigation maplibregl-ctrl maplibregl-ctrl-group" aria-label="Map navigation">
      <button type="button" aria-label="Zoom in" title="Zoom in" onClick={()=>changeZoom(1)}>+</button>
      <button type="button" aria-label="Zoom out" title="Zoom out" onClick={()=>changeZoom(-1)}>−</button>
      <button type="button" aria-label="Reset bearing to north" title="Reset bearing to north"
        onClick={()=>moveCamera({...camera.current,bearing:0})}><span aria-hidden="true">▲</span></button>
    </div>
    {osmMessage?<div className="google-map-error" role="status">{osmMessage}</div>:null}
  </div>;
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
