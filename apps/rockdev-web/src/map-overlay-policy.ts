import type {OverlayLayer} from '@topomare/rockdev-contracts';
export function availableMapOverlays(layers:readonly OverlayLayer[]){
  return layers.filter(layer=>!!layer.tiles&&!!layer.snapshotId&&layer.featureCount>0&&['READY','STALE'].includes(layer.status));
}
