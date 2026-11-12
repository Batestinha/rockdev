import {PlaceArtworkSymbol} from './PlaceArtworkSymbol.js';
import {PlaceSymbol} from './PlaceSymbol.js';
import type {MapVectorKind} from './map-vector-filter.js';

/**
 * Legend and filter symbol for one map vector kind: the same marker the map draws. Search areas and opportunities
 * carry no lifecycle badge (user, 2026-11-12), and legend rows show places without one too.
 */
export function MapVectorSymbol({kind}:{kind:MapVectorKind}){
  return kind==='SECTOR'||kind==='AREA'||kind==='REGION'||kind==='PLACE'?<PlaceSymbol kind={kind} badge={false}/>
    :<PlaceArtworkSymbol artwork={kind}/>;
}
