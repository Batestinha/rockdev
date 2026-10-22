import type {RockdevPlaceKind,RockdevPlaceLifecycle,RockdevPhysicalKind,SearchAreaProspect} from '@topomare/rockdev-contracts';
import {PlaceArtworkSymbol} from './PlaceArtworkSymbol.js';
import {LEGEND_SYMBOL_SIZE,placeArtwork} from './place-artwork.js';
import {lifecyclePresentation,placeKindPresentation} from './presentation-registry.js';

/** Legend rows pass badge={false} so Sector, Area and Region stay plain letters. Map markers still pass a lifecycle. */
export function PlaceSymbol({kind,lifecycle,prospect,size=LEGEND_SYMBOL_SIZE,badge=true}:{kind:RockdevPlaceKind;lifecycle?:RockdevPlaceLifecycle;featureKind?:RockdevPhysicalKind;prospect?:SearchAreaProspect|undefined;size?:number;badge?:boolean}) {
  const stage=lifecycle?lifecyclePresentation[lifecycle]:undefined, artwork=placeArtwork({kind,prospect});
  const stageBadge=badge&&stage?{color:stage.color,glyph:stage.glyph,ink:'#ffffff'}:undefined;
  if(artwork)return <PlaceArtworkSymbol artwork={artwork} badge={stageBadge} size={size}/>;
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 40 40">
    <circle cx="19" cy="19" r="15" fill="#315c3a" stroke="white" strokeWidth="2"/>
    <text x="19" y="19" dominantBaseline="central" textAnchor="middle" fill="white" fontFamily="sans-serif" fontSize="13" fontWeight="bold">{placeKindPresentation[kind].badge}</text>
    {stageBadge?<><circle cx="33" cy="32" r="6" fill={stageBadge.color} stroke="white" strokeWidth="1.8"/>
      <text x="33" y="32.5" dominantBaseline="central" textAnchor="middle" fill="white" fontFamily="sans-serif" fontSize="10" fontWeight="bold">{stageBadge.glyph}</text></>:null}
  </svg>;
}
