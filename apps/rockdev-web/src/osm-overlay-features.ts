import {outdoorSources} from './outdoor-sources.js';
import {areaContains,boundsIntersect,polygonBounds,outdoorWayMinimumZoom} from '@topomare/rockdev-contracts';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {poiCategoryVisible,DEFAULT_POI_CATEGORIES} from './map-annotations.js';
import type {RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {openPersistentPmtiles} from './offline-pmtiles.js';
import {isOsmRoad,OSM_ROAD_MIN_ZOOM} from './osm-roads.js';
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
  key:string;kind:'ROAD'|'TRAIL'|'POI'|'LABEL'|'BUILDING';
  geometry:GeoJSON.LineString|GeoJSON.Point|GeoJSON.Polygon;
  properties:Record<string,unknown>;
}
export interface OsmScenePreferences {roads?:boolean;pois:boolean;names:boolean;buildings:boolean;poiCategories?:readonly string[]}
export async function loadOsmFeatures(catalog:RockdevMapCatalog,view:OsmViewport,overlayIds:readonly string[],pois:boolean,signal:AbortSignal):Promise<{features:OsmFeature[];limited:boolean}> {
  const result=await loadOsmSceneFeatures(catalog,view,overlayIds,{pois,names:false,buildings:false},signal);
  return {limited:result.limited,features:result.features.flatMap(f=>f.geometry.type==='Polygon'?[]:[{...f,geometry:f.geometry}])};
}
export async function loadOsmSceneFeatures(catalog:RockdevMapCatalog,view:OsmViewport,overlayIds:readonly string[],preferences:OsmScenePreferences,signal:AbortSignal,
  yieldForWork:()=>Promise<void>=()=>new Promise(resolve=>setTimeout(resolve,0))):Promise<{features:OsmSceneFeature[];limited:boolean}> {
  const outdoor=outdoorSources(catalog).filter(source=>polygonBounds(source.coverage).some(b=>boundsIntersect(b,[view.west,view.south,view.east,view.north])));
  const sources=catalog.sources.filter(s=>(view.zoom>=10&&s.kind==='VECTOR_TRAILS_PMTILES'&&overlayIds.includes(s.sourceId))||
    (((preferences.roads&&view.zoom>=OSM_ROAD_MIN_ZOOM)||preferences.pois||preferences.names||preferences.buildings)&&s.kind==='VECTOR_PMTILES'&&s.vectorSchema==='PROTOMAPS'));
  sources.unshift(...outdoor);
  const features:OsmSceneFeature[]=[],seen=new Set<string>();let limited=false,totalCoordinates=0;
  for(const source of sources){
    if(source.kind!=='VECTOR_TRAILS_PMTILES'&&source.kind!=='VECTOR_PMTILES')continue;
    const tiles=osmTiles(view,source.maximumZoom),archive=openPersistentPmtiles(source.archiveUrl,source.sourceVersion);
    const layers:{name:string;kind:OsmSceneFeature['kind']}[]='outdoorContract' in source?[
      ...(preferences.roads&&view.zoom>=6?[{name:'roads',kind:'ROAD' as const}]:[]),
      ...(overlayIds.includes(source.sourceId)&&view.zoom>=10?[{name:'trails',kind:'TRAIL' as const}]:[]),
      ...(preferences.pois&&view.zoom>=10?[{name:'pois',kind:'POI' as const}]:[]),
      ...(preferences.buildings&&view.zoom>=15?[{name:'buildings',kind:'BUILDING' as const}]:[]),
      ...(preferences.names&&view.zoom>=14?[
        ...(preferences.roads?[{name:'roads',kind:'LABEL' as const}]:[]),
        ...(overlayIds.includes(source.sourceId)?[{name:'trails',kind:'LABEL' as const}]:[]),
      ]:[]),
      ]:source.kind==='VECTOR_TRAILS_PMTILES'
      ?[{name:source.sourceLayer,kind:'TRAIL'}]:[
        ...(preferences.roads&&view.zoom>=OSM_ROAD_MIN_ZOOM?[{name:'roads',kind:'ROAD' as const}]:[]),
        ...(preferences.names?[{name:'places',kind:'LABEL' as const},...(preferences.roads&&view.zoom>=13?[{name:'roads',kind:'LABEL' as const}]:[])]:[]),
        ...(preferences.pois&&view.zoom>=10?[{name:'pois',kind:'POI' as const}]:[]),
        ...(preferences.buildings&&view.zoom>=15?[{name:'buildings',kind:'BUILDING' as const}]:[]),
      ];
    if(!layers.length)continue;
    let next=0;
    await Promise.all(Array.from({length:Math.min(4,tiles.length)},async()=>{
      while(next<tiles.length){signal.throwIfAborted();const tile=tiles[next++]!;
        const result=await archive.getZxy(tile.z,tile.x,tile.y,signal);if(!result)continue;
        if(result.data.byteLength>8*1024**2)throw Error('OSM tile exceeds its display budget');
        await yieldForWork();signal.throwIfAborted();let sliceStarted=performance.now();
        const decoded=new VectorTile(new Pbf(result.data));
        for(const {name,kind} of layers){
          const layer=decoded.layers[name];if(!layer)continue;
          for(let i=0;i<Math.min(layer.length,20000);i++){
            if(i%16===0&&performance.now()-sliceStarted>=2){
              await yieldForWork();signal.throwIfAborted();sliceStarted=performance.now();
            }
            if(features.length>=1800||totalCoordinates>=100000){limited=true;break;}
            const f=layer.feature(i),p=f.properties;
            if('outdoorContract' in source&&(kind==='ROAD'||kind==='TRAIL')&&outdoorWayMinimumZoom(p)>view.zoom)continue;
            if(kind==='ROAD'&&((!p.highway&&!isOsmRoad(p))||Number(p.min_zoom??0)>view.zoom))continue;
            if(kind==='LABEL'&&(!(p.name||p['name:pt'])||Number(p.min_zoom??0)>view.zoom))continue;
            if(kind==='POI'&&(Number(p.min_zoom??15)>view.zoom||(!('outdoorContract' in source)&&!p.name&&view.zoom<16)||
              !poiCategoryVisible(String(p.kind??''),preferences.poiCategories??DEFAULT_POI_CATEGORIES,p)))continue;
            const geo=f.toGeoJSON(tile.x,tile.y,tile.z),parts=geo.geometry.type==='MultiLineString'
              ?geo.geometry.coordinates.map(coordinates=>({type:'LineString' as const,coordinates})):
              geo.geometry.type==='MultiPolygon'?geo.geometry.coordinates.map(coordinates=>({type:'Polygon' as const,coordinates})):[geo.geometry];
            for(const geometry of parts){
              if(geometry.type!=='LineString'&&geometry.type!=='Point'&&geometry.type!=='Polygon')continue;
              const coordinates=geometry.type==='Point'?[geometry.coordinates]:geometry.type==='Polygon'?geometry.coordinates.flat():geometry.coordinates;
              if(!('outdoorContract' in source)&&name!=='places'&&outdoor.some(detail=>coordinates.some(c=>areaContains(detail.coverage,[c[0]!,c[1]!]))))continue;
              if(features.length>=1800||coordinates.length>20000||totalCoordinates+coordinates.length>100000){limited=true;continue;}
              let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity;
              for(const [x,y] of coordinates){west=Math.min(west,x!);east=Math.max(east,x!);south=Math.min(south,y!);north=Math.max(north,y!);}
              if(east<view.west||west>view.east||north<view.south||south>view.north)continue;
              if(kind==='ROAD'&&geometry.type!=='LineString')continue;
              const key=`${source.sourceId}:${name}:${kind}:${f.id??''}:${JSON.stringify(geometry.coordinates)}`;
              if(!seen.has(key)){seen.add(key);features.push({key,kind,geometry,properties:p});totalCoordinates+=coordinates.length;}
            }
          }
        }
      }
    }));
  }
  return {features,limited};
}
