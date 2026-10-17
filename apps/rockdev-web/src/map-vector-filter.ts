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

// Present one control per current concept while retaining every stored kind.
export const mapVectorKindGroups:readonly {id:MapVectorKind;label:string;kinds:readonly MapVectorKind[]}[]=[
  {id:'BOULDER',label:'Boulders',kinds:['BOULDER','LOW_CLIFF']},
  {id:'CLIMBING_FEATURE',label:'Climbing-feature candidates',kinds:['CLIMBING_FEATURE']},
  {id:'SCOUTING_AREA',label:'Scouting areas',kinds:['SCOUTING_AREA','CLIFF_TO_APRON']},
  {id:'SECTOR',label:'Sector',kinds:['SECTOR']},
  {id:'AREA',label:'Area',kinds:['AREA']},
  {id:'REGION',label:'Region',kinds:['REGION']},
];
export function toggleMapVectorGroup(selected:readonly MapVectorKind[],members:readonly MapVectorKind[],enabled:boolean):MapVectorKind[]{
  return enabled?[...new Set([...selected,...members])]:selected.filter(kind=>!members.includes(kind));
}
export function candidateMatchesRecordKind(candidate:DiscoveryMapMarker['candidateKind'],kind:string|undefined):boolean{
  if(!kind||kind==='CANDIDATE')return true;
  if(kind==='BOULDER')return ['BOULDER','LOW_CLIFF','CLIMBING_FEATURE'].includes(candidate);
  if(kind==='SEARCH_AREA')return ['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate);
  return candidate===kind;
}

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
