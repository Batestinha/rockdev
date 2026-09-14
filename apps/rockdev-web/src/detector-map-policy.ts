import type { RockdevDetectorCandidateMapItem, RockdevDetectorMapMarker } from "@topomare/rockdev-contracts";
import { candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";

export type CurrentDetectorCandidateMapItem = RockdevDetectorCandidateMapItem & {
  candidateKind: keyof typeof candidatePresentation;
  status: keyof typeof candidateStatusPresentation;
};

export function isCurrentDetectorCandidate<T extends RockdevDetectorMapMarker>(
  candidate: T,
): candidate is T & Pick<CurrentDetectorCandidateMapItem,"candidateKind"|"status"> {
  return candidate.candidateKind === "CLIFF_TOE" &&
    Object.hasOwn(candidateStatusPresentation, candidate.status);
}

const detectorStatusColors = Object.fromEntries(Object.entries(candidateStatusPresentation)
  .map(([key, value]) => [key, value.color])) as Record<CurrentDetectorCandidateMapItem["status"], string>;

export function detectorCandidatesGeoJson(
  candidates: RockdevDetectorMapMarker[],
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
        confidence: candidate.ensembleScore,
        selected: candidate.candidateId === selectedCandidateId,
      },
    })) : [],
  };
}
