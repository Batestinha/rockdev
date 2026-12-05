import {fieldVerification} from '@topomare/rockexplorer';
import {normalizeSearchText,geographicTextScore,shouldIncludeBusted} from '@topomare/rockdev-contracts';
import {currentPlacePageScope,type RockdevPlaceBrowseEntry,type RockdevPlacePageResponse} from './current-places.js';
import {type RockdevPlaceV4} from './current-places.js';
export const placeSearchText=normalizeSearchText;

export function visibleOfflinePlaces<P extends RockdevPlaceV4>(places:P[],includeArchived:boolean):P[] {
  const byId=new Map(places.map(place=>[place.placeId,place]));
  return places.filter(place=>{
    const seen=new Set<string>();let item:RockdevPlaceV4|undefined=place;
    while(item){if(seen.has(item.placeId)||!includeArchived&&item.lifecycle==="ARCHIVED")return false;
      seen.add(item.placeId);item=item.parentPlaceId?byId.get(item.parentPlaceId):undefined;}
    return true;
  });
}

export function offlinePlacePage<P extends RockdevPlaceV4>(places:P[],mode:"CHILDREN"|"SEARCH",raw:unknown,matches:(place:P)=>boolean=()=>true):RockdevPlacePageResponse {
  const scope=currentPlacePageScope(mode,raw),byId=new Map(places.map(place=>[place.placeId,place]));
  const eligible=visibleOfflinePlaces(places,scope.includeArchived);
  if(scope.parentPlaceId){const parent=eligible.find(place=>place.placeId===scope.parentPlaceId);if(!parent||parent.kind==="BOULDER")throw new Error("This parent is unavailable in the offline workspace");}
  if(scope.ancestorPlaceId&&!eligible.some(place=>place.placeId===scope.ancestorPlaceId&&place.kind!=="BOULDER"))throw new Error("This ancestor is unavailable in the offline workspace");
  const inScope=(place:RockdevPlaceV4)=>{
    if(!scope.ancestorPlaceId)return true;
    let item:RockdevPlaceV4|undefined=place;
    for(let depth=0;item&&depth<=34;depth+=1){if(item.placeId===scope.ancestorPlaceId)return true;item=item.parentPlaceId?byId.get(item.parentPlaceId):undefined;}
    return false;
  };
  const visible=eligible.filter(place=>{
    if(shouldIncludeBusted(scope.includeBusted,scope.lifecycle))return true;
    let item:RockdevPlaceV4|undefined=place;
    for(let depth=0;item&&depth<=34;depth++){
      if(item.lifecycle==="BUSTED")return false;
      item=item.parentPlaceId?byId.get(item.parentPlaceId):undefined;
    }
    return true;
  });
  const matched=visible.filter(place=>mode==="CHILDREN"?place.parentPlaceId===scope.parentPlaceId:
    matches(place)&&inScope(place)&&geographicTextScore(scope.q,place.name)>0&&(!scope.kind||place.kind===scope.kind)&&(!scope.lifecycle||place.lifecycle===scope.lifecycle))
    .sort((a,b)=>(mode==="SEARCH"?geographicTextScore(scope.q,b.name)-geographicTextScore(scope.q,a.name):0)||a.name.localeCompare(b.name)||a.placeId.localeCompare(b.placeId));
  const start=scope.cursor?matched.findIndex(place=>place.placeId===scope.cursor)+1:0;
  if(scope.cursor&&start===0)throw new Error("The place cursor is no longer in this offline view; refresh the results");
  const selected=matched.slice(start,start+scope.limit);
  const entries:RockdevPlaceBrowseEntry[]=selected.map(place=>{
    const breadcrumbs:RockdevPlaceBrowseEntry["breadcrumbs"]=[];const seen=new Set<string>();let parent=place.parentPlaceId?byId.get(place.parentPlaceId):undefined;
    while(parent&&parent.kind!=="BOULDER"&&!seen.has(parent.placeId)&&breadcrumbs.length<34){seen.add(parent.placeId);
      const mark='record' in parent?fieldVerification(parent.record,'name'):undefined;
      const guideMaps=parent.kind==='SECTOR'&&'record' in parent&&parent.record.container?.guideMaps.status==='PENDING'?parent.record.container.guideMaps:undefined;
      breadcrumbs.unshift({placeId:parent.placeId,name:parent.name,kind:parent.kind,...(mark?{verification:{unverified:[mark]}}:{}),...(guideMaps?{guideMaps}:{})});
      parent=parent.parentPlaceId?byId.get(parent.parentPlaceId):undefined;}
    const verification='record' in place?place.record.verification:undefined;
    const guideMaps=place.kind==='SECTOR'&&'record' in place&&place.record.container?.guideMaps.status==='PENDING'?place.record.container.guideMaps:undefined;
    return {placeId:place.placeId,name:place.name,kind:place.kind,source:place.source,parentPlaceId:place.parentPlaceId,depth:place.depth,
      ...(place.kind==="BOULDER"?{featureKind:place.featureKind}:{}),lifecycle:place.lifecycle,location:place.kind==="BOULDER"?place.location??null:place.labelPoint,breadcrumbs,
      hasChildren:place.kind!=="BOULDER"&&visible.some(child=>child.parentPlaceId===place.placeId),
      ...(verification?{verification}:{}),...(guideMaps?{guideMaps}:{})};
  });
  return {schemaVersion:2,contract:"topomare.rockdev.place-page.v2",scope,places:entries,
    nextCursor:start+scope.limit<matched.length?selected.at(-1)!.placeId:null};
}
