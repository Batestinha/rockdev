import type { GoogleMaps3DLibrary, GooglePolygonConstructor, GooglePolygonElement } from "./google-maps-loader.js";
import {containerFootprintStyle} from './container-footprint-style.js';
import type {ContainerBoundaryColors} from '@topomare/rockdev-contracts';

export interface GoogleCoveragePolygon {
  element: GooglePolygonElement;
  interactive: boolean;
}

export function googleCoveragePath(ring: GeoJSON.Position[]): Array<{ lat: number; lng: number }> {
  if (ring.length < 4) throw new Error("Scan coverage polygon has too few coordinates");
  const path = ring.map(position => {
    const [lng, lat] = position;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) throw new Error("Scan coverage polygon has invalid coordinates");
    return { lng: lng!, lat: lat! };
  });
  const first = path[0]!, last = path.at(-1)!;
  if (first.lng !== last.lng || first.lat !== last.lat) throw new Error("Scan coverage polygon is not closed");
  return path;
}

export function googleCoverageFillColor(color: string, opacity: number): string {
  const alpha = Math.max(0, Math.min(1, opacity));
  return `${color}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
}

export function createGoogleCoveragePolygon(
  sdk: GoogleMaps3DLibrary,
  rings: GeoJSON.Position[][],
  style: { fillColor: string; strokeColor: string; strokeWidth: number; zIndex?:number; interactive?:boolean },
): GoogleCoveragePolygon {
  const outer = rings[0];
  if (!outer) throw new Error("Scan coverage polygon has no outer ring");
  const path = googleCoveragePath(outer);
  const holes = rings.slice(1).map(googleCoveragePath);
  const constructors: Array<{ constructor: GooglePolygonConstructor; interactive: boolean }> = [];
  if (style.interactive!==false&&sdk.Polygon3DInteractiveElement) constructors.push({ constructor: sdk.Polygon3DInteractiveElement, interactive: true });
  if (sdk.Polygon3DElement && (style.interactive===false||sdk.Polygon3DElement !== sdk.Polygon3DInteractiveElement)) {
    constructors.push({ constructor: sdk.Polygon3DElement, interactive: false });
  }
  let failure: unknown;
  for (const candidate of constructors) {
    try {
      // Assign geometry after construction, as required by the live quarterly
      // API. In particular, do not pass an empty innerPaths collection.
      const element = new candidate.constructor({
        altitudeMode: sdk.AltitudeMode.CLAMP_TO_GROUND,
        drawsOccludedSegments: true,
        fillColor: style.fillColor,
        strokeColor: style.strokeColor,
        strokeWidth: style.strokeWidth,
        zIndex: style.zIndex??0,
      });
      element.path = path;
      if (holes.length) element.innerPaths = holes;
      return { element, interactive: candidate.interactive };
    } catch (caught) {
      failure = caught;
    }
  }
  // SDK errors originate in the isolated map frame and do not share Error's
  // prototype with the application. Preserve their useful diagnostic message.
  throw failure instanceof Error ? failure : new Error(
    failure && typeof failure === 'object' && 'message' in failure && typeof failure.message === 'string'
      ? failure.message : "Google 3D polygons are unavailable", {cause:failure});
}

/** Decorative casing has no interactive SDK element and never contributes a hit. */
export function createGoogleContainerPolygons(sdk:GoogleMaps3DLibrary,rings:GeoJSON.Position[][],kind:string,active:boolean,colors?:ContainerBoundaryColors,faded=false):{
  polygon:GoogleCoveragePolygon;casing?:GoogleCoveragePolygon;
}{
  const style=containerFootprintStyle(kind,active,colors,faded);
  const polygon=createGoogleCoveragePolygon(sdk,rings,{fillColor:googleCoverageFillColor(style.color,style.opacity),
    strokeColor:faded?googleCoverageFillColor(style.color,style.lineOpacity):style.color,strokeWidth:style.width,zIndex:style.order+1});
  // Older supported SDKs may expose only interactive polygons. Do not make a
  // second hit target or fail a usable map merely to add decorative casing.
  const casing=sdk.Polygon3DElement&&!faded?createGoogleCoveragePolygon(sdk,rings,{fillColor:'#00000000',strokeColor:style.casing,
    strokeWidth:style.width+2*style.casingWidth,zIndex:style.order,interactive:false}):undefined;
  return {polygon,...(casing?{casing}:{})};
}
