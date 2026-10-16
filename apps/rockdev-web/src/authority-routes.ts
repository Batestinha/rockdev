import {AuthorityRoutePropertiesSchema,boundsIntersect,polygonBounds,OUTDOOR_OFFICIAL_ROUTE,type AuthorityRouteSource,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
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
export async function loadAuthorityRoutes(sources:readonly AuthorityRouteSource[],view:OsmViewport,signal:AbortSignal):Promise<ThematicFeature[]>{
  const features:ThematicFeature[]=[];
  for(const source of sources){
    const archive=openPersistentPmtiles(source.archiveUrl,source.sourceVersion);let complete:ThematicFeature[]|undefined;
    for(const maximum of [14,10,8,6,4,0]){
      let coordinates=0,parts=0;const candidate:ThematicFeature[]=[];
      for(const tile of routeTiles(source,view,maximum)){
        signal.throwIfAborted();const bytes=await archive.getZxy(tile.z,tile.x,tile.y,signal);if(!bytes)continue;
        if(bytes.data.byteLength>8*1024**2)throw Error('Authority route tile exceeds its byte bound');
        const layer=new VectorTile(new Pbf(bytes.data)).layers.authority_routes;if(!layer)continue;
        if(layer.length>10000)throw Error('Authority route tile exceeds its feature bound');
        for(let i=0;i<layer.length;i++){
          if(i%32===0){await new Promise(r=>setTimeout(r,0));signal.throwIfAborted();}
          const raw=layer.feature(i),geometry=raw.toGeoJSON(tile.x,tile.y,tile.z).geometry;
          if(geometry.type!=='LineString'&&geometry.type!=='MultiLineString')throw Error('Unexpected authority route geometry');
          coordinates+=thematicCoordinateCount({geometry});parts+=geometry.type==='LineString'?1:geometry.coordinates.length;
          if(coordinates>100000/Math.max(1,sources.length)||parts>2000/Math.max(1,sources.length))break;
          const authorityRoute=authorityRouteProperties(raw.properties.authorityRoute,source);
          candidate.push({key:`authority:${source.sourceVersion}:${tile.z}/${tile.x}/${tile.y}:${i}`,name:authorityRoute.name,
            authorityRoute,geometry,color:OFFICIAL_ROUTE_COLOR,opacity:1,highlight:false,stack:4});
        }
        if(coordinates>100000/Math.max(1,sources.length)||parts>2000/Math.max(1,sources.length))break;
      }
      if(coordinates<=100000/Math.max(1,sources.length)&&parts<=2000/Math.max(1,sources.length)){complete=candidate;break;}
    }
    if(!complete)throw Error('Complete authority routes exceed the display budget');features.push(...complete);
  }
  return features;
}
