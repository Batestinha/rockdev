import { describe, expect, it } from "vitest";
import {clipRockdevNationalViewport,google3DConfiguration,googleGroundCoordinate,googleRange,googleViewport,googleZoom,preserveCameraHandoffSelection,type MapCamera} from "../src/map-view-policy.js";

describe("Google camera handoff", () => {
  it('reveals inventory selections despite a saved URL camera, then preserves later 2D/3D camera changes',()=>{
    expect(preserveCameraHandoffSelection(0,1)).toBe(false);
    expect(preserveCameraHandoffSelection(1,1)).toBe(true);
    expect(preserveCameraHandoffSelection(1,2)).toBe(false);
  });
  it.each([[-9.09, 38.44], [-16.9, 32.7], [-25.7, 37.7]])("round trips scale at %s, %s", (longitude, latitude) => {
    for (const height of [480, 860]) for (const zoom of [9, 14, 18]) {
      const camera: MapCamera = { center: [longitude, latitude], zoom, bearing: 35 };
      expect(googleZoom(latitude, googleRange(camera, height), height)).toBeCloseTo(zoom, 8);
    }
  });
  it("covers tilted frustum corners, responds to heading/aspect, and stays local at street scale", () => {
    const camera: MapCamera = { center: [-9.09, 38.44], zoom: 17, bearing: 0 };
    const range = googleRange(camera, 700);
    const flat = googleViewport(camera, range, 0, 1000, 700);
    const tilted = googleViewport(camera, range, 55, 1000, 700);
    const rotated = googleViewport({ ...camera, bearing: 90 }, range, 55, 1000, 700);
    expect(tilted.north).toBeGreaterThan(flat.north);
    expect(rotated.east).toBeGreaterThan(tilted.east);
    expect(tilted.north - tilted.south).toBeLessThan(0.1);
    expect(tilted.west).toBeLessThan(camera.center[0]); expect(tilted.east).toBeGreaterThan(camera.center[0]);
    expect(googleViewport(camera, range, 55, 2000, 700).east).toBeGreaterThan(tilted.east);
  });
  it("resolves secondary-click coordinates through the 3D camera frustum", () => {
    const camera: MapCamera = { center: [-9.09, 38.44], zoom: 17, bearing: 0 };
    const range = googleRange(camera, 700);
    expect(googleGroundCoordinate(camera,range,55,1000,700,500,350)).toEqual(camera.center);
    const top = googleGroundCoordinate(camera,range,55,1000,700,500,0);
    const right = googleGroundCoordinate(camera,range,55,1000,700,1000,350);
    expect(top[1]).toBeGreaterThan(camera.center[1]);
    expect(right[0]).toBeGreaterThan(camera.center[0]);
    const rotated = googleGroundCoordinate({...camera,bearing:90},range,55,1000,700,500,0);
    expect(rotated[0]).toBeGreaterThan(camera.center[0]);
  });
  it("preserves broad bounds for the existing query limit instead of pretending a world view is local", () => {
    const camera: MapCamera = { center: [-9, 38], zoom: 4, bearing: 270 };
    const viewport = googleViewport(camera, googleRange(camera, 700), 65, 1200, 700);
    expect(viewport.east - viewport.west).toBeGreaterThan(10);
    expect(Object.values(viewport).every(Number.isFinite)).toBe(true);
  });
  it("clips broad place queries to the supported national extent",()=>{
    expect(clipRockdevNationalViewport({west:-180,south:-85,east:180,north:85,zoom:2})).toEqual({west:-32.5,south:28.5,east:-5.2,north:43,zoom:2});
    expect(clipRockdevNationalViewport({west:10,south:40,east:20,north:50,zoom:6})).toBeUndefined();
  });
  it("requires a key and an explicit usage-control mode", () => {
    expect(google3DConfiguration({}).apiKey).toBeUndefined();
    expect(google3DConfiguration({ VITE_ROCKDEV_GOOGLE_MAPS_API_KEY: "key" }).apiKey).toBeUndefined();
    expect(google3DConfiguration({ VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED: "true" }).apiKey).toBeUndefined();
    expect(google3DConfiguration({ VITE_ROCKDEV_GOOGLE_MAPS_API_KEY: "key", VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED: "true" }).apiKey).toBe("key");
    expect(google3DConfiguration({ VITE_ROCKDEV_GOOGLE_MAPS_API_KEY: "key", VITE_ROCKDEV_GOOGLE_MAPS_USAGE_CONTROL: "ROCKDEV_LIMIT", VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED: "false" }).apiKey).toBe("key");
    expect(google3DConfiguration({ VITE_ROCKDEV_GOOGLE_MAPS_API_KEY: "key", VITE_ROCKDEV_GOOGLE_MAPS_USAGE_CONTROL: "anything" }).apiKey).toBeUndefined();
  });
});
