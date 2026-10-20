import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { PlaceArtworkSymbol } from "./PlaceArtworkSymbol.js";
import { LEGEND_SYMBOL_SIZE, candidateArtwork } from "./place-artwork.js";
import { candidateStatusPresentation } from "./presentation-registry.js";

export function DiscoveryCandidateSymbol({ kind, areaType, status, size = LEGEND_SYMBOL_SIZE }: {
  kind: DiscoveryMapMarker["candidateKind"]; areaType?: DiscoveryMapMarker["areaType"]; status?: DiscoveryMapMarker["status"]; size?: number;
}) {
  const review = status ? candidateStatusPresentation[status] : undefined;
  return <PlaceArtworkSymbol artwork={candidateArtwork({ candidateKind: kind, areaType })} size={size}
    badge={review ? { color: review.color, glyph: review.glyph, ink: status !== "UNREVIEWED" ? "#ffffff" : "#102a43" } : undefined}/>;
}
