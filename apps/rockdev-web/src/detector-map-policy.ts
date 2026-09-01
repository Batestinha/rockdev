import type { RockdevDetectorCandidateMapItem } from "@topomare/rockdev-contracts";

const detectorStatusColors: Record<RockdevDetectorCandidateMapItem["status"], string> = {
  UNREVIEWED: "#faad14",
  CONFIRMED: "#389e0d",
  NEGATIVE: "#737373",
  MODEL_PREDICTED: "#1677ff",
  CLIFF_CONTEXT: "#cf1322",
  TALUS_CONTEXT: "#d46b08",
};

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
