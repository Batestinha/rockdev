export type MapViewMode = "DGT_2D" | "GOOGLE_3D";
export interface MapCamera { center: [number, number]; zoom: number; bearing: number }
export interface MapCameraRequest extends MapCamera { revision: number }
export interface MapViewport { west: number; south: number; east: number; north: number; zoom: number }
export const MAINLAND_MAP_BOUNDS: [[number, number], [number, number]] = [[-9.56, 36.95], [-6.18, 42.16]];
export const ROCKDEV_NATIONAL_BOUNDS = {west:-32.5,south:28.5,east:-5.2,north:43} as const;
export function clipRockdevNationalViewport(viewport:MapViewport):MapViewport|undefined {
  const clipped={
    west:Math.max(viewport.west,ROCKDEV_NATIONAL_BOUNDS.west),
    south:Math.max(viewport.south,ROCKDEV_NATIONAL_BOUNDS.south),
    east:Math.min(viewport.east,ROCKDEV_NATIONAL_BOUNDS.east),
    north:Math.min(viewport.north,ROCKDEV_NATIONAL_BOUNDS.north),
    zoom:viewport.zoom,
  };
  return clipped.east>clipped.west&&clipped.north>clipped.south?clipped:undefined;
}
export const DEFAULT_MAP_CAMERA: MapCamera = { center: [-7.87, 39.60], zoom: 6, bearing: 0 };
// A deliberate reveal from the written inventory takes precedence over a saved URL camera.
// Switching 2D/3D later preserves the camera rather than re-centering a stale selection.
export const preserveCameraHandoffSelection=(previousReveal:number,currentReveal:number)=>previousReveal===currentReveal;
export const GOOGLE_FOV = 35;
export const GOOGLE_INITIAL_TILT = 55;
const radians = (degrees: number) => degrees * Math.PI / 180;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const metresPerPixel = (latitude: number, zoom: number) =>
  40_075_016.686 * Math.cos(radians(clamp(latitude, -80, 80))) / (512 * 2 ** zoom);

export function googleRange(camera: MapCamera, height: number, fov = GOOGLE_FOV): number {
  return clamp(metresPerPixel(camera.center[1], camera.zoom) * Math.max(1, height) /
    (2 * Math.tan(radians(fov / 2))), 30, 10_000_000);
}

export function googleZoom(latitude: number, range: number, height: number, fov = GOOGLE_FOV): number {
  const pixelSize = Math.max(1, range) * 2 * Math.tan(radians(fov / 2)) / Math.max(1, height);
  return clamp(Math.log2(metresPerPixel(latitude, 0) / pixelSize), 0, 22);
}

// Map3DElement.bounds restricts its camera; it is NOT the visible viewport.
// Intersect the four frustum corner rays with the ground plane. Inflate for
// relief and round to a stable bbox. Product queries clip broad cameras to the
// supported national extent. maxTilt=65 and fixed fov=35 keep rays below horizon.
export function googleViewport(camera: MapCamera, range: number, tilt: number,
  width: number, height: number, fov = GOOGLE_FOV): MapViewport {
  const angle = radians(clamp(tilt, 0, 65));
  const halfY = Math.tan(radians(clamp(fov, 10, 35) / 2));
  const halfX = halfY * Math.max(1, width) / Math.max(1, height);
  const altitude = range * Math.cos(angle);
  const heading = radians(camera.bearing);
  const points: [number, number][] = [[0, 0]];
  for (const x of [-halfX, halfX]) for (const y of [-halfY, halfY]) {
    const distance = altitude / Math.max(0.01, Math.cos(angle) - y * Math.sin(angle));
    const right = x * distance;
    const forward = -range * Math.sin(angle) + distance * (Math.sin(angle) + y * Math.cos(angle));
    points.push([right * Math.cos(heading) + forward * Math.sin(heading),
      forward * Math.cos(heading) - right * Math.sin(heading)]);
  }
  const longitudeScale = 111_320 * Math.cos(radians(clamp(camera.center[1], -80, 80)));
  const pad = Math.max(100, range * 0.15);
  const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
  const lower = (value: number) => Math.floor(value * 100_000) / 100_000;
  const upper = (value: number) => Math.ceil(value * 100_000) / 100_000;
  return {
    west: clamp(lower(camera.center[0] + (Math.min(...xs) - pad) / longitudeScale), -180, 180),
    east: clamp(upper(camera.center[0] + (Math.max(...xs) + pad) / longitudeScale), -180, 180),
    south: clamp(lower(camera.center[1] + (Math.min(...ys) - pad) / 111_320), -85, 85),
    north: clamp(upper(camera.center[1] + (Math.max(...ys) + pad) / 111_320), -85, 85),
    zoom: camera.zoom,
  };
}

// The 3D API exposes the ground position for primary clicks but has no
// secondary-click event. Project a context-menu pixel through the same camera
// frustum used for viewport queries so both map engines can offer coordinate
// actions at the pointer. Relief can move the result slightly; the menu shows
// the resolved coordinate before the user chooses an action.
export function googleGroundCoordinate(camera: MapCamera, range: number, tilt: number,
  width: number, height: number, pixelX: number, pixelY: number,
  fov = GOOGLE_FOV): [number, number] {
  const angle = radians(clamp(tilt, 0, 65));
  const halfY = Math.tan(radians(clamp(fov, 10, 35) / 2));
  const halfX = halfY * Math.max(1, width) / Math.max(1, height);
  const x = clamp(pixelX / Math.max(1, width), 0, 1) * 2 * halfX - halfX;
  const y = (1 - clamp(pixelY / Math.max(1, height), 0, 1) * 2) * halfY;
  const altitude = range * Math.cos(angle);
  const distance = altitude / Math.max(0.01, Math.cos(angle) - y * Math.sin(angle));
  const right = x * distance;
  const forward = -range * Math.sin(angle) + distance * (Math.sin(angle) + y * Math.cos(angle));
  const heading = radians(camera.bearing);
  const east = right * Math.cos(heading) + forward * Math.sin(heading);
  const north = forward * Math.cos(heading) - right * Math.sin(heading);
  const longitudeScale = 111_320 * Math.cos(radians(clamp(camera.center[1], -80, 80)));
  return [
    clamp(camera.center[0] + east / longitudeScale, -180, 180),
    clamp(camera.center[1] + north / 111_320, -85, 85),
  ];
}

export function google3DConfiguration(env: Record<string, unknown>): { apiKey?: string; unavailableReason?: string } {
  const key = typeof env.VITE_ROCKDEV_GOOGLE_MAPS_API_KEY === "string" ? env.VITE_ROCKDEV_GOOGLE_MAPS_API_KEY.trim() : "";
  const enabled = env.VITE_ROCKDEV_GOOGLE_MAPS_USAGE_CONTROL === "ROCKDEV_LIMIT"
    || env.VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED === "true";
  if (!key || !enabled) {
    return { unavailableReason: "Google 3D is not configured yet." };
  }
  return { apiKey: key };
}
