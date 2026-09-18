import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { PlaceMap } from "./PlaceMap.js";
import { GooglePlaceMap } from "./GooglePlaceMap.js";
import { GoogleMapErrorBoundary } from "./GoogleMapErrorBoundary.js";
import { DEFAULT_MAP_CAMERA, type MapCamera, type MapViewMode } from "./map-view-policy.js";

export function WorkspaceMap({ viewMode, active, apiKey, googleAttempt, googleLabelsEnabled, onGoogleLoading, onGoogleFailure, ...props }:
  ComponentProps<typeof PlaceMap> & {
    viewMode: MapViewMode; active: boolean; apiKey?: string; googleAttempt?: number; googleLabelsEnabled: boolean;
    onGoogleLoading: (loading: boolean) => void; onGoogleFailure: (message: string) => void;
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
      <PlaceMap {...props} terrainEnabled={false} buildingsEnabled={false} active={active && viewMode === "DGT_2D"}
        {...(request.revision > 0 ? { cameraRequest: request } : {})} onCameraChange={onCameraChange}/>
    </div>
    <div hidden={viewMode !== "GOOGLE_3D"}>
      <GoogleMapErrorBoundary key={googleAttempt ?? 0} onFailure={onGoogleFailure}>
        <GooglePlaceMap {...props} {...(apiKey ? { apiKey } : {})} active={active && viewMode === "GOOGLE_3D"}
          labelsEnabled={googleLabelsEnabled} cameraRequest={request} onCameraChange={onCameraChange}
          onLoading={onGoogleLoading} onFailure={onGoogleFailure}/>
      </GoogleMapErrorBoundary>
    </div>
  </>;
}
