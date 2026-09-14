import type { DiscoverySceneRegistrationSchema } from "@topomare/rockdev-contracts";
import type { z } from "zod";
import { discoveryFail } from "./discovery-support.js";

type Registration = z.infer<typeof DiscoverySceneRegistrationSchema>;

/** The current preparers retain north-up native pixels. Window offsets refer to
 * the complete analysis raster, not to a separately translated preview image. */
export function discoverySceneMetricBounds(registration: Registration, resolution: number): [number, number, number, number] {
  const [a, b, c, d, e, f] = registration.transform;
  if (!(resolution > 0) || Math.abs(a - resolution) > 1e-8 || Math.abs(e + resolution) > 1e-8 ||
    b !== 0 || d !== 0)
    discoveryFail("scene_transform_binding", "scene pixels must retain the registered native resolution and north-up transform");
  const { column, row, width, height } = registration.scene.window;
  const bounds: [number, number, number, number] = [c + a * column, f + e * (row + height), c + a * (column + width), f + e * row];
  if (!bounds.every(Number.isFinite) || !(bounds[0] < bounds[2] && bounds[1] < bounds[3]))
    discoveryFail("scene_window_bounds", "scene window has no finite native extent");
  return bounds;
}
