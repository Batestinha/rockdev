export * from '@topomare/rockexplorer/map/discovery-marker';
import {discoveryMarkerImage as sharedMarker} from '@topomare/rockexplorer/map/discovery-marker';
import {placeMarkerImage,type PlaceArtworkKey} from './place-artwork.js';
import {lifecyclePresentation} from './presentation-registry.js';
import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
/** Unclassified imports share the hand-created search-area presentation. */
export function discoveryMarkerImage(artwork:PlaceArtworkKey,status:DiscoveryMapMarker['status']){
  if(artwork==='UNCLASSIFIED'&&status==='UNREVIEWED'){
    const badge=lifecyclePresentation.POTENTIAL_UNVISITED;
    return placeMarkerImage('MANUAL_SEARCH_AREA',{color:badge.color,glyph:badge.glyph,ink:'#ffffff'});
  }
  return sharedMarker(artwork,status);
}
