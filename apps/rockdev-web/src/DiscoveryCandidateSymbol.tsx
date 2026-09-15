import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { discoveryMarkerPaths } from "./discovery-marker.js";
import { candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";

export function DiscoveryCandidateSymbol({ kind, status, size = 32 }: {
  kind: DiscoveryMapMarker["candidateKind"]; status?: DiscoveryMapMarker["status"]; size?: number;
}) {
  const shape = discoveryMarkerPaths[kind], review = status ? candidateStatusPresentation[status] : undefined;
  return <svg className="discovery-candidate-symbol" aria-hidden="true" width={size} height={size} viewBox="0 0 40 40">
    <path d={shape.outline} fill={candidatePresentation[kind].color} stroke="white" strokeWidth="2.5" strokeLinejoin="round"/>
    <path d={shape.detail} fill="none" stroke="white" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"/>
    {review ? <><circle cx="33" cy="32" r="6" fill={review.color} stroke="white" strokeWidth="1.8"/>
      <text x="33" y="35.5" textAnchor="middle" fill={status === "CONFIRMED" || status === "NEGATIVE" ? "white" : "#102a43"}
        fontFamily="sans-serif" fontSize="10" fontWeight="bold">{review.glyph}</text></> : null}
  </svg>;
}
