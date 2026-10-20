import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { candidateArtwork, placeMarkerImage, type PlaceArtworkKey } from "./place-artwork.js";
import { candidateStatusPresentation } from "./presentation-registry.js";

/** Candidates share one image per presented artwork and review status. */
export function discoveryMarkerImageId(artwork: PlaceArtworkKey, status: DiscoveryMapMarker["status"]): string {
  return `rockdev-discovery-${artwork}-${status}`;
}
export const candidateMarkerImageId = (candidate: Pick<DiscoveryMapMarker, "candidateKind" | "status" | "areaType">) =>
  discoveryMarkerImageId(candidateArtwork(candidate), candidate.status);

export function discoveryMarkerImage(artwork: PlaceArtworkKey, status: DiscoveryMapMarker["status"]): ImageData {
  const review = candidateStatusPresentation[status];
  return placeMarkerImage(artwork, { color: review.color, glyph: review.glyph, ink: status !== "UNREVIEWED" ? "#ffffff" : "#102a43" });
}
