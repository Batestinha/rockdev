import {createHash} from 'node:crypto';
import type {LnegUnit} from '@topomare/rockdev-contracts';
/** Stable display colours identify source units, not inferred rock classes. */
export function geologicalUnitColor(unit:Pick<LnegUnit,'name'|'lithology'|'age'>){
  const hash=createHash('sha256').update(JSON.stringify([unit.name,unit.lithology,unit.age])).digest();
  return '#'+[0,1,2].map(i=>(140+Math.floor(hash[i]!*.4)).toString(16).padStart(2,'0')).join('');
}
/** Clip before masking coarser coverage. Lines are source boundaries, never the
 * rectangular tile edge. All scales come from the same immutable source release. */
export const GEOLOGY_VECTOR_TILE_SQL=`WITH box AS (SELECT ST_TileEnvelope($2,$3,$4) g),
  clipped AS MATERIALIZED (SELECT r.*,ST_CollectionExtract(ST_Intersection(
    ST_CollectionExtract(ST_MakeValid(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(r.geometry),4326),3857)),3),box.g),3) g
    FROM jsonb_to_recordset($1::jsonb) r(geometry jsonb,name text,lithology text,age text,scale int,"unitId" text,color text),box),
  masks AS MATERIALIZED (SELECT scale,ST_UnaryUnion(ST_Collect(g)) g FROM clipped GROUP BY scale),
  resolved AS MATERIALIZED (SELECT c.*,ST_CollectionExtract(CASE WHEN m.g IS NULL THEN c.g ELSE ST_Difference(c.g,m.g) END,3) visible
    FROM clipped c LEFT JOIN LATERAL (SELECT ST_UnaryUnion(ST_Collect(g)) g FROM masks WHERE scale<c.scale) m ON true),
  features AS (SELECT "unitId",name,lithology,age,scale,color,'fill' kind,ST_AsMVTGeom(visible,box.g,4096,0,true) geom
    FROM resolved,box WHERE NOT ST_IsEmpty(visible)
    UNION ALL SELECT "unitId",name,lithology,age,scale,color,'boundary' kind,
      ST_AsMVTGeom(ST_Difference(ST_Boundary(visible),ST_Boundary(box.g)),box.g,4096,0,true) geom FROM resolved,box WHERE NOT ST_IsEmpty(visible))
  SELECT coalesce(ST_AsMVT(features,'units',4096,'geom' ORDER BY kind='boundary',"unitId"),'') bytes FROM features WHERE geom IS NOT NULL`;

import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import sharp from 'sharp';
/** Compatibility for existing machine map consumers; never reads sheet rasters. */
export async function geologyVectorPng(bytes:Uint8Array){
  const layer=new VectorTile(new Pbf(bytes)).layers.units,paths:string[]=[];
  if(layer)for(let i=0;i<layer.length;i++){
    const feature=layer.feature(i),fill=feature.properties.kind==='fill';
    const d=feature.loadGeometry().map(ring=>ring.map((p,j)=>`${j?'L':'M'}${p.x} ${p.y}`).join(' ')+(fill?' Z':'')).join(' ');
    const color=String(feature.properties.color);if(!/^#[a-f0-9]{6}$/iu.test(color))throw Error('Invalid geological unit colour');
    paths.push(`<path d="${d}" fill="${fill?color:'none'}" fill-rule="evenodd"${fill?'':` stroke="#49564d" stroke-width="${layer.extent/256*.65}"`}/>`);
  }
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 ${layer?.extent??4096} ${layer?.extent??4096}">${paths.join('')}</svg>`)).png().toBuffer();
}
