import {authoredTrailHit,TrailMapInfoSchema} from './trail-map.js';
import type {GeoJSONSource,Map as MapLibreMap,PointLike} from 'maplibre-gl';
import type {DiscoveryMapMarker,RockdevPlaceV4} from '@topomare/rockdev-contracts';
import type {MapContainerFootprint} from './map-hierarchy-context.js';
import type {WorkspaceAccessOverlay} from './workspace-approach-map.js';
import {AuthorityRoutePropertiesSchema} from '@topomare/rockdev-contracts';
import {authorityRouteHit,accessMapHits,candidateMapHit,collectMapHits,markerHit,osmMapHit,placeMapHit,MAXIMUM_MAP_HITS,type MapHit,type MapHitCollection} from './map-hits.js';
export type MapLibreHitContext={places:readonly RockdevPlaceV4[];footprints:readonly MapContainerFootprint[]|undefined;
  candidates:readonly DiscoveryMapMarker[];candidatesVisible:boolean;access:WorkspaceAccessOverlay|undefined};
type HitContextReader=MapLibreHitContext|(()=>MapLibreHitContext);
/** Read the painted features and camera at the click, but resolve delayed cluster
 * members against the latest committed filters/data. Ordinary hits are synchronous:
 * an unrelated React refresh must not discard a click between two microtasks. */
export function mapLibreHits(map:MapLibreMap,point:{x:number;y:number},reader:HitContextReader,extra:readonly MapHit[]=[]):MapHitCollection|Promise<MapHitCollection>{
  const features=map.queryRenderedFeatures([[point.x-3,point.y-3],[point.x+3,point.y+3]] as [PointLike,PointLike]);
  const coordinate=map.unproject([point.x,point.y]),zoom=Math.min(22,Math.ceil(map.getZoom())+2);
  const current=()=>typeof reader==='function'?reader():reader;
  const clusters=[...new Set(features.slice(0,2000).flatMap(feature=>
    feature.source==='rockdev-detector-candidates'&&typeof feature.properties?.cluster_id==='number'?[feature.properties.cluster_id as number]:[]))];
  const collect=(leaves:readonly {id:string;placeId?:string}[],partial:boolean)=>{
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
    }else if(feature.source==='rockdev-detector-candidates'&&typeof p.placeId==='string'){
      const place=places.get(p.placeId),hit=place?.kind==='SEARCH_AREA'&&placeMapHit(place);
      if(hit)hits.push(markerHit(hit));
    }else if((feature.source==='rockdev-detector-candidates'||feature.source==='rockdev-detector-areas')&&context.candidatesVisible){
      if(typeof p.cluster_id==='number')continue;
      const candidate=candidates.get(id);if(candidate)hits.push(markerHit(candidateMapHit(candidate)));
    }else if(feature.source==='rockdev-access-overlay'){
      const line=context.access?.lines.find(line=>line.lineId===p.lineId);if(!line)continue;
      for(const choice of line.choices)hits.push({key:`approach:${choice.approachId}:${choice.pathId}`,kind:'APPROACH',id:choice.pathId,
        name:choice.name,objectType:'Approach path',geometry:feature.geometry,
        activate:()=>context.access?.onPaths([choice])});
    }else if(layer==='rockdev-scan-coverage-fill'){
      hits.push({key:'scan:'+id,kind:'SCAN_CELL',id,name:String(p.name??id),objectType:'Scan cell',stage:String(p.stage??''),geometry:feature.geometry,properties:p});
    }else if(layer.startsWith('rockdev-outdoor:')){
      if(/:(roads|trails)(-via-ferrata)?(-surface|-labels)?$/u.test(layer))hits.push(osmMapHit(layer.includes(':roads')?'ROAD':'TRAIL',id,feature.geometry,p));
      else if(layer.endsWith(':buildings'))hits.push(osmMapHit('BUILDING',id,feature.geometry,p));
      else if(/:label_(points|lines)-(text|symbols)$/u.test(layer))hits.push(osmMapHit(p.label_group==='roads'?'ROAD':p.label_group==='trails'?'TRAIL':'POI',id,feature.geometry,p));
      else if(/:(pois|poi-symbols|gates|barriers|natural-lines|waterways|infrastructure|boundaries)$/u.test(layer))hits.push(osmMapHit('POI',id,feature.geometry,p));
    }else if(layer.endsWith('roads-fill')||layer.endsWith('roads-casing'))hits.push(osmMapHit('ROAD',id,feature.geometry,p));
    else if(layer.endsWith('trails'))hits.push(osmMapHit('TRAIL',id,feature.geometry,p));
    else if(layer.endsWith('poi-icons')||layer.endsWith('poi-labels'))hits.push(osmMapHit('POI',id,feature.geometry,p));
    else if(layer.endsWith('buildings-3d'))hits.push(osmMapHit('BUILDING',id,feature.geometry,p));
  }
  for(const {id,placeId} of leaves){
    if(placeId){const place=places.get(placeId),hit=place?.kind==='SEARCH_AREA'&&placeMapHit(place);if(hit)hits.push(markerHit(hit));}
    else if(context.candidatesVisible){const candidate=candidates.get(id);if(candidate)hits.push(markerHit(candidateMapHit(candidate)));}
  }
  return collectMapHits(hits,{truncated:partial||features.length>2000||clusters.length>8,coordinate:[coordinate.lng,coordinate.lat],zoom});
  };
  if(!clusters.length)return collect([],false);
  const source=map.getSource('rockdev-detector-candidates') as GeoJSONSource|undefined;
  return (async()=>{
  const members:{id:string;placeId?:string}[]=[];let truncated=false;
  for(const id of clusters.slice(0,8)){
    try{const leaves=await source?.getClusterLeaves(id,MAXIMUM_MAP_HITS+1,0)??[];truncated||=leaves.length>MAXIMUM_MAP_HITS;
      for(const leaf of leaves.slice(0,MAXIMUM_MAP_HITS))members.push({id:String(leaf.properties?.id),
        ...(typeof leaf.properties?.placeId==='string'?{placeId:leaf.properties.placeId}:{})});
    }catch{truncated=true;} // A replaced cluster index must not discard unrelated hits.
  }
  return collect(members,truncated);
  })();
}
/** A late worker response cannot replace a newer click or a closed/editing view. */
export function createMapLibreHitDispatcher(){
  let revision=0;
  return {
    cancel(){revision++;},
    dispatch(map:MapLibreMap,point:{x:number;y:number},context:()=>MapLibreHitContext,deliver:(hits:MapHitCollection)=>void,extra:readonly MapHit[]=[]):void{
      const request=++revision;
      const complete=(hits:MapHitCollection)=>{if(request===revision)deliver(hits);};
      try{const result=mapLibreHits(map,point,context,extra);
        if(result instanceof Promise)void result.then(complete).catch(()=>undefined);else complete(result);
      }catch{/* A removed map/source no longer has an actionable hit. */}
    },
  };
}
