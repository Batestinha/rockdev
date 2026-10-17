import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";

// Shared vector geometry for the actual map image and the legend. These do not
// depend on font glyph coverage or use review color to represent object kind.
export const discoveryMarkerPaths = {
  CLIMBING_FEATURE: {outline:"M8 29 L5 17 L12 6 L23 4 L31 15 L29 29 L17 33 Z",detail:"M13 10 L10 18 L16 27 M22 10 L26 17 L23 25"},
  SCOUTING_AREA: {outline:"M5 8 L17 4 L33 10 L30 30 L17 34 L4 26 Z",detail:"M12 14 L18 10 L25 15 L23 23 L16 26 L11 21 Z"},
  BOULDER: { outline: "M8 29 L5 17 L12 6 L23 4 L31 15 L29 29 L17 33 Z",
    detail: "M13 10 L10 18 L16 27 M22 10 L26 17 L23 25" },
  CLIFF_TO_APRON: { outline: "M5 5 L18 5 L18 19 L33 29 L33 33 L5 33 Z",
    detail: "M14 8 L11 13 L15 18 L12 23 M19 25 L21 22 L24 26 Z M25 30 L28 27 L30 30" },
  LOW_CLIFF: { outline: "M4 14 L11 10 L21 13 L30 10 L33 27 L5 27 Z",
    detail: "M12 15 L11 24 M24 16 L26 24 M5 32 L31 31" },
} as const;

export function discoveryMarkerImageId(kind: DiscoveryMapMarker["candidateKind"], status: DiscoveryMapMarker["status"]): string {
  return `rockdev-discovery-${kind}-${status}`;
}

export function discoveryMarkerImage(kind: DiscoveryMapMarker["candidateKind"], status: DiscoveryMapMarker["status"]): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = 80; canvas.height = 80;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Browser cannot draw discovery markers");
  context.scale(2, 2);
  context.lineJoin = "round"; context.lineCap = "round";
  const shape = discoveryMarkerPaths[kind], presentation = candidatePresentation[kind], review = candidateStatusPresentation[status];
  const outline = new Path2D(shape.outline);
  context.fillStyle = presentation.color; context.fill(outline);
  context.strokeStyle = "#ffffff"; context.lineWidth = 2.5; context.stroke(outline);
  context.strokeStyle = "#ffffff"; context.lineWidth = 1.8; context.stroke(new Path2D(shape.detail));
  context.beginPath(); context.arc(33, 32, 6, 0, Math.PI * 2);
  context.fillStyle = review.color; context.fill(); context.strokeStyle = "#ffffff"; context.lineWidth = 1.8; context.stroke();
  context.fillStyle = status !== "UNREVIEWED" ? "#ffffff" : "#102a43";
  context.font = "bold 10px sans-serif"; context.textAlign = "center"; context.textBaseline = "middle";
  context.fillText(review.glyph, 33, 32.5);
  return context.getImageData(0, 0, 80, 80);
}
