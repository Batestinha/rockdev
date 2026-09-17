import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import type {RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {openPersistentPmtiles} from './offline-pmtiles.js';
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
export async function loadOsmFeatures(catalog:RockdevMapCatalog,view:OsmViewport,overlayIds:readonly string[],pois:boolean,signal:AbortSignal):Promise<{features:OsmFeature[];limited:boolean}> {
  if(view.zoom<10)return {features:[],limited:false};
  const sources=catalog.sources.filter(s=>(s.kind==='VECTOR_TRAILS_PMTILES'&&overlayIds.includes(s.sourceId))||
    (pois&&s.kind==='VECTOR_PMTILES'&&s.vectorSchema==='PROTOMAPS'));
  const features:OsmFeature[]=[],seen=new Set<string>();let limited=false;
  for(const source of sources){
    if(source.kind!=='VECTOR_TRAILS_PMTILES'&&source.kind!=='VECTOR_PMTILES')continue;
    const tiles=osmTiles(view,source.maximumZoom),archive=openPersistentPmtiles(source.archiveUrl,source.sourceVersion);
    let next=0;
    await Promise.all(Array.from({length:Math.min(4,tiles.length)},async()=>{
      while(next<tiles.length){signal.throwIfAborted();const tile=tiles[next++]!;
        const result=await archive.getZxy(tile.z,tile.x,tile.y,signal);if(!result)continue;
        if(result.data.byteLength>8*1024**2)throw Error('OSM tile exceeds its display budget');
        const layer=new VectorTile(new Pbf(result.data)).layers[source.kind==='VECTOR_TRAILS_PMTILES'?source.sourceLayer:'pois'];
        if(!layer)continue;
        for(let i=0;i<Math.min(layer.length,20000);i++){
          if(features.length>=1800){limited=true;break;}
          const f=layer.feature(i),p=f.properties;
          if(source.kind==='VECTOR_PMTILES'&&(Number(p.min_zoom??15)>view.zoom||(!p.name&&view.zoom<16)))continue;
          const geo=f.toGeoJSON(tile.x,tile.y,tile.z),parts=geo.geometry.type==='MultiLineString'?geo.geometry.coordinates.map(coordinates=>({type:'LineString' as const,coordinates})):[geo.geometry];
          for(const geometry of parts){
            if(features.length>=1800){limited=true;break;}
            if(geometry.type!=='LineString'&&geometry.type!=='Point')continue;
            const coordinates=geometry.type==='Point'?[geometry.coordinates]:geometry.coordinates;
            if(coordinates.length>20000){limited=true;continue;}
            let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity;
            for(const [x,y] of coordinates){west=Math.min(west,x!);east=Math.max(east,x!);south=Math.min(south,y!);north=Math.max(north,y!);}
            if(east<view.west||west>view.east||north<view.south||south>view.north)continue;
            const key=`${source.sourceId}:${f.id??''}:${JSON.stringify(geometry.coordinates)}`;
            if(!seen.has(key)){seen.add(key);features.push({key,geometry,properties:p});}
          }
        }
      }
    }));
  }
  return {features,limited};
}
