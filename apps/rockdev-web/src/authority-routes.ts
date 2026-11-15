import {OUTDOOR_OFFICIAL_ROUTE} from '@topomare/rockexplorer/map/vocabulary';
import {AuthorityRoutePropertiesSchema,boundsIntersect,polygonBounds,type AuthorityRouteSource,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {openPersistentPmtiles} from './offline-pmtiles.js';
import {portableMapSourceAvailable} from './portable-map-registry.js';
import {osmTiles,type OsmViewport} from './osm-overlay-features.js';
import {thematicCoordinateCount,type ThematicFeature} from './thematic-features.js';
export const OFFICIAL_ROUTE_COLOR=OUTDOOR_OFFICIAL_ROUTE.color;
export function authorityRouteSources(catalog:RockdevMapCatalog|undefined,online:boolean){
  return (catalog?.sources??[]).filter((s):s is AuthorityRouteSource=>s.role==='AUTHORITY_ROUTES'&&
    (online||portableMapSourceAvailable(s.sourceId,s.sourceVersion)===true));
}
export function authorityRouteProperties(value:unknown,source:AuthorityRouteSource){
  if(typeof value!=='string'||value.length>8192)throw Error('Invalid authority evidence');
  const p=AuthorityRoutePropertiesSchema.parse(JSON.parse(value)),s=source.authorityRouteSnapshot;
  if(p.sourceId!==source.sourceId||!p.routeId.startsWith(s.sourceKey+':')||p.snapshotSha256!==s.snapshotSha256||p.checkedAt!==s.checkedAt||
    p.authority!==s.authority||p.evidenceUrl!==s.evidenceUrl||p.publishedAt!==s.publishedAt||p.reuseTerms!==s.reuseTerms)
    throw Error('Route evidence differs from its retained authority snapshot');
  return p;
}
export function routeTiles(source:AuthorityRouteSource,view:OsmViewport,maximumZoom=14){
  const b=polygonBounds(source.coverage)[0]!;
  if(!boundsIntersect(b,[view.west,view.south,view.east,view.north]))return [];
  return osmTiles({west:Math.max(view.west,b[0]),south:Math.max(view.south,b[1]),east:Math.min(view.east,b[2]),north:Math.min(view.north,b[3]),
    zoom:Math.max(8,view.zoom)},Math.min(maximumZoom,source.maximumZoom));
}
const ROUTE_TILE_CONCURRENCY=6,ROUTE_TILE_MEMORY=128,ROUTE_PROGRESS_INTERVAL_MS=400;
const ROUTE_COORDINATE_BUDGET=100000,ROUTE_PART_BUDGET=2000;
type RouteTile={features:ThematicFeature[];coordinates:number;parts:number};
type TileAddress=ReturnType<typeof routeTiles>[number];
/** Decoded tiles survive an aborted load, so a camera change resumes the work instead of repeating it. */
const decodedRouteTiles=new Map<string,RouteTile>();
export function forgetDecodedRouteTiles(){decodedRouteTiles.clear();}
function rememberRouteTile(key:string,tile:RouteTile){
  decodedRouteTiles.set(key,tile);
  for(const oldest of decodedRouteTiles.keys()){if(decodedRouteTiles.size<=ROUTE_TILE_MEMORY)break;decodedRouteTiles.delete(oldest);}
}
function tileSlots(limit:number){
  let free=limit;const waiting:(()=>void)[]=[];
  return async<T>(work:()=>Promise<T>)=>{
    if(free===0)await new Promise<void>(resolve=>waiting.push(resolve));else free--;
    try{return await work();}finally{const next=waiting.shift();if(next)next();else free++;}
  };
}
async function readRouteTile(source:AuthorityRouteSource,tile:TileAddress,budget:{coordinates:number;parts:number},signal:AbortSignal):Promise<RouteTile>{
  const key=`${source.sourceVersion}:${tile.z}/${tile.x}/${tile.y}`,known=decodedRouteTiles.get(key);
  if(known){decodedRouteTiles.delete(key);decodedRouteTiles.set(key,known);return known;}
  signal.throwIfAborted();
  const decoded:RouteTile={features:[],coordinates:0,parts:0};
  const bytes=await openPersistentPmtiles(source.archiveUrl,source.sourceVersion).getZxy(tile.z,tile.x,tile.y,signal);
  if(!bytes){rememberRouteTile(key,decoded);return decoded;}
  if(bytes.data.byteLength>8*1024**2)throw Error('Authority route tile exceeds its byte bound');
  const layer=new VectorTile(new Pbf(bytes.data)).layers.authority_routes;
  if(!layer){rememberRouteTile(key,decoded);return decoded;}
  if(layer.length>10000)throw Error('Authority route tile exceeds its feature bound');
  for(let i=0;i<layer.length;i++){
    if(i%32===0){await new Promise(r=>setTimeout(r,0));signal.throwIfAborted();}
    const raw=layer.feature(i),geometry=raw.toGeoJSON(tile.x,tile.y,tile.z).geometry;
    if(geometry.type!=='LineString'&&geometry.type!=='MultiLineString')throw Error('Unexpected authority route geometry');
    decoded.coordinates+=thematicCoordinateCount({geometry});decoded.parts+=geometry.type==='LineString'?1:geometry.coordinates.length;
    // Over budget on its own: the caller moves to a coarser zoom, so finishing (or keeping) it is wasted.
    if(decoded.coordinates>budget.coordinates||decoded.parts>budget.parts)return decoded;
    const authorityRoute=authorityRouteProperties(raw.properties.authorityRoute,source);
    decoded.features.push({key:`authority:${source.sourceVersion}:${tile.z}/${tile.x}/${tile.y}:${i}`,name:authorityRoute.name,
      authorityRoute,geometry,color:OFFICIAL_ROUTE_COLOR,lineWidth:OUTDOOR_OFFICIAL_ROUTE.width,opacity:1,highlight:false,stack:4});
  }
  rememberRouteTile(key,decoded);
  return decoded;
}
/** One zoom attempt for one source. Returns undefined when the complete view exceeds the budget. */
async function loadRouteLevel(source:AuthorityRouteSource,tiles:readonly TileAddress[],budget:{coordinates:number;parts:number},slot:ReturnType<typeof tileSlots>,
  signal:AbortSignal,onTile:(features:ThematicFeature[])=>void):Promise<ThematicFeature[]|undefined>{
  const level=new AbortController(),linked=AbortSignal.any([signal,level.signal]),done:(RouteTile|undefined)[]=tiles.map(()=>undefined);
  let coordinates=0,parts=0,exceeded=false;
  const collect=()=>done.flatMap(tile=>tile?.features??[]);
  await Promise.all(tiles.map((tile,index)=>slot(async()=>{
    if(exceeded)return;
    try {
      const read=await readRouteTile(source,tile,budget,linked);
      coordinates+=read.coordinates;parts+=read.parts;
      if(coordinates>budget.coordinates||parts>budget.parts){exceeded=true;level.abort();return;}
      done[index]=read;onTile(collect());
    } catch(error) {
      if(!exceeded)level.abort();
      if(!exceeded||signal.aborted)throw error;
    }
  })));
  return exceeded?undefined:collect();
}
/** Tiles load in parallel. onProgress receives what is ready so far; the returned list is the complete view. */
export async function loadAuthorityRoutes(sources:readonly AuthorityRouteSource[],view:OsmViewport,signal:AbortSignal,onProgress?:(features:ThematicFeature[])=>void):Promise<ThematicFeature[]>{
  const budget={coordinates:ROUTE_COORDINATE_BUDGET/Math.max(1,sources.length),parts:ROUTE_PART_BUDGET/Math.max(1,sources.length)};
  const slot=tileSlots(ROUTE_TILE_CONCURRENCY),ready:ThematicFeature[][]=sources.map(()=>[]);
  let lastProgress=0;
  const progress=()=>{
    const now=Date.now();if(!onProgress||signal.aborted||now-lastProgress<ROUTE_PROGRESS_INTERVAL_MS)return;
    lastProgress=now;onProgress(ready.flat());
  };
  const all=new AbortController(),linked=AbortSignal.any([signal,all.signal]);
  const complete=await Promise.all(sources.map(async(source,index)=>{
    try {
      let previous:string|undefined;
      for(const maximum of [14,10,8,6,4,0]){
        const tiles=routeTiles(source,view,maximum),key=tiles.map(t=>`${t.z}/${t.x}/${t.y}`).join();
        // A lower maximum can select the same tiles, which cannot fit the budget this time either.
        if(key===previous)continue;previous=key;
        const features=await loadRouteLevel(source,tiles,budget,slot,linked,next=>{ready[index]=next;progress();});
        if(features){ready[index]=features;return features;}
        ready[index]=[];
      }
      throw Error('Complete authority routes exceed the display budget');
    } catch(error) {all.abort();throw error;}
  }));
  return complete.flat();
}
/** While a load is running keep showing what it will replace, within the display budget. */
export function mergeRouteProgress(ready:readonly ThematicFeature[],shown:readonly ThematicFeature[]):ThematicFeature[]{
  const keys=new Set(ready.map(feature=>feature.key));
  return [...ready,...shown.filter(feature=>!keys.has(feature.key)).slice(0,Math.max(0,ROUTE_PART_BUDGET-ready.length))];
}
