import type { RockdevDetectorCandidateMapItem } from "@topomare/rockdev-contracts";
import { candidateStatusPresentation } from "./presentation-registry.js";

const detectorStatusColors = Object.fromEntries(Object.entries(candidateStatusPresentation)
  .map(([key, value]) => [key, value.color])) as Record<RockdevDetectorCandidateMapItem["status"], string>;

export function detectorCandidatesGeoJson(
  candidates: RockdevDetectorCandidateMapItem[],
  selectedCandidateId?: string,
  visible = true,
): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: visible ? candidates.map((candidate) => ({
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
