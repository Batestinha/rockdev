import type {MapHit,MapHitCollection} from './map-hits.js';

export type MapPanelSelection=
  | {kind:'HITS';collection:MapHitCollection}
  | {kind:'FEATURE';hit:MapHit;contextPlaceId?:string}
  | {kind:'PLACE';placeId:string}
  | {kind:'SCAN_CELL';cellId:string;contextPlaceId?:string}
  | {kind:'CANDIDATE';candidateId:string;contextPlaceId?:string};
export function mapPanelSelectionKey(selection:MapPanelSelection):string {
  switch(selection.kind){
    case 'HITS':return 'hits:'+selection.collection.hits.map(hit=>hit.key).join(',');
    case 'FEATURE':return 'feature:'+selection.hit.key;
    case 'PLACE':return 'place:'+selection.placeId;
    case 'SCAN_CELL':return 'scan:'+selection.cellId;
    case 'CANDIDATE':return 'candidate:'+selection.candidateId;
  }
}
export function rememberMapPanelSelection(history:readonly MapPanelSelection[],current:MapPanelSelection|undefined,next:MapPanelSelection):MapPanelSelection[]{
  if(!current||mapPanelSelectionKey(current)===mapPanelSelectionKey(next))return [...history];
  return [...history.slice(-49),current];
}
