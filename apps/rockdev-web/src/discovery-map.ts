import {useEffect,useMemo,useState} from 'react';
import type {DiscoveryMapMarker,DiscoveryMapSummary} from '@topomare/rockdev-contracts';
import {administrativeKeepOpen,administrativeOpening,discoveryNodes,type DiscoveryItem,type DiscoveryNode} from '@topomare/rockexplorer/map/marker-collapse';
import {locateAdministrativeAreas,resolveAdministrativeAreas,type AdministrativeAssignment} from '@topomare/rockexplorer/map/administrative-areas';
import type {MapHierarchyExpansion,MapNodeViewportBoundsV1} from '@topomare/rockexplorer/map/hierarchy';
import {discoveryGroupImageId} from '@topomare/rockexplorer/map/group-artwork';
import {MARKER_IMAGE_CSS_PIXELS,markerDisplaySize} from '@topomare/rockexplorer/map/place-artwork';
import type {RockdevPlaceV4} from './current-places.js';
import {mapOpportunities,opportunityChoice,opportunitySelected,candidateOpportunityGeoJson,searchAreaGeoJson} from './map-opportunities.js';
import {retainDiscoveryAssignments,type LocatedDiscovery} from './discovery-assignments.js';

type LocatedPlace=RockdevPlaceV4&{administrative?:AdministrativeAssignment|undefined};
type Input={hierarchyPlaces:readonly RockdevPlaceV4[];detectorCandidates?:readonly DiscoveryMapMarker[]|undefined;
  showDetectorCandidates?:boolean|undefined;discoverySummary?:DiscoveryMapSummary|undefined};
const EMPTY:never[]=[];
/** One adapter from application records to the core pipeline. Renderers only draw its result. */
export function discoveryMapModel(input:Input,assignments:ReadonlyMap<string,AdministrativeAssignment>=new Map()){
  const places=input.hierarchyPlaces.map((p):LocatedPlace=>({...p,administrative:(p as LocatedPlace).administrative??assignments.get('place:'+p.placeId)}));
  const summary=input.showDetectorCandidates?input.discoverySummary:undefined;
  const opportunities=mapOpportunities(places,input.detectorCandidates??EMPTY,Boolean(input.showDetectorCandidates));
  const byKey=new Map(opportunities.map(item=>[item.key,item]));
  const items:DiscoveryItem[]=opportunities.filter(item=>item.kind==='PLACE'||!summary?.cells).map(item=>({
    key:item.key,family:item.kind==='PLACE'?'SEARCH_AREA':'CANDIDATE',point:item.coordinate,weight:1,
    administrative:item.kind==='PLACE'?(item.place as LocatedPlace).administrative:assignments.get(item.key),
  }));
  for(const cell of summary?.cells??[])items.push({key:'cell:'+cell.key,family:'CANDIDATE',point:cell.point,weight:cell.count,aggregate:true,
    bounds:[[cell.bounds[0],cell.bounds[1]],[cell.bounds[2],cell.bounds[3]]],administrative:assignments.get('cell:'+cell.key)});
  const otherAssignments=[...places.map(p=>p.administrative),...assignments.values()];
  const hierarchyOptions={otherAssignments};
  const areaTotals=new Map(summary?.areas.map(area=>[area.id+'|CANDIDATE',area.count]));
  const nodes=(zoom:number,expansion?:MapHierarchyExpansion,viewport?:MapNodeViewportBoundsV1)=>{
    const keepOpen=administrativeKeepOpen(new Map(places.map(p=>[p.placeId,p])),expansion?.openContainerIds);
    const opening=administrativeOpening(otherAssignments,zoom,keepOpen,viewport?.containerScreen),visible=[...items];
    // Whole-area representatives keep far markers stable even when a viewport contains the label but no leaf.
    const represented=new Set(visible.filter(i=>i.family==='CANDIDATE').map(i=>opening.collapsedInto(i.administrative)?.id));
    for(const area of summary?.areas??[]){
      const administrative=assignments.get('area:'+area.id),collapsed=opening.collapsedInto(administrative);
      if(!collapsed||represented.has(collapsed.id))continue;
      represented.add(collapsed.id);
      const [w,s,e,n]=collapsed.openBounds;
      visible.push({key:'summary:'+collapsed.id,family:'CANDIDATE',point:collapsed.label,weight:areaTotals.get(collapsed.id+'|CANDIDATE')??area.count,
        aggregate:true,bounds:[[w,s],[e,n]],administrative});
    }
    return discoveryNodes(visible,zoom,{otherAssignments,keepOpen,areaTotals,screen:viewport?.containerScreen});
  };
  const members=(node:DiscoveryNode)=>node.itemKeys.flatMap(key=>{const item=byKey.get(key);return item?[item]:[];});
  const selected=(node:DiscoveryNode,placeId?:string,candidateId?:string)=>members(node).some(item=>opportunitySelected(item,placeId,candidateId));
  const family=(node:DiscoveryNode)=>node.family==='CANDIDATE'?'OPPORTUNITY' as const:'SEARCH_AREA' as const;
  const label=(node:DiscoveryNode)=>{
    const count=node.count>=1000000?'1M+':node.count>=10000?`${Math.round(node.count/1000)}k`:node.count>=1000?`${Math.round(node.count/100)/10}k`:String(node.count);
    return node.family==='CANDIDATE'&&summary&&!summary.exact?'~'+count:count;
  };
  const choice=(node:DiscoveryNode)=>opportunityChoice(members(node),node.point,node.nextExpansionZoom??undefined);
  const features=(zoom:number,expansion?:MapHierarchyExpansion,placeId?:string,candidateId?:string,viewport?:MapNodeViewportBoundsV1)=>{
    const singles=new Map([...searchAreaGeoJson([...places],placeId).features,
      ...candidateOpportunityGeoJson([...(input.detectorCandidates??EMPTY)],candidateId,Boolean(input.showDetectorCandidates)).features].map(f=>[String(f.id),f]));
    const collections={SEARCH_AREA:{type:'FeatureCollection' as const,features:[] as GeoJSON.Feature<GeoJSON.Point>[]},
      OPPORTUNITY:{type:'FeatureCollection' as const,features:[] as GeoJSON.Feature<GeoJSON.Point>[]}};
    for(const node of nodes(zoom,expansion,viewport)){
      const group=node.kind==='GROUP',active=selected(node,placeId,candidateId),target=collections[family(node)];
      if(!group){const single=singles.get(node.key);if(single)target.features.push(single);continue;}
      target.features.push({type:'Feature',id:node.key,geometry:{type:'Point',coordinates:node.point},properties:{
        nodeKey:node.key,point_count:node.count,point_count_abbreviated:label(node),selected:active,selectedCount:active?1:0,
        iconId:discoveryGroupImageId(family(node),label(node),active),
        iconOffset:node.offset.map(offset=>offset*MARKER_IMAGE_CSS_PIXELS/markerDisplaySize(zoom)),
      }});
    }
    return collections;
  };
  return {places,byKey,items,hierarchyOptions,nodes,members,selected,family,label,choice,features};
}
export type DiscoveryMapModel=ReturnType<typeof discoveryMapModel>;

/** Resolve once per data revision, using server identities for cells rather than their averaged coordinates. */
export function useDiscoveryMapModel(input:Input,language='en'):DiscoveryMapModel{
  const {hierarchyPlaces,detectorCandidates=EMPTY,showDetectorCandidates,discoverySummary}=input;
  const locate=useMemo(()=>{
    const points=new Map(mapOpportunities(hierarchyPlaces,detectorCandidates,Boolean(showDetectorCandidates)).map(item=>[item.key,item.coordinate]));
    for(const place of hierarchyPlaces){const point=('location' in place?place.location:place.labelPoint)?.coordinates;if(point)points.set('place:'+place.placeId,point);}
    const identities=new Map<string,{country:string|null;region:string|null}>();
    if(showDetectorCandidates){
      for(const cell of discoverySummary?.cells??[])identities.set('cell:'+cell.key,{country:cell.country,region:cell.region});
      for(const area of discoverySummary?.areas??[])identities.set('area:'+area.id,{country:area.country,region:area.id.startsWith('region:')?area.id:null});
    }
    return {points,identities,language,signature:JSON.stringify([[...points],[...identities],language])};
  },[hierarchyPlaces,detectorCandidates,showDetectorCandidates,discoverySummary,language]);
  const [located,setLocated]=useState<LocatedDiscovery>();
  const refresh=useMemo(()=>retainDiscoveryAssignments(locate,located),[locate.signature,located]);
  useEffect(()=>{let active=true;
    if(located?.request.signature===locate.signature)return;
    void Promise.all([
      refresh.points.size?locateAdministrativeAreas(refresh.points,language):new Map<string,AdministrativeAssignment>(),
      refresh.identities.size?resolveAdministrativeAreas(refresh.identities,language):new Map<string,AdministrativeAssignment>(),
    ]).then(([points,areas])=>{
      if(active)setLocated({request:locate,assignments:new Map([...refresh.assignments,...points,...areas])});
    }).catch(()=>{});
    return()=>{active=false;};
  },[locate.signature,located,refresh]);
  return useMemo(()=>discoveryMapModel(input,refresh.assignments),
    [hierarchyPlaces,detectorCandidates,showDetectorCandidates,discoverySummary,refresh]);
}
