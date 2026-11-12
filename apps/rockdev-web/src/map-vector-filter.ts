import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {RockdevPlaceLifecycle,RockdevPlaceV4} from './current-places.js';
import {candidateArtwork,placeArtwork,placeProspect,type PlaceArtworkKey} from "./place-artwork.js";

/** One filter per presented object type: every direct candidate is a
 * boulder, candidate search areas are filtered by type, and search areas
 * people drew themselves are separate from candidate areas. */
export const mapVectorKinds = [
  "BOULDER",
  "CLIFF",
  "CLIMBING_FACILITY",
  "MACHINE_CLIFF",
  "MACHINE_BOULDER",
  "COMPLEX_CLUSTER",
  "ROCKFALL_RECEIVING",
  "EXPOSED_BEDROCK",
  "UNCLASSIFIED",
  "MANUAL_SEARCH_AREA",
  "SECTOR",
  "AREA",
  "REGION",
] as const satisfies readonly (PlaceArtworkKey | "SECTOR" | "AREA" | "REGION" | "PLACE")[];
export type MapVectorKind = (typeof mapVectorKinds)[number] | 'PLACE';

export const mapVectorKindGroups:readonly {id:MapVectorKind;label:string;kinds:readonly MapVectorKind[]}[]=[
  {id:'BOULDER',label:'Boulder',kinds:['BOULDER']},
  {id:'CLIFF',label:'Cliff',kinds:['CLIFF']},
  {id:'CLIMBING_FACILITY',label:'Climbing Gym',kinds:['CLIMBING_FACILITY']},
  {id:'MACHINE_CLIFF',label:'Cliff',kinds:['MACHINE_CLIFF']},
  {id:'SECTOR',label:'Sector',kinds:['SECTOR']},
  {id:'AREA',label:'Area',kinds:['AREA']},
  {id:'REGION',label:'Region',kinds:['REGION']},
  {id:'MACHINE_BOULDER',label:'Boulder',kinds:['MACHINE_BOULDER']},
  {id:'COMPLEX_CLUSTER',label:'Rock cluster',kinds:['COMPLEX_CLUSTER']},
  {id:'EXPOSED_BEDROCK',label:'Exposed Bedrock',kinds:['EXPOSED_BEDROCK']},
  {id:'ROCKFALL_RECEIVING',label:'Rockfall receiving area',kinds:['ROCKFALL_RECEIVING']},
  {id:'MANUAL_SEARCH_AREA',label:'Search area · created by hand',kinds:['UNCLASSIFIED','MANUAL_SEARCH_AREA']},
];
export const mapVectorSections:readonly {title:string;description:string;kinds:readonly MapVectorKind[]}[]=[
  {title:'Places in development',description:'Boulders being explored and developed, and the sectors, areas and regions that organise them.',
    kinds:['BOULDER','CLIFF','CLIMBING_FACILITY','SECTOR','AREA','REGION']},
  {title:'Opportunities',description:'Possible boulders and places to search, marked by people or suggested by machine sources.',
    kinds:['MACHINE_BOULDER','MACHINE_CLIFF','COMPLEX_CLUSTER','EXPOSED_BEDROCK','ROCKFALL_RECEIVING','UNCLASSIFIED','MANUAL_SEARCH_AREA']},
];
export function toggleMapVectorGroup(selected:readonly MapVectorKind[],members:readonly MapVectorKind[],enabled:boolean):MapVectorKind[]{
  return enabled?[...new Set([...selected,...members])]:selected.filter(kind=>!members.includes(kind));
}
export function candidateMatchesRecordKind(candidate:DiscoveryMapMarker['candidateKind'],kind:string|undefined):boolean{
  if(!kind||kind==='CANDIDATE')return true;
  if(kind==='CLIFF')return candidate==='POTENTIAL_CLIFF';
  if(kind==='BOULDER')return ['BOULDER','LOW_CLIFF','CLIMBING_FEATURE'].includes(candidate);
  if(kind==='SEARCH_AREA')return ['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate);
  return candidate===kind;
}

export const mapVectorStages = [
  "UNREVIEWED",
  "POTENTIAL_UNVISITED",
  "SCOUTED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
  "ARCHIVED",
] as const satisfies readonly (RockdevPlaceLifecycle|'UNREVIEWED')[];
export type MapVectorStage = (typeof mapVectorStages)[number];
export const defaultMapVectorStages:readonly MapVectorStage[]=mapVectorStages.filter(stage=>stage!=="BUSTED"&&stage!=="ARCHIVED");

export function placeVectorKind(place: RockdevPlaceV4): MapVectorKind {
  if (place.kind === "REGION" || place.kind === "AREA" || place.kind === "SECTOR" || place.kind === "PLACE") return place.kind;
  if(place.kind==='CLIMBING_FACILITY')return 'CLIMBING_FACILITY';
  const artwork=placeArtwork({kind:place.kind,prospect:placeProspect(place)});
  // Protection gear changes the badge, while the object remains in the cliff filter.
  if(artwork==='SPORT_ROUTE'||artwork==='TRAD_ROUTE'||artwork==='MIXED_ROUTE')return 'CLIFF';
  // Whereabouts artwork needs the sketch flag, which this filter never passes; a stray one filters as a search area.
  if(artwork==='GYM_BOULDERING'||artwork==='GYM_ROPED'||artwork==='GYM_MIXED')return 'CLIMBING_FACILITY';
  return artwork==="GUIDE_WHEREABOUTS"?"MANUAL_SEARCH_AREA":artwork ?? "BOULDER";
}

/** Busted places stay off the map unless their stage is selected. Search areas
 * can be shown on their own: they are only ever Potential or Busted, so hiding
 * every busted place would leave no way back to a dismissed search area. */
export function filterMapPlaces<T extends RockdevPlaceV4>(
  places: readonly T[],
  kinds: readonly MapVectorKind[],
  stages: readonly MapVectorStage[],
  options?: { bustedSearchAreas?: boolean },
): T[] {
  const selectedKinds = new Set(kinds);
  const selectedStages = new Set<RockdevPlaceLifecycle>(
    stages.filter((stage): stage is RockdevPlaceLifecycle => stage !== "UNREVIEWED"),
  );
  const bustedSearchAreas = options?.bustedSearchAreas === true;
  return places.filter((place) => {
    if (!selectedKinds.has(placeVectorKind(place))) return false;
    if(place.kind==='CLIMBING_FACILITY'&&place.lifecycle!=='ARCHIVED')return true;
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
  const selectedStages = new Set<string>(stages);
  const bustedSearchAreas = options?.bustedSearchAreas === true;
  return candidates.filter((candidate) => {
    const artwork = candidateArtwork(candidate);
    if (!selectedKinds.has(artwork)) return false;
    if (selectedStages.has(candidate.status)) return true;
    return bustedSearchAreas && candidate.status === "BUSTED" && artwork !== "MACHINE_BOULDER";
  });
}
