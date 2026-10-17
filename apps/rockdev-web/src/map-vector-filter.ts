import type {
  DiscoveryMapMarker,
  RockdevPlaceLifecycle,
  RockdevPlaceV4,
} from "@topomare/rockdev-contracts";

export const mapVectorKinds = [
  "BOULDER",
  "LOW_CLIFF",
  "CLIFF_TO_APRON",
  "CLIMBING_FEATURE",
  "SCOUTING_AREA",
  "SECTOR",
  "AREA",
  "REGION",
] as const;
export type MapVectorKind = (typeof mapVectorKinds)[number];

export const mapVectorStages = [
  "UNREVIEWED",
  "POTENTIAL_UNVISITED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
] as const satisfies readonly DiscoveryMapMarker["status"][];
export type MapVectorStage = (typeof mapVectorStages)[number];
export const defaultMapVectorStages:readonly MapVectorStage[]=mapVectorStages.filter(stage=>stage!=="BUSTED");

export function placeVectorKind(place: RockdevPlaceV4): MapVectorKind {
  if (place.kind === "BOULDER") return place.featureKind;
  if (place.kind === "SEARCH_AREA") return "CLIFF_TO_APRON";
  return place.kind;
}

export function filterMapPlaces(
  places: readonly RockdevPlaceV4[],
  kinds: readonly MapVectorKind[],
  stages: readonly MapVectorStage[],
): RockdevPlaceV4[] {
  const selectedKinds = new Set(kinds);
  const selectedStages = new Set<RockdevPlaceLifecycle>(
    stages.filter((stage): stage is RockdevPlaceLifecycle => stage !== "UNREVIEWED"),
  );
  return places.filter((place) =>
    selectedKinds.has(placeVectorKind(place)) && selectedStages.has(place.lifecycle));
}

export function filterMapCandidates(
  candidates: readonly DiscoveryMapMarker[],
  kinds: readonly MapVectorKind[],
  stages: readonly MapVectorStage[],
): DiscoveryMapMarker[] {
  const candidateKinds = new Set(kinds.filter((kind): kind is DiscoveryMapMarker["candidateKind"] =>
    kind === "BOULDER" || kind === "LOW_CLIFF" || kind === "CLIFF_TO_APRON" || kind === "CLIMBING_FEATURE" || kind === "SCOUTING_AREA"));
  const selectedStages = new Set<DiscoveryMapMarker["status"]>(stages);
  return candidates.filter((candidate) =>
    candidateKinds.has(candidate.candidateKind) && selectedStages.has(candidate.status));
}
