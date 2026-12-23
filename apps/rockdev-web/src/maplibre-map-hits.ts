import {osmFeatureHit} from '@topomare/rockexplorer/map/osm-feature-hit';
import {authoredTrailHit,TrailMapInfoSchema} from './trail-map.js';
import type {Map as MapLibreMap,PointLike} from 'maplibre-gl';
import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from './current-places.js';
import type {MapContainerFootprint} from './map-hierarchy-context.js';
import type {WorkspaceAccessOverlay} from './workspace-approach-map.js';
import {AuthorityRoutePropertiesSchema} from '@topomare/rockdev-contracts';
import {DISCOVERY_CLUSTER_SOURCES,discoveryClusterFamily} from './discovery-group-images.js';
import {opportunityHit} from './map-opportunities.js';
import type {DiscoveryMapModel} from './discovery-map.js';
import type {MapHierarchyExpansion} from '@topomare/rockexplorer/map/hierarchy';
import {mapHierarchyViewport} from '@topomare/rockexplorer/map/selection-camera';
import {authorityRouteHit,accessMapHits,candidateMapHit,collectMapHits,markerHit,osmMapHit,placeMapHit,MAXIMUM_MAP_HITS,type MapHit,type MapHitCollection} from './map-hits.js';
export type MapLibreHitContext={places:readonly RockdevPlaceV4[];footprints:readonly MapContainerFootprint[]|undefined;
  candidates:readonly DiscoveryMapMarker[];candidatesVisible:boolean;bottomInset?:number|undefined;discovery?:DiscoveryMapModel;hierarchyExpansion?:MapHierarchyExpansion|undefined;access:WorkspaceAccessOverlay|undefined};
type HitContextReader=MapLibreHitContext|(()=>MapLibreHitContext);
// A summary group has no selectable members yet. Preserve its expansion, but
// let the shared chooser resolve a fully loaded group overlapping another marker.
export function overlapsDiscoveryGroup(key:string,features:readonly {source:string;properties?:Record<string,unknown>}[]){
  return features.some(({source,properties})=>{
    if(source==='rockdev-places'||source==='rockdev-overlap-fan')return true;
    return Boolean(discoveryClusterFamily(source))&&properties?.nodeKey!==key;
  });
}
/** Resolve final painted nodes against the current model and filters. No worker-owned cluster identities or delayed leaves. */
export function mapLibreHits(map:MapLibreMap,point:{x:number;y:number},reader:HitContextReader,extra:readonly MapHit[]=[]):MapHitCollection{
  const features=map.queryRenderedFeatures([[point.x-3,point.y-3],[point.x+3,point.y+3]] as [PointLike,PointLike]);
  const coordinate=map.unproject([point.x,point.y]),zoom=Math.min(22,Math.ceil(map.getZoom())+2);
  const current=()=>typeof reader==='function'?reader():reader;
  const context=current();
  const places=new Map(context.places.map(place=>[place.placeId,place])),candidates=new Map(context.candidates.map(c=>[c.candidateId,c]));
  const access=new Map(context.access?accessMapHits(context.access).map(hit=>[hit.key,hit]):[]);
  const hits:MapHit[]=extra.flatMap(hit=>hit.kind==='PARKING'||hit.kind==='APPROACH'?(access.get(hit.key)?[{...access.get(hit.key)!,...(hit.marker?{marker:true}:{})}]:[]):[hit]);
  for(const feature of features.slice(0,2000)){
    const layer=feature.layer.id,p=feature.properties??{},id=String(p.id??feature.id??'');
    if(feature.source==='rockdev-thematic'&&typeof p.authoredTrail==='string'&&p.authoredTrail){
      try{const info=TrailMapInfoSchema.safeParse(JSON.parse(p.authoredTrail));if(info.success)hits.push(authoredTrailHit(info.data,feature.geometry));}catch{}
    }else if(feature.source==='rockdev-thematic'&&typeof p.authorityRoute==='string'&&p.authorityRoute){
      try{const parsed=AuthorityRoutePropertiesSchema.safeParse(JSON.parse(p.authorityRoute));if(parsed.success)hits.push(authorityRouteHit(parsed.data,feature.geometry));}catch{}
    }else if(feature.source==='rockdev-places'||feature.source==='rockdev-overlap-fan'||feature.source==='rockdev-selected-footprint'){
      const placeId=String(p.placeId??p.id??'');
      if(feature.source==='rockdev-selected-footprint'&&!context.footprints?.some(item=>item.place.placeId===placeId&&item.interactive))continue;
      const place=places.get(placeId),hit=place&&placeMapHit(place,undefined,place.parentPlaceId?places.get(place.parentPlaceId)?.name:undefined);
      if(hit)hits.push(feature.source==='rockdev-selected-footprint'?hit:markerHit(hit));
    }else if(feature.source===DISCOVERY_CLUSTER_SOURCES.SEARCH_AREA){
      if(typeof p.nodeKey==='string'||typeof p.placeId!=='string')continue;
      const place=places.get(p.placeId),hit=place?.kind==='SEARCH_AREA'&&placeMapHit(place);
      if(hit)hits.push(markerHit(hit));
    }else if((feature.source==='rockdev-detector-candidates'||feature.source==='rockdev-detector-areas')&&context.candidatesVisible){
      if(typeof p.nodeKey==='string')continue;
      const candidate=candidates.get(id);if(candidate)hits.push(markerHit(candidateMapHit(candidate)));
    }else if(feature.source==='rockdev-access-overlay'){
      const line=context.access?.lines.find(line=>line.lineId===p.lineId);if(!line)continue;
      for(const choice of line.choices)hits.push({key:`approach:${choice.approachId}:${choice.pathId}`,kind:'APPROACH',id:choice.pathId,
        name:choice.name,objectType:'Approach path',geometry:feature.geometry,
        activate:()=>context.access?.onPaths([choice])});
    }else if(layer==='rockdev-scan-coverage-fill'){
      hits.push({key:'scan:'+id,kind:'SCAN_CELL',id,name:String(p.name??id),objectType:'Scan cell',stage:String(p.stage??''),geometry:feature.geometry,properties:p});
    }else {const hit=osmFeatureHit(feature);if(hit)hits.push(hit);}
  }
  const keys=new Set(features.filter(feature=>discoveryClusterFamily(feature.source)).map(feature=>feature.properties?.nodeKey));
  let truncated=features.length>2000;
  if(context.discovery)for(const node of context.discovery.nodes(map.getZoom(),context.hierarchyExpansion,mapHierarchyViewport(map,context.places,context.bottomInset))){
    if(!keys.has(node.key))continue;
    const members=context.discovery.members(node).filter(item=>item.kind==='PLACE'||context.candidatesVisible);
    truncated||=members.length>MAXIMUM_MAP_HITS;
    hits.push(...members.slice(0,MAXIMUM_MAP_HITS).map(opportunityHit));
  }
  return collectMapHits(hits,{truncated,coordinate:[coordinate.lng,coordinate.lat],zoom});
}
/** The native handler reads committed context at the click. */
export function createMapLibreHitDispatcher(){
  return {
    cancel(){/* All node resolution is synchronous. */},
    dispatch(map:MapLibreMap,point:{x:number;y:number},context:()=>MapLibreHitContext,deliver:(hits:MapHitCollection)=>void,extra:readonly MapHit[]=[]):void{
      try{deliver(mapLibreHits(map,point,context,extra));}catch{/* A removed map no longer has an actionable hit. */}
    },
  };
}
