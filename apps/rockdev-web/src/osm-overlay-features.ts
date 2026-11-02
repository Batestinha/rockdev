import {hasOsmLabels,hasCanonicalGeographicLabels,inspectOsmLabels} from './osm-label-capability.js';
import {selectOsmSymbols} from './osm-label-rendering.js';
import {osmLabelVisible,osmLabelText,OSM_AMENITY_SYMBOLS,osmAmenityKind,osmGeographicMaximumZoom,osmCanonicalLabelIdentity,osmHistoricalLabelUsable} from '@topomare/rockdev-contracts';
import {outdoorSources} from './outdoor-sources.js';
import {areaContains,boundsIntersect,polygonBounds,outdoorWayMinimumZoom,isViaFerrata} from '@topomare/rockdev-contracts';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {poiCategoryVisible,DEFAULT_POI_CATEGORIES} from './map-annotations.js';
import type {RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {openPersistentPmtiles} from './offline-pmtiles.js';
import {isOsmRoad,OSM_ROAD_MIN_ZOOM} from './osm-roads.js';
import {OSM_WATER_COORDINATE_LIMIT,OSM_WATER_FEATURE_LIMIT} from './osm-water.js';
import {MAP_OBJECT_ZOOMS} from '@topomare/rockexplorer/map/zoom-levels';
export interface OsmViewport {west:number;south:number;east:number;north:number;zoom:number}
export interface OsmFeature {key:string;geometry:GeoJSON.LineString|GeoJSON.Point;properties:Record<string,unknown>}
export function osmTiles(view:OsmViewport,maximumZoom:number) {
  let z=Math.min(maximumZoom,Math.floor(view.zoom));
  const extent=(zoom:number)=>{const n=2**zoom,x=(v:number)=>Math.max(0,Math.min(n-1,Math.floor((v+180)/360*n))),
    y=(v:number)=>Math.max(0,Math.min(n-1,Math.floor((1-Math.asinh(Math.tan(Math.max(-85,Math.min(85,v))*Math.PI/180))/Math.PI)/2*n)));
    return {west:x(view.west),east:x(view.east),north:y(view.north),south:y(view.south)};};
  let box=extent(z);
  while(z>0&&(box.east-box.west+1)*(box.south-box.north+1)>32){box=extent(--z);}
  const tiles=[];for(let x=box.west;x<=box.east;x++)for(let y=box.north;y<=box.south;y++)tiles.push({z,x,y});
  return tiles;
}
export interface OsmSceneFeature {
  key:string;kind:'ROAD'|'TRAIL'|'POI'|'LABEL'|'BUILDING'|'WATER';
  geometry:GeoJSON.LineString|GeoJSON.Point|GeoJSON.Polygon;
  properties:Record<string,unknown>;
}
export interface OsmScenePreferences {water?:boolean;roads?:boolean;trails?:boolean;viaFerratas?:boolean;pois:boolean;names:boolean;buildings:boolean;poiCategories?:readonly string[]}
export async function loadOsmFeatures(catalog:RockdevMapCatalog,view:OsmViewport,overlayIds:readonly string[],pois:boolean,signal:AbortSignal):Promise<{features:OsmFeature[];limited:boolean}> {
  const result=await loadOsmSceneFeatures(catalog,view,overlayIds,{pois,names:false,buildings:false},signal);
  return {limited:result.limited,features:result.features.flatMap(f=>f.geometry.type==='Polygon'?[]:[{...f,geometry:f.geometry}])};
}
export async function loadOsmSceneFeatures(catalog:RockdevMapCatalog,view:OsmViewport,overlayIds:readonly string[],preferences:OsmScenePreferences,signal:AbortSignal,
  yieldForWork:()=>Promise<void>=()=>new Promise(resolve=>setTimeout(resolve,0))):Promise<{features:OsmSceneFeature[];limited:boolean}> {
  const outdoor=outdoorSources(catalog).filter(source=>polygonBounds(source.coverage).some(b=>boundsIntersect(b,[view.west,view.south,view.east,view.north])));
  const sources=catalog.sources.filter(s=>(view.zoom>=MAP_OBJECT_ZOOMS.trails&&s.kind==='VECTOR_TRAILS_PMTILES'&&overlayIds.includes(s.sourceId))||
    (((preferences.roads&&view.zoom>=OSM_ROAD_MIN_ZOOM)||preferences.water&&view.zoom>=MAP_OBJECT_ZOOMS.outdoorDetail||preferences.pois||preferences.names||preferences.buildings)&&s.kind==='VECTOR_PMTILES'&&s.vectorSchema==='PROTOMAPS'));
  sources.unshift(...outdoor);
  await Promise.all(outdoor.map(source=>inspectOsmLabels(source)));signal.throwIfAborted();
  const features:OsmSceneFeature[]=[],seen=new Set<string>();let limited=false,totalCoordinates=0,waterFeatures=0,waterCoordinates=0;
  const water=preferences.water&&view.zoom>=MAP_OBJECT_ZOOMS.outdoorDetail?[{name:'water',kind:'WATER' as const}]:[];
  for(const source of sources){
    if(source.kind!=='VECTOR_TRAILS_PMTILES'&&source.kind!=='VECTOR_PMTILES')continue;
    const tiles=osmTiles(view,source.maximumZoom),archive=openPersistentPmtiles(source.archiveUrl,source.sourceVersion);
    const expanded='outdoorContract' in source&&hasOsmLabels(source);
    const layers:{name:string;kind:OsmSceneFeature['kind']}[]='outdoorContract' in source?[
      ...water,
      ...((preferences.roads&&view.zoom>=OSM_ROAD_MIN_ZOOM||overlayIds.includes(source.sourceId)&&view.zoom>=MAP_OBJECT_ZOOMS.trails)?[{name:'roads',kind:'ROAD' as const}]:[]),
      ...(overlayIds.includes(source.sourceId)&&view.zoom>=MAP_OBJECT_ZOOMS.trails?[{name:'trails',kind:'TRAIL' as const}]:[]),
      ...(!expanded&&preferences.pois&&view.zoom>=MAP_OBJECT_ZOOMS.namedPois?[{name:'pois',kind:'POI' as const}]:[]),
      ...(expanded&&(preferences.names||preferences.pois)?[{name:'label_points',kind:'LABEL' as const},{name:'label_lines',kind:'LABEL' as const}]:[]),
      ...(preferences.buildings&&view.zoom>=MAP_OBJECT_ZOOMS.buildings3d?[{name:'buildings',kind:'BUILDING' as const}]:[]),
      ...(!expanded&&preferences.names?[
        ...(preferences.roads&&view.zoom>=MAP_OBJECT_ZOOMS.streetNames?[{name:'roads',kind:'LABEL' as const}]:[]),
        ...(overlayIds.includes(source.sourceId)&&view.zoom>=MAP_OBJECT_ZOOMS.trailNames?[{name:'trails',kind:'LABEL' as const}]:[]),
      ]:[]),
      ]:source.kind==='VECTOR_TRAILS_PMTILES'
      ?[{name:source.sourceLayer,kind:'TRAIL'}]:[
        ...water,
        ...(preferences.roads&&view.zoom>=OSM_ROAD_MIN_ZOOM?[{name:'roads',kind:'ROAD' as const}]:[]),
        ...(preferences.names?[{name:'places',kind:'LABEL' as const},...(preferences.roads&&view.zoom>=MAP_OBJECT_ZOOMS.streetNames?[{name:'roads',kind:'LABEL' as const}]:[])]:[]),
        ...(preferences.pois&&view.zoom>=MAP_OBJECT_ZOOMS.namedPois?[{name:'pois',kind:'POI' as const}]:[]),
        ...(preferences.buildings&&view.zoom>=MAP_OBJECT_ZOOMS.buildings3d?[{name:'buildings',kind:'BUILDING' as const}]:[]),
      ];
    if(!layers.length)continue;
    let next=0;
    await Promise.all(Array.from({length:Math.min(4,tiles.length)},async()=>{
      while(next<tiles.length){signal.throwIfAborted();const tile=tiles[next++]!;
        const result=await archive.getZxy(tile.z,tile.x,tile.y,signal);if(!result)continue;
        if(result.data.byteLength>8*1024**2)throw Error('OSM tile exceeds its display budget');
        await yieldForWork();signal.throwIfAborted();let sliceStarted=performance.now();
        const decoded=new VectorTile(new Pbf(result.data));
        for(const {name,kind:sourceKind} of layers){
          const layer=decoded.layers[name];if(!layer)continue;
          for(let i=0;i<Math.min(layer.length,20000);i++){
            if(i%16===0&&performance.now()-sliceStarted>=2){
              await yieldForWork();signal.throwIfAborted();sliceStarted=performance.now();
            }
            const f=layer.feature(i),p=f.properties;
            // Pre-ferrata display archives stored these ways as roads. Their
            // effective kind must follow the trail toggle before budgeting.
            const kind=sourceKind==='ROAD'&&'outdoorContract' in source&&isViaFerrata(p)?'TRAIL':sourceKind;
            const ferrata=isViaFerrata(p),trailsEnabled=preferences.trails??overlayIds.includes(source.sourceId),ferratasEnabled=preferences.viaFerratas??overlayIds.includes(source.sourceId);
            if(kind==='TRAIL'&&!(ferrata?ferratasEnabled:trailsEnabled))continue;
            if((kind==='LABEL'||kind==='POI')&&(ferrata&&!ferratasEnabled||!ferrata&&p.label_group==='trails'&&!trailsEnabled))continue;
            if('outdoorContract' in source&&((kind==='ROAD'&&!preferences.roads)||
              (kind==='TRAIL'&&!overlayIds.includes(source.sourceId))))continue;
            if(kind==='WATER'&&(waterFeatures>=OSM_WATER_FEATURE_LIMIT||waterCoordinates>=OSM_WATER_COORDINATE_LIMIT))break;
            if(kind!=='WATER'&&(kind!=='LABEL'&&kind!=='POI')&&(features.length-waterFeatures>=1800||totalCoordinates>=100000)){limited=true;break;}
            const label=name==='label_points'||name==='label_lines';
            if(label&&'outdoorContract' in source&&!hasCanonicalGeographicLabels(source)&&osmGeographicMaximumZoom(p)<24&&sources.some(s=>!('outdoorContract' in s)&&s.kind==='VECTOR_PMTILES'&&s.vectorSchema==='PROTOMAPS'))continue;
            if((kind==='LABEL'||kind==='POI')&&(view.zoom>=osmGeographicMaximumZoom(p)||!osmHistoricalLabelUsable(p,name==='label_lines')))continue;
            if(label&&!osmLabelVisible(p,view.zoom,{names:preferences.names,pois:preferences.pois,roads:ferrata?ferratasEnabled:!!preferences.roads,trails:ferrata?ferratasEnabled:trailsEnabled,poiCategories:preferences.poiCategories??DEFAULT_POI_CATEGORIES}))continue;
            if('outdoorContract' in source&&(kind==='ROAD'||kind==='TRAIL')&&outdoorWayMinimumZoom(p)>view.zoom)continue;
            if(kind==='ROAD'&&((!p.highway&&!isOsmRoad(p))||Number(p.min_zoom??0)>view.zoom))continue;
            if(kind==='LABEL'&&!label&&(!preferences.names||!osmLabelText(p)||Number(p.min_zoom??0)>view.zoom))continue;
            if(kind==='POI'&&((osmLabelText(p)&&!preferences.names)||(!osmLabelText(p)&&!OSM_AMENITY_SYMBOLS[osmAmenityKind(p)])))continue;
            if(kind==='POI'&&(Number(p.min_zoom??15)>view.zoom||(!osmLabelText(p)&&view.zoom<MAP_OBJECT_ZOOMS.unnamedPois)||
              !poiCategoryVisible(String(p.kind??''),preferences.poiCategories??DEFAULT_POI_CATEGORIES,p)))continue;
            if(label){p.label_id=osmCanonicalLabelIdentity(p,String(p.label_id))+':'+String(p.label_class);}
            else if((kind==='LABEL'||kind==='POI')&&f.id!==undefined){p.source_id=`${source.sourceId}:${name}:${f.id}`;p.label_id=String(p.source_id);}
            const geo=f.toGeoJSON(tile.x,tile.y,tile.z);
            if(label&&Number.isFinite(p.anchor_lng)&&Number.isFinite(p.anchor_lat))geo.geometry={type:'Point',coordinates:[Number(p.anchor_lng),Number(p.anchor_lat)]};
            const parts=geo.geometry.type==='MultiLineString'
              ?geo.geometry.coordinates.map(coordinates=>({type:'LineString' as const,coordinates})):
              geo.geometry.type==='MultiPolygon'?geo.geometry.coordinates.map(coordinates=>({type:'Polygon' as const,coordinates})):[geo.geometry];
            for(const geometry of parts){
              if(geometry.type!=='LineString'&&geometry.type!=='Point'&&geometry.type!=='Polygon')continue;
              const coordinates=geometry.type==='Point'?[geometry.coordinates]:geometry.type==='Polygon'?geometry.coordinates.flat():geometry.coordinates;
              if(!('outdoorContract' in source)&&outdoor.some(detail=>(name!=='places'||(osmGeographicMaximumZoom(p)<24?hasCanonicalGeographicLabels(detail):hasOsmLabels(detail))&&view.zoom>=detail.minimumZoom)&&coordinates.some(c=>areaContains(detail.coverage,[c[0]!,c[1]!]))))continue;
              if(kind==='WATER'&&geometry.type!=='LineString')continue;
              if(kind==='WATER'&&waterCoordinates+coordinates.length>OSM_WATER_COORDINATE_LIMIT)continue;
              if(kind!=='WATER'&&(coordinates.length>20000||((kind!=='LABEL'&&kind!=='POI')&&(features.length-waterFeatures>=1800||totalCoordinates+coordinates.length>100000)))){limited=true;continue;}
              let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity;
              for(const [x,y] of coordinates){west=Math.min(west,x!);east=Math.max(east,x!);south=Math.min(south,y!);north=Math.max(north,y!);}
              if(east<view.west||west>view.east||north<view.south||south>view.north)continue;
              if(kind==='ROAD'&&geometry.type!=='LineString')continue;
              const key=label?`${source.sourceId}:${String(p.label_id)}`:`${source.sourceId}:${name}:${kind}:${p.label_id??`${f.id??''}:${JSON.stringify(geometry.coordinates)}`}`;
              if(!seen.has(key)){seen.add(key);features.push({key,kind:label&&p.label_group==='pois'?'POI':kind,geometry,properties:p});if(kind==='WATER'){waterFeatures++;waterCoordinates+=coordinates.length;}else if(kind!=='LABEL'&&kind!=='POI')totalCoordinates+=coordinates.length;
                // Reduce the reservoir by global priority, never arrival order.
                if(features.length>5000){const selected=selectOsmSymbols(features);limited||=selected.limited;features.splice(0,features.length,...selected.features);}}
            }
          }
        }
      }
    }));
  }
  const selected=selectOsmSymbols(features);return {features:selected.features,limited:limited||selected.limited};
}
