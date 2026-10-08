import { useEffect, useMemo, useRef, useState } from "react";
import type {WorkspaceMapProps} from "./workspace-map-types.js";
import { PlaceMap } from "./PlaceMap.js";
import {RuntimeCesiumPlaceMap} from './RuntimeCesiumPlaceMap.js';
import { DEFAULT_MAP_CAMERA, type MapCamera, type MapViewMode } from "./map-view-policy.js";

export function WorkspaceMap({ viewMode, active, cesiumSelectionRevision, cesiumAttempt, cesiumLabelsEnabled, onCesiumLoading, onCesiumFailure, onCesiumAdmissionChange, ...props }:
  WorkspaceMapProps & {
    viewMode: MapViewMode; active: boolean; cesiumSelectionRevision?: number; cesiumAttempt?: number; cesiumLabelsEnabled: boolean;
    onCesiumLoading: (loading: boolean) => void; onCesiumFailure: (message: string) => void;
    onCesiumAdmissionChange?:(key:string|undefined)=>void;
  }) {
  const readCamera=():MapCamera|undefined=>{const raw=new URLSearchParams(window.location.search).get('map');if(!raw)return;
    const [lng,lat,zoom,bearing]=raw.split(',').map(Number);
    if([lng,lat,zoom,bearing].every(n=>n!==undefined&&Number.isFinite(n))&&Math.abs(lng!)<=180&&Math.abs(lat!)<=85&&zoom!>=0&&zoom!<=22)
      return {center:[lng!,lat!],zoom:zoom!,bearing:bearing!};return;};
  const initial=useRef(readCamera()),camera = useRef<MapCamera>(initial.current??DEFAULT_MAP_CAMERA);
  const handoff = useRef(initial.current?1:0),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const [locationRevision,setLocationRevision]=useState(0);
  useEffect(()=>{const pop=()=>{const next=readCamera();if(next){camera.current=next;setLocationRevision(n=>n+1);}};
    window.addEventListener('popstate',pop);return()=>{clearTimeout(timer.current);window.removeEventListener('popstate',pop);};},[]);
  const request = useMemo(() => ({ ...camera.current, revision: handoff.current++ }), [viewMode,locationRevision]);
  const onCameraChange = (next: MapCamera) => { camera.current = next;clearTimeout(timer.current);
    timer.current=setTimeout(()=>{const url=new URL(window.location.href);url.searchParams.set('map',
      [...next.center,next.zoom,next.bearing].map(n=>n.toFixed(5)).join(','));window.history.replaceState(null,'',url);},250); };
  return <>
    <div hidden={viewMode !== "DGT_2D"}>
      <PlaceMap {...props} buildingsEnabled={false} active={active && viewMode === "DGT_2D"}
        {...(request.revision > 0 ? { cameraRequest: request } : {})} onCameraChange={onCameraChange}/>
    </div>
    <div hidden={viewMode !== "CESIUM_3D"}>
      {cesiumSelectionRevision?<RuntimeCesiumPlaceMap key={`${cesiumSelectionRevision}:${cesiumAttempt??0}`}
          {...props} selectionRevision={cesiumSelectionRevision} active={active && viewMode === "CESIUM_3D"}
          onAdmissionChange={admitted=>onCesiumAdmissionChange?.(admitted?`${cesiumSelectionRevision}:${cesiumAttempt??0}`:undefined)}
          namesEnabled={cesiumLabelsEnabled} cameraRequest={{...camera.current,revision:request.revision}} onCameraChange={onCameraChange}
          onLoading={onCesiumLoading} onFailure={onCesiumFailure}/>
        :null}
    </div>
  </>;
}
