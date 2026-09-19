import {GeologyContextRequestSchema,GeologyContextResponseSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';

export interface GeologyHit {unitId:string;name:string;lithology:string|null;age:string|null;sourceId:string;
  sourceSha256:string;scaleDenominator:number;boundary:boolean}
export function selectFinestGeology(hits:GeologyHit[]) {
  if(!hits.length)return {status:'MISSING' as const,units:[],degradedFallback:false,boundaryUncertain:false};
  const scale=Math.min(...hits.map(hit=>hit.scaleDenominator));
  const units=hits.filter(hit=>hit.scaleDenominator===scale)
    .sort((a,b)=>a.unitId.localeCompare(b.unitId)||a.sourceId.localeCompare(b.sourceId)).slice(0,8);
  return {status:units.length===1?'MAPPED' as const:'AMBIGUOUS' as const,units,
    degradedFallback:scale>50_000,boundaryUncertain:units.some(unit=>unit.boundary)};
}
interface GeologyRow {index:number;unit_id:string;source_id:string;source_sha256:string;scale_denominator:number;
  boundary:boolean;properties:{normalized?:Record<string,unknown>;original?:Record<string,unknown>}}
function sourceText(properties:Record<string,unknown>|undefined,key:string):string|null {
  const value=Object.entries(properties??{}).find(([name])=>name===key||name.endsWith(`.${key}`))?.[1];
  return typeof value==='string'&&value.trim()?value.trim().slice(0,4000):null;
}
export class GeologyContextService {
  constructor(private readonly db:DatabasePool) {}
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
        NOT ST_Contains(u.geometry,points.point) boundary
      FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
      WHERE s.active AND (s.metadata->>'scaleDenominator')~'^[0-9]+$' AND ST_Covers(u.geometry,points.point)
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
    return GeologyContextResponseSchema.parse({schemaVersion:1,contract:'topomare.rockdev.geology-context.v1',
      samples:input.coordinates.map((coordinate,index)=>({coordinate,...selectFinestGeology(byPoint.get(index)??[])}))});
  }
}
