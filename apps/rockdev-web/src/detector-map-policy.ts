import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { candidateDisplay, candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";
import { candidateMarkerImageId } from "./discovery-marker.js";
import {placeSelection} from '@topomare/rockexplorer/map/selection-camera';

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
): GeoJSON.FeatureCollection<GeoJSON.Point> {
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

/** A selected search area or area candidate frames its footprint, capped so a small circle stays readable. */
export const AREA_SELECTION_MAX_ZOOM = 18;

/** Candidate markers remain discoverable; only the opened candidate shows its area. */
export function detectorAreaVisible(selected: boolean): boolean {
  return selected;
}

/** The opened detail carries the polygon the viewport page omits until the view is narrow. */
export function withSelectedCandidateFootprint<T extends { candidateId: string; footprint?: GeoJSON.Polygon | undefined }>(
  candidates: T[],
  selectedId: string | undefined,
  selected: { candidateId: string; footprint?: GeoJSON.Polygon | undefined } | undefined,
): T[] {
  if (!selectedId || selected?.candidateId !== selectedId || !selected.footprint) return candidates;
  const index = candidates.findIndex(candidate => candidate.candidateId === selectedId);
  if (index < 0) return [...candidates, selected as T];
  if (candidates[index]?.footprint) return candidates;
  const next = candidates.slice();
  next[index] = { ...candidates[index]!, footprint: selected.footprint };
  return next;
}

/** Data enrichment does not create another selection. */
export function detectorSelectionFrameKey(candidateId: string | undefined, _hasFootprint: boolean): string | undefined {
  return candidateId;
}

/** Area candidates wait for their opening geometry; point objects can be selected immediately. */
export function candidateCameraSelection(candidate:DiscoveryMapMarker|undefined){
  if(!candidate)return undefined;
  const area=candidatePresentation[candidate.candidateKind]?.group!=='DIRECT';
  if(area&&!candidate.footprint)return undefined;
  return placeSelection({placeId:candidate.candidateId,name:candidate.candidateId,parentPlaceId:null,
    kind:area?'SEARCH_AREA':'BOULDER',location:candidate.location,footprint:candidate.footprint});
}

/** Only area opportunities need footprint framing. A boulder stays at the shared object zoom when its outline arrives. */
export function candidateFramingBounds(candidate: DiscoveryMapMarker | undefined) {
  return candidate?.footprint && candidatePresentation[candidate.candidateKind]?.group !== 'DIRECT'
    ? polygonBounds(candidate.footprint) : undefined;
}

export function polygonBounds(polygon: GeoJSON.Polygon): [[number, number], [number, number]] | undefined {
  const ring = polygon.coordinates[0];
  if (!ring?.length) return undefined;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const position of ring) {
    const longitude = position[0], latitude = position[1];
    if (typeof longitude !== "number" || typeof latitude !== "number" || !Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  }
  return Number.isFinite(west) ? [[west, south], [east, north]] : undefined;
}

/** Zoom that frames a footprint inside the usable map, never past the selection cap. */
export function areaFitZoom(
  bounds: [[number, number], [number, number]],
  width: number,
  height: number,
  latitude: number,
  maximumZoom = AREA_SELECTION_MAX_ZOOM,
): number {
  const [[west, south], [east, north]] = bounds;
  const cosine = Math.max(0.2, Math.cos(latitude * Math.PI / 180));
  const fitScale = Math.min(
    Math.max(1, width) * 360 / (512 * Math.max(east - west, 1e-5)),
    Math.max(1, height) * 360 * cosine / (512 * Math.max(north - south, 1e-5)),
  );
  return Math.max(3, Math.min(maximumZoom, Math.log2(fitScale) - 1));
}

export function detectorAreaFootprintsGeoJson(candidates: readonly DiscoveryMapMarker[], selectedCandidateId?: string, visible = true): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: visible ? candidates.filter(isCurrentDetectorCandidate).flatMap(candidate => candidate.candidateId === selectedCandidateId && candidate.footprint ? [{
    type: "Feature" as const, id: candidate.candidateId, geometry: candidate.footprint,
    properties: { id: candidate.candidateId, color: candidateDisplay(candidate).color, selected: candidate.candidateId === selectedCandidateId },
  }] : []) : [] };
}
