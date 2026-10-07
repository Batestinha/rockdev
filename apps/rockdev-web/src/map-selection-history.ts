import type {DiscoveryMapMarker,MapNodeV1} from '@topomare/rockdev-contracts';
import type {DiscoveryCandidateChoice} from './DiscoveryCandidateChoices.js';

export type CandidateGroupSelection={choice:DiscoveryCandidateChoice;candidates:DiscoveryMapMarker[]};
export type MapPanelSelection=
  | {kind:'PLACE';placeId:string}
  | {kind:'NODE';node:MapNodeV1}
  | {kind:'CANDIDATE';candidateId:string}
  | {kind:'CANDIDATE_GROUP';group:CandidateGroupSelection};
export function mapPanelSelectionKey(selection:MapPanelSelection):string {
  switch(selection.kind){
    case 'PLACE':return 'place:'+selection.placeId;
    case 'NODE':return 'node:'+selection.node.key;
    case 'CANDIDATE':return 'candidate:'+selection.candidateId;
    case 'CANDIDATE_GROUP':return 'candidates:'+selection.group.choice.ids.join(',');
  }
}
export function rememberMapPanelSelection(history:readonly MapPanelSelection[],current:MapPanelSelection|undefined,next:MapPanelSelection):MapPanelSelection[]{
  if(!current||mapPanelSelectionKey(current)===mapPanelSelectionKey(next))return [...history];
  return [...history.slice(-49),current];
}
