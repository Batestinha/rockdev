import {PlaceArtworkSymbol} from './PlaceArtworkSymbol.js';
import {PlaceSymbol} from './PlaceSymbol.js';
import type {MapVectorKind} from './map-vector-filter.js';
import type {PlaceArtworkKey} from './place-artwork.js';
import {candidateStatusPresentation,lifecyclePresentation} from './presentation-registry.js';

const machine=candidateStatusPresentation.UNREVIEWED;
/** The Potential · Machine badge that unreviewed candidates carry on the map. */
export const machineCandidateBadge={color:machine.color,glyph:machine.glyph,ink:'#102a43'} as const;
const human=lifecyclePresentation.POTENTIAL_UNVISITED;
/** The Potential · Human badge that unvisited places, including hand-drawn search areas, carry on the map. */
export const humanPotentialBadge={color:human.color,glyph:human.glyph,ink:'#ffffff'} as const;
/**
 * Area types come only from the candidate stack, so their legend and filter rows carry the machine badge.
 * Hand-drawn search areas are human places and carry the human one.
 */
export function legendArtworkBadge(artwork:PlaceArtworkKey){
  if(artwork==='MANUAL_SEARCH_AREA')return humanPotentialBadge;
  return artwork==='COMPLEX_CLUSTER'||artwork==='ROCKFALL_RECEIVING'||artwork==='EXPOSED_BEDROCK'?machineCandidateBadge:undefined;
}

/** Legend and filter symbol for one map vector kind. */
export function MapVectorSymbol({kind}:{kind:MapVectorKind}){
  return kind==='SECTOR'||kind==='AREA'||kind==='REGION'?<PlaceSymbol kind={kind} lifecycle="DEVELOPMENT_STARTED"/>
    :<PlaceArtworkSymbol artwork={kind} badge={legendArtworkBadge(kind)}/>;
}
