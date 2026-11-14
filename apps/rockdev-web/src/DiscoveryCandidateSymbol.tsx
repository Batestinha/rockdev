import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { PlaceArtworkSymbol } from "./PlaceArtworkSymbol.js";
import { LEGEND_SYMBOL_SIZE, candidateArtwork } from "./place-artwork.js";

/** An opportunity keeps its artwork and amber outline; a busted one is crossed out. */
export function DiscoveryCandidateSymbol({ kind, areaType, status, size = LEGEND_SYMBOL_SIZE }: {
  kind: DiscoveryMapMarker["candidateKind"]; areaType?: DiscoveryMapMarker["areaType"]; status?: DiscoveryMapMarker["status"]; size?: number;
}) {
  return <PlaceArtworkSymbol artwork={candidateArtwork({ candidateKind: kind, areaType })} busted={status==='BUSTED'} size={size}/>;
}
