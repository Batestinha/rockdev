import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {RockdevPlaceLifecycle,RockdevPlaceV4} from './current-places.js';
import {candidateArtwork,placeArtwork,placeProspect,type PlaceArtworkKey} from "./place-artwork.js";

/** One filter per presented object type (user, 2026-11-12): places in development, search areas (boulder or cliff,
 * whatever made them) and opportunities (every direct candidate is a boulder; terrain opportunities by type) are
 * three separate families, never mixed. */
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
  "BOULDER_SEARCH_AREA",
  "CLIFF_SEARCH_AREA",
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
  {id:'EXPOSED_BEDROCK',label:'Exposed bedrock',kinds:['EXPOSED_BEDROCK']},
  {id:'ROCKFALL_RECEIVING',label:'Rockfall receiving area',kinds:['ROCKFALL_RECEIVING']},
  {id:'UNCLASSIFIED',label:'Imported area',kinds:['UNCLASSIFIED']},
  {id:'BOULDER_SEARCH_AREA',label:'Boulder search area',kinds:['BOULDER_SEARCH_AREA']},
  {id:'CLIFF_SEARCH_AREA',label:'Cliff search area',kinds:['CLIFF_SEARCH_AREA']},
];
export const mapVectorSections:readonly {title:string;description:string;kinds:readonly MapVectorKind[]}[]=[
  {title:'Places in development',description:'Boulders being explored and developed, and the sectors, areas and regions that organise them.',
    kinds:['BOULDER','CLIFF','CLIMBING_FACILITY','SECTOR','AREA','REGION']},
  {title:'Search areas',description:'Places someone chose to search, for boulders or for cliffs.',
    kinds:['BOULDER_SEARCH_AREA','CLIFF_SEARCH_AREA']},
  {title:'Opportunities',description:'Possible boulders, cliffs and boulder-forming terrain suggested by machine and map sources, waiting for review.',
    kinds:['MACHINE_BOULDER','MACHINE_CLIFF','COMPLEX_CLUSTER','EXPOSED_BEDROCK','ROCKFALL_RECEIVING','UNCLASSIFIED']},
];
export function toggleMapVectorGroup(selected:readonly MapVectorKind[],members:readonly MapVectorKind[],enabled:boolean):MapVectorKind[]{
  return enabled?[...new Set([...selected,...members])]:selected.filter(kind=>!members.includes(kind));
}
export function candidateMatchesRecordKind(candidate:DiscoveryMapMarker['candidateKind'],kind:string|undefined):boolean{
  if(!kind||kind==='CANDIDATE')return true;
  if(kind==='CLIFF')return candidate==='POTENTIAL_CLIFF';
  if(kind==='BOULDER')return ['BOULDER','CLIMBING_FEATURE'].includes(candidate);
  if(kind==='SEARCH_AREA')return ['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate);
  return candidate===kind;
}

export const mapVectorStages = [
  "UNREVIEWED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
] as const satisfies readonly (RockdevPlaceLifecycle|'UNREVIEWED')[];
export type MapVectorStage = (typeof mapVectorStages)[number];
export const defaultMapVectorStages:readonly MapVectorStage[]=mapVectorStages;

export function placeVectorKind(place: RockdevPlaceV4): MapVectorKind {
  if (place.kind === "REGION" || place.kind === "AREA" || place.kind === "SECTOR" || place.kind === "PLACE") return place.kind;
  if(place.kind==='CLIMBING_FACILITY')return 'CLIMBING_FACILITY';
  const artwork=placeArtwork({kind:place.kind,prospect:placeProspect(place)});
  // Protection gear changes the badge, while the object remains in the cliff filter.
  if(artwork==='SPORT_ROUTE'||artwork==='TRAD_ROUTE'||artwork==='MIXED_ROUTE')return 'CLIFF';
  // Whereabouts artwork needs the sketch flag, which this filter never passes; a stray one filters as a search area.
  if(artwork==='GYM_BOULDERING'||artwork==='GYM_ROPED'||artwork==='GYM_MIXED')return 'CLIMBING_FACILITY';
  return artwork==="GUIDE_WHEREABOUTS"?"BOULDER_SEARCH_AREA":artwork ?? "BOULDER";
}

/** Busted places stay off the map unless their stage is selected. Search areas have no lifecycle stage of their own
 * (user, 2026-11-12): an open one shows whenever its kind is selected, and a searched-out one (stored as Busted)
 * only when searched-out search areas are asked for. */
export function filterMapPlaces<T extends RockdevPlaceV4>(
  places: readonly T[],
  kinds: readonly MapVectorKind[],
  stages: readonly MapVectorStage[],
  options?: { bustedSearchAreas?: boolean;bustedOpportunities?:boolean },
): T[] {
  const selectedKinds = new Set(kinds);
  const selectedStages = new Set<RockdevPlaceLifecycle>(
    stages.filter((stage) => stage !== "UNREVIEWED") as RockdevPlaceLifecycle[],
  );
  const bustedSearchAreas = options?.bustedSearchAreas === true;
  const live=places.filter((place) => {
    if('record' in place&&place.record.searchArea?.consumption?.outcome==='SUCCEEDED')return false;
    if(place.lifecycle==='ARCHIVED'||place.lifecycle==='BUSTED'&&place.kind!=='SEARCH_AREA')return false;
    return selectedKinds.has(placeVectorKind(place));
  });
  const shown=live.filter((place) => {
    if(place.kind==='CLIMBING_FACILITY')return true;
    if(place.kind==='SEARCH_AREA')return place.lifecycle!=='BUSTED'||bustedSearchAreas;
    return selectedStages.has(place.lifecycle);
  });
  return withShownContainers(places,live,shown);
}

const CONTAINER_KINDS=new Set<string>(['REGION','AREA','SECTOR','PLACE']);
/** A shown place is never containerless (user, 2026-11-21: Praia da Califórnia's advanced boulders lost their started
 * sector, area and region in RockDB, which had this same rule): every container above a shown place stays, whatever its
 * own stage, so a stage filter hides a container only when nothing under it is shown. `eligible` is what the other
 * controls allow; a container whose kind is turned off is passed over, and the one above it still shows. */
export function withShownContainers<T extends RockdevPlaceV4>(all:readonly T[],eligible:readonly T[],shown:readonly T[]):T[]{
  if(shown.length===eligible.length)return [...shown];
  const containers=new Map(all.filter(place=>CONTAINER_KINDS.has(place.kind)).map(place=>[place.placeId,place]));
  const allowed=new Set(eligible.map(place=>place.placeId)),keep=new Set(shown.map(place=>place.placeId));
  for(const place of shown){
    const seen=new Set([place.placeId]);let parent=place.parentPlaceId?containers.get(place.parentPlaceId):undefined;
    while(parent&&!seen.has(parent.placeId)){seen.add(parent.placeId);if(allowed.has(parent.placeId))keep.add(parent.placeId);
      parent=parent.parentPlaceId?containers.get(parent.parentPlaceId):undefined;}
  }
  return eligible.filter(place=>keep.has(place.placeId));
}

export function filterMapCandidates(
  candidates: readonly DiscoveryMapMarker[],
  kinds: readonly MapVectorKind[],
  stages: readonly MapVectorStage[],
  options?: { bustedSearchAreas?: boolean;bustedOpportunities?:boolean },
): DiscoveryMapMarker[] {
  const selectedKinds = new Set<string>(kinds);
  const selectedStages = new Set<string>(stages);
  const bustedOpportunities = options?.bustedOpportunities === true;
  return candidates.filter((candidate) => {
    const artwork = candidateArtwork(candidate);
    if (!selectedKinds.has(artwork)) return false;
    if(candidate.status==='BUSTED')return bustedOpportunities;
    return selectedStages.has(candidate.status);
  });
}
