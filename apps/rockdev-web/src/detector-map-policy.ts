import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { candidateDisplay, candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";
import { candidateMarkerImageId } from "./discovery-marker.js";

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
        artwork: candidateDisplay(candidate).artwork,
        pipeline: candidate.pipeline ?? "LIDAR_SCANNER",
        status: candidate.status,
        color: candidateDisplay(candidate).color,
        reviewColor: candidateStatusPresentation[candidate.status].color,
        iconId: candidateMarkerImageId(candidate),
        score: candidate.score,
        modalities: candidate.modalities.join(" · "),
        geologicalDecision: candidate.geologicalDecision,
        selected: candidate.candidateId === selectedCandidateId,
      },
    })) : [],
  };
}

/** Area candidates draw their own outline, holes included, once zoomed in to about z15. */
export const AREA_FOOTPRINT_MIN_ZOOM = 15;
export function detectorAreaFootprintsGeoJson(candidates: readonly DiscoveryMapMarker[], selectedCandidateId?: string, visible = true): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: visible ? candidates.filter(isCurrentDetectorCandidate).flatMap(candidate => candidate.footprint ? [{
    type: "Feature" as const, id: candidate.candidateId, geometry: candidate.footprint,
    properties: { id: candidate.candidateId, color: candidateDisplay(candidate).color, selected: candidate.candidateId === selectedCandidateId },
  }] : []) : [] };
}
