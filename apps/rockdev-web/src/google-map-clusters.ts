import Supercluster from "supercluster";

export const GOOGLE_CANDIDATE_CLUSTER_RADIUS = 30;
// Google reaches its practical close-range camera limit earlier than MapLibre.
// Expanding one zoom sooner keeps its final useful zoom levels available for
// inspecting individual candidates, matching what the 2D view permits.
export const GOOGLE_CANDIDATE_CLUSTER_MAX_ZOOM = 19;
export const GOOGLE_PLACE_CLUSTER_RADIUS = 44;
export const GOOGLE_PLACE_CLUSTER_MAX_ZOOM = 16;

export interface GoogleClusterPointProperties {
  id: string;
  selected: boolean;
}

interface GoogleClusterProperties {
  selectedCount: number;
}

export type GoogleMarkerClusterIndex = Supercluster<GoogleClusterPointProperties, GoogleClusterProperties>;

export type GoogleMarkerClusterResult = {
  kind: "cluster";
  clusterId: number;
  coordinate: [number, number];
  count: number;
  abbreviatedCount: string;
  selected: boolean;
} | {
  kind: "point";
  coordinate: [number, number];
  id: string;
  selected: boolean;
};

export function googleMarkerClusterIndex(
  points: readonly Supercluster.PointFeature<GoogleClusterPointProperties>[],
  radius: number,
  maxZoom: number,
): GoogleMarkerClusterIndex {
  return new Supercluster<GoogleClusterPointProperties, GoogleClusterProperties>({
    radius,
    maxZoom,
    extent: 512,
    map: properties => ({ selectedCount: properties.selected ? 1 : 0 }),
    reduce: (accumulated, properties) => { accumulated.selectedCount += properties.selectedCount; },
  }).load([...points]);
}

export function googleMarkerClusters(
  index: GoogleMarkerClusterIndex,
  bounds: GeoJSON.BBox,
  zoom: number,
): GoogleMarkerClusterResult[] {
  return index.getClusters(bounds, Math.max(0, Math.min(22, Math.floor(zoom)))).map(feature => {
    const coordinate = feature.geometry.coordinates as [number, number];
    if ("point_count" in feature.properties) {
      const properties=feature.properties as Supercluster.ClusterProperties&GoogleClusterProperties;
      return {
        kind: "cluster" as const,
        clusterId: properties.cluster_id,
        coordinate,
        count: properties.point_count,
        abbreviatedCount: String(properties.point_count_abbreviated),
        selected: properties.selectedCount > 0,
      };
    }
    const properties=feature.properties as GoogleClusterPointProperties;
    return {
      kind: "point" as const,
      coordinate,
      id: properties.id,
      selected: properties.selected,
    };
  });
}

export function googleClusterLeafIds(index: GoogleMarkerClusterIndex, clusterId: number): string[] {
  return index.getLeaves(clusterId, 5_000, 0).map(feature => feature.properties.id);
}
