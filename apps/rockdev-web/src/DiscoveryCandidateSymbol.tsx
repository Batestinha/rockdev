import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { PlaceArtworkSymbol } from "./PlaceArtworkSymbol.js";
import { LEGEND_SYMBOL_SIZE, candidateArtwork } from "./place-artwork.js";

/** An opportunity's symbol: its artwork with the amber outline. Opportunities carry no badge (user, 2026-11-12);
 * `status` is accepted for callers that pass it. */
export function DiscoveryCandidateSymbol({ kind, areaType, size = LEGEND_SYMBOL_SIZE }: {
  kind: DiscoveryMapMarker["candidateKind"]; areaType?: DiscoveryMapMarker["areaType"]; status?: DiscoveryMapMarker["status"]; size?: number;
}) {
  return <PlaceArtworkSymbol artwork={candidateArtwork({ candidateKind: kind, areaType })} size={size}/>;
}
