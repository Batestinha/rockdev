import type {
  DiscoveryMapMarker,
  RockdevPlaceLifecycle,
  RockdevPlaceV4,
} from "@topomare/rockdev-contracts";
import {candidateArtwork,placeArtwork,placeProspect,type PlaceArtworkKey} from "./place-artwork.js";

/** One filter per presented object type: every direct candidate is a
 * boulder, candidate search areas are filtered by type, and search areas
 * people drew themselves are separate from candidate areas. */
export const mapVectorKinds = [
  "BOULDER",
  "COMPLEX_CLUSTER",
  "ROCKFALL_RECEIVING",
  "EXPOSED_BEDROCK",
  "MANUAL_SEARCH_AREA",
  "SECTOR",
  "AREA",
  "REGION",
] as const satisfies readonly (PlaceArtworkKey | "SECTOR" | "AREA" | "REGION")[];
export type MapVectorKind = (typeof mapVectorKinds)[number];

export const mapVectorKindGroups:readonly {id:MapVectorKind;label:string;kinds:readonly MapVectorKind[]}[]=[
  {id:'BOULDER',label:'Boulders',kinds:['BOULDER']},
  {id:'COMPLEX_CLUSTER',label:'Rock clusters',kinds:['COMPLEX_CLUSTER']},
  {id:'ROCKFALL_RECEIVING',label:'Rockfall receiving areas',kinds:['ROCKFALL_RECEIVING']},
  {id:'EXPOSED_BEDROCK',label:'Exposed bedrock',kinds:['EXPOSED_BEDROCK']},
  {id:'MANUAL_SEARCH_AREA',label:'Search areas · created by hand',kinds:['MANUAL_SEARCH_AREA']},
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
  if (place.kind === "REGION" || place.kind === "AREA" || place.kind === "SECTOR") return place.kind;
  return placeArtwork({kind:place.kind,prospect:placeProspect(place)}) ?? "BOULDER";
}

/** Busted places stay off the map unless their stage is selected. Search areas
 * can be shown on their own: they are only ever Potential or Busted, so hiding
 * every busted place would leave no way back to a dismissed search area. */
export function filterMapPlaces(
  places: readonly RockdevPlaceV4[],
  kinds: readonly MapVectorKind[],
  stages: readonly MapVectorStage[],
  options?: { bustedSearchAreas?: boolean },
): RockdevPlaceV4[] {
  const selectedKinds = new Set(kinds);
  const selectedStages = new Set<RockdevPlaceLifecycle>(
    stages.filter((stage): stage is RockdevPlaceLifecycle => stage !== "UNREVIEWED"),
  );
  const bustedSearchAreas = options?.bustedSearchAreas === true;
  return places.filter((place) => {
    if (!selectedKinds.has(placeVectorKind(place))) return false;
    if (selectedStages.has(place.lifecycle)) return true;
    return bustedSearchAreas && place.kind === "SEARCH_AREA" && place.lifecycle === "BUSTED";
  });
}

export function filterMapCandidates(
  candidates: readonly DiscoveryMapMarker[],
  kinds: readonly MapVectorKind[],
  stages: readonly MapVectorStage[],
  options?: { bustedSearchAreas?: boolean },
): DiscoveryMapMarker[] {
  const selectedKinds = new Set<string>(kinds);
  const selectedStages = new Set<DiscoveryMapMarker["status"]>(stages);
  const bustedSearchAreas = options?.bustedSearchAreas === true;
  return candidates.filter((candidate) => {
    const artwork = candidateArtwork(candidate);
    if (!selectedKinds.has(artwork)) return false;
    if (selectedStages.has(candidate.status)) return true;
    return bustedSearchAreas && candidate.status === "BUSTED" && artwork !== "BOULDER";
  });
}
