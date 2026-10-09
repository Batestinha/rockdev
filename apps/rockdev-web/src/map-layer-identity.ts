import type {MapLayerCatalog} from '@topomare/rockdev-contracts';

/** Share only byte-equivalent, schema-validated descriptors. Poll timestamps
 * and catalog revisions remain fresh; changed source/coverage/rights fields
 * never inherit an earlier descriptor. This is not a response cache. */
export function shareMapLayerIdentity(previous:MapLayerCatalog|undefined,next:MapLayerCatalog):MapLayerCatalog {
  if(!previous)return next;
  const byId=new Map(previous.layers.map(layer=>[layer.id,layer]));
  const layers=next.layers.map(layer=>{
    const old=byId.get(layer.id);
    return old&&JSON.stringify(old)===JSON.stringify(layer)?old:layer;
  });
  return {...next,layers:layers.length===previous.layers.length&&layers.every((layer,index)=>layer===previous.layers[index])
    ?previous.layers:layers};
}
