import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";
import { discoveryMarkerImageId } from "./discovery-marker.js";

export type CurrentDetectorCandidateMapItem = DiscoveryMapMarker;

export function isCurrentDetectorCandidate<T extends DiscoveryMapMarker>(
  candidate: T,
): candidate is T & Pick<CurrentDetectorCandidateMapItem,"candidateKind"|"status"> {
  return Object.hasOwn(candidatePresentation, candidate.candidateKind) &&
    Object.hasOwn(candidateStatusPresentation, candidate.status);
}

export function candidatesFromMapHits(candidates: readonly DiscoveryMapMarker[], hits: readonly { properties?: { id?: unknown } | null }[]): DiscoveryMapMarker[] {
  const ids = new Set(hits.flatMap(hit => typeof hit.properties?.id === "string" ? [hit.properties.id] : []));
  return candidates.filter(candidate => ids.has(candidate.candidateId));
}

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
        color: candidatePresentation[candidate.candidateKind].color,
        reviewColor: candidateStatusPresentation[candidate.status].color,
        iconId: discoveryMarkerImageId(candidate.candidateKind, candidate.status),
        score: candidate.score,
        modalities: candidate.modalities.join(" · "),
        geologicalDecision: candidate.geologicalDecision,
        selected: candidate.candidateId === selectedCandidateId,
      },
    })) : [],
  };
}
