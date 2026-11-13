import {disciplineMixes,type DisciplineMix} from '@topomare/rockexplorer/map/discipline-mix';
import {containerImageId,groupImageFactory} from '@topomare/rockexplorer/map/group-artwork';
import type {HierarchyPlace} from '@topomare/rockexplorer/map/hierarchy';
import {markerImage,placeMarkerKey} from './presentation-registry.js';
import type {RockdevPlaceV4} from './current-places.js';

export {disciplineMixes};
/**
 * One marker image for a place in the 3D renderers, matching the 2D map: regions, areas and sectors carry the ring
 * of the disciplines they hold (Rockexplorer 1.21.0, user 2026-11-12); everything else its own artwork.
 */
export function placeIcon(place:RockdevPlaceV4,mixes:ReadonlyMap<string,DisciplineMix>):{id:string;image:()=>ImageData}{
  if(place.kind==='REGION'||place.kind==='AREA'||place.kind==='SECTOR'){
    const id=containerImageId(place.kind,place.lifecycle,mixes.get(place.placeId));
    return {id,image:groupImageFactory(id)!};
  }
  const kind=placeMarkerKey(place);
  return {id:`place:${kind}:${place.lifecycle}`,image:()=>markerImage(kind,place.lifecycle)};
}
export const hierarchyMixes=(places:readonly HierarchyPlace[])=>disciplineMixes(places);
