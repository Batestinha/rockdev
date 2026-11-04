// Small structural boundary for the quarterly Maps JS API. No SDK script is
// fetched until loadGoogleMaps3D is called by an explicit 3D view request.
// https://developers.google.com/maps/documentation/javascript/reference/3d-map
export interface GoogleMapElement extends HTMLElement {
  center: { lat: number; lng: number; altitude?: number };
  cameraPosition?: { lat: number; lng: number; altitude: number };
  range: number;
  heading: number;
  tilt: number;
  fov: number;
  mode: "HYBRID" | "SATELLITE";
  stopCameraAnimation():void;
  flyCameraTo(options: Record<string, unknown>): void;
}
export interface GoogleMarkerElement extends HTMLElement {
  label?:string;
  position: { lat: number; lng: number };
  zIndex?: number;
  collisionBehavior: string;
  sizePreserved?: boolean;
  drawsWhenOccluded?: boolean;
}
export interface GooglePolygonElement extends HTMLElement {
  path: Iterable<{ lat: number; lng: number }>;
  innerPaths?: Iterable<Iterable<{ lat: number; lng: number }>>;
}
export type GooglePolygonConstructor = new (options?: Record<string, unknown>) => GooglePolygonElement;
export interface GoogleMaps3DLibrary {
  AltitudeMode: { CLAMP_TO_GROUND: string; RELATIVE_TO_GROUND: string };
  Map3DElement: new (options: Record<string, unknown>) => GoogleMapElement;
  MarkerElement:new(options:Record<string,unknown>)=>GoogleMarkerElement;
  Marker3DInteractiveElement: new (options: Record<string, unknown>) => GoogleMarkerElement;
  Polyline3DElement?: new (options: Record<string, unknown>) => HTMLElement;
  Polyline3DInteractiveElement: new (options: Record<string, unknown>) => HTMLElement;
  Polygon3DElement?: GooglePolygonConstructor;
  Polygon3DInteractiveElement?: GooglePolygonConstructor;
  PinElement: new (options: Record<string, unknown>) => HTMLElement;
}
interface MapsWindow extends Window {
  google?: { maps: { importLibrary(name: string): Promise<Record<string, unknown>> } };
  rockdevGoogleMapsReady?: () => void;
  gm_authFailure?: () => void;
}
export const GOOGLE_AUTH_FAILURE = "rockdev-google-auth-failure";
const loading = new WeakMap<Window,{key:string;promise:Promise<GoogleMaps3DLibrary>}>();
export class GoogleMapsError extends Error {
  constructor(message:string,readonly result:'INVALID'|'BROWSER_UNSUPPORTED'|'UNKNOWN_ERROR'){super(message);}
}

export function loadGoogleMaps3D(apiKey: string, frame:Window=window): Promise<GoogleMaps3DLibrary> {
  const existing=loading.get(frame);
  if(existing)return existing.key===apiKey?existing.promise:Promise.reject(new GoogleMapsError('A new map frame is required.','UNKNOWN_ERROR'));
  const document=frame.document;
  const promise = new Promise<GoogleMaps3DLibrary>((resolve, reject) => {
    const target = frame as MapsWindow;
    const previousAuthFailure = target.gm_authFailure;
    target.gm_authFailure = () => {
      reject(new GoogleMapsError("Google 3D could not be authorized.",'INVALID'));
      frame.dispatchEvent(new Event(GOOGLE_AUTH_FAILURE));
      previousAuthFailure?.();
    };
    target.rockdevGoogleMapsReady = () => {
      const maps = target.google?.maps;
      if (!maps) { reject(new Error("Google Maps did not load.")); return; }
      void Promise.all([maps.importLibrary("maps3d"), maps.importLibrary("marker")]).then(([threeD, marker]) => {
        if (typeof threeD.Map3DElement !== "function" ||
          typeof threeD.Marker3DInteractiveElement !== "function" ||
          typeof threeD.MarkerElement !== "function" ||
          typeof threeD.Polyline3DInteractiveElement !== "function" ||
          typeof marker.PinElement !== "function") throw new GoogleMapsError("Google 3D is unavailable in this browser.",'BROWSER_UNSUPPORTED');
        const altitudeMode = threeD.AltitudeMode as GoogleMaps3DLibrary["AltitudeMode"] | undefined;
        if (!altitudeMode?.CLAMP_TO_GROUND || !altitudeMode.RELATIVE_TO_GROUND) {
          throw new GoogleMapsError("Google 3D altitude modes are unavailable.",'BROWSER_UNSUPPORTED');
        }
        resolve({ AltitudeMode: threeD.AltitudeMode, Map3DElement: threeD.Map3DElement,
          Marker3DInteractiveElement: threeD.Marker3DInteractiveElement,MarkerElement:threeD.MarkerElement,
          Polygon3DElement:threeD.Polygon3DElement, Polygon3DInteractiveElement:threeD.Polygon3DInteractiveElement,
          Polyline3DElement:threeD.Polyline3DElement,
          Polyline3DInteractiveElement:threeD.Polyline3DInteractiveElement,
          PinElement: marker.PinElement } as GoogleMaps3DLibrary);
      }).catch(reject);
    };
    const script = document.createElement("script");
    script.crossOrigin='anonymous';
    const parameters = new URLSearchParams({ key: apiKey, v: "quarterly", loading: "async", callback: "rockdevGoogleMapsReady" });
    script.src = `https://maps.googleapis.com/maps/api/js?${parameters}`;
    script.async = true;
    script.onerror = () => reject(new Error("Google 3D could not connect."));
    const nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce;
    if (nonce) script.nonce = nonce;
    document.head.append(script);
  });
  // A failed page does not silently retry and initialize more billable maps.
  loading.set(frame,{key:apiKey,promise});
  return promise;
}
