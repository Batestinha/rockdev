import {DiscoveryKindSchema,DiscoveryMapSummarySchema} from '@topomare/rockdev-contracts';
import {discoveryJson} from './detector-review-api.js';
import {candidateMatchesRecordKind} from './map-vector-filter.js';

export type DiscoverySummaryFilters={artworks:readonly string[];sources:readonly string[];recordKind?:string|undefined;
  minimumScore:number;includeExcluded:boolean;includeBusted?:boolean};
export async function loadDiscoveryMapSummary(view:{west:number;south:number;east:number;north:number;zoom:number},filters:DiscoverySummaryFilters,signal:AbortSignal){
  // A world-spanning/wrapped camera is legal at far zoom; the summary never uses the detail endpoint's 5° cutoff.
  const wrapped=view.east<view.west||view.east-view.west>=360||view.west<-180||view.east>180;
  const query=new URLSearchParams({summaryContract:'1',west:String(wrapped?-180:Math.max(-180,view.west)),east:String(wrapped?180:Math.min(180,view.east)),
    south:String(Math.max(-85.0511,view.south)),north:String(Math.min(85.0511,view.north)),zoom:String(Math.max(0,Math.min(22,view.zoom))),
    artworks:filters.artworks.join(','),candidateKinds:DiscoveryKindSchema.options.filter(kind=>candidateMatchesRecordKind(kind,filters.recordKind)).join(','),
    includeBusted:String(filters.includeBusted===true),minimumScore:String(filters.minimumScore),includeExcluded:String(filters.includeExcluded)});
  if(filters.sources.length)query.set('sources',filters.sources.join(','));
  return DiscoveryMapSummarySchema.parse(await discoveryJson('/v6/rockdev/detector/candidates/map?'+query,{signal},16*1024**2));
}
