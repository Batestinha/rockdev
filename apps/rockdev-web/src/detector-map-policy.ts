import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";

export type CurrentDetectorCandidateMapItem = DiscoveryMapMarker;

export function isCurrentDetectorCandidate<T extends DiscoveryMapMarker>(
  candidate: T,
): candidate is T & Pick<CurrentDetectorCandidateMapItem,"candidateKind"|"status"> {
  return Object.hasOwn(candidatePresentation, candidate.candidateKind) &&
    Object.hasOwn(candidateStatusPresentation, candidate.status);
}

const detectorStatusColors = Object.fromEntries(Object.entries(candidateStatusPresentation)
  .map(([key, value]) => [key, value.color])) as Record<CurrentDetectorCandidateMapItem["status"], string>;

export function detectorCandidatesGeoJson(
  candidates: DiscoveryMapMarker[],
  selectedCandidateId?: string,
  visible = true,
): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: visible ? candidates.filter(isCurrentDetectorCandidate).map((candidate) => ({
      type: "Feature",
      id: candidate.candidateId,
      geometry: candidate.location,
      properties: {
        id: candidate.candidateId,
        candidateKind: candidate.candidateKind,
        status: candidate.status,
        color: detectorStatusColors[candidate.status],
        score: candidate.score,
        glyph: candidatePresentation[candidate.candidateKind].glyph,
        modalities: candidate.modalities.join(" · "),
        geologicalDecision: candidate.geologicalDecision,
        selected: candidate.candidateId === selectedCandidateId,
      },
    })) : [],
  };
}
