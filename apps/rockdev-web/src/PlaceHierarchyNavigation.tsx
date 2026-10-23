import type {RockdevPlaceKind,RockdevPlaceV4} from '@topomare/rockdev-contracts';

export type PlaceAncestor={placeId:string;name:string;kind:RockdevPlaceKind};

/** The selected place's ancestry from loaded places, so the trail also works offline and before the detail request. */
export function placeAncestry(place:{parentPlaceId?:string|null}|undefined,places:readonly RockdevPlaceV4[]):PlaceAncestor[]{
  const byId=new Map(places.map(item=>[item.placeId,item])),chain:PlaceAncestor[]=[],seen=new Set<string>();
  for(let parentId=place?.parentPlaceId;parentId&&!seen.has(parentId);){
    seen.add(parentId);const parent=byId.get(parentId);if(!parent)break;
    chain.unshift({placeId:parent.placeId,name:parent.name,kind:parent.kind});parentId=parent.parentPlaceId;
  }
  return chain;
}

export {PlaceBreadcrumb} from '@topomare/rockexplorer';

export {PlaceChildList} from '@topomare/rockexplorer';
