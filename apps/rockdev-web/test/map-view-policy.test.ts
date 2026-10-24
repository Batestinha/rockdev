import { describe, expect, it } from "vitest";
import {clipRockdevNationalViewport,googleGroundCoordinate,googleRange,googleViewport,googleZoom,preserveCameraHandoffSelection,type MapCamera} from "../src/map-view-policy.js";
import {cameraRange} from '../src/cesium-map-camera.js';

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
  it('does not collapse an entire vector zoom level on subpixel terrain/pan rounding',()=>{
    const center:[number,number]=[-8.958,38.48],height=800;
    const range=googleRange({center,zoom:14,bearing:0},height);
    for(const latitude of [center[1]-.003,center[1],center[1]+.003])
      for(const correction of [.9999,1,1.0001])expect(googleZoom(latitude,range*correction,height)).toBe(14);
    for(const zoom of [13.99,14.01,14.4])expect(googleZoom(center[1],googleRange({center,zoom,bearing:0},height),height)).toBeCloseTo(zoom,8);
  });
  it('uses the same screen scale and one-level (2x) zoom step across the 2D and 3D camera models',()=>{
    for(const latitude of [32.7,38.44,41.15])for(const height of [320,568,860])for(const zoom of [9,14,17,18]){
      const camera:MapCamera={center:[-9.09,latitude],zoom,bearing:47},closer={...camera,zoom:zoom+1};
      const pixels=40_075_016.686*Math.cos(latitude*Math.PI/180)/(512*2**zoom);
      const google=googleRange(camera,height),cesium=cameraRange(camera,height);
      expect(google*2*Math.tan(35*Math.PI/360)/height).toBeCloseTo(pixels,6);
      expect(cesium*2*Math.tan(Math.PI/6)/height).toBeCloseTo(pixels,6);
      expect(googleRange(closer,height)/google).toBeCloseTo(.5,10);
      expect(cameraRange(closer,height)/cesium).toBeCloseTo(.5,10);
      expect(googleZoom(latitude,googleRange(closer,height),height)).toBeCloseTo(zoom+1,8);
    }
  });
  it('documents the non-identical close-range limit rather than claiming false full-range parity',()=>{
    const camera:MapCamera={center:[-9.09,38.44],zoom:22,bearing:0},height=568;
    expect(googleRange(camera,height)).toBe(30);
    expect(googleZoom(camera.center[1],googleRange(camera,height),height)).toBeLessThan(22);
    // Cesium has its own 8 m terrain/collision safety limit; MapLibre has no
    // camera-to-ground distance. Native wheel/pinch acceleration also differs.
    expect(Math.max(8,cameraRange(camera,height))).toBe(8);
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
  it("accepts configured regions outside Portugal without a camera fence",()=>{
    expect(clipRockdevNationalViewport({west:-180,south:-85,east:180,north:85,zoom:2})).toEqual({west:-180,south:-85,east:180,north:85,zoom:2});
    expect(clipRockdevNationalViewport({west:10,south:40,east:20,north:50,zoom:6})).toEqual({west:10,south:40,east:20,north:50,zoom:6});
  });
});
