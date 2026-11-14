import type {MapVectorKind,MapVectorStage} from './map-vector-filter.js';

const placeKinds=new Set<MapVectorKind>(['BOULDER','CLIFF','CLIMBING_FACILITY','SECTOR','AREA','REGION','PLACE','BOULDER_SEARCH_AREA','CLIFF_SEARCH_AREA']);
export const discoveryCandidateArtworks=(kinds:readonly MapVectorKind[])=>kinds.filter(kind=>!placeKinds.has(kind)).sort();

type Filters={kinds:readonly MapVectorKind[];stages:readonly MapVectorStage[];sources:readonly string[];
  recordKind:string|undefined;lifecycle:string|undefined;characteristicCount:number;lidarOnly:boolean;
  minimumScore:number;includeExcluded:boolean;bustedOpportunities?:boolean;scannerRevisions:readonly string[]|undefined};

/** A place/search-area toggle must not discard the opportunity summary or restart its reader.
 * Only filters consumed by the current opportunity query define its identity. */
export function discoverySummaryFilterKey(filters:Filters){
  const historical=filters.lidarOnly&&Boolean(filters.scannerRevisions);
  return JSON.stringify([discoveryCandidateArtworks(filters.kinds),
    historical?[...filters.stages].sort():filters.stages.includes('UNREVIEWED'),filters.bustedOpportunities===true,
    [...filters.sources].sort(),filters.recordKind,filters.lifecycle,filters.characteristicCount>0,
    filters.lidarOnly?filters.minimumScore:0,filters.lidarOnly&&filters.includeExcluded,
    historical?[...filters.scannerRevisions!].sort():null]);
}
