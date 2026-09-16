import { describe, expect, it } from "vitest";
import { google3DConfiguration, googleRange, googleViewport, googleZoom, type MapCamera } from "../src/map-view-policy.js";

describe("Google camera handoff", () => {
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
  it("preserves broad bounds for the existing query limit instead of pretending a world view is local", () => {
    const camera: MapCamera = { center: [-9, 38], zoom: 4, bearing: 270 };
    const viewport = googleViewport(camera, googleRange(camera, 700), 65, 1200, 700);
    expect(viewport.east - viewport.west).toBeGreaterThan(10);
    expect(Object.values(viewport).every(Number.isFinite)).toBe(true);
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
