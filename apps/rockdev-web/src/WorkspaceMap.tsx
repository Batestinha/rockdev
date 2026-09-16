import { useMemo, useRef, type ComponentProps } from "react";
import { PlaceMap } from "./PlaceMap.js";
import { GooglePlaceMap } from "./GooglePlaceMap.js";
import { DEFAULT_MAP_CAMERA, type MapCamera, type MapViewMode } from "./map-view-policy.js";

export function WorkspaceMap({ viewMode, active, apiKey, googleLabelsEnabled, onGoogleLoading, onGoogleFailure, ...props }:
  ComponentProps<typeof PlaceMap> & {
    viewMode: MapViewMode; active: boolean; apiKey?: string; googleLabelsEnabled: boolean;
    onGoogleLoading: (loading: boolean) => void; onGoogleFailure: (message: string) => void;
  }) {
  const camera = useRef<MapCamera>(DEFAULT_MAP_CAMERA);
  const handoff = useRef(0);
  const request = useMemo(() => ({ ...camera.current, revision: handoff.current++ }), [viewMode]);
  const onCameraChange = (next: MapCamera) => { camera.current = next; };
  return <>
    <div hidden={viewMode !== "DGT_2D"}>
      <PlaceMap {...props} terrainEnabled={false} buildingsEnabled={false} active={active && viewMode === "DGT_2D"}
        {...(request.revision > 0 ? { cameraRequest: request } : {})} onCameraChange={onCameraChange}/>
    </div>
    <div hidden={viewMode !== "GOOGLE_3D"}>
      <GooglePlaceMap {...props} {...(apiKey ? { apiKey } : {})} active={active && viewMode === "GOOGLE_3D"}
        labelsEnabled={googleLabelsEnabled} cameraRequest={request} onCameraChange={onCameraChange}
        onLoading={onGoogleLoading} onFailure={onGoogleFailure}/>
    </div>
  </>;
}
