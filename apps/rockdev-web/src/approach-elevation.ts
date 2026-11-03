import {approachElevationPoints,approachElevationSummary,type ApproachCoordinate,type ApproachElevationSummary,
  type RockdevMapCatalog,type RockdevMapSource} from '@topomare/rockdev-contracts';
import {mapSourceCoversPoint} from './map-catalog-api.js';
import {openPersistentPmtiles} from './offline-pmtiles.js';
import {portableMapSourceAvailable} from './portable-map-registry.js';
import {rawTerrainPixels} from './display-terrain-png.js';

type Dem=Extract<RockdevMapSource,{kind:'RASTER_DEM_PMTILES'}>;
export type ApproachElevationEstimate=ApproachElevationSummary&{source?:{id:string;version:string;sha256:string;title:string;
  nativeResolutionMetres:number;verticalDatum:string;displayProduct:boolean}};
// The owner approved route estimates on this CC BY terrain, whose catalog flag only keeps it out of
// detector analysis. Estimates say they come from display terrain; detector rules are unaffected.
const ROUTE_ESTIMATE_TERRAIN=new Set(['dgt-mainland-topographic-terrain']);
export function approachElevationSource(catalog:RockdevMapCatalog|undefined,coordinates:readonly ApproachCoordinate[]):Dem|undefined {
  if(!catalog||![4,5,6].includes(catalog.schemaVersion)||!coordinates.length)return;
  return catalog.sources.filter((s):s is Dem=>s.kind==='RASTER_DEM_PMTILES'&&s.encoding==='terrarium'&&
    (s.rights.analysisAllowed||ROUTE_ESTIMATE_TERRAIN.has(s.sourceId))&&
    s.nativeResolutionMetres!==undefined&&s.nativeResolutionMetres<=100&&
    (!('terrainModel' in s)||s.terrainModel==='DTM')&&coordinates.every(p=>mapSourceCoversPoint(s,p)))
    .sort((a,b)=>Number('terrainPurpose' in a&&a.terrainPurpose==='VISUALIZATION')-Number('terrainPurpose' in b&&b.terrainPurpose==='VISUALIZATION')||
      a.nativeResolutionMetres!-b.nativeResolutionMetres!||a.sourceId.localeCompare(b.sourceId))[0];
}
export type TerrainTileReader=(z:number,x:number,y:number,signal:AbortSignal)=>Promise<Uint8Array|undefined>;
/** Samples unexaggerated height bytes. Validity alpha is never filled with sea level. */
export async function measureApproachElevation(coordinates:readonly ApproachCoordinate[],source:Dem|undefined,signal:AbortSignal,
  readTile?:TerrainTileReader):Promise<ApproachElevationEstimate>{
  const points=approachElevationPoints(coordinates,Math.max(10,source?.nativeResolutionMetres??10));
  if(!source)return approachElevationSummary(points,points.map(()=>null));
  const archive=readTile?undefined:openPersistentPmtiles(source.archiveUrl,source.sourceVersion);
  const read:TerrainTileReader=readTile??(async(z,x,y,s)=>{const tile=await archive!.getZxy(z,x,y,s);return tile?new Uint8Array(tile.data):undefined;});
  const z=source.maximumZoom,size=source.tileSize,world=2**z*size;
  const cache=new Map<string,Awaited<ReturnType<typeof rawTerrainPixels>>|null>(),seen=new Set<string>();
  const pixel=async(x:number,y:number):Promise<number|null>=>{
    if(x<0||y<0||x>=world||y>=world)return null;
    const tx=Math.floor(x/size),ty=Math.floor(y/size),key=`${tx}:${ty}`;signal.throwIfAborted();
    if(!cache.has(key)){
      if(!seen.has(key)&&seen.size>=128)return null;seen.add(key);
      let decoded:Awaited<ReturnType<typeof rawTerrainPixels>>|null=null;
      try{const bytes=await read(z,tx,ty,signal);if(bytes)decoded=await rawTerrainPixels(bytes,size);}catch{signal.throwIfAborted();}
      cache.set(key,decoded);while(cache.size>16)cache.delete(cache.keys().next().value!);
    }
    const tile=cache.get(key);if(!tile)return null;const offset=((y%size)*size+x%size)*4;
    return tile.data[offset+3]===255?tile.data[offset]!*256+tile.data[offset+1]!+tile.data[offset+2]!/256-32768:null;
  };
  const heights:(number|null)[]=[];
  for(const {coordinate:[lon,lat]} of points){signal.throwIfAborted();
    // Endpoints can be inside a footprint while the intervening path crosses
    // a hole or leaves a concave boundary. A tile outside coverage is not evidence.
    if(!mapSourceCoversPoint(source,[lon,lat])){heights.push(null);continue;}
    const x=(lon+180)/360*world-.5,y=(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*world-.5;
    const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy;
    const values=[await pixel(ix,iy),await pixel(ix+1,iy),await pixel(ix,iy+1),await pixel(ix+1,iy+1)];
    heights.push(values.some(v=>v===null)?null:values[0]!*(1-fx)*(1-fy)+values[1]!*fx*(1-fy)+values[2]!*(1-fx)*fy+values[3]!*fx*fy);
  }
  return {...approachElevationSummary(points,heights),source:{id:source.sourceId,version:source.sourceVersion,sha256:source.archiveSha256,
    title:source.title,nativeResolutionMetres:source.nativeResolutionMetres!,verticalDatum:source.verticalDatum,
    displayProduct:'terrainPurpose' in source&&source.terrainPurpose==='VISUALIZATION'}};
}
export async function loadApproachElevation(coordinates:readonly ApproachCoordinate[],catalog:RockdevMapCatalog|undefined,online:boolean,signal:AbortSignal){
  const source=approachElevationSource(catalog,coordinates);
  return measureApproachElevation(coordinates,source&&(!online&&portableMapSourceAvailable(source.sourceId,source.sourceVersion)!==true)?undefined:source,signal);
}
