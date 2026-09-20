import {GeologyContextRequestSchema,GeologyContextResponseSchema,selectGeologyContext,GeologyUnitOutlineRequestSchema,GeologyUnitOutlineSchema} from '@topomare/rockdev-contracts';
import {discoveryFail} from './discovery-support.js';
import type {DatabasePool} from '../database.js';

export type GeologyHit=import('@topomare/rockdev-contracts').GeologyContextUnit;
export {selectGeologyContext as selectFinestGeology} from '@topomare/rockdev-contracts';
interface GeologyRow {index:number;unit_id:string;source_id:string;source_sha256:string;scale_denominator:number;
  boundary:boolean;properties:{normalized?:Record<string,unknown>;original?:Record<string,unknown>}}
function sourceText(properties:Record<string,unknown>|undefined,key:string):string|null {
  const value=Object.entries(properties??{}).find(([name])=>name===key||name.endsWith(`.${key}`))?.[1];
  return typeof value==='string'&&value.trim()?value.trim().slice(0,4000):null;
}
export class GeologyContextService {
  constructor(private readonly db:DatabasePool) {}
  async outline(raw:unknown){
    const input=GeologyUnitOutlineRequestSchema.parse(raw);
    const row=(await this.db.query(`WITH unit AS (
      SELECT u.geometry,coalesce(u.properties->'normalized'->>'unitName',u.unit_id) name
        FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
        WHERE $4::uuid IS NULL AND u.unit_id=$1 AND s.source_id=$2 AND s.source_sha256=$3
      UNION ALL SELECT g.geometry,g.properties->>'name' name FROM rockdev.lneg_carta_regions g
        WHERE g.release_id=$4 AND g.code||':'||g.id=$1 AND 'local-carta:'||g.code=$2 AND g.properties->>'sourceSha256'=$3
    ) SELECT ST_AsGeoJSON(geometry)::jsonb geometry,name FROM unit LIMIT 1`,
      [input.unitId,input.sourceId,input.sourceSha256,input.releaseId??null])).rows[0];
    if(!row)discoveryFail('geology_unit_missing','This retained geological unit is unavailable');
    if(Buffer.byteLength(JSON.stringify(row))>4*1024**2)discoveryFail('geology_outline_budget','This unit exceeds the map outline budget; consult its retained sheet');
    return GeologyUnitOutlineSchema.parse(row);
  }
  async atPoints(raw:unknown) {
    const input=GeologyContextRequestSchema.parse(raw);
    const rows=await this.db.query<GeologyRow>(`WITH points AS (
      SELECT (ordinality-1)::int index,ST_SetSRID(ST_MakePoint((value->>0)::double precision,
        (value->>1)::double precision),4326) point
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS coordinate(value,ordinality)
    ) SELECT points.index,unit.unit_id,unit.properties,unit.source_id,unit.source_sha256,
      unit.scale_denominator,unit.boundary FROM points JOIN LATERAL (
      SELECT u.unit_id,u.properties,s.source_id,s.source_sha256,
        (s.metadata->>'scaleDenominator')::int scale_denominator,
        ST_DWithin(ST_Boundary(u.geometry)::geography,points.point::geography,greatest(25,(s.metadata->>'scaleDenominator')::float/2000)) boundary
      FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
      WHERE s.active AND NOT s.metadata ? 'localCartaReleaseId' AND (s.metadata->>'scaleDenominator')~'^[0-9]+$' AND ST_Covers(u.geometry,points.point)
      ORDER BY (s.metadata->>'scaleDenominator')::int,s.source_id,u.unit_id LIMIT 16
    ) unit ON true ORDER BY points.index,unit.scale_denominator,unit.unit_id`,[JSON.stringify(input.coordinates)]);
    const byPoint=new Map<number,GeologyHit[]>();
    for(const row of rows.rows) {
      const normalized=row.properties.normalized,original=row.properties.original;
      const hit:GeologyHit={unitId:row.unit_id,name:sourceText(normalized,'unitName')??sourceText(original,'featureName')??row.unit_id,
        lithology:sourceText(normalized,'representativeLithology')??sourceText(original,'representativeLithology_label'),
        age:sourceText(original,'representativeAge_label')??sourceText(original,'series'),
        sourceId:row.source_id,sourceSha256:row.source_sha256,scaleDenominator:row.scale_denominator,boundary:row.boundary};
      const group=byPoint.get(row.index)??[];group.push(hit);byPoint.set(row.index,group);
    }
    const local=await this.db.query<{index:number;unit:GeologyHit}>(`WITH points AS (
      SELECT (ordinality-1)::int index,ST_SetSRID(ST_MakePoint((value->>0)::float,(value->>1)::float),4326) point
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY p(value,ordinality)
    ) SELECT p.index,jsonb_build_object('unitId',g.code||':'||g.id,'name',g.properties->>'name',
      'lithology',g.properties->'lithology','age',g.properties->'age','scaleDenominator',50000,
      'sourceId','local-carta:'||g.code,'sourceSha256',g.properties->>'sourceSha256',
      'boundary',ST_DWithin(ST_Boundary(g.geometry)::geography,p.point::geography,g.uncertainty_metres),
      'interpretation',g.confidence,'sheetCode',g.code,'legendSymbol',g.symbol_id,'uncertaintyMetres',g.uncertainty_metres,'releaseId',g.release_id) unit
      FROM points p JOIN LATERAL (
        SELECT g.* FROM rockdev.lneg_carta_regions g JOIN rockdev.lneg_carta_control c ON c.release_id=g.release_id
        WHERE ST_Covers(g.geometry,p.point) ORDER BY g.code,g.id LIMIT 16
      ) g ON true ORDER BY p.index`,[JSON.stringify(input.coordinates)]);
    for(const row of local.rows){const group=byPoint.get(row.index)??[];group.push(row.unit);byPoint.set(row.index,group);}
    const revision=(await this.db.query<{revision:string}>('SELECT revision::text FROM rockdev.lneg_carta_control')).rows[0]?.revision??'0';
    return GeologyContextResponseSchema.parse({schemaVersion:1,contract:'topomare.rockdev.geology-context.v1',geologyRevision:revision,
      samples:input.coordinates.map((coordinate,index)=>({coordinate,...selectGeologyContext(byPoint.get(index)??[])}))});
  }
}
