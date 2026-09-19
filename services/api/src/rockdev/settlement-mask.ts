import {RockdevGeoJsonAreaSchema,type RockdevGeoJsonArea} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';

/** The exact active OSM landuse footprint is part of the immutable scan hash. */
export async function settlementMaskForCell(client:Pick<PoolClient,'query'>,bounds:readonly [number,number,number,number],crs:string,halo:number,snapshotId?:string):Promise<RockdevGeoJsonArea|undefined>{
  if(!snapshotId)return undefined;
  const [west,south,east,north]=bounds,epsg=Number(crs.slice(5));
  const result=await client.query<{mask:unknown}>(`WITH cell AS (
      SELECT ST_Transform(ST_MakeEnvelope($1::double precision-$6::double precision,$2::double precision-$6,
        $3::double precision+$6,$4::double precision+$6,$5::integer),4326) geometry
    ), polygons AS (
      SELECT f.geometry FROM rockdev.discovery_exclusion_features f CROSS JOIN cell
      WHERE f.snapshot_id=$7::text AND f.kind='SETTLEMENT' AND f.properties->>'verifiedFootprint'='true'
        AND ST_Intersects(f.geometry,cell.geometry)
    ) SELECT ST_AsGeoJSON(ST_Multi(ST_CollectionExtract(ST_Intersection(
      ST_UnaryUnion(ST_Collect(polygons.geometry)),cell.geometry),3)))::jsonb mask
    FROM cell LEFT JOIN polygons ON true GROUP BY cell.geometry`,[west,south,east,north,epsg,halo,snapshotId]);
  const mask=result.rows[0]?.mask;if(!mask)return undefined;
  if(typeof mask==='object'&&mask!==null&&'coordinates' in mask&&Array.isArray(mask.coordinates)&&mask.coordinates.length===0)return undefined;
  const serialized=JSON.stringify(mask);if(serialized.length>2_000_000)throw new Error('Mapped settlement mask exceeds scan payload bound');
  return RockdevGeoJsonAreaSchema.parse(mask);
}
