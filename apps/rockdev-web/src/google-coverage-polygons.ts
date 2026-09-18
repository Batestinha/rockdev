import type { GoogleMaps3DLibrary, GooglePolygonConstructor, GooglePolygonElement } from "./google-maps-loader.js";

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
  style: { fillColor: string; strokeColor: string; strokeWidth: number },
): GoogleCoveragePolygon {
  const outer = rings[0];
  if (!outer) throw new Error("Scan coverage polygon has no outer ring");
  const path = googleCoveragePath(outer);
  const holes = rings.slice(1).map(googleCoveragePath);
  const constructors: Array<{ constructor: GooglePolygonConstructor; interactive: boolean }> = [];
  if (sdk.Polygon3DInteractiveElement) constructors.push({ constructor: sdk.Polygon3DInteractiveElement, interactive: true });
  if (sdk.Polygon3DElement && sdk.Polygon3DElement !== sdk.Polygon3DInteractiveElement) {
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
        zIndex: 0,
      });
      element.path = path;
      if (holes.length) element.innerPaths = holes;
      return { element, interactive: candidate.interactive };
    } catch (caught) {
      failure = caught;
    }
  }
  throw failure instanceof Error ? failure : new Error("Google 3D polygons are unavailable");
}
