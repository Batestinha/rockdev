import type {GeoJSONSource,Map as MapLibreMap,PointLike} from 'maplibre-gl';
import type {DiscoveryMapMarker,RockdevPlaceV4} from '@topomare/rockdev-contracts';
import type {MapContainerFootprint} from './map-hierarchy-context.js';
import type {WorkspaceAccessOverlay} from './workspace-approach-map.js';
import {candidateMapHit,collectMapHits,osmMapHit,placeMapHit,MAXIMUM_MAP_HITS,type MapHit} from './map-hits.js';
export type MapLibreHitContext={places:readonly RockdevPlaceV4[];footprints:readonly MapContainerFootprint[]|undefined;
  candidates:readonly DiscoveryMapMarker[];candidatesVisible:boolean;access:WorkspaceAccessOverlay|undefined};
export async function mapLibreHits(map:MapLibreMap,point:{x:number;y:number},context:MapLibreHitContext,extra:readonly MapHit[]=[]){
  const features=map.queryRenderedFeatures([[point.x-3,point.y-3],[point.x+3,point.y+3]] as [PointLike,PointLike]);
  const places=new Map(context.places.map(place=>[place.placeId,place])),candidates=new Map(context.candidates.map(c=>[c.candidateId,c]));
  const hits:MapHit[]=[...extra],clusters=new Set<number>();let truncated=false;
  for(const feature of features.slice(0,2000)){
    const layer=feature.layer.id,p=feature.properties??{},id=String(p.id??feature.id??'');
    if(feature.source==='rockdev-places'||feature.source==='rockdev-overlap-fan'||feature.source==='rockdev-selected-footprint'){
      const placeId=String(p.placeId??p.id??'');
      if(feature.source==='rockdev-selected-footprint'&&!context.footprints?.some(item=>item.place.placeId===placeId&&item.interactive))continue;
      const place=places.get(placeId),hit=place&&placeMapHit(place,undefined,place.parentPlaceId?places.get(place.parentPlaceId)?.name:undefined);if(hit)hits.push(hit);
    }else if(feature.source==='rockdev-detector-candidates'&&context.candidatesVisible){
      if(typeof p.cluster_id==='number'){clusters.add(p.cluster_id);continue;}
      const candidate=candidates.get(id);if(candidate)hits.push(candidateMapHit(candidate));
    }else if(feature.source==='rockdev-access-overlay'){
      const line=context.access?.lines.find(line=>line.lineId===p.lineId);if(!line)continue;
      for(const choice of line.choices)hits.push({key:`approach:${choice.approachId}:${choice.pathId}`,kind:'APPROACH',id:choice.pathId,
        name:choice.name,objectType:'Approach path',geometry:feature.geometry,
        activate:()=>context.access?.onPaths([choice])});
    }else if(layer==='rockdev-scan-coverage-fill'){
      hits.push({key:'scan:'+id,kind:'SCAN_CELL',id,name:String(p.name??id),objectType:'Scan cell',stage:String(p.stage??''),geometry:feature.geometry,properties:p});
    }else if(layer.endsWith('roads-fill')||layer.endsWith('roads-casing'))hits.push(osmMapHit('ROAD',id,feature.geometry,p));
    else if(layer.endsWith('trails'))hits.push(osmMapHit('TRAIL',id,feature.geometry,p));
    else if(layer.endsWith('poi-icons')||layer.endsWith('poi-labels'))hits.push(osmMapHit('POI',id,feature.geometry,p));
    else if(layer.endsWith('buildings-3d'))hits.push(osmMapHit('BUILDING',id,feature.geometry,p));
  }
  const source=map.getSource('rockdev-detector-candidates') as GeoJSONSource|undefined;
  for(const id of [...clusters].slice(0,8)){
    try{const leaves=await source?.getClusterLeaves(id,MAXIMUM_MAP_HITS+1,0)??[];truncated||=leaves.length>MAXIMUM_MAP_HITS;
      for(const leaf of leaves.slice(0,MAXIMUM_MAP_HITS)){const candidate=candidates.get(String(leaf.properties?.id));if(candidate)hits.push(candidateMapHit(candidate));}
    }catch{truncated=true;} // A replaced cluster index must not discard unrelated hits.
  }
  truncated||=features.length>2000||clusters.size>8;
  const coordinate=map.unproject([point.x,point.y]);
  return collectMapHits(hits,{truncated,coordinate:[coordinate.lng,coordinate.lat],zoom:Math.min(22,Math.ceil(map.getZoom())+2)});
}
