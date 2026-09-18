import type {RockdevPlaceKind,RockdevPlaceLifecycle,RockdevPhysicalKind} from '@topomare/rockdev-contracts';
import {DiscoveryCandidateSymbol} from './DiscoveryCandidateSymbol.js';
import {lifecyclePresentation,placeKindPresentation} from './presentation-registry.js';

export function PlaceSymbol({kind,lifecycle,featureKind='BOULDER',size=32}:{kind:RockdevPlaceKind;lifecycle:RockdevPlaceLifecycle;featureKind?:RockdevPhysicalKind;size?:number}) {
  if(kind==='BOULDER'||kind==='SEARCH_AREA')return <DiscoveryCandidateSymbol kind={kind==='SEARCH_AREA'?'CLIFF_TO_APRON':featureKind} status={lifecycle} size={size}/>;
  const stage=lifecyclePresentation[lifecycle];
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 40 40">
    <circle cx="19" cy="19" r="15" fill="#315c3a" stroke="white" strokeWidth="2"/>
    <text x="19" y="19" dominantBaseline="central" textAnchor="middle" fill="white" fontFamily="sans-serif" fontSize="13" fontWeight="bold">{placeKindPresentation[kind].badge}</text>
    <circle cx="33" cy="32" r="6" fill={stage.color} stroke="white"/>
    <text x="33" y="32" dominantBaseline="central" textAnchor="middle" fill="white" fontFamily="sans-serif" fontSize="9" fontWeight="bold">{stage.glyph}</text>
  </svg>;
}
