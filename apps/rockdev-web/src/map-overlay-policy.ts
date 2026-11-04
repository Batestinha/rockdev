import type {OverlayLayer} from '@topomare/rockdev-contracts';
import {MAP_BOULDER_LABEL_MINIMUM_ZOOM} from '@topomare/rockexplorer/map/hierarchy';
export function availableMapOverlays<T extends OverlayLayer>(layers:readonly T[]){
  return layers.filter(layer=>!!layer.tiles&&!!layer.snapshotId&&layer.featureCount>0&&['READY','STALE'].includes(layer.status));
}
/** Boulders are too many to name until the map is close. Same rule on every renderer. */
export const placeNameOnMap=(kind:string,zoom:number,namesEnabled=true)=>namesEnabled&&(kind!=='BOULDER'||zoom>=MAP_BOULDER_LABEL_MINIMUM_ZOOM);
