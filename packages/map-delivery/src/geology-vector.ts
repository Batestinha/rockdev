import {createHash} from 'node:crypto';
import type {LnegUnit} from '@topomare/rockdev-contracts';
/** Stable display colours identify source units, not inferred rock classes. */
export function geologicalUnitColor(unit:Pick<LnegUnit,'name'|'lithology'|'age'>){
  const hash=createHash('sha256').update(JSON.stringify([unit.name,unit.lithology,unit.age])).digest();
  return '#'+[0,1,2].map(i=>(140+Math.floor(hash[i]!*.4)).toString(16).padStart(2,'0')).join('');
}
/** Clip before masking coarser coverage. Lines are source boundaries, never the
 * rectangular tile edge. All scales come from the same immutable source release. */
export const GEOLOGY_VECTOR_TILE_SQL=`WITH box AS (SELECT ST_TileEnvelope($2,$3,$4) g,ST_MakeEnvelope(0,0,4096,4096,3857) pixels),
  projected AS MATERIALIZED (SELECT r.name,r.lithology,r.age,r.scale,r."unitId",r.color,
    ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(r.geometry),4326),3857) g
    FROM json_to_recordset($1::json) r(geometry json,name text,lithology text,age text,scale int,"unitId" text,color text)),
  scales AS MATERIALIZED (SELECT DISTINCT scale FROM projected),
  -- MVT's polygon clipper already repairs and clips single-scale geometry.
  -- Cross-scale coverage subtraction is needed only where source scales mix.
  repaired AS MATERIALIZED (SELECT p.name,p.lithology,p.age,p.scale,p."unitId",p.color,
    ST_CollectionExtract(CASE WHEN ST_IsValid(p.g) THEN p.g ELSE ST_MakeValid(p.g) END,3) g
    FROM projected p WHERE (SELECT count(*) FROM scales)>1),
  clipped AS MATERIALIZED (SELECT p.name,p.lithology,p.age,p.scale,p."unitId",p.color,
    CASE WHEN p.g @ box.g THEN p.g ELSE ST_CollectionExtract(ST_Intersection(p.g,box.g),3) END g FROM repaired p,box),
  scale_masks AS MATERIALIZED (SELECT scale,ST_UnaryUnion(ST_Collect(g)) g FROM clipped
    WHERE scale<(SELECT max(scale) FROM scales) GROUP BY scale),
  masks AS MATERIALIZED (SELECT s.scale,ST_UnaryUnion(ST_Collect(m.g)) g
    FROM scales s JOIN scale_masks m ON m.scale<s.scale GROUP BY s.scale),
  resolved AS MATERIALIZED (SELECT c.name,c.lithology,c.age,c.scale,c."unitId",c.color,
    ST_CollectionExtract(CASE WHEN m.g IS NULL THEN c.g ELSE ST_Difference(c.g,m.g) END,3) visible
    FROM clipped c LEFT JOIN masks m ON m.scale=c.scale),
  encoded AS MATERIALIZED (
    SELECT "unitId",name,lithology,age,scale,color,ST_AsMVTGeom(visible,box.g,4096,0,true) geom
      FROM resolved,box WHERE NOT ST_IsEmpty(visible)
    UNION ALL SELECT "unitId",name,lithology,age,scale,color,ST_AsMVTGeom(p.g,box.g,4096,0,true) geom
      FROM projected p,box WHERE (SELECT count(*) FROM scales)=1),
  features AS (SELECT "unitId",name,lithology,age,scale,color,'fill' kind,geom FROM encoded WHERE geom IS NOT NULL
    UNION ALL SELECT "unitId",name,lithology,age,scale,color,'boundary' kind,
      ST_Difference(ST_Boundary(geom),ST_Boundary(box.pixels)) geom FROM encoded,box WHERE geom IS NOT NULL)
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
