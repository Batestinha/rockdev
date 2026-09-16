export type MapViewMode = "DGT_2D" | "GOOGLE_3D";
export interface MapCamera { center: [number, number]; zoom: number; bearing: number }
export interface MapCameraRequest extends MapCamera { revision: number }
export interface MapViewport { west: number; south: number; east: number; north: number; zoom: number }
export const MAINLAND_MAP_BOUNDS: [[number, number], [number, number]] = [[-9.56, 36.95], [-6.18, 42.16]];
export const DEFAULT_MAP_CAMERA: MapCamera = { center: [-7.87, 39.60], zoom: 6, bearing: 0 };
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
// relief, round to a stable bbox, and let the existing 10-degree query guard
// reject broad views. maxTilt=65 and fixed fov=35 keep all rays below horizon.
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

export function google3DConfiguration(env: Record<string, unknown>): { apiKey?: string; unavailableReason?: string } {
  const key = typeof env.VITE_ROCKDEV_GOOGLE_MAPS_API_KEY === "string" ? env.VITE_ROCKDEV_GOOGLE_MAPS_API_KEY.trim() : "";
  const enabled = env.VITE_ROCKDEV_GOOGLE_MAPS_USAGE_CONTROL === "ROCKDEV_LIMIT"
    || env.VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED === "true";
  if (!key || !enabled) {
    return { unavailableReason: "Google 3D is not configured yet." };
  }
  return { apiKey: key };
}
